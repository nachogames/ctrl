/**
 * Spoken replies in a cloud voice (ElevenLabs, Google, Gemini, OpenAI, xAI,
 * Cartesia). Each provider's API key lives in this machine's secret store,
 * never in settings.
 */
import { SpeechError, type CloudSpeechVoiceProvider } from "@t3tools/contracts/speech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { cloudVoiceRequest } from "@t3tools/shared/cloudVoiceRequest";
import { CLOUD_VOICE_PROVIDERS, decodeCloudAudio, type CloudAudio } from "./cloudVoiceProviders.ts";

/** Where an earlier Gemini key was saved; kept so that key still works for Gemini voices. */
const GEMINI_KEY_SECRET = "voice-front-gemini-api-key";

const secretName = (provider: CloudSpeechVoiceProvider) =>
  provider === "gemini" ? GEMINI_KEY_SECRET : `speech-voice-${provider}-api-key`;

const failed = (message: string, cause?: unknown) =>
  new SpeechError({
    reason: "synthesis-failed",
    message,
    ...(cause === undefined ? {} : { cause }),
  });

export class CloudVoice extends Context.Service<
  CloudVoice,
  {
    /** Which providers have a key on this machine. */
    readonly keys: Effect.Effect<Record<CloudSpeechVoiceProvider, boolean>>;
    /** Ctrl: a provider's key, to share with linked environments; none when unset or unreadable. */
    readonly getKey: (provider: CloudSpeechVoiceProvider) => Effect.Effect<Option.Option<string>>;
    readonly setKey: (
      provider: CloudSpeechVoiceProvider,
      key: string | null,
    ) => Effect.Effect<void, SpeechError>;
    readonly synthesize: (input: {
      readonly provider: CloudSpeechVoiceProvider;
      readonly voice: string;
      readonly text: string;
    }) => Effect.Effect<CloudAudio, SpeechError>;
  }
>()("t3/speech/CloudVoice") {}

export const layer = Layer.effect(
  CloudVoice,
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const http = yield* HttpClient.HttpClient;
    const readKey = (provider: CloudSpeechVoiceProvider) =>
      secrets.get(secretName(provider)).pipe(
        Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))),
        Effect.orElseSucceed(() => Option.none<string>()),
      );

    const keys = Effect.gen(function* () {
      const entries = yield* Effect.forEach(CLOUD_VOICE_PROVIDERS, (provider) =>
        readKey(provider).pipe(Effect.map((key) => [provider, Option.isSome(key)] as const)),
      );
      return Object.fromEntries(entries) as Record<CloudSpeechVoiceProvider, boolean>;
    });

    const setKey = (provider: CloudSpeechVoiceProvider, key: string | null) =>
      (key === null
        ? secrets.remove(secretName(provider))
        : secrets.set(secretName(provider), new TextEncoder().encode(key))
      ).pipe(
        Effect.mapError(
          (cause) =>
            new SpeechError({
              reason: "disabled",
              message: "Could not save the voice API key on this machine.",
              cause,
            }),
        ),
      );

    const synthesize = Effect.fn("CloudVoice.synthesize")(function* (input: {
      readonly provider: CloudSpeechVoiceProvider;
      readonly voice: string;
      readonly text: string;
    }) {
      const key = yield* readKey(input.provider);
      if (Option.isNone(key))
        return yield* new SpeechError({
          reason: "not-installed",
          message: "Add an API key for this voice in Settings → Devices.",
        });
      const spec = cloudVoiceRequest(input.provider, key.value, input.voice, input.text);
      const request = HttpClientRequest.make(spec.method)(spec.url).pipe(
        HttpClientRequest.setHeaders(spec.headers),
        HttpClientRequest.bodyText(spec.body, "application/json"),
      );
      const response = yield* http.execute(request).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () => Effect.fail(failed("The voice service did not answer in time.")),
        }),
        Effect.mapError((cause) =>
          cause._tag === "SpeechError"
            ? cause
            : failed("Could not reach the voice service.", cause),
        ),
      );
      if (response.status < 200 || response.status >= 300) {
        const detail = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        return yield* failed(
          response.status === 401 || response.status === 403
            ? "The voice service rejected the API key."
            : `The voice service failed (${response.status}): ${detail.slice(0, 200)}`,
        );
      }
      const bytes = new Uint8Array(
        yield* response.arrayBuffer.pipe(
          Effect.mapError((cause) => failed("Could not read the spoken audio.", cause)),
        ),
      );
      return yield* Effect.try({
        try: () => decodeCloudAudio(spec.audio, bytes),
        catch: (cause) => failed("The voice service sent audio Ctrl could not read.", cause),
      });
    });

    return CloudVoice.of({ keys, getKey: readKey, setKey, synthesize });
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
