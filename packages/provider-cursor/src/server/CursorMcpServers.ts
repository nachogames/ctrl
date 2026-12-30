/**
 * Cursor's MCP servers as Cursor itself sees them: entries in `~/.cursor/mcp.json`
 * and `<folder>/.cursor/mcp.json`, with status and sign-in from Cursor's own
 * `cursor-agent` CLI. Ctrl never reads or copies the saved sign-ins; Cursor keeps
 * them under `~/.cursor/projects/<folder>/`, one set per folder.
 */

import {
  CursorMcpOperationError,
  type CursorMcpSaveServerInput,
  type CursorMcpServer,
  type CursorMcpServerSource,
  type CursorMcpServerStatus,
  type CursorMcpServerTransport,
  type CursorMcpStatusResult,
} from "@t3tools/contracts/cursorMcp";
import {
  type CommandResult,
  isCommandMissingCause,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HttpClient from "effect/http/HttpClient";

import { CursorSettings } from "../settings.ts";
import type { CursorAgentSdkRunnerError } from "./CursorAgentSdk.ts";

export const CURSOR_CLI_INSTALL_COMMAND = "curl https://cursor.com/install -fsS | bash";

const LIST_TIMEOUT = Duration.seconds(60);
// Sign-in waits for the user to finish in the browser.
const SIGN_IN_TIMEOUT = Duration.minutes(5);
// The CLI can linger after the browser hands it the tokens, so sign-in watches the token file.
const TOKEN_POLL_INTERVAL = Duration.seconds(1);
// Strips the CLI's ANSI color codes.
const ANSI_PATTERN = /\u001b\[[0-9;]*[A-Za-z]/g;
// `cursor-agent mcp login` sometimes stops after receiving the OAuth code and
// asks to be run again to finish the token exchange. It can print that hint
// after a sign-in that already worked, so the server's status decides.
const SIGN_IN_RERUN_PATTERN = /re-?run/i;

type JsonObject = Record<string, unknown>;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface CursorMcpListEntry {
  readonly name: string;
  readonly status: CursorMcpServerStatus;
  readonly detail: string | null;
}

/** Parses `cursor-agent mcp list`, whose lines read `name: status`. */
export function parseCursorMcpList(output: string): ReadonlyArray<CursorMcpListEntry> {
  const entries: CursorMcpListEntry[] = [];
  for (const rawLine of output.replace(ANSI_PATTERN, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const separator = line.indexOf(": ");
    if (separator <= 0) continue;
    const name = line.slice(0, separator).trim();
    const detail = line.slice(separator + 2).trim();
    if (name.length === 0 || detail.length === 0) continue;
    const normalized = detail.toLowerCase();
    const status: CursorMcpServerStatus =
      normalized === "ready"
        ? "ready"
        : normalized.includes("auth") || normalized.includes("login")
          ? "needs_sign_in"
          : normalized.startsWith("error") || normalized.includes("failed")
            ? "error"
            : "unknown";
    entries.push({ name, status, detail: status === "ready" ? null : detail });
  }
  return entries;
}

interface CursorMcpConfigEntry {
  readonly name: string;
  readonly transport: CursorMcpServerTransport | null;
}

function cursorMcpTransport(value: unknown): CursorMcpServerTransport | null {
  if (!isJsonObject(value)) return null;
  if (typeof value.url === "string" && value.url.trim().length > 0) {
    return { _tag: "url", url: value.url.trim() };
  }
  if (typeof value.command === "string" && value.command.trim().length > 0) {
    const args = Array.isArray(value.args)
      ? value.args.filter((arg): arg is string => typeof arg === "string")
      : [];
    return { _tag: "command", command: value.command.trim(), args };
  }
  return null;
}

function cursorMcpConfigEntries(config: unknown): ReadonlyArray<CursorMcpConfigEntry> {
  if (!isJsonObject(config) || !isJsonObject(config.mcpServers)) return [];
  return Object.entries(config.mcpServers).map(([name, value]) => ({
    name,
    transport: cursorMcpTransport(value),
  }));
}

/**
 * Writes one entry into a parsed `mcp.json`, keeping every other key and the
 * entry's own extra fields (headers, env, ...) that the new transport allows.
 */
function saveCursorMcpEntry(
  config: JsonObject,
  input: CursorMcpSaveServerInput,
): JsonObject | "server_exists" | "server_not_found" {
  const servers = isJsonObject(config.mcpServers) ? config.mcpServers : {};
  const previousName = input.previousName ?? input.name;
  const renaming = previousName !== input.name;
  if (input.previousName !== undefined && !Object.hasOwn(servers, previousName)) {
    return "server_not_found";
  }
  if ((renaming || input.previousName === undefined) && Object.hasOwn(servers, input.name)) {
    return "server_exists";
  }
  const existing = isJsonObject(servers[previousName]) ? servers[previousName] : {};
  const { url: _url, command: _command, args: _args, type, ...kept } = existing;
  // `type` names the URL protocol (sse, http), so it survives only a URL-to-URL edit.
  const keepType =
    input.transport._tag === "url" && typeof existing.url === "string" && type !== undefined;
  const entry: JsonObject =
    input.transport._tag === "url"
      ? { ...kept, ...(keepType ? { type } : {}), url: input.transport.url }
      : { ...kept, command: input.transport.command, args: [...input.transport.args] };
  if (input.transport._tag === "url") {
    delete entry.env;
    delete entry.cwd;
  } else {
    delete entry.headers;
    delete entry.auth;
  }
  const nextServers: JsonObject = {};
  let placed = false;
  for (const [name, value] of Object.entries(servers)) {
    if (name === previousName) {
      nextServers[input.name] = entry;
      placed = true;
    } else {
      nextServers[name] = value;
    }
  }
  if (!placed) nextServers[input.name] = entry;
  return { ...config, mcpServers: nextServers };
}

function removeCursorMcpEntry(config: JsonObject, name: string): JsonObject | "server_not_found" {
  const servers = isJsonObject(config.mcpServers) ? config.mcpServers : {};
  if (!Object.hasOwn(servers, name)) return "server_not_found";
  const { [name]: _removed, ...rest } = servers;
  return { ...config, mcpServers: rest };
}

const decodeCursorSettings = Schema.decodeUnknownOption(CursorSettings);

/** Whether a Cursor provider instance's saved config opted into sharing sign-ins. */
export function cursorSharesMcpSignIns(config: unknown): boolean {
  const settings = decodeCursorSettings(config ?? {});
  return Option.isSome(settings) && settings.value.shareMcpSignIns;
}

/** Cursor's per-folder data directory, named the way its SDK names it. */
function cursorFolderDataDirectory(
  path: Path.Path,
  cursorDataDirectory: string,
  folder: string,
): string {
  const slug = folder
    .replace(/[^a-zA-Z0-9]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return path.join(cursorDataDirectory, "projects", slug);
}

const hasTokens = (entry: unknown): entry is JsonObject =>
  isJsonObject(entry) &&
  (isJsonObject(entry.tokens) || "access_token" in entry || "refresh_token" in entry);

// Older Cursor builds stored bare tokens per server. The SDK converts a file
// only when it is all one shape, so a copied entry always takes the new shape.
const normalizedAuthEntry = (entry: JsonObject): JsonObject =>
  "tokens" in entry || "clientInfo" in entry ? entry : { tokens: entry };

/**
 * Copies a sign-in into `folder` for each `~/.cursor/mcp.json` server it has no entry for, never
 * over one: with rotating refresh tokens each folder's entry is its own lineage. Servers the folder's
 * `.cursor/mcp.json` defines are skipped. A loaded folder's Cursor process reloads the copies, or
 * the folder asks for a restart.
 */
export const shareCursorMcpSignIns = Effect.fn("CursorMcpServers.shareSignIns")(function* (
  folder: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const cursorDataDirectory =
    environment.CURSOR_DATA_DIR?.trim() || path.join(homeDirectory, ".cursor");
  const readJson = Effect.fn("CursorMcpServers.readJson")(function* (file: string) {
    const text = yield* fileSystem.readFileString(file).pipe(Effect.option);
    const parsed = Option.isSome(text) ? decodeJson(text.value) : Option.none();
    return Option.isSome(parsed) && isJsonObject(parsed.value) ? parsed.value : null;
  });

  const projectServers = new Set(
    cursorMcpConfigEntries(yield* readJson(path.join(folder, ".cursor", "mcp.json"))).map(
      (entry) => entry.name,
    ),
  );
  const shared = new Set(
    cursorMcpConfigEntries(yield* readJson(path.join(homeDirectory, ".cursor", "mcp.json")))
      .map((entry) => entry.name)
      .filter((name) => !projectServers.has(name)),
  );
  if (shared.size === 0) return;

  const projectsDirectory = path.join(cursorDataDirectory, "projects");
  const targetDirectory = cursorFolderDataDirectory(path, cursorDataDirectory, folder);
  const targetFile = path.join(targetDirectory, "mcp-auth.json");
  const directories = yield* fileSystem
    .readDirectory(projectsDirectory)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const files = [];
  for (const name of directories) {
    const file = path.join(projectsDirectory, name, "mcp-auth.json");
    const info = yield* fileSystem.stat(file).pipe(Effect.option);
    if (Option.isNone(info)) continue;
    const entries = yield* readJson(file);
    if (entries === null) continue;
    const modifiedAt = Option.match(info.value.mtime, {
      onNone: () => 0,
      onSome: (mtime) => mtime.getTime(),
    });
    files.push({ entries, modifiedAt, isTarget: file === targetFile });
  }
  const target = files.find((file) => file.isTarget);
  // Entries carry no issue time, so a recently written file is the best guess at fresh tokens.
  const ranked = files
    .filter((file) => !file.isTarget)
    .toSorted((left, right) => right.modifiedAt - left.modifiedAt);
  const next: JsonObject = { ...target?.entries };
  const changed: string[] = [];
  for (const server of shared) {
    if (hasTokens(next[server])) continue;
    const source = ranked.find((file) => hasTokens(file.entries[server]));
    if (source === undefined) continue;
    next[server] = normalizedAuthEntry(source.entries[server] as JsonObject);
    changed.push(server);
  }
  if (changed.length === 0) return;
  const temporaryFile = `${targetFile}.ctrl.tmp`;
  yield* fileSystem.makeDirectory(targetDirectory, { recursive: true, mode: 0o700 });
  // oxlint-disable-next-line effecttsgo/global-json-in-effect -- Cursor's own file format.
  yield* fileSystem.writeFileString(temporaryFile, JSON.stringify(next), { mode: 0o600 });
  yield* fileSystem.rename(temporaryFile, targetFile);
  const state = cursorFolders.get(folder);
  if (state?.loaded !== true) return;
  for (const name of changed) state.signedInAfterLoad.add(name);
  yield* reloadLoadedSignIns(folder, targetFile, changed);
});

const ICON_TIMEOUT = Duration.seconds(4);
const ICON_LINK_PATTERN = /<link\b[^>]*>/gi;
const iconUrlsByHost = new Map<string, string | null>();

/** The first icon a page's `<link rel="... icon ...">` tags declare, made absolute. */
export function declaredIconUrl(html: string, pageUrl: string): string | null {
  for (const tag of html.match(ICON_LINK_PATTERN) ?? []) {
    const rel = /\brel\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (href === undefined || !rel.split(/\s+/).includes("icon")) continue;
    try {
      const url = new URL(href, pageUrl);
      if (url.protocol === "https:") return url.href;
    } catch {
      // A malformed href is skipped.
    }
  }
  return null;
}

/**
 * An icon for a URL MCP server, from its own host or else its parent domain,
 * since endpoints often live on a subdomain such as `mcp.linear.app`. Results
 * are kept for the life of the process; a server with none gets null.
 */
export const cursorMcpServerIconUrl = Effect.fn("CursorMcpServers.iconUrl")(function* (
  serverUrl: string,
) {
  const httpClient = yield* HttpClient.HttpClient;
  if (!URL.canParse(serverUrl)) return null;
  const host = new URL(serverUrl).host;
  const cached = iconUrlsByHost.get(host);
  if (cached !== undefined) return cached;
  const labels = host.split(".");
  const candidates = labels.length > 2 ? [host, labels.slice(1).join(".")] : [host];
  for (const candidate of candidates) {
    const pageUrl = `https://${candidate}/`;
    const page = yield* httpClient.get(pageUrl).pipe(
      Effect.flatMap((response) => response.text),
      Effect.timeoutOption(ICON_TIMEOUT),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const declared = Option.isSome(page) ? declaredIconUrl(page.value, pageUrl) : null;
    if (declared !== null) {
      iconUrlsByHost.set(host, declared);
      return declared;
    }
  }
  iconUrlsByHost.set(host, null);
  return null;
});

interface CursorFolderState {
  loaded: boolean;
  /** Servers needing sign-in at the last check before the folder loaded. */
  needsSignInBeforeLoad: ReadonlySet<string>;
  /** Servers that needed sign-in when the folder loaded. */
  needsSignInAtLoad: ReadonlySet<string> | null;
  readonly signedInAfterLoad: Set<string>;
}

/**
 * Mirrors the Cursor SDK's per-process cache of each folder's MCP sign-ins, read once when an
 * agent first opens there. Cursor agents run in a worker process, so a folder counts as loaded
 * only while the worker it loaded in lives; a fresh worker reads every sign-in again.
 */
const cursorFolders = new Map<string, CursorFolderState>();

/** The worker process hosting Cursor agents, whose SDK caches each loaded folder's sign-ins. */
export interface CursorSdkProcess {
  /** Reloads one server's tokens into the process's cache; false when it never cached that file. */
  readonly reloadMcpAuth: (
    mcpAuthPath: string,
    serverName: string,
  ) => Effect.Effect<boolean, CursorAgentSdkRunnerError>;
}

let cursorSdkProcess: CursorSdkProcess | undefined;

const forgetLoadedFolders = () => {
  for (const state of cursorFolders.values()) {
    state.loaded = false;
    state.needsSignInAtLoad = null;
    state.signedInAfterLoad.clear();
  }
};

/** Records the live Cursor worker; the returned function forgets it once the worker ends. */
export function attachCursorSdkProcess(process: CursorSdkProcess): () => void {
  cursorSdkProcess = process;
  forgetLoadedFolders();
  return () => {
    if (cursorSdkProcess !== process) return;
    cursorSdkProcess = undefined;
    forgetLoadedFolders();
  };
}

/** A Cursor session's live agent, which must reopen to drop MCP clients made before a sign-in. */
export interface CursorFolderAgent {
  /** The folder the session's live agent runs in, or null with no live agent. */
  readonly folder: () => string | null;
  /** Closes the agent now when idle, else makes the next turn open a fresh one. */
  readonly reopen: Effect.Effect<void>;
}

const cursorFolderAgents = new Set<CursorFolderAgent>();

/** Adds a Cursor session's agent to the ones a sign-in reopens, until the scope closes. */
export const registerCursorFolderAgent = (agent: CursorFolderAgent) =>
  Effect.acquireRelease(
    Effect.sync(() => cursorFolderAgents.add(agent)),
    () => Effect.sync(() => cursorFolderAgents.delete(agent)),
  ).pipe(Effect.asVoid);

/** Makes every Cursor session with a live agent in `folder` open a fresh one. */
export const reopenCursorFolderAgents = (folder: string) =>
  Effect.forEach(
    [...cursorFolderAgents].filter((agent) => agent.folder() === folder),
    (agent) => agent.reopen,
    { discard: true },
  );

/**
 * Makes a loaded folder use sign-ins saved after it loaded: the Cursor worker reloads each
 * server's tokens into its cache, then the folder's agents reopen. A server the worker could
 * not reload keeps asking for a restart.
 */
const reloadLoadedSignIns = Effect.fn("CursorMcpServers.reloadLoadedSignIns")(function* (
  folder: string,
  mcpAuthPath: string,
  names: ReadonlyArray<string>,
) {
  const process = cursorSdkProcess;
  // With no worker, nothing caches the folder, so the next agent reads the new sign-ins.
  if (process === undefined) return;
  const reloaded = yield* Effect.filter(names, (name) =>
    process
      .reloadMcpAuth(mcpAuthPath, name)
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not reload a Cursor MCP sign-in.", { name, cause }).pipe(
            Effect.as(false),
          ),
        ),
      ),
  );
  const state = cursorFolders.get(folder);
  if (reloaded.length === 0 || cursorSdkProcess !== process || state?.loaded !== true) return;
  for (const name of reloaded) state.signedInAfterLoad.delete(name);
  if (state.needsSignInAtLoad !== null) {
    state.needsSignInAtLoad = new Set(
      [...state.needsSignInAtLoad].filter((name) => !reloaded.includes(name)),
    );
  }
  yield* reopenCursorFolderAgents(folder);
});

const folderState = (folder: string): CursorFolderState => {
  let state = cursorFolders.get(folder);
  if (state === undefined) {
    state = {
      loaded: false,
      needsSignInBeforeLoad: new Set(),
      needsSignInAtLoad: null,
      signedInAfterLoad: new Set(),
    };
    cursorFolders.set(folder, state);
  }
  return state;
};

/** Called once a Cursor agent has opened in a folder, so the live worker has read its sign-ins. */
export function markCursorFolderLoaded(folder: string): void {
  if (cursorSdkProcess === undefined) return;
  const state = folderState(folder);
  if (state.loaded) return;
  state.loaded = true;
  state.needsSignInAtLoad = state.needsSignInBeforeLoad;
}

const recordCursorFolderCheck = (
  folder: string,
  entries: ReadonlyArray<CursorMcpListEntry>,
): void => {
  const state = folderState(folder);
  if (state.loaded) return;
  state.needsSignInBeforeLoad = new Set(
    entries.filter((entry) => entry.status === "needs_sign_in").map((entry) => entry.name),
  );
};

const cursorServerNeedsRelaunch = (folder: string, name: string): boolean => {
  const state = cursorFolders.get(folder);
  if (state === undefined || !state.loaded) return false;
  return state.signedInAfterLoad.has(name) || (state.needsSignInAtLoad?.has(name) ?? false);
};

/** Test-only reset of the process-wide folder cache. */
export function resetCursorMcpFolderCacheForTest(): void {
  cursorFolders.clear();
  cursorFolderAgents.clear();
  cursorSdkProcess = undefined;
  lastListedEntries.clear();
}

// The last `mcp list` per folder, so a sign-in can answer without listing every server again.
const lastListedEntries = new Map<string, ReadonlyArray<CursorMcpListEntry>>();

// Tells clients a restart finished: an answer with the old id came from the old process.
const SERVER_RUN_ID = SecureRandom.uuidV4Unsafe();

/** Status as Cursor sees it; the server adds whether it can restart itself. */
export type CursorMcpFolderStatus = Omit<CursorMcpStatusResult, "canRestartServer">;

export class CursorMcpServers extends Context.Service<
  CursorMcpServers,
  {
    /** `folder` is null for user-level servers only. */
    readonly status: (
      folder: string | null,
      options?: { readonly shareSignIns?: boolean },
    ) => Effect.Effect<CursorMcpFolderStatus, CursorMcpOperationError>;
    readonly signIn: (
      folder: string | null,
      name: string,
    ) => Effect.Effect<CursorMcpFolderStatus, CursorMcpOperationError>;
    readonly saveServer: (
      input: CursorMcpSaveServerInput,
    ) => Effect.Effect<void, CursorMcpOperationError>;
    readonly removeServer: (name: string) => Effect.Effect<void, CursorMcpOperationError>;
  }
>()("@t3tools/provider-cursor/server/CursorMcpServers") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const environment = yield* HostProcess.Environment;

  const userConfigPath = path.join(homeDirectory, ".cursor", "mcp.json");
  // The installer drops the CLI in ~/.local/bin, which a GUI app's PATH often lacks.
  const cliCandidates = ["cursor-agent", path.join(homeDirectory, ".local", "bin", "cursor-agent")];

  const runCli = Effect.fn("CursorMcpServers.runCli")(function* (
    args: ReadonlyArray<string>,
    cwd: string,
    timeout: Duration.Duration,
  ) {
    for (const binary of cliCandidates) {
      const result: Option.Option<CommandResult | "missing"> = yield* Effect.gen(function* () {
        const spawnCommand = yield* resolveSpawnCommand(binary, args, { env: environment });
        return yield* spawnAndCollect(
          binary,
          ChildProcess.make(spawnCommand.command, spawnCommand.args, {
            cwd,
            env: environment,
            shell: spawnCommand.shell,
          }),
        );
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeoutOption(timeout),
        Effect.catch((cause) =>
          isCommandMissingCause(cause)
            ? Effect.succeedSome("missing" as const)
            : Effect.fail(new CursorMcpOperationError({ reason: "command_failed", cause })),
        ),
      );
      if (Option.isNone(result)) {
        return yield* new CursorMcpOperationError({ reason: "command_failed" });
      }
      if (result.value !== "missing") return Option.some(result.value);
    }
    return Option.none();
  });

  const shareSignInsQuietly = (folder: string) =>
    shareCursorMcpSignIns(folder).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Environment, environment),
      Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
      Effect.catch((cause) =>
        Effect.logWarning("Could not share Cursor MCP sign-ins with this folder.", { cause }),
      ),
    );

  const readConfig = Effect.fn("CursorMcpServers.readConfig")(function* (configPath: string) {
    const text = yield* fileSystem.readFileString(configPath).pipe(Effect.option);
    if (Option.isNone(text)) return { config: null, invalid: false } as const;
    const parsed = decodeJson(text.value);
    return Option.isSome(parsed) && isJsonObject(parsed.value)
      ? ({ config: parsed.value, invalid: false } as const)
      : ({ config: null, invalid: true } as const);
  });

  const writeUserConfig = Effect.fn("CursorMcpServers.writeUserConfig")(function* (
    config: JsonObject,
  ) {
    const temporaryPath = `${userConfigPath}.ctrl.tmp`;
    yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(path.dirname(userConfigPath), { recursive: true });
      // oxlint-disable-next-line effecttsgo/global-json-in-effect -- a hand-edited file keeps Cursor's indentation.
      yield* fileSystem.writeFileString(temporaryPath, `${JSON.stringify(config, null, 2)}\n`);
      yield* fileSystem.rename(temporaryPath, userConfigPath);
    }).pipe(
      Effect.mapError((cause) => new CursorMcpOperationError({ reason: "command_failed", cause })),
    );
  });

  const editUserConfig = Effect.fn("CursorMcpServers.editUserConfig")(function* (
    edit: (config: JsonObject) => JsonObject | "server_exists" | "server_not_found",
  ) {
    const current = yield* readConfig(userConfigPath);
    if (current.invalid) {
      return yield* new CursorMcpOperationError({ reason: "config_invalid" });
    }
    const next = edit(current.config ?? {});
    if (typeof next === "string") {
      return yield* new CursorMcpOperationError({ reason: next });
    }
    yield* writeUserConfig(next);
  });

  const cursorDataDirectory =
    environment.CURSOR_DATA_DIR?.trim() || path.join(homeDirectory, ".cursor");
  // Where Cursor saves sign-ins for servers run in `cwd`, as the CLI and SDK both name it.
  const mcpAuthFile = (cwd: string) =>
    path.join(cursorFolderDataDirectory(path, cursorDataDirectory, cwd), "mcp-auth.json");

  /** The saved sign-in for one server, as text to compare, or null when it has no tokens. */
  const savedSignIn = Effect.fn("CursorMcpServers.savedSignIn")(function* (
    file: string,
    name: string,
  ) {
    const text = yield* fileSystem.readFileString(file).pipe(Effect.option);
    const parsed = Option.isSome(text) ? decodeJson(text.value) : Option.none();
    if (Option.isNone(parsed) || !isJsonObject(parsed.value)) return null;
    const entry = parsed.value[name];
    if (!hasTokens(entry)) return null;
    // Only tokens count: a client registration or scope note alone is not a sign-in.
    // oxlint-disable-next-line effecttsgo/global-json-in-effect -- only compared with an earlier read.
    return JSON.stringify(isJsonObject(entry.tokens) ? entry.tokens : entry);
  });

  /** Answers from `mcp list` entries without running the CLI. */
  const describe = Effect.fn("CursorMcpServers.describe")(function* (
    folder: string | null,
    listed: { readonly cliAvailable: boolean; readonly entries: ReadonlyArray<CursorMcpListEntry> },
  ) {
    const user = yield* readConfig(userConfigPath);
    const project =
      folder === null
        ? { config: null, invalid: false }
        : yield* readConfig(path.join(folder, ".cursor", "mcp.json"));

    const servers = new Map<string, CursorMcpServer>();
    const addConfigured = (
      entries: ReadonlyArray<CursorMcpConfigEntry>,
      source: CursorMcpServerSource,
    ) => {
      for (const entry of entries) {
        servers.set(entry.name, {
          name: entry.name,
          source,
          transport: entry.transport,
          status: "unknown",
          statusDetail: null,
          needsRelaunch: false,
        });
      }
    };
    addConfigured(cursorMcpConfigEntries(user.config), "user");
    addConfigured(cursorMcpConfigEntries(project.config), "project");
    for (const entry of listed.entries) {
      const configured = servers.get(entry.name);
      const needsRelaunch =
        folder !== null &&
        entry.status === "ready" &&
        cursorServerNeedsRelaunch(folder, entry.name);
      servers.set(entry.name, {
        name: entry.name,
        source: configured?.source ?? null,
        transport: configured?.transport ?? null,
        status: entry.status,
        statusDetail: entry.detail,
        needsRelaunch,
      });
    }
    return {
      cliAvailable: listed.cliAvailable,
      installCommand: CURSOR_CLI_INSTALL_COMMAND,
      folder,
      folderLoaded: folder !== null && (cursorFolders.get(folder)?.loaded ?? false),
      servers: [...servers.values()],
      userConfigError: user.invalid ? "~/.cursor/mcp.json is not valid JSON." : null,
      serverRunId: SERVER_RUN_ID,
    } satisfies CursorMcpFolderStatus;
  });

  /** Records a fresh `mcp list`, and lets a loaded folder use sign-ins finished elsewhere. */
  const recordListed = Effect.fn("CursorMcpServers.recordListed")(function* (
    folder: string | null,
    entries: ReadonlyArray<CursorMcpListEntry>,
  ) {
    lastListedEntries.set(folder ?? homeDirectory, entries);
    if (folder === null) return;
    recordCursorFolderCheck(folder, entries);
    const signedInSinceLoad = entries
      .filter((entry) => entry.status === "ready" && cursorServerNeedsRelaunch(folder, entry.name))
      .map((entry) => entry.name);
    if (signedInSinceLoad.length > 0) {
      yield* reloadLoadedSignIns(folder, mcpAuthFile(folder), signedInSinceLoad);
    }
  });

  const status = Effect.fn("CursorMcpServers.status")(function* (
    folder: string | null,
    options?: { readonly shareSignIns?: boolean },
  ) {
    if (folder !== null && options?.shareSignIns === true) {
      yield* shareSignInsQuietly(folder);
    }
    const listed = yield* runCli(["mcp", "list"], folder ?? homeDirectory, LIST_TIMEOUT);
    // A failed list (logged out, crashed) prints errors shaped like entries.
    const listSucceeded = Option.isSome(listed) && listed.value.code === 0;
    const entries =
      Option.isSome(listed) && listSucceeded ? parseCursorMcpList(listed.value.stdout) : [];
    if (listSucceeded) yield* recordListed(folder, entries);
    return yield* describe(folder, { cliAvailable: Option.isSome(listed), entries });
  });

  const signIn = Effect.fn("CursorMcpServers.signIn")(function* (
    folder: string | null,
    name: string,
  ) {
    const cwd = folder ?? homeDirectory;
    const authFile = mcpAuthFile(cwd);
    const before = yield* savedSignIn(authFile, name);
    const savedNow = savedSignIn(authFile, name).pipe(
      Effect.map((saved) => saved !== null && saved !== before),
    );
    // Tokens can be on disk while the CLI still waits on the browser tab or its own cleanup.
    const tokensSaved: Effect.Effect<void> = savedNow.pipe(
      Effect.flatMap((saved) =>
        saved
          ? Effect.void
          : Effect.sleep(TOKEN_POLL_INTERVAL).pipe(
              Effect.andThen(Effect.suspend(() => tokensSaved)),
            ),
      ),
    );
    const isReady = runCli(["mcp", "list"], cwd, LIST_TIMEOUT).pipe(
      Effect.map(
        (listed) =>
          Option.isSome(listed) &&
          listed.value.code === 0 &&
          parseCursorMcpList(listed.value.stdout).some(
            (entry) => entry.name === name && entry.status === "ready",
          ),
      ),
    );
    const login = runCli(["mcp", "login", name], cwd, SIGN_IN_TIMEOUT).pipe(
      Effect.map((result) => ({ _tag: "exited", result }) as const),
      // Stopping the CLI here kills its process; it has already saved the tokens.
      Effect.raceFirst(tokensSaved.pipe(Effect.as({ _tag: "saved" } as const))),
    );
    // True once the sign-in is known to have worked; false leaves it to a fresh `mcp list`.
    const finished = yield* Effect.gen(function* () {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const outcome = yield* login;
        if (outcome._tag === "saved") return true;
        if (Option.isNone(outcome.result)) {
          return yield* new CursorMcpOperationError({ reason: "cli_missing" });
        }
        const { code, stdout, stderr } = outcome.result.value;
        if (yield* savedNow) return true;
        if (code !== 0) return yield* new CursorMcpOperationError({ reason: "sign_in_failed" });
        // A second run opens the browser again, so only when the first did not finish.
        if (!SIGN_IN_RERUN_PATTERN.test(`${stdout}\n${stderr}`)) return true;
        if (yield* isReady) return true;
      }
      return false;
    }).pipe(Effect.timeoutOption(SIGN_IN_TIMEOUT));
    if (Option.isNone(finished)) {
      return yield* new CursorMcpOperationError({ reason: "sign_in_failed" });
    }

    if (folder !== null) {
      const state = cursorFolders.get(folder);
      // Recording a ready server that signed in after load makes Cursor reload it, or asks for a restart.
      if (state?.loaded) state.signedInAfterLoad.add(name);
    }
    const previous = lastListedEntries.get(cwd);
    if (!finished.value || previous === undefined) return yield* status(folder);
    const signedIn = { name, status: "ready", detail: null } satisfies CursorMcpListEntry;
    const entries = previous.some((entry) => entry.name === name)
      ? previous.map((entry) => (entry.name === name ? signedIn : entry))
      : [...previous, signedIn];
    yield* recordListed(folder, entries);
    return yield* describe(folder, { cliAvailable: true, entries });
  });

  return CursorMcpServers.of({
    status,
    signIn,
    saveServer: Effect.fn("CursorMcpServers.saveServer")((input) =>
      editUserConfig((config) => saveCursorMcpEntry(config, input)),
    ),
    removeServer: Effect.fn("CursorMcpServers.removeServer")((name) =>
      editUserConfig((config) => removeCursorMcpEntry(config, name)),
    ),
  });
});

export const layer = Layer.effect(CursorMcpServers, make);
