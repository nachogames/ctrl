/**
 * Spoken replies in the Mac's system voice, through the `ctrl-apple-speech`
 * helper's `speak` command. The user picks that voice, including a Siri voice,
 * in System Settings → Accessibility → Spoken Content. One helper stays running
 * while the voice is loaded, because starting it costs most of a second.
 */
import { SpeechError } from "@t3tools/contracts/speech";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Ndjson from "effect/encoding/Ndjson";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { resolveHelperBinary } from "../dictation/AppleSpeech.ts";
import type { Voice } from "./SpeechSynthesizer.ts";

const SpeakEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("spoken"), sampleRate: Schema.Number, pcm: Schema.String }),
  Schema.Struct({ type: Schema.Literal("error"), code: Schema.String, message: Schema.String }),
]);
type SpeakEvent = typeof SpeakEvent.Type;
const decodeEvent = Schema.decodeUnknownEffect(SpeakEvent);

/** A sentence the system voice has not finished by then is treated as a stuck helper. */
const SPEAK_TIMEOUT = Duration.seconds(20);

/** One request to the helper: a JSON line with the sentence to speak. */
const requestLine = (text: string) => `${JSON.stringify({ text })}\n`;

export class MacVoice extends Context.Service<
  MacVoice,
  {
    /** True on a Mac, where the system voice can speak replies. */
    readonly available: boolean;
    /** Starts the helper; `release` stops it. */
    readonly load: Effect.Effect<Voice, SpeechError>;
  }
>()("t3/speech/MacVoice") {}

const failed = (reason: "load-failed" | "synthesis-failed", message: string, cause?: unknown) =>
  new SpeechError({ reason, message, ...(cause === undefined ? {} : { cause }) });

/** 16-bit little-endian PCM as float samples. */
function decodePcm16(base64: string): Float32Array {
  const bytes = Buffer.from(base64, "base64");
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  for (let index = 0; index < samples.length; index++)
    samples[index] = bytes.readInt16LE(index * 2) / 32768;
  return samples;
}

/** Runs the helper from an already-resolved binary. */
const makeWithBinary = Effect.fnUntraced(function* (binary: Effect.Effect<string, SpeechError>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const load = Effect.gen(function* () {
    const executable = yield* binary;
    const scope = yield* Scope.make();
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(executable, ["speak"], {
          stdin: { stream: "pipe", endOnDone: false },
          stdout: "pipe",
          stderr: "pipe",
          killSignal: "SIGTERM",
          forceKillAfter: Duration.seconds(2),
        }),
      )
      .pipe(
        Scope.provide(scope),
        Effect.mapError((cause) => failed("load-failed", "Could not start the Mac voice.", cause)),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      );
    // `null` marks the helper's exit, so a waiting sentence fails instead of hanging.
    const replies = yield* Queue.unbounded<SpeakEvent | null>();
    yield* handle.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkIn(scope));
    yield* handle.stdout.pipe(
      Stream.pipeThroughChannel(Ndjson.decode({ ignoreEmptyLines: true })),
      Stream.mapEffect((value) => decodeEvent(value)),
      Stream.runForEach((event) => Queue.offer(replies, event)),
      Effect.ignore,
      Effect.andThen(Queue.offer(replies, null)),
      Effect.forkIn(scope),
    );
    const encoder = new TextEncoder();
    // Speech runs one sentence at a time, so each reply answers the line just written.
    const generate: Voice["generate"] = Effect.fn("MacVoice.generate")(function* ({ text }) {
      yield* Stream.run(Stream.make(encoder.encode(requestLine(text))), handle.stdin).pipe(
        Effect.mapError((cause) =>
          failed("synthesis-failed", "Could not reach the Mac voice.", cause),
        ),
      );
      const event = yield* Queue.take(replies).pipe(
        Effect.timeoutOrElse({
          duration: SPEAK_TIMEOUT,
          orElse: () => Effect.fail(failed("synthesis-failed", "The Mac voice did not answer.")),
        }),
      );
      if (event === null) return yield* failed("synthesis-failed", "The Mac voice stopped.");
      if (event.type === "error") return yield* failed("synthesis-failed", event.message);
      return { samples: decodePcm16(event.pcm), sampleRate: event.sampleRate };
    });
    return { generate, release: Scope.close(scope, Exit.void) } satisfies Voice;
  });
  return load;
});

export const layer = Layer.effect(
  MacVoice,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "darwin")
      return MacVoice.of({
        available: false,
        load: Effect.fail(failed("load-failed", "The Mac voice needs a Mac.")),
      });
    const context = yield* Effect.context<
      FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
    >();
    const binary = yield* Effect.cached(
      resolveHelperBinary.pipe(
        Effect.provide(context),
        Effect.mapError((error) => failed("load-failed", error.message, error)),
      ),
    );
    return MacVoice.of({ available: true, load: yield* makeWithBinary(binary) });
  }),
);
