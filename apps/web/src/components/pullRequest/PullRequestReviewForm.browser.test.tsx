import { createRef } from "react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { PullRequestReviewForm } from "./PullRequestReviewForm";
import { pullRequestReviewKey, usePullRequestReviewStore } from "./pullRequestReviewStore";

const mocks = vi.hoisted(() => ({
  submit: vi.fn().mockResolvedValue({ _tag: "Success" }),
  queue: vi.fn<(submit: (text: string) => void) => void>(),
  hostPending: null as null | {
    url: string | null;
    comments: ReadonlyArray<{
      key: string;
      threadId: string | null;
      path: string | null;
      line: number | null;
      body: string;
      url: string | null;
      diffHunk: string | null;
    }>;
  },
}));
vi.mock(import("./PendingReviewCommentList"), async (original) => ({
  ...(await original()),
  useHostPendingReview: () => ({ review: mocks.hostPending, refresh: () => {} }),
}));
vi.mock("~/speech/useTextFieldSpeech", () => ({
  TextFieldSpeechControls: () => null,
  useTextFieldSpeech: () => ({ blocksSubmission: true, submitAfterDictation: mocks.queue }),
}));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => mocks.submit }));
vi.mock(import("~/state/pullRequests"), async (original) => ({
  ...(await original()),
  pullRequestEnvironment: { submitReview: {} } as never,
}));

it("lists the pending GitHub review's comments and submits it with no new text", async () => {
  mocks.submit.mockClear();
  mocks.queue.mockClear();
  mocks.hostPending = {
    url: "https://github.com/test/repo/pull/2",
    comments: [
      {
        key: "gh:1",
        threadId: "PRRT_1",
        path: "src/a.ts",
        line: 4,
        body: "Handle the null case <!-- ctrl-review:x:1:1 -->",
        url: null,
        diffHunk: null,
      },
    ],
  };
  const reference = { projectId: ProjectId.make("test"), repository: "test/repo", number: 2 };
  const key = pullRequestReviewKey(reference);
  usePullRequestReviewStore.getState().clear(key);
  usePullRequestReviewStore.getState().clearSummary(key, "");
  await using screen = await render(
    <PullRequestReviewForm
      active
      environmentId={EnvironmentId.make("test")}
      reference={reference}
      headSha={undefined}
      completionScope={null}
      approvalAdvisory={false}
      verdicts={["comment", "request-changes"]}
      requestChangesSummaryRequired={false}
      textareaRef={createRef()}
      pending={false}
      onPendingChange={vi.fn()}
      onSubmitted={vi.fn()}
      onRefused={vi.fn()}
    />,
  );
  await expect.element(screen.getByText("src/a.ts:4")).toBeVisible();
  await expect.element(screen.getByText("Handle the null case")).toBeVisible();
  await screen.getByRole("button", { name: "Submit review" }).click();
  await act(() => mocks.queue.mock.calls[0]![0](""));
  expect(mocks.submit).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({ body: "", comments: [], hasPendingReview: true }),
    }),
  );
  mocks.hostPending = null;
});
