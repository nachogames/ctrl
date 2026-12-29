import { assert, it } from "@effect/vitest";
import { ThreadGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ReviewSessions from "../persistence/ReviewSessions.ts";
import * as ReviewSessionService from "./ReviewSessionService.ts";
import {
  actor,
  chatShell,
  githubReview,
  githubThread,
  groupId,
  importItem,
  makeReviewServiceLayer,
  newHarness,
  openInput,
  prKey,
  reviewRoundRead,
  reviewThreadId,
  threadComment,
} from "./testkit.ts";

const service = ReviewSessionService.ReviewSessionService;

it.effect("starts one side chat per point, in the group, from the review chat", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({
      sessionId,
      sourceIds: [],
      items: [importItem("gh:T1", { shortName: "null session" })],
    });
    const first = yield* reviews.openSideChat({ sessionId, number: 1 });
    const again = yield* reviews.openSideChat({ sessionId, number: 1 });
    assert.equal(again.threadId, first.threadId);
    assert.equal(harness.launched.length, 1);
    const [launch] = harness.launched;
    assert.equal(launch?.groupId, groupId);
    assert.equal(launch?.createdBy, "agent");
    assert.equal(launch?.creationSource, "server");
    assert.equal(launch?.senderThreadId, reviewThreadId);
    assert.equal(launch?.title, "#1 · null session");
    assert.include(harness.sent[0]?.text ?? "", "point #1");
    assert.equal((yield* reviews.read(sessionId)).items[0]?.sideThreadId, first.threadId);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("starts a fresh side chat when the old one was deleted", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: [], items: [importItem("gh:T1")] });
    const first = yield* reviews.openSideChat({ sessionId, number: 1 });
    harness.shells.set(
      first.threadId,
      chatShell(first.threadId, { deletedAt: DateTime.makeUnsafe(2) as DateTime.Utc }),
    );
    const replacement = yield* reviews.openSideChat({ sessionId, number: 1 });
    assert.notEqual(replacement.threadId, first.threadId);
    assert.equal(harness.launched.length, 2);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect(
  "runs your review in its own chat on the review chat's model and files its findings",
  () => {
    const harness = newHarness();
    return Effect.gen(function* () {
      const reviews = yield* service;
      const { snapshot } = yield* reviews.open(openInput);
      const sessionId = snapshot.session.id;
      const run = yield* reviews.runLocalReview({ sessionId });
      // A second click while it runs opens the same chat.
      assert.equal((yield* reviews.runLocalReview({ sessionId })).threadId, run.threadId);
      assert.equal(harness.launched.length, 1);
      // The chat carries its pull request, so it shows the PR and stays tied to it.
      assert.deepEqual(harness.linked, [`${run.threadId}#${prKey.number}`]);
      assert.include(harness.sent[0]?.text ?? "", "/code-review");
      const [running] = (yield* reviews.read(sessionId)).sources;
      assert.deepEqual(
        [running?.kind, running?.state, running?.threadId, running?.ranOn?.model],
        ["local", "reviewing", run.threadId, "claude-opus-5-5"],
      );
      const access = yield* reviews.resolveForThread({ threadId: run.threadId, groupId });
      assert.deepEqual([access.role, access.localSourceId], ["local", running?.id ?? null]);
      // Another chat handing in its own review leaves the running one independent.
      const handedIn = yield* reviews.submitLocalFindings({
        sessionId,
        sourceId: null,
        threadId: reviewThreadId,
        headSha: "abc123",
        findings: [],
      });
      assert.notEqual(handedIn.id, running?.id);
      assert.equal(
        (yield* reviews.read(sessionId)).sources.find((source) => source.id === running?.id)?.state,
        "reviewing",
      );

      const done = yield* reviews.submitLocalFindings({
        sessionId,
        threadId: reviewThreadId,
        sourceId: running!.id,
        headSha: "abc123",
        findings: [
          {
            path: "apps/server/src/auth.ts",
            line: 12,
            title: "Null session",
            body: "Return 401.",
            slug: "null-session",
          },
          {
            path: null,
            line: null,
            title: "Stale comment",
            body: "Say app.config.ts.",
            slug: "stale-comment",
          },
        ],
      });
      assert.deepEqual([done.state, done.commentCount, done.commitSha], ["done", 2, "abc123"]);
      const comments = yield* reviews.readSourceComments({ sessionId, sourceId: done.id });
      assert.deepEqual(
        comments.map((comment) => comment.key),
        ["local:apps/server/src/auth.ts:null-session", "local::stale-comment"],
      );
    }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
  },
);

it.effect("asks other providers for a plain review", () => {
  const harness = newHarness();
  harness.drivers.set("claudeAgent", "codex");
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    yield* reviews.runLocalReview({ sessionId: snapshot.session.id });
    const prompt = harness.sent[0]?.text ?? "";
    assert.notInclude(prompt, "/code-review");
    assert.include(prompt, "Review this branch");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("starts your review from the edited prompt and adds the user's review rules", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    yield* reviews.runLocalReview({ sessionId: snapshot.session.id });
    const prompt = harness.sent[0]?.text ?? "";
    assert.isTrue(prompt.startsWith(`Review ${snapshot.session.url} round 1 like a pirate.`));
    assert.include(prompt, "/code-review");
    assert.include(prompt, "Flag every TODO.");
    assert.include(prompt, "review_source_submit");
  }).pipe(
    Effect.provide(
      makeReviewServiceLayer(harness, {
        localReviewPrompt: "Review {url} round {round} like a pirate.\n\n{review}",
        reviewInstructions: "Flag every TODO.",
      }),
    ),
  );
});

it.effect("refuses to run your review in a checkout on another branch", () => {
  const harness = newHarness();
  harness.checkoutBranch = "neil/other-work";
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const error = yield* Effect.flip(reviews.runLocalReview({ sessionId: snapshot.session.id }));
    assert.include(error.message, "must run on the pull request's branch feature");
    assert.include(error.message, "neil/other-work");
    assert.deepEqual([harness.launched.length, harness.sent.length], [0, 0]);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("refuses a local branch that only shares the pull request head's name", () =>
  Effect.gen(function* () {
    // A fork opened from its own main: the local main is the base repository's.
    const forkFromMain = newHarness();
    forkFromMain.checkoutBranch = "main";
    forkFromMain.pullRequestBranches = { headBranch: "main", baseBranch: "main" };
    // A fork's develop beside the base repository's develop, which lacks the head commit.
    const sameName = newHarness();
    sameName.pullRequestBranches = { headBranch: "feature", baseBranch: "main", headSha: "f00d" };
    sameName.checkoutHasHead = false;
    const refusal = (harness: ReturnType<typeof newHarness>) =>
      Effect.gen(function* () {
        const reviews = yield* service;
        const { snapshot } = yield* reviews.open(openInput);
        const error = yield* Effect.flip(
          reviews.runLocalReview({ sessionId: snapshot.session.id }),
        );
        return [error.message, harness.launched.length] as const;
      }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
    const [forkMessage, forkLaunched] = yield* refusal(forkFromMain);
    assert.include(forkMessage, "must run on the pull request's branch main");
    const [sameMessage, sameLaunched] = yield* refusal(sameName);
    assert.include(sameMessage, "does not have the pull request's latest commit");
    assert.deepEqual([forkLaunched, sameLaunched], [0, 0]);
  }),
);

it.effect("runs your review on the branch Ctrl checked a fork's main out onto", () => {
  const harness = newHarness();
  harness.pullRequestBranches = { headBranch: "main", baseBranch: "main" };
  harness.checkoutBranch = "alice/main";
  harness.markedBranch = "alice/main";
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    yield* reviews.runLocalReview({ sessionId: snapshot.session.id });
    assert.equal(harness.launched.length, 1);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("brings the Review chat's worktree to a new push before your review", () => {
  const harness = newHarness();
  const ownChat = ThreadId.make("pr-review:project:github.com:t3tools/t3code:23");
  harness.shells.set(ownChat, chatShell(ownChat, { worktreePath: "/worktrees/pr-23" }));
  harness.pullRequestBranches = { headBranch: "feature", baseBranch: "main", headSha: "def456" };
  harness.checkoutHasHead = false;
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open({ ...openInput, reviewThreadId: ownChat });
    yield* reviews.runLocalReview({ sessionId: snapshot.session.id });
    assert.deepEqual([harness.checkoutHasHead, harness.launched.length], [true, 1]);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("sends Triage, Apply and rewrites to the review chat as the system", () => {
  const harness = newHarness();
  harness.read = reviewRoundRead({
    reviews: [githubReview("PRR_1", "copilot-pull-request-reviewer", { isBot: true })],
    threads: [githubThread("T1", [threadComment("PRR_1", "The cache key ignores the patch.")])],
  });
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.requestTurn({ sessionId, request: { _tag: "triage" } });
    const [triage] = harness.sent;
    assert.deepEqual(
      [triage?.threadId, triage?.createdBy, triage?.creationSource, triage?.mode],
      [reviewThreadId, "system", "server", "queue"],
    );
    assert.include(triage?.text ?? "", "Triage round 1");

    yield* reviews.importItems({
      sessionId,
      sourceIds: ["PRR_1"],
      items: [importItem("gh:T1", { shortName: "build cache key", suggestedDecision: null })],
    });
    const nothingNew = yield* Effect.flip(
      reviews.requestTurn({ sessionId, request: { _tag: "triage" } }),
    );
    assert.include(nothingNew.message, "No finished review");
    const unseen = yield* Effect.flip(
      reviews.requestTurn({ sessionId, request: { _tag: "apply" } }),
    );
    assert.include(unseen.message, "Choose Fix or Decline for #1");

    yield* reviews.requestTurn({
      sessionId,
      request: { _tag: "rewrite-reply", number: 1, style: "shorter" },
    });
    assert.match(harness.sent[1]?.text ?? "", /^\[#1 build cache key\]\n/);

    const unknownStyle = yield* Effect.flip(
      reviews.requestTurn({ sessionId, request: { _tag: "restyle", style: "Loud" } }),
    );
    assert.include(unknownStyle.message, 'no writing style named "Loud"');
    yield* reviews.requestTurn({
      sessionId,
      request: { _tag: "restyle", style: "skimmable" },
    });
    assert.match(harness.sent[2]?.text ?? "", /^Rewrite the writeup of every live point/);
    assert.include(harness.sent[2]?.text ?? "", "The reader has ADHD.");

    yield* reviews.decide({ sessionId, number: 1, decision: "fix", authority: { _tag: "panel" } });
    yield* reviews.requestTurn({ sessionId, request: { _tag: "apply" } });
    assert.include(harness.sent[3]?.text ?? "", "Apply round 1");
    assert.equal((yield* reviews.read(sessionId)).rounds[0]?.state, "applying");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("moves the round back to collecting when Apply cannot reach the review chat", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: [], items: [importItem("gh:T1")] });
    yield* reviews.setViewed({ sessionId, number: 1, viewed: true });
    harness.sendFails = true;
    const failed = yield* Effect.flip(
      reviews.requestTurn({ sessionId, request: { _tag: "apply" } }),
    );
    assert.include(failed.message, "could not be reached");
    assert.equal((yield* reviews.read(sessionId)).rounds[0]?.state, "collecting");
    // Nothing is stuck: the next Apply goes through.
    harness.sendFails = false;
    yield* reviews.requestTurn({ sessionId, request: { _tag: "apply" } });
    assert.equal((yield* reviews.read(sessionId)).rounds[0]?.state, "applying");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("replaces a local review whose chat was deleted instead of showing it running", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    const first = yield* reviews.runLocalReview({ sessionId });
    harness.shells.set(
      first.threadId,
      chatShell(first.threadId, { deletedAt: DateTime.makeUnsafe(2) as DateTime.Utc }),
    );
    const second = yield* reviews.runLocalReview({ sessionId });
    assert.notEqual(second.threadId, first.threadId);
    assert.deepEqual(
      (yield* reviews.read(sessionId)).sources.map((source) => [source.threadId, source.state]),
      [[second.threadId, "reviewing"]],
    );
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("takes a local review's findings only once", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.runLocalReview({ sessionId });
    const [running] = (yield* reviews.read(sessionId)).sources;
    const submit = reviews.submitLocalFindings({
      sessionId,
      threadId: reviewThreadId,
      sourceId: running!.id,
      headSha: "abc123",
      findings: [],
    });
    assert.deepEqual(
      [(yield* submit).state, (yield* submit.pipe(Effect.flip)).message],
      [
        "done",
        "These findings are already in. Start a new run from the Review tab for another look.",
      ],
    );
    const unknown = yield* Effect.flip(
      reviews.submitLocalFindings({
        sessionId,
        threadId: reviewThreadId,
        sourceId: "local:nope",
        headSha: "abc123",
        findings: [],
      }),
    );
    assert.include(unknown.message, "not running a review");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect(
  "files a local review that finishes after its round moved on in the current round",
  () => {
    const harness = newHarness();
    return Effect.gen(function* () {
      const reviews = yield* service;
      const { snapshot } = yield* reviews.open(openInput);
      const sessionId = snapshot.session.id;
      yield* reviews.runLocalReview({ sessionId });
      const [running] = (yield* reviews.read(sessionId)).sources;
      yield* reviews.advanceRound({ sessionId, headSha: "def456", finish: false });
      const done = yield* reviews.submitLocalFindings({
        sessionId,
        threadId: reviewThreadId,
        sourceId: running!.id,
        headSha: "abc123",
        findings: [{ path: null, line: null, title: "Stale", body: "Fix it.", slug: "stale" }],
      });
      assert.deepEqual([done.round, done.state, done.triaged], [2, "done", false]);
      const [stored] = (yield* reviews.read(sessionId)).sources;
      assert.deepEqual([stored?.round, stored?.state, stored?.triaged], [2, "done", false]);
      yield* reviews.requestTurn({ sessionId, request: { _tag: "triage" } });
      assert.include(harness.sent.at(-1)?.text ?? "", "Triage round 2");
      assert.include(harness.sent.at(-1)?.text ?? "", "your review");
      yield* reviews.importItems({
        sessionId,
        sourceIds: [done.id],
        items: [importItem("local::stale", { sources: ["local-review"] })],
      });
    }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
  },
);

it.effect("will not finish while a review of the round is untriaged or still running", () => {
  const harness = newHarness();
  harness.read = reviewRoundRead({
    reviews: [githubReview("PRR_dan", "dan")],
    pendingReviewers: [actor("Copilot", true)],
  });
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    const finish = reviews.advanceRound({ sessionId, headSha: "abc123", finish: true });
    const both = yield* Effect.flip(finish);
    assert.include(both.message, "@dan is done but not triaged");
    assert.include(both.message, "Copilot is still reviewing");

    yield* reviews.importItems({ sessionId, sourceIds: ["PRR_dan"], items: [] });
    yield* reviews.runLocalReview({ sessionId });
    const running = yield* Effect.flip(finish);
    assert.include(running.message, "your review and Copilot are still reviewing");
    assert.notInclude(running.message, "@dan");

    const local = (yield* reviews.read(sessionId)).sources.find(
      (source) => source.kind === "local",
    );
    yield* reviews.submitLocalFindings({
      sessionId,
      threadId: reviewThreadId,
      sourceId: local!.id,
      headSha: "abc123",
      findings: [],
    });
    const untriaged = yield* Effect.flip(finish);
    assert.include(untriaged.message, "your review is done but not triaged");
    assert.equal((yield* reviews.read(sessionId)).session.phase, "self-review");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("finishes a round whose reviews are all triaged", () => {
  const harness = newHarness();
  harness.read = reviewRoundRead({ reviews: [githubReview("PRR_dan", "dan")] });
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: ["PRR_dan"], items: [] });
    const finished = yield* reviews.advanceRound({ sessionId, headSha: "abc123", finish: true });
    assert.equal(finished.session.phase, "done");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("does not wait on your review once its chat is gone", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    const run = yield* reviews.runLocalReview({ sessionId });
    harness.shells.set(
      run.threadId,
      chatShell(run.threadId, { archivedAt: DateTime.makeUnsafe(2) as DateTime.Utc }),
    );
    const finished = yield* reviews.advanceRound({ sessionId, headSha: "abc123", finish: true });
    assert.equal(finished.session.phase, "done");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("moves a review whose chat was deleted or archived to the chat that opens it", () => {
  const harness = newHarness();
  harness.read = reviewRoundRead({
    reviews: [githubReview("PRR_1", "copilot-pull-request-reviewer", { isBot: true })],
  });
  const other = ThreadId.make("thread:other");
  const third = ThreadId.make("thread:third");
  harness.shells.set(other, chatShell(other));
  harness.shells.set(third, chatShell(third));
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    // While the review chat lives, another chat opening it gets it unchanged.
    const unchanged = yield* reviews.open({ ...openInput, reviewThreadId: other });
    assert.equal(unchanged.snapshot.session.reviewThreadId, reviewThreadId);

    harness.shells.set(
      reviewThreadId,
      chatShell(reviewThreadId, { deletedAt: DateTime.makeUnsafe(2) as DateTime.Utc }),
    );
    const gone = yield* Effect.flip(
      reviews.requestTurn({ sessionId, request: { _tag: "triage" } }),
    );
    assert.include(gone.message, "Ask for the review in another chat of this group");
    const moved = yield* reviews.open({ ...openInput, reviewThreadId: other });
    assert.deepEqual(
      [moved.created, moved.snapshot.session.id, moved.snapshot.session.reviewThreadId],
      [false, sessionId, other],
    );
    const access = yield* reviews.resolveForThread({ threadId: other, groupId });
    assert.deepEqual([access.role, access.session.reviewThreadId], ["review", other]);
    yield* reviews.requestTurn({ sessionId, request: { _tag: "triage" } });
    assert.equal(harness.sent[0]?.threadId, other);

    // An archived review chat is gone too.
    harness.shells.set(
      other,
      chatShell(other, { archivedAt: DateTime.makeUnsafe(3) as DateTime.Utc }),
    );
    const again = yield* reviews.open({ ...openInput, reviewThreadId: third });
    assert.equal(again.snapshot.session.reviewThreadId, third);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("carries a finished, untriaged review into the next round", () => {
  const harness = newHarness();
  harness.read = reviewRoundRead({
    reviews: [
      githubReview("PRR_1", "copilot-pull-request-reviewer", { isBot: true }),
      githubReview("PRR_dan", "dan"),
    ],
  });
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: ["PRR_1"], items: [] });
    // GitHub has nothing new; only the advance moves sources.
    harness.read = null;
    yield* reviews.advanceRound({ sessionId, headSha: "def456", finish: false });
    const sources = (yield* reviews.read(sessionId)).sources;
    assert.deepEqual(
      sources
        .map((source) => [source.id, source.round, source.triaged])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["PRR_1", 1, true],
        ["PRR_dan", 2, false],
      ],
    );
    yield* reviews.requestTurn({ sessionId, request: { _tag: "triage" } });
    assert.include(harness.sent[0]?.text ?? "", "Triage round 2 of the review of");
    assert.include(harness.sent[0]?.text ?? "", "@dan");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("makes side and local review tools available before their seed turns start", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: [], items: [importItem("gh:T1")] });
    const roles: Array<string> = [];
    harness.beforeSend = (threadId) =>
      reviews.resolveForThread({ threadId, groupId }).pipe(
        Effect.tap((access) =>
          Effect.sync(() => {
            roles.push(access.role);
          }),
        ),
        Effect.asVoid,
        Effect.orDie,
      );
    yield* reviews.openSideChat({ sessionId, number: 1 });
    yield* reviews.runLocalReview({ sessionId });
    assert.deepEqual(roles, ["side", "local"]);
    assert.isTrue(harness.launched.every((launch) => launch.prompt === undefined));
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("can retry a review chat whose seed could not be sent", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: [], items: [importItem("gh:T1")] });
    harness.sendFails = true;
    yield* reviews.openSideChat({ sessionId, number: 1 }).pipe(Effect.flip);
    yield* reviews.runLocalReview({ sessionId }).pipe(Effect.flip);
    const failed = yield* reviews.read(sessionId);
    assert.equal(failed.items[0]?.sideThreadId, null);
    assert.equal(failed.sources.length, 0);
    harness.sendFails = false;
    yield* reviews.openSideChat({ sessionId, number: 1 });
    yield* reviews.runLocalReview({ sessionId });
    assert.equal(harness.sent.length, 2);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("Apply confirms displayed recommendations without marking points viewed", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({
      sessionId,
      sourceIds: [],
      items: [
        importItem("gh:T1", { suggestedDecision: "fix" }),
        importItem("gh:T2", { suggestedDecision: "fix" }),
        importItem("gh:T3", { suggestedDecision: null }),
      ],
    });
    yield* reviews.decide({
      sessionId,
      number: 2,
      decision: "decline",
      authority: { _tag: "panel" },
    });
    const blocked = yield* Effect.flip(
      reviews.requestTurn({ sessionId, request: { _tag: "apply" } }),
    );
    assert.include(blocked.message, "#3");
    assert.equal((yield* reviews.read(sessionId)).items[0]?.decision, "needs-call");
    yield* reviews.decide({
      sessionId,
      number: 3,
      decision: "decline",
      authority: { _tag: "panel" },
    });
    yield* reviews.requestTurn({ sessionId, request: { _tag: "apply" } });
    const applied = yield* reviews.read(sessionId);
    assert.deepEqual(
      applied.items.map((item) => [item.decision, item.viewed, item.decidedBy]),
      [
        ["fix", false, "panel"],
        ["decline", false, "panel"],
        ["decline", false, "panel"],
      ],
    );
    assert.equal(applied.rounds[0]?.state, "applying");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("rechecks previously stale findings whose sources were already triaged", () => {
  const harness = newHarness();
  harness.read = reviewRoundRead({
    reviews: [githubReview("R1", "copilot-pull-request-reviewer")],
    threads: [githubThread("T1", [threadComment("R1", "Problem")])],
  });
  return Effect.gen(function* () {
    const reviews = yield* service;
    const repo = yield* ReviewSessions.ReviewSessionRepository;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: ["R1"], items: [importItem("gh:T1")] });
    yield* reviews.decide({
      sessionId,
      number: 1,
      decision: "decline",
      authority: { _tag: "panel" },
    });
    yield* repo.markItemsStale(sessionId);
    yield* reviews.requestTurn({ sessionId, request: { _tag: "triage" } });
    const after = yield* reviews.read(sessionId);
    assert.isFalse(after.sources.find((source) => source.id === "R1")!.triaged);
    assert.equal(after.items[0]!.decision, "decline");
    assert.isTrue(after.items[0]!.stale);
    assert.include(harness.sent[0]!.text, "Triage round 1");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("triages in the current group chat without changing the shared review owner", () => {
  const harness = newHarness();
  const current = ThreadId.make("current-group-chat");
  harness.shells.set(current, chatShell(current));
  harness.read = reviewRoundRead({
    reviews: [githubReview("R1", "copilot-pull-request-reviewer")],
    threads: [githubThread("T1", [threadComment("R1", "Problem")])],
  });
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    yield* reviews.requestTurn({
      sessionId: snapshot.session.id,
      targetThreadId: current,
      request: { _tag: "triage" },
    });
    assert.equal(harness.sent.at(-1)?.threadId, current);
    assert.include(harness.sent.at(-1)?.text ?? "", snapshot.session.id);
    assert.equal((yield* reviews.read(snapshot.session.id)).session.reviewThreadId, reviewThreadId);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("applies in the current group chat without changing the shared review owner", () => {
  const harness = newHarness();
  const current = ThreadId.make("current-apply-chat");
  harness.shells.set(current, chatShell(current));
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.importItems({ sessionId, sourceIds: [], items: [importItem("local:apply")] });
    yield* reviews.decide({ sessionId, number: 1, decision: "fix", authority: { _tag: "panel" } });
    yield* reviews.requestTurn({ sessionId, targetThreadId: current, request: { _tag: "apply" } });
    assert.equal(harness.sent.at(-1)?.threadId, current);
    assert.include(harness.sent.at(-1)?.text ?? "", "Apply round 1");
    const after = yield* reviews.read(sessionId);
    assert.equal(after.session.reviewThreadId, reviewThreadId);
    assert.equal(after.rounds[0]?.state, "applying");
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect(
  "sends actions from an unrelated chat to the review chat, and lets a finished local review act",
  () => {
    const harness = newHarness();
    const unrelated = ThreadId.make("unrelated-chat");
    harness.shells.set(unrelated, chatShell(unrelated, { groupId: null }));
    return Effect.gen(function* () {
      const reviews = yield* service;
      const { snapshot } = yield* reviews.open(openInput);
      const sessionId = snapshot.session.id;
      const local = yield* reviews.runLocalReview({ sessionId });
      const [running] = (yield* reviews.read(sessionId)).sources;
      yield* reviews.submitLocalFindings({
        sessionId,
        threadId: reviewThreadId,
        sourceId: running!.id,
        headSha: "abc123",
        findings: [{ path: null, line: null, title: "Bug", body: "Fix it.", slug: "bug" }],
      });
      yield* reviews.requestTurn({
        sessionId,
        targetThreadId: unrelated,
        request: { _tag: "triage" },
      });
      assert.equal(harness.sent.at(-1)?.threadId, reviewThreadId);
      // Handed in, your review's chat is an ordinary chat of the group and runs the action itself.
      yield* reviews.requestTurn({
        sessionId,
        targetThreadId: local.threadId,
        request: { _tag: "triage" },
      });
      assert.equal(harness.sent.at(-1)?.threadId, local.threadId);
    }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
  },
);

it.effect("rechecks points still open from an earlier round in this round's triage", () => {
  const harness = newHarness();
  return Effect.gen(function* () {
    const reviews = yield* service;
    const repo = yield* ReviewSessions.ReviewSessionRepository;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    yield* reviews.runLocalReview({ sessionId });
    const [running] = (yield* reviews.read(sessionId)).sources;
    const done = yield* reviews.submitLocalFindings({
      sessionId,
      threadId: reviewThreadId,
      sourceId: running!.id,
      headSha: "abc123",
      findings: [{ path: null, line: null, title: "Bug", body: "Fix it.", slug: "bug" }],
    });
    yield* reviews.importItems({
      sessionId,
      sourceIds: [done.id],
      items: [importItem("local::bug", { sources: ["local-review"] })],
    });
    // A push moved the review to round 2; the point is still open.
    yield* repo.updateSession({ ...snapshot.session, round: 2 });
    yield* repo.upsertRound(sessionId, { ...snapshot.rounds[0]!, state: "applied" });
    yield* repo.upsertRound(sessionId, { ...snapshot.rounds[0]!, round: 2 });
    yield* repo.markItemsStale(sessionId);
    yield* reviews.requestTurn({ sessionId, request: { _tag: "triage" } });
    assert.include(harness.sent.at(-1)?.text ?? "", "Triage round 2");
    // The review stays in the round it reviewed, offered again, and round 2 can import it.
    const [carried] = (yield* reviews.read(sessionId)).sources;
    assert.deepEqual([carried?.id, carried?.round, carried?.triaged], [done.id, 1, false]);
    yield* reviews.importItems({
      sessionId,
      sourceIds: [done.id],
      items: [importItem("local::bug", { sources: ["local-review"] })],
    });
    const [point] = (yield* reviews.read(sessionId)).items;
    assert.deepEqual([point?.lastSeenRound, point?.stale], [2, false]);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect("hands the review to its reviewer chat, which then acts as the review chat", () => {
  const harness = newHarness();
  const elsewhere = ThreadGroupId.make("group:elsewhere");
  return Effect.gen(function* () {
    const reviews = yield* service;
    const { snapshot } = yield* reviews.open(openInput);
    const sessionId = snapshot.session.id;
    const local = yield* reviews.runLocalReview({ sessionId });
    // The review chat is mid-turn: the review stays put until it finishes.
    const refused = yield* Effect.flip(
      reviews.moveToChat({ sessionId, threadId: local.threadId, groupId: elsewhere }),
    );
    assert.include(refused.message, "running in");
    harness.shells.set(reviewThreadId, chatShell(reviewThreadId, { activeRunId: null }));
    yield* reviews.moveToChat({ sessionId, threadId: local.threadId, groupId: elsewhere });
    const { session } = yield* reviews.read(sessionId);
    assert.deepEqual([session.reviewThreadId, session.groupId], [local.threadId, elsewhere]);
    const access = yield* reviews.resolveForThread({
      threadId: local.threadId,
      groupId: elsewhere,
    });
    assert.equal(access.role, "review");
    // It still hands in its own findings.
    assert.isNotNull(access.localSourceId);
  }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
});

it.effect(
  "tracks a requested action until its chat is done with it, then frees a stopped apply",
  () => {
    const harness = newHarness();
    const side = ThreadId.make("thread:side");
    const runs = (thread: ThreadId, ...list: ReadonlyArray<[string, string]>) =>
      harness.runs.set(
        thread,
        list.map(([status, userMessageId]) => ({ status, userMessageId })),
      );
    return Effect.gen(function* () {
      const reviews = yield* service;
      const { snapshot } = yield* reviews.open(openInput);
      const sessionId = snapshot.session.id;
      const state = Effect.map(reviews.read(sessionId), (read) => [
        read.rounds[0]?.state,
        read.session.pendingRequest?.tag ?? null,
      ]);
      yield* reviews.importItems({ sessionId, sourceIds: [], items: [importItem("local:a")] });
      yield* reviews.decide({
        sessionId,
        number: 1,
        decision: "fix",
        authority: { _tag: "panel" },
      });
      yield* reviews.requestTurn({ sessionId, request: { _tag: "apply" } });
      const own = harness.sent.at(-1)!.messageId;
      // Another run ending before the request got a run leaves it alone.
      runs(reviewThreadId, ["completed", "message:before"]);
      yield* reviews.settleRun({ threadId: reviewThreadId });
      assert.deepEqual(yield* state, ["applying", "apply"]);
      // A message queued and removed while the apply runs: the chat is still at work.
      runs(reviewThreadId, ["running", own], ["cancelled", "message:removed"]);
      yield* reviews.settleRun({ threadId: reviewThreadId });
      assert.deepEqual(yield* state, ["applying", "apply"]);
      // Its run ended without finishing: nothing is pending and the round collects again.
      yield* reviews.recordApply({ sessionId, number: 1, applyState: "working" });
      runs(reviewThreadId, ["completed", own]);
      yield* reviews.settleRun({ threadId: reviewThreadId });
      assert.deepEqual(yield* state, ["collecting", null]);
      assert.equal((yield* reviews.read(sessionId)).items[0]?.applyState, "pending");

      // Steered into the running turn, the request's own run is cancelled while that turn goes on.
      yield* reviews.requestTurn({ sessionId, request: { _tag: "apply" } });
      const steered = harness.sent.at(-1)!.messageId;
      runs(reviewThreadId, ["cancelled", steered], ["running", "message:user"]);
      yield* reviews.settleRun({ threadId: reviewThreadId });
      assert.deepEqual(yield* state, ["applying", "apply"]);
      runs(reviewThreadId, ["cancelled", steered], ["completed", "message:user"]);
      yield* reviews.settleRun({ threadId: reviewThreadId });
      assert.deepEqual(yield* state, ["collecting", null]);

      // An apply another chat starts itself ends when that chat is done.
      harness.shells.set(side, chatShell(side));
      runs(side, ["running", "message:side"]);
      yield* reviews.recordApply({ sessionId, number: 1, applyState: "working", threadId: side });
      yield* reviews.settleRun({ threadId: reviewThreadId });
      yield* reviews.settleRun({ threadId: side });
      assert.deepEqual(yield* state, ["applying", "apply"]);
      runs(side, ["completed", "message:side"]);
      yield* reviews.settleRun({ threadId: side });
      assert.deepEqual(yield* state, ["collecting", null]);
    }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
  },
);

it.effect(
  "at start, settles a request whose run ended at shutdown and frees an old stuck apply",
  () => {
    const harness = newHarness();
    return Effect.gen(function* () {
      const reviews = yield* service;
      const repo = yield* ReviewSessions.ReviewSessionRepository;
      const { snapshot } = yield* reviews.open(openInput);
      const sessionId = snapshot.session.id;
      // An apply from before requests were recorded, while its chat is mid-turn, then idle.
      yield* repo.upsertRound(sessionId, { ...snapshot.rounds[0]!, state: "applying" });
      yield* reviews.reconcileRequests();
      assert.equal((yield* reviews.read(sessionId)).rounds[0]?.state, "applying");
      harness.shells.set(reviewThreadId, chatShell(reviewThreadId, { activeRunId: null }));
      yield* reviews.reconcileRequests();
      assert.equal((yield* reviews.read(sessionId)).rounds[0]?.state, "collecting");

      // Startup recovery cancelled the request's run before the review listener started.
      yield* reviews.importItems({ sessionId, sourceIds: [], items: [importItem("local:a")] });
      yield* reviews.decide({
        sessionId,
        number: 1,
        decision: "fix",
        authority: { _tag: "panel" },
      });
      yield* reviews.requestTurn({ sessionId, request: { _tag: "apply" } });
      harness.runs.set(reviewThreadId, [
        { status: "cancelled", userMessageId: harness.sent.at(-1)!.messageId },
      ]);
      yield* reviews.reconcileRequests();
      const after = yield* reviews.read(sessionId);
      assert.deepEqual(
        [after.rounds[0]?.state, after.session.pendingRequest ?? null],
        ["collecting", null],
      );

      // A request whose chat is gone can never finish.
      yield* repo.setPendingRequest(sessionId, {
        tag: "triage",
        threadId: ThreadId.make("thread:gone"),
        messageId: "message:gone",
        requestedAt: "2026-11-10T10:00:00.000Z",
      });
      yield* reviews.reconcileRequests();
      assert.isNull((yield* reviews.read(sessionId)).session.pendingRequest ?? null);
    }).pipe(Effect.provide(makeReviewServiceLayer(harness)));
  },
);
