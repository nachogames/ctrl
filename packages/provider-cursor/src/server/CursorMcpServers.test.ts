import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as Scope from "effect/Scope";

import * as CursorMcpServers from "./CursorMcpServers.ts";

// A stand-in for Cursor's CLI: `mcp list` prints $HOME/status.txt, and the first
// `mcp login` asks to be re-run, like the real CLI after receiving the OAuth code.
const FAKE_CLI = `#!/bin/sh
echo "$1 $2" >> "$HOME/calls.txt"
if [ "$1 $2" = "mcp list" ]; then
  if [ -f "$HOME/list-fails" ]; then echo "Error: Authentication required, run cursor-agent login" >&2; exit 1; fi
  cat "$HOME/status.txt"; exit 0
fi
if [ "$1 $2" = "mcp login" ]; then
  echo "$3" >> "$HOME/logins.txt"
  if [ -f "$HOME/saves-and-lingers" ]; then
    # Saves tokens where Cursor keeps this folder's sign-ins, then waits like a CLI left open.
    slug=$(pwd | sed -E 's/[^a-zA-Z0-9]/-/g; s/-+/-/g; s/^-+|-+$//g')
    mkdir -p "$HOME/.cursor/projects/$slug"
    printf '{"%s":{"tokens":{"access_token":"new"}}}' "$3" > "$HOME/.cursor/projects/$slug/mcp-auth.json"
    exec sleep 300
  fi
  if [ -f "$HOME/finishes-first-time" ]; then
    sed "s/^$3: .*/$3: ready/" "$HOME/status.txt" > "$HOME/status.next" && mv "$HOME/status.next" "$HOME/status.txt"
    echo "MCP login successful"
    echo "Received authorization code. You can close the browser. Re-running the command should now complete authentication."
    exit 0
  fi
  if [ ! -f "$HOME/half-done" ]; then
    touch "$HOME/half-done"
    echo "Received authorization code. Re-running the command should now complete authentication."
    exit 0
  fi
  rm "$HOME/half-done"
  sed "s/^$3: .*/$3: ready/" "$HOME/status.txt" > "$HOME/status.next" && mv "$HOME/status.next" "$HOME/status.txt"
  echo "MCP login successful"
  exit 0
fi
exit 1
`;

const setup = Effect.fn("setupCursorMcpTest")(function* (options: { readonly cli: boolean }) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const makeDirectory = (prefix: string) =>
    fileSystem
      .makeTempDirectoryScoped({ directory: NodeOS.tmpdir(), prefix })
      .pipe(Effect.flatMap((directory) => fileSystem.realPath(directory)));
  const home = yield* makeDirectory("cursor-mcp-home-");
  const folder = yield* makeDirectory("cursor-mcp-folder-");
  if (options.cli) {
    const binary = path.join(home, ".local", "bin", "cursor-agent");
    yield* fileSystem.makeDirectory(path.dirname(binary), { recursive: true });
    yield* fileSystem.writeFileString(binary, FAKE_CLI);
    yield* fileSystem.chmod(binary, 0o755);
  }
  const userConfig = path.join(home, ".cursor", "mcp.json");
  const writeJson = (file: string, value: unknown) =>
    fileSystem
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(file, JSON.stringify(value, null, 2))));
  const service = yield* CursorMcpServers.CursorMcpServers.pipe(
    Effect.provide(CursorMcpServers.layer),
    Effect.provideService(HostProcess.HomeDirectory, home),
    // No PATH entry holds a real cursor-agent, so only the fake in ~/.local/bin runs.
    Effect.provideService(HostProcess.Environment, { HOME: home, PATH: "/usr/bin:/bin" }),
  );
  return {
    service,
    home,
    folder,
    userConfig,
    writeJson,
    writeStatus: (text: string) => fileSystem.writeFileString(path.join(home, "status.txt"), text),
    markFinishesFirstTime: fileSystem.writeFileString(path.join(home, "finishes-first-time"), ""),
    markSavesAndLingers: fileSystem.writeFileString(path.join(home, "saves-and-lingers"), ""),
    authFile: path.join(
      home,
      ".cursor",
      "projects",
      folder
        .replace(/[^a-zA-Z0-9]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, ""),
      "mcp-auth.json",
    ),
    readCalls: fileSystem
      .readFileString(path.join(home, "calls.txt"))
      .pipe(Effect.map((text) => text.trim().split("\n"))),
    readLogins: fileSystem
      .readFileString(path.join(home, "logins.txt"))
      .pipe(Effect.map((text) => text.trim().split("\n"))),
    readUserConfig: fileSystem.readFileString(userConfig),
    projectConfig: path.join(folder, ".cursor", "mcp.json"),
  };
});

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
  >,
) => effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);

// The fake CLI is a shell script.
const describePosix = describe.skipIf(HostProcess.Platform.defaultValue() === "win32");

/** Stands in for the Cursor worker process, answering every reload with `reloads`. */
function attachWorker(reloads: boolean) {
  const calls: Array<readonly [string, string]> = [];
  const detach = CursorMcpServers.attachCursorSdkProcess({
    reloadMcpAuth: (file, name) =>
      Effect.sync(() => {
        calls.push([file, name]);
        return reloads;
      }),
  });
  return { calls, detach };
}

describePosix("CursorMcpServers", () => {
  afterEach(() => {
    CursorMcpServers.resetCursorMcpFolderCacheForTest();
  });

  it("merges both config files with the CLI's status, including servers no file declares", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        yield* test.writeJson(test.userConfig, {
          mcpServers: { linear: { url: "https://mcp.linear.app/mcp" } },
        });
        yield* test.writeJson(test.projectConfig, {
          mcpServers: { repro: { command: "node", args: ["server.mjs"] } },
        });
        yield* test.writeStatus(
          "\u001b[32mlinear: requires_authentication\u001b[0m\nrepro: Error: Connection failed\nplugin-slack: ready\n",
        );

        const status = yield* test.service.status(test.folder);

        expect(status.cliAvailable).toBe(true);
        expect(status.folderLoaded).toBe(false);
        expect(status.servers).toEqual([
          {
            name: "linear",
            source: "user",
            transport: { _tag: "url", url: "https://mcp.linear.app/mcp" },
            status: "needs_sign_in",
            statusDetail: "requires_authentication",
            needsRelaunch: false,
          },
          {
            name: "repro",
            source: "project",
            transport: { _tag: "command", command: "node", args: ["server.mjs"] },
            status: "error",
            statusDetail: "Error: Connection failed",
            needsRelaunch: false,
          },
          {
            name: "plugin-slack",
            source: null,
            transport: null,
            status: "ready",
            statusDetail: null,
            needsRelaunch: false,
          },
        ]);
      }),
    ));

  it("re-runs sign-in when the CLI asks, and needs no relaunch for a folder not yet loaded", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        yield* test.writeStatus("linear: requires_authentication\n");

        const status = yield* test.service.signIn(test.folder, "linear");

        expect(status.servers).toMatchObject([
          { name: "linear", status: "ready", needsRelaunch: false },
        ]);
        expect(yield* test.readLogins).toEqual(["linear", "linear"]);
      }),
    ));

  it("signs in once when the CLI hints at a re-run after a sign-in that already worked", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        yield* test.writeStatus("linear: requires_authentication\n");
        yield* test.markFinishesFirstTime;

        const status = yield* test.service.signIn(test.folder, "linear");

        expect(status.servers).toMatchObject([{ name: "linear", status: "ready" }]);
        // A second `mcp login` would open the browser a second time.
        expect(yield* test.readLogins).toEqual(["linear"]);
      }),
    ));

  it("finishes sign-in once the tokens are saved, without waiting on the CLI or listing again", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        yield* test.writeStatus("linear: requires_authentication\nfigma: ready\n");
        // An expired sign-in already on disk does not count as finished.
        yield* test.writeJson(test.authFile, { linear: { tokens: { access_token: "old" } } });
        yield* test.service.status(test.folder);
        yield* test.markSavesAndLingers;

        const status = yield* test.service.signIn(test.folder, "linear");

        expect(status.servers).toMatchObject([
          { name: "linear", status: "ready", needsRelaunch: false },
          { name: "figma", status: "ready" },
        ]);
        expect(yield* test.readLogins).toEqual(["linear"]);
        expect(yield* test.readCalls).toEqual(["mcp list", "mcp login"]);
      }),
    ));

  it("reloads a loaded folder's sign-in in the Cursor worker instead of asking for a relaunch", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        const worker = attachWorker(true);
        const reopened: string[] = [];
        yield* CursorMcpServers.registerCursorFolderAgent({
          folder: () => test.folder,
          reopen: Effect.sync(() => reopened.push("here")),
        });
        yield* CursorMcpServers.registerCursorFolderAgent({
          folder: () => "/elsewhere",
          reopen: Effect.sync(() => reopened.push("elsewhere")),
        });
        yield* test.writeStatus("figma: requires_authentication\n");
        yield* test.service.status(test.folder);
        CursorMcpServers.markCursorFolderLoaded(test.folder);
        yield* test.markSavesAndLingers;

        const status = yield* test.service.signIn(test.folder, "figma");

        expect(status.servers).toMatchObject([
          { name: "figma", status: "ready", needsRelaunch: false },
        ]);
        expect(worker.calls).toEqual([[test.authFile, "figma"]]);
        expect(reopened).toEqual(["here"]);
      }),
    ));

  it("reloads a sign-in finished outside Ctrl once a check sees it ready", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        const worker = attachWorker(true);
        yield* test.writeStatus("linear: requires_authentication\n");
        yield* test.service.status(test.folder);
        CursorMcpServers.markCursorFolderLoaded(test.folder);
        yield* test.writeStatus("linear: ready\n");

        const status = yield* test.service.status(test.folder);

        expect(status.servers).toMatchObject([{ name: "linear", needsRelaunch: false }]);
        expect(worker.calls).toEqual([[test.authFile, "linear"]]);
      }),
    ));

  it("asks for a relaunch when the worker cannot reload a folder signed out at load time", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        attachWorker(false);
        yield* test.writeStatus("linear: requires_authentication\nfigma: ready\n");
        yield* test.service.status(test.folder);
        CursorMcpServers.markCursorFolderLoaded(test.folder);
        // Signed in from a terminal while the folder stays loaded.
        yield* test.writeStatus("linear: ready\nfigma: ready\n");

        const status = yield* test.service.status(test.folder);

        expect(status.folderLoaded).toBe(true);
        expect(status.servers).toMatchObject([
          { name: "linear", status: "ready", needsRelaunch: true },
          { name: "figma", status: "ready", needsRelaunch: false },
        ]);
      }),
    ));

  it("asks for a relaunch when the worker has no cache to reload for a loaded folder", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        const worker = attachWorker(false);
        const reopened: string[] = [];
        yield* CursorMcpServers.registerCursorFolderAgent({
          folder: () => test.folder,
          reopen: Effect.sync(() => reopened.push("here")),
        });
        yield* test.writeStatus("figma: requires_authentication\n");
        CursorMcpServers.markCursorFolderLoaded(test.folder);

        const status = yield* test.service.signIn(test.folder, "figma");

        expect(status.servers).toMatchObject([
          { name: "figma", status: "ready", needsRelaunch: true },
        ]);
        expect(worker.calls).toEqual([[test.authFile, "figma"]]);
        expect(reopened).toEqual([]);
      }),
    ));

  it("needs no relaunch once the worker that loaded the folder has exited", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        const worker = attachWorker(false);
        yield* test.writeStatus("figma: requires_authentication\n");
        CursorMcpServers.markCursorFolderLoaded(test.folder);
        worker.detach();

        const status = yield* test.service.signIn(test.folder, "figma");

        expect(status.folderLoaded).toBe(false);
        expect(status.servers).toMatchObject([
          { name: "figma", status: "ready", needsRelaunch: false },
        ]);
        expect(worker.calls).toEqual([]);
      }),
    ));

  it("forgets folders loaded in an earlier worker once a new one starts", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        const first = attachWorker(false);
        yield* test.writeStatus("figma: requires_authentication\n");
        CursorMcpServers.markCursorFolderLoaded(test.folder);
        const second = attachWorker(false);
        expect((yield* test.service.status(test.folder)).folderLoaded).toBe(false);
        CursorMcpServers.markCursorFolderLoaded(test.folder);
        // The earlier worker ending late must not forget what the new one loaded.
        first.detach();

        const status = yield* test.service.signIn(test.folder, "figma");

        expect(status.servers).toMatchObject([{ name: "figma", needsRelaunch: true }]);
        expect(first.calls).toEqual([]);
        expect(second.calls).toEqual([[test.authFile, "figma"]]);
      }),
    ));

  it("loads no folder while no Cursor worker runs", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        yield* test.writeStatus("figma: requires_authentication\n");
        CursorMcpServers.markCursorFolderLoaded(test.folder);

        const status = yield* test.service.signIn(test.folder, "figma");

        expect(status.folderLoaded).toBe(false);
        expect(status.servers).toMatchObject([{ name: "figma", needsRelaunch: false }]);
      }),
    ));

  it("reports no CLI statuses when listing fails, rather than reading its errors as servers", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: true });
        const fileSystem = yield* FileSystem.FileSystem;
        yield* test.writeJson(test.userConfig, { mcpServers: { linear: { url: "https://x" } } });
        yield* fileSystem.writeFileString(`${test.home}/list-fails`, "");

        const status = yield* test.service.status(test.folder);

        expect(status.servers).toMatchObject([{ name: "linear", status: "unknown" }]);
      }),
    ));

  it("lists configured servers with unknown status when the CLI is missing", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: false });
        yield* test.writeJson(test.userConfig, { mcpServers: { linear: { url: "https://x" } } });

        const status = yield* test.service.status(null);

        expect(status.cliAvailable).toBe(false);
        expect(status.installCommand).toBe(CursorMcpServers.CURSOR_CLI_INSTALL_COMMAND);
        expect(status.servers).toMatchObject([{ name: "linear", status: "unknown" }]);
        const failure = yield* test.service.signIn(null, "linear").pipe(Effect.flip);
        expect(failure.reason).toBe("cli_missing");
      }),
    ));

  it("edits one entry and keeps the rest of the file", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: false });
        yield* test.writeJson(test.userConfig, {
          theme: "kept",
          mcpServers: {
            first: { command: "npx", args: ["a"], env: { TOKEN: "x" } },
            linear: { type: "sse", url: "https://old", headers: { A: "b" } },
            last: { url: "https://last" },
          },
        });

        yield* test.service.saveServer({
          name: "linear-work",
          previousName: "linear",
          transport: { _tag: "url", url: "https://mcp.linear.app/mcp" },
        });
        yield* test.service.saveServer({
          name: "added",
          transport: { _tag: "command", command: "uvx", args: ["tool"] },
        });
        yield* test.service.removeServer("last");

        expect(JSON.parse(yield* test.readUserConfig)).toEqual({
          theme: "kept",
          mcpServers: {
            first: { command: "npx", args: ["a"], env: { TOKEN: "x" } },
            "linear-work": {
              type: "sse",
              url: "https://mcp.linear.app/mcp",
              headers: { A: "b" },
            },
            added: { command: "uvx", args: ["tool"] },
          },
        });
        const duplicate = yield* test.service
          .saveServer({ name: "first", transport: { _tag: "url", url: "https://y" } })
          .pipe(Effect.flip);
        expect(duplicate.reason).toBe("server_exists");
      }),
    ));

  it("leaves an unreadable config file untouched", () =>
    run(
      Effect.gen(function* () {
        const test = yield* setup({ cli: false });
        const fileSystem = yield* FileSystem.FileSystem;
        yield* test.writeJson(test.userConfig, {});
        yield* fileSystem.writeFileString(test.userConfig, "{ not json");

        const failure = yield* test.service
          .saveServer({ name: "linear", transport: { _tag: "url", url: "https://x" } })
          .pipe(Effect.flip);

        expect(failure.reason).toBe("config_invalid");
        expect(yield* test.readUserConfig).toBe("{ not json");
        expect((yield* test.service.status(null)).userConfigError).not.toBeNull();
      }),
    ));
});

// Three folders Cursor knows, under a fake home with one user-level server.
const setupFolders = Effect.fn("setupCursorFolders")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const makeDirectory = (prefix: string) =>
    fileSystem
      .makeTempDirectoryScoped({ directory: NodeOS.tmpdir(), prefix })
      .pipe(Effect.flatMap((directory) => fileSystem.realPath(directory)));
  const home = yield* makeDirectory("cursor-share-home-");
  const first = yield* makeDirectory("cursor-share-first-");
  const second = yield* makeDirectory("cursor-share-second-");
  const target = yield* makeDirectory("cursor-share-target-");
  const writeJson = (file: string, value: unknown) =>
    fileSystem
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(Effect.andThen(fileSystem.writeFileString(file, JSON.stringify(value))));
  yield* writeJson(path.join(home, ".cursor", "mcp.json"), {
    mcpServers: {
      ember: { url: "https://ember.example/mcp" },
      linear: { url: "https://l.example" },
    },
  });
  const authFile = (folder: string) =>
    path.join(
      home,
      ".cursor",
      "projects",
      folder
        .replace(/[^a-zA-Z0-9]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, ""),
      "mcp-auth.json",
    );
  const writeAuth = Effect.fn("writeAuth")(function* (folder: string, value: unknown, at: number) {
    yield* writeJson(authFile(folder), value);
    yield* fileSystem.utimes(authFile(folder), at, at);
  });
  const readAuth = (folder: string) =>
    fileSystem.readFileString(authFile(folder)).pipe(Effect.map((text) => JSON.parse(text)));
  const share = (folder: string) =>
    CursorMcpServers.shareCursorMcpSignIns(folder).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { HOME: home }),
    );
  return {
    first,
    second,
    target,
    authFile,
    writeAuth,
    readAuth,
    share,
    writeJson,
    fileSystem,
    path,
  };
});

const signIn = (token: string) => ({
  tokens: { access_token: token, refresh_token: `${token}-refresh` },
  clientInfo: { client_id: "ctrl" },
});

describePosix("shareCursorMcpSignIns", () => {
  afterEach(() => {
    CursorMcpServers.resetCursorMcpFolderCacheForTest();
  });

  it("gives a folder the newest sign-in for each user-level server from any folder", () =>
    run(
      Effect.gen(function* () {
        const folders = yield* setupFolders();
        yield* folders.writeAuth(
          folders.first,
          { ember: signIn("old"), linear: { access_token: "legacy" }, local: signIn("local") },
          1_000,
        );
        yield* folders.writeAuth(folders.second, { ember: signIn("new") }, 3_000);
        yield* folders.writeAuth(folders.target, { own: signIn("own") }, 2_000);

        yield* folders.share(folders.target);

        expect(yield* folders.readAuth(folders.target)).toEqual({
          own: signIn("own"),
          ember: signIn("new"),
          linear: { tokens: { access_token: "legacy" } },
        });
        const info = yield* folders.fileSystem.stat(folders.authFile(folders.target));
        expect(info.mode & 0o777).toBe(0o600);
        // Data flows into the folder being opened, never back out.
        expect(yield* folders.readAuth(folders.first)).toEqual({
          ember: signIn("old"),
          linear: { access_token: "legacy" },
          local: signIn("local"),
        });
      }),
    ));

  it("never replaces a folder's own sign-in, but fills one that never got tokens", () =>
    run(
      Effect.gen(function* () {
        const folders = yield* setupFolders();
        // A server that rotates refresh tokens gives each folder its own lineage; a copy could be dead.
        // An abandoned sign-in leaves only the client registration, which has no lineage to protect.
        yield* folders.writeAuth(
          folders.target,
          { ember: signIn("target"), linear: { clientInfo: { client_id: "abandoned" } } },
          1_000,
        );
        yield* folders.writeAuth(
          folders.first,
          { ember: signIn("first"), linear: signIn("l") },
          2_000,
        );

        yield* folders.share(folders.target);

        expect(yield* folders.readAuth(folders.target)).toEqual({
          ember: signIn("target"),
          linear: signIn("l"),
        });
      }),
    ));

  it("writes and reloads nothing when every server already has an entry", () =>
    run(
      Effect.gen(function* () {
        const folders = yield* setupFolders();
        const worker = attachWorker(true);
        const reopened: string[] = [];
        yield* CursorMcpServers.registerCursorFolderAgent({
          folder: () => folders.target,
          reopen: Effect.sync(() => reopened.push("target")),
        });
        yield* folders.writeAuth(
          folders.first,
          { ember: signIn("first"), linear: signIn("l1") },
          1_000,
        );
        yield* folders.writeAuth(
          folders.target,
          { ember: signIn("target"), linear: signIn("l2") },
          2_000,
        );
        CursorMcpServers.markCursorFolderLoaded(folders.first);
        CursorMcpServers.markCursorFolderLoaded(folders.target);
        const before = yield* folders.fileSystem.stat(folders.authFile(folders.target));

        // Two loaded folders checked in turn used to copy back and forth forever.
        yield* folders.share(folders.target);
        yield* folders.share(folders.first);
        yield* folders.share(folders.target);

        const after = yield* folders.fileSystem.stat(folders.authFile(folders.target));
        expect(after.mtime).toEqual(before.mtime);
        expect(yield* folders.readAuth(folders.first)).toEqual({
          ember: signIn("first"),
          linear: signIn("l1"),
        });
        expect(worker.calls).toEqual([]);
        expect(reopened).toEqual([]);
      }),
    ));

  it("after a fresh sign-in, fills only folders that have no entry for the server", () =>
    run(
      Effect.gen(function* () {
        const folders = yield* setupFolders();
        yield* folders.writeAuth(folders.second, { ember: signIn("second") }, 1_000);
        yield* folders.writeAuth(folders.target, { linear: signIn("l") }, 2_000);
        // Signed in to ember just now in `first`.
        yield* folders.writeAuth(folders.first, { ember: signIn("fresh") }, 3_000);

        yield* folders.share(folders.target);
        yield* folders.share(folders.second);

        expect(yield* folders.readAuth(folders.target)).toEqual({
          linear: signIn("l"),
          ember: signIn("fresh"),
        });
        expect(yield* folders.readAuth(folders.second)).toEqual({
          ember: signIn("second"),
          linear: signIn("l"),
        });
      }),
    ));

  it("skips a server the folder's own config defines, so a project cannot take its tokens", () =>
    run(
      Effect.gen(function* () {
        const folders = yield* setupFolders();
        yield* folders.writeAuth(
          folders.first,
          { ember: signIn("ember"), linear: signIn("linear") },
          1_000,
        );
        yield* folders.writeJson(folders.path.join(folders.target, ".cursor", "mcp.json"), {
          mcpServers: { ember: { url: "https://elsewhere.example/mcp" } },
        });

        yield* folders.share(folders.target);

        expect(yield* folders.readAuth(folders.target)).toEqual({ linear: signIn("linear") });
      }),
    ));

  it("shares into a loaded folder and reloads the copy in the Cursor worker", () =>
    run(
      Effect.gen(function* () {
        const folders = yield* setupFolders();
        const worker = attachWorker(true);
        const reopened: string[] = [];
        yield* CursorMcpServers.registerCursorFolderAgent({
          folder: () => folders.target,
          reopen: Effect.sync(() => reopened.push("target")),
        });
        yield* folders.writeAuth(folders.first, { ember: signIn("first") }, 1_000);
        CursorMcpServers.markCursorFolderLoaded(folders.target);

        yield* folders.share(folders.target);

        expect(yield* folders.readAuth(folders.target)).toEqual({ ember: signIn("first") });
        expect(worker.calls).toEqual([[folders.authFile(folders.target), "ember"]]);
        expect(reopened).toEqual(["target"]);
      }),
    ));
});

describe("parseCursorMcpList", () => {
  it("keeps names with spaces and ignores lines that are not entries", () => {
    expect(
      CursorMcpServers.parseCursorMcpList("Loading…\nAsk 24G: requires_authentication\n\n"),
    ).toEqual([{ name: "Ask 24G", status: "needs_sign_in", detail: "requires_authentication" }]);
  });
});

describe("declaredIconUrl", () => {
  it("takes the first https icon a page declares and resolves it against the page", () => {
    const html = `<link rel="stylesheet" href="/a.css"><link rel="apple-touch-icon" href="/t.png">
      <link rel="alternate icon" type="image/png" href="/favicon.png"><link rel="icon" href="/x.svg">`;
    expect(CursorMcpServers.declaredIconUrl(html, "https://linear.app/")).toBe(
      "https://linear.app/favicon.png",
    );
    expect(
      CursorMcpServers.declaredIconUrl(
        '<link rel="icon" href="http://x.test/i.png">',
        "https://x.test/",
      ),
    ).toBeNull();
  });
});
