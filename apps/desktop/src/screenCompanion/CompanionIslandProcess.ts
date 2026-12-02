// @effect-diagnostics nodeBuiltinImport:off -- This macOS platform boundary builds and runs the native island helper with Node.
// @effect-diagnostics globalTimers:off -- Request timeouts run in Electron callbacks outside any Effect fiber.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { DesktopScreenCompanionIsland } from "@t3tools/contracts";

/** Accessibility lookups that take longer than this are skipped; the mark keeps Shift's own guess. */
const LOOKUP_TIMEOUT_MS = 400;

export type IslandBox = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type IslandElement = {
  readonly role: string;
  readonly label: string;
  readonly frame: IslandBox | null;
};

export interface CompanionIsland {
  readonly show: (state: DesktopScreenCompanionIsland) => void;
  /** Lets Chromium and Electron apps under the pointer build their accessibility tree before it is needed. */
  readonly prepare: (x: number, y: number) => void;
  /** For each box in global screen points, the frame of the control it most likely marks, or null. */
  readonly snap: (boxes: ReadonlyArray<IslandBox>) => Promise<ReadonlyArray<IslandBox | null>>;
  /** The control at a global screen point, or null. */
  readonly describe: (x: number, y: number) => Promise<IslandElement | null>;
  /** The downloaded Premium or Enhanced English voice the helper speaks with, or null. */
  readonly voice: () => Promise<string | null>;
  /** Queues a sentence; `onSpeech` reports its start, each word, and its end under `key`. */
  readonly speak: (key: string, text: string) => void;
  readonly hush: () => void;
  readonly stop: () => void;
}

function newestSwiftChange(directory: string): number {
  let newest = 0;
  for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === ".build") continue;
    const full = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestSwiftChange(full));
    else if (entry.name.endsWith(".swift"))
      newest = Math.max(newest, NodeFS.statSync(full).mtimeMs);
  }
  return newest;
}

function swiftSources(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".build") return [];
    const full = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return swiftSources(full);
    return entry.name.endsWith(".swift") ? [full] : [];
  });
}

/**
 * The helper binary: prebuilt in a packaged app, otherwise built from
 * `native/companion-island` whenever a Swift file is newer than the last build.
 */
export async function resolveCompanionIslandBinary(input: {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly rootDir: string;
}): Promise<string | null> {
  if (input.isPackaged) {
    const packaged = NodePath.join(
      input.resourcesPath,
      "companion-island",
      "ctrl-companion-island",
    );
    return NodeFS.existsSync(packaged) ? packaged : null;
  }
  const source = NodePath.join(input.rootDir, "native", "companion-island");
  if (!NodeFS.existsSync(NodePath.join(source, "main.swift"))) return null;
  const output = NodePath.join(source, ".build", "ctrl-companion-island");
  if (NodeFS.existsSync(output) && NodeFS.statSync(output).mtimeMs >= newestSwiftChange(source))
    return output;
  NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
  const built = await new Promise<boolean>((resolve) => {
    const compiler = NodeChildProcess.spawn(
      "xcrun",
      ["swiftc", "-O", "-swift-version", "5", "-o", output, ...swiftSources(source)],
      { stdio: "ignore" },
    );
    compiler.once("error", () => resolve(false));
    compiler.once("exit", (code) => resolve(code === 0));
  });
  return built ? output : null;
}

/** Starts the helper; resolves once it is ready, or to null when it cannot run. */
export function startCompanionIsland(input: {
  readonly binary: string;
  readonly onStop: () => void;
  /** The user pressed Clear on the island. */
  readonly onClear: () => void;
  readonly onSpeech: (speech: {
    readonly key: string;
    readonly phase: "start" | "word" | "end";
    readonly end?: number;
  }) => void;
  readonly onExit: () => void;
}): Promise<CompanionIsland | null> {
  const helper = NodeChildProcess.spawn(input.binary, [], { stdio: ["pipe", "pipe", "ignore"] });
  let nextId = 1;
  let exited = false;
  const waiting = new Map<number, (message: Record<string, unknown>) => void>();
  const send = (message: Record<string, unknown>) => {
    if (exited || !helper.stdin.writable) return;
    helper.stdin.write(`${JSON.stringify(message)}\n`);
  };
  const request = <T>(
    message: Record<string, unknown>,
    read: (reply: Record<string, unknown>) => T,
    fallback: T,
  ): Promise<T> =>
    new Promise((resolve) => {
      if (exited) return resolve(fallback);
      const id = nextId++;
      const timer = setTimeout(() => {
        waiting.delete(id);
        resolve(fallback);
      }, LOOKUP_TIMEOUT_MS);
      waiting.set(id, (reply) => {
        clearTimeout(timer);
        resolve(read(reply));
      });
      send({ ...message, id });
    });

  return new Promise((resolve) => {
    let ready = false;
    let buffered = "";
    helper.stdout.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) {
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (message.type === "ready" && !ready) {
          ready = true;
          resolve(island);
        } else if (message.type === "stop") input.onStop();
        else if (message.type === "clear") input.onClear();
        else if (
          message.type === "speech" &&
          typeof message.id === "string" &&
          (message.phase === "start" || message.phase === "word" || message.phase === "end")
        )
          input.onSpeech({
            key: message.id,
            phase: message.phase,
            ...(typeof message.end === "number" ? { end: message.end } : {}),
          });
        else if (typeof message.id === "number") {
          const reply = waiting.get(message.id);
          waiting.delete(message.id);
          reply?.(message);
        }
      }
    });
    const finish = () => {
      if (exited) return;
      exited = true;
      for (const reply of waiting.values()) reply({});
      waiting.clear();
      if (ready) input.onExit();
      else resolve(null);
    };
    helper.once("error", finish);
    helper.once("exit", finish);
    helper.stdin.on("error", () => {});

    const island: CompanionIsland = {
      show: (state) => send({ type: "island", ...state }),
      prepare: (x, y) => send({ type: "prepare", x, y }),
      snap: (boxes) =>
        request(
          { type: "snap", boxes },
          (reply) =>
            Array.isArray(reply.boxes)
              ? boxes.map((_, index) => readBox((reply.boxes as unknown[])[index]))
              : boxes.map(() => null),
          boxes.map(() => null),
        ),
      describe: (x, y) =>
        request(
          { type: "describe", x, y },
          (reply) => {
            const element = reply.element;
            if (typeof element !== "object" || element === null) return null;
            const { role, label, frame } = element as Record<string, unknown>;
            return {
              role: typeof role === "string" ? role : "element",
              label: typeof label === "string" ? label : "",
              frame: readBox(frame),
            };
          },
          null,
        ),
      voice: () =>
        request(
          { type: "voice" },
          (reply) => (typeof reply.name === "string" ? reply.name : null),
          null,
        ),
      speak: (key, text) => send({ type: "speak", key, text }),
      hush: () => send({ type: "hush" }),
      stop: () => {
        exited = true;
        helper.kill();
      },
    };
  });
}

function readBox(value: unknown): IslandBox | null {
  if (typeof value !== "object" || value === null) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  return typeof x === "number" &&
    typeof y === "number" &&
    typeof width === "number" &&
    typeof height === "number"
    ? { x, y, width, height }
    : null;
}
