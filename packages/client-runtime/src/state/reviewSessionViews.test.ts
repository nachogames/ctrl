import type {
  ReviewItem,
  ReviewPendingRequest,
  ReviewSessionSnapshot,
  ReviewSource,
} from "@t3tools/contracts/reviewSession";
import { describe, expect, it } from "vite-plus/test";

import {
  draftUpdateLabel,
  foldPostedReviews,
  offersLocalReview,
  pointsToRestyle,
  replyTarget,
  reviewApplyLines,
  reviewRoundViews,
  rewritePending,
  sameReviewItem,
  toggledDecision,
  triageButton,
  trimReviewExcerpt,
} from "./reviewSessionViews.ts";

const round = (n: number, state: "collecting" | "applying" | "applied") => ({
  round: n,
  headSha: "abc",
  state,
  appliedSha: null,
  createdAt: "t",
  updatedAt: "t",
});
const point = (number: number, lastSeenRound: number, stale: boolean) =>
  ({
    number,
    lastSeenRound,
    stale,
    sources: [],
    sourceKeys: [],
    sourceIds: [],
    githubState: null,
    decision: "needs-call",
    applyState: "pending",
  }) as unknown as ReviewItem;
const source = (id: string, round: number, kind: ReviewSource["kind"], state = "done") =>
  ({ id, round, kind, state, updatedAt: "2026-10-14T10:00:00.000Z" }) as ReviewSource;

describe("reviewRoundViews", () => {
  it("lists rounds newest first, each with its own reviews and points", () => {
    const snapshot = {
      session: { round: 2, phase: "self-review" },
      rounds: [round(2, "collecting"), round(1, "applied")],
      sources: [source("PRR_2", 2, "copilot", "reviewing"), source("PRR_1", 1, "copilot")],
      items: [point(1, 1, true), point(2, 2, false), point(3, 1, true)],
    } as unknown as ReviewSessionSnapshot;
    expect(
      reviewRoundViews(snapshot).map((view) => [
        view.round.round,
        view.current,
        view.sources.map((s) => s.id),
        view.items.map((i) => i.number),
      ]),
    ).toEqual([
      [2, true, ["PRR_2"], [2]],
      [1, false, ["PRR_1"], [1, 3]],
    ]);
  });
});

describe("review tab helpers", () => {
  it("knows whom a reply goes to", () => {
    expect(replyTarget({ githubThreadIds: ["T1"], sources: ["copilot"] } as never)).toBe("Copilot");
    expect(replyTarget({ githubThreadIds: ["T1"], sources: ["human:dan"] } as never)).toBe("dan");
    expect(replyTarget({ githubThreadIds: [], sources: ["local-review"] } as never)).toBeNull();
  });

  it("offers your review only in a collecting round that has none", () => {
    const view = (
      sources: ReadonlyArray<ReviewSource>,
      state: "collecting" | "applying" = "collecting",
    ) => ({ round: round(1, state), current: true, sources, items: [] }) as never;
    expect(offersLocalReview(view([source("PRR_1", 1, "copilot")]))).toBe(true);
    expect(offersLocalReview(view([source("local:1", 1, "local", "reviewing")]))).toBe(false);
    expect(offersLocalReview(view([source("local:1", 1, "local", "not-run")]))).toBe(true);
    expect(offersLocalReview(view([], "applying"))).toBe(false);
  });

  it("offers a rewrite only for explained points written in another style", () => {
    const item = (number: number, fields: Partial<ReviewItem>) =>
      ({
        number,
        solution: "Await it.",
        writeup: null,
        writeupStyle: null,
        ...fields,
      }) as ReviewItem;
    const items = [
      item(1, { writeup: "What breaks", writeupStyle: "outcome" }),
      item(2, { writeup: "What breaks", writeupStyle: "skimmable" }),
      item(3, {}),
      item(4, { solution: "" }),
    ];
    const view = (state: "collecting" | "applying" = "collecting") => ({
      round: round(1, state),
      current: true,
      items,
    });
    expect(pointsToRestyle(view(), "skimmable").map((point) => point.number)).toEqual([1, 3]);
    expect(pointsToRestyle(view(), "outcome").map((point) => point.number)).toEqual([2, 3]);
    expect(pointsToRestyle(view("applying"), "skimmable")).toEqual([]);
  });

  it("marks a reply the agent rewrote while the point was open", () => {
    expect(draftUpdateLabel({ draftReplyRevision: 3, draftReplyBy: "agent" } as never, 2)).toBe(
      "Updated from chat",
    );
    expect(
      draftUpdateLabel({ draftReplyRevision: 3, draftReplyBy: "panel" } as never, 2),
    ).toBeNull();
    expect(
      draftUpdateLabel({ draftReplyRevision: 2, draftReplyBy: "agent" } as never, 2),
    ).toBeNull();
  });

  it("treats a point re-sent unchanged as the same, and any changed field as new", () => {
    const item = {
      number: 2,
      sources: ["copilot", "local-review"],
      githubThreadIds: ["T1"],
      alreadyFixedIn: { number: 24, url: "https://github.com/o/r/pull/24" },
      viewed: false,
      draftReply: "Fixed.",
    } as unknown as ReviewItem;
    const resent = structuredClone(item);
    expect(sameReviewItem(item, resent)).toBe(true);
    expect(sameReviewItem(item, { ...resent, viewed: true })).toBe(false);
    expect(sameReviewItem(item, { ...resent, sources: ["copilot"] })).toBe(false);
    expect(sameReviewItem(item, { ...resent, alreadyFixedIn: null })).toBe(false);
    expect(
      sameReviewItem(item, {
        ...resent,
        alreadyFixedIn: { number: 25, url: "https://github.com/o/r/pull/25" },
      }),
    ).toBe(false);
  });
});

describe("triage button", () => {
  const triaged = (id: string, done: boolean) =>
    ({ id, round: 1, kind: "copilot", state: "done", triaged: done }) as ReviewSource;
  const pending = { tag: "triage" } as ReviewPendingRequest;

  it("shows Triage disabled before any review is in, busy while triaging, gone once done", () => {
    const view = (
      sources: ReadonlyArray<ReviewSource>,
      state: "collecting" | "applying" = "collecting",
    ) => ({ round: round(1, state), current: true, sources, items: [] }) as never;
    const reviewing = { ...triaged("A", false), state: "reviewing" } as ReviewSource;
    expect(triageButton(view([reviewing]), [], null)).toEqual({
      label: "Triage",
      busy: false,
      ready: false,
    });
    expect(triageButton(view([]), [], null)).toEqual({
      label: "Triage",
      busy: false,
      ready: false,
    });
    expect(triageButton(view([triaged("A", false), triaged("B", false)]), [], null)).toEqual({
      label: "Triage both",
      busy: false,
      ready: true,
    });
    // Busy from the review's own pending request, on any client.
    expect(triageButton(view([triaged("A", false)]), [], pending)).toEqual({
      label: "Triaging…",
      busy: true,
      ready: false,
    });
    expect(triageButton(view([triaged("A", true)]), [], null)).toBeNull();
    expect(triageButton(view([triaged("A", false)], "applying"), [], null)).toBeNull();
    // Everything a review raised is resolved on GitHub: nothing to triage.
    const resolved = { sourceIds: ["A"], githubState: "resolved" } as unknown as ReviewItem;
    expect(triageButton(view([triaged("A", false)]), [resolved], null)).toBeNull();
  });
});

describe("reply rewrite in flight", () => {
  it("waits for the next write of the draft", () => {
    expect(rewritePending(null, 3)).toBe(false);
    expect(rewritePending(3, 3)).toBe(true);
    expect(rewritePending(3, 4)).toBe(false);
  });
});

describe("toggledDecision", () => {
  const suggested = { decision: "needs-call", suggestedDecision: "fix" } as const;
  const decided = { decision: "decline", suggestedDecision: "fix" } as const;

  it("turns a click on Claude's pressed call into the user's decision", () => {
    expect(toggledDecision(suggested, [])).toBe("fix");
    expect(toggledDecision(suggested, ["decline"])).toBe("decline");
  });

  it("switches an explicit decision, or clears it back to Claude's call", () => {
    expect(toggledDecision(decided, ["fix"])).toBe("fix");
    expect(toggledDecision(decided, [])).toBe("needs-call");
  });

  it("sends nothing for a point with no call and no decision clicked off", () => {
    expect(toggledDecision({ decision: "needs-call", suggestedDecision: null }, [])).toBeNull();
    expect(toggledDecision({ decision: "needs-call", suggestedDecision: null }, ["fix"])).toBe(
      "fix",
    );
  });
});

describe("reviewApplyLines", () => {
  it("says exactly what apply will do, and what it never does", () => {
    expect(reviewApplyLines({ fixes: [1, 2, 5], replies: 3, resolves: 2, findings: 4 })).toEqual([
      "Fix #1 #2 #5, run the checks, then commit and push. Never a force push.",
      "Reply to 3 threads with the drafts you approved.",
      "Post your review as a record: its 4 findings and what was decided for each.",
      "Resolve 2 threads (yours, Copilot's and Claude's). Human threads only get a reply.",
    ]);
    expect(reviewApplyLines({ fixes: [], replies: 1, resolves: 0, findings: 0 })).toEqual([
      "Reply to 1 thread with the drafts you approved.",
      "Post your review as a record of what was decided.",
    ]);
  });
});

it("carries points still open from an earlier round into the current round's recheck", () => {
  const prior = source("R1", 1, "copilot");
  const current = { ...source("R2", 2, "copilot"), triaged: true };
  const snapshot = {
    session: { round: 2, phase: "self-review" },
    rounds: [round(2, "collecting"), round(1, "applied")],
    sources: [prior, current],
    items: [point(1, 1, true), point(2, 2, true)],
  } as unknown as ReviewSessionSnapshot;
  const views = reviewRoundViews(snapshot);
  expect(views).toHaveLength(2);
  expect(views[0]!.history?.map((item) => item.number)).toEqual([1, 2]);
  expect(views[1]!.items.map((item) => item.number)).toEqual([1]);
  expect(triageButton(views[0]!, snapshot.items, null)).toEqual({
    label: "Recheck 2 against the new code",
    ready: true,
    busy: false,
  });
  expect(
    triageButton(
      { ...views[0]!, history: [{ ...point(2, 2, true), githubState: "resolved" }] },
      snapshot.items,
      null,
    ),
  ).toBeNull();
});

describe("foldPostedReviews", () => {
  const base = {
    isBot: false,
    commitSha: "abc",
    commentCount: 2,
    triaged: true,
    threadId: null,
    ranOn: null,
    url: null,
    updatedAt: "2026-10-16T10:00:00.000Z",
  };
  const local = {
    ...base,
    id: "local:1",
    round: 1,
    kind: "local",
    state: "done",
    author: null,
  } as ReviewSource;
  const posted = {
    ...base,
    id: "PRR_mine",
    round: 1,
    kind: "human",
    state: "done",
    author: "NeilMcEachin",
    posted: true,
  } as ReviewSource;

  it("shows the review Ctrl posted as your local review, once", () => {
    const folded = foldPostedReviews([local, posted], "NeilMcEachin");
    expect([...folded.hidden]).toEqual(["PRR_mine"]);
    expect(folded.postedFor.get("local:1")?.id).toBe("PRR_mine");
  });

  it("keeps a review you wrote straight on GitHub, or one with no local run, as its own row", () => {
    expect(
      foldPostedReviews([local, { ...posted, posted: false }], "NeilMcEachin").hidden.size,
    ).toBe(0);
    expect(foldPostedReviews([posted], "NeilMcEachin").hidden.size).toBe(0);
    expect(foldPostedReviews([local, posted], "dan").hidden.size).toBe(0);
  });
});

describe("trimReviewExcerpt", () => {
  it("keeps the last lines of a new file's hunk, numbered where they really are", () => {
    const added = Array.from({ length: 120 }, (_, i) => `+line ${i + 1}`);
    const trimmed = trimReviewExcerpt([`@@ -0,0 +1,120 @@`, ...added].join("\n"), 3);
    expect(trimmed).toBe("@@ -0,0 +118,3 @@\n+line 118\n+line 119\n+line 120");
  });
  it("counts context and removed lines when moving the start", () => {
    const hunk = ["@@ -10,4 +10,4 @@ fn", " a", "-b", "+B", " c", " d"].join("\n");
    expect(trimReviewExcerpt(hunk, 2)).toBe("@@ -12,2 +12,2 @@ fn\n c\n d");
  });
  it("leaves a short hunk alone", () => {
    const hunk = "@@ -1,2 +1,2 @@\n a\n+b";
    expect(trimReviewExcerpt(hunk)).toBe(hunk);
  });
});
