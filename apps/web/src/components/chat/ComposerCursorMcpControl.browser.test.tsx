import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CursorMcpStatusResult } from "@t3tools/contracts/cursorMcp";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";

const testState = vi.hoisted(() => ({
  command: vi.fn<(atom: unknown, args: unknown) => Promise<unknown>>(),
}));

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((atom: unknown) => (args: unknown) => testState.command(atom, args)) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: vi.fn() } };
});

import { serverEnvironment } from "~/state/server";
import { useCursorMcpStatus } from "./ComposerCursorMcpControl";

const statusFrom = (runId: string, needsRelaunch: boolean): CursorMcpStatusResult => ({
  cliAvailable: true,
  installCommand: "install",
  folder: "/repo",
  folderLoaded: true,
  servers: [
    {
      name: "linear",
      source: "user",
      transport: null,
      status: "ready",
      statusDetail: null,
      needsRelaunch,
    },
  ],
  canRestartServer: true,
  userConfigError: null,
  serverRunId: runId,
});

function Harness() {
  const mcp = useCursorMcpStatus({
    environmentId: "env-cursor-mcp" as EnvironmentId,
    folder: { threadId: "thread-cursor-mcp" as ThreadId },
    firstTurn: false,
  });
  if (mcp === null) return <p>none</p>;
  const needsRestart = mcp.status.servers.some((server) => server.needsRelaunch);
  return (
    <>
      <p data-testid="state">
        {needsRestart ? "needs restart" : "ready"}
        {mcp.restart.restarting ? ", restarting" : ""}
      </p>
      <button type="button" onClick={() => void mcp.restart.restart(mcp.status.serverRunId)}>
        Restart
      </button>
    </>
  );
}

describe("useCursorMcpStatus", () => {
  it("checks again after a restart and ignores answers from the old server process", async () => {
    // The old process answers once more before it exits, then the new one is briefly unreachable.
    const answers = [
      AsyncResult.success(statusFrom("old", true)),
      AsyncResult.success(statusFrom("old", true)),
      AsyncResult.failure(Cause.fail(new Error("disconnected"))),
      AsyncResult.success(statusFrom("new", false)),
    ];
    testState.command.mockImplementation(async (atom) =>
      atom === serverEnvironment.cursorMcpRestartServer
        ? AsyncResult.success(undefined)
        : (answers.shift() ?? AsyncResult.success(statusFrom("new", false))),
    );
    const state = () => screen.getByTestId("state").element().textContent;
    const statusChecks = () =>
      testState.command.mock.calls.filter(([atom]) => atom === serverEnvironment.cursorMcpStatus)
        .length;

    await using screen = await render(<Harness />);
    await expect.element(screen.getByTestId("state")).toHaveTextContent("needs restart");
    using _timers = fakeTimers();
    await act(async () => screen.container.querySelector("button")!.click());
    expect(state()).toBe("needs restart, restarting");

    // The old process's answer is ignored, and so is the failure while it is down.
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(state()).toBe("needs restart, restarting");
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(state()).toBe("needs restart, restarting");
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(state()).toBe("ready");
    expect(statusChecks()).toBe(4);
  });
});
