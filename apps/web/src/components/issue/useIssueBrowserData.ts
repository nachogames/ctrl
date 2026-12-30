import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  applyIssueContinuations,
  createIssuePageRereader,
  groupIssues,
  holdIssuePages,
  issueCursorsForHost,
  issueFilterScopes,
  issueMoreFailureForHost,
  type EnvironmentIssueEntry,
  type HeldIssuePage,
} from "@t3tools/client-runtime/issue-list";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { leftOutEnvironmentIds } from "@t3tools/client-runtime/state/workspace";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { IssueListCursors, IssueListInput } from "@t3tools/contracts/issue";
import * as Atom from "effect/reactivity/Atom";
import { msg, useMessages } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { issueEnvironment, useIssueList, type IssueListTarget } from "~/state/issues";
import { environmentSummaries } from "~/state/presentation";
import { useAtomCommand } from "~/state/use-atom-command";

import { pullRequestProjectKey } from "../pullRequest/PullRequestListFilters";
import type { IssueListPreferences } from "./issueListPreferences";
import { issueListTargets, issueProjectKeys } from "./issuesSearch.logic";

// The most a tracker sends in one page. Closed issues share it: they count toward progress.
const PAGE_SIZE = 200;

/** A listing and the pages "Load more" has added to it, per environment. */
function usePagedIssueList(targets: ReadonlyArray<IssueListTarget>) {
  const m = useMessages();
  const read = useIssueList(targets);
  const connections = useAtomValue(environmentSummaries.environmentsAtom);
  // A saved list settles while its machine connects. It counts as loading then, as without one, but
  // not once connecting has failed before the first answer: a machine that is down holds up no other.
  const list = {
    ...read,
    isPending:
      read.isPending ||
      read.answers.some(([environmentId, answer]) =>
        connections.some(
          (each) =>
            each.environmentId === environmentId &&
            (each.connectionState === "connecting" || each.connectionState === "reconnecting") &&
            (each.connectionError === null || !("saved" in answer)),
        ),
      ),
  };
  const [pagesAtom] = useState(() =>
    Atom.make<ReadonlyMap<EnvironmentId, HeldIssuePage>>(new Map()),
  );
  const [pages, setPages] = useAtom(pagesAtom);
  // A peer joining or leaving does not change the pages loaded for this machine.
  const keys = new Map(
    targets.map(({ environmentId, input }) => [environmentId, JSON.stringify(input)] as const),
  );
  const held = holdIssuePages(list.answers, pages, keys);
  const activeList = useRef<{ keys: typeof keys; readAnswers: typeof list.readAnswers } | null>(
    null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the mounted targets and their latest answers when a continuation settles.
  useLayoutEffect(() => {
    activeList.current = { keys, readAnswers: list.readAnswers };
    return () => {
      activeList.current = null;
    };
  });
  const loadPage = useAtomCommand(issueEnvironment.listPage, { reportFailure: false });
  const readPage = async (environmentId: EnvironmentId, cursors: IssueListCursors) => {
    const input = targets.find((target) => target.environmentId === environmentId)?.input;
    if (!input) return { failure: m(msg("The next page failed.")) };
    const result = await loadPage({ environmentId, input: { ...input, cursors } });
    if (result._tag !== "Failure") return result.value;
    const failure = squashAtomCommandFailure(result);
    return {
      failure: failure instanceof Error ? failure.message : m(msg("The next page failed.")),
    };
  };
  const [rereadPages] = useState(createIssuePageRereader);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A refreshed first page reads the pages "Load more" had reached again from the server, so they show what changed.
  useEffect(() => {
    rereadPages(held, readPage, (environmentId, next) =>
      setPages((current) => new Map(current).set(environmentId, next)),
    );
  });
  // One tracker's next page, from that tracker's own cursors; nothing when it has no more.
  const loadNext = async (environmentId: EnvironmentId, host: string) => {
    const page = held.get(environmentId);
    const cursors = page ? issueCursorsForHost(page.nextCursors, host) : {};
    if (!page || page.rereading || Object.keys(cursors).length === 0) return;
    const result = await readPage(environmentId, cursors);
    const active = activeList.current;
    if (active?.keys.get(environmentId) !== page.list) return;
    setPages((current) =>
      applyIssueContinuations(current, active.readAnswers(), active.keys, [
        { environmentId, page, result, cursors },
      ]),
    );
  };
  return { list, held, loadNext };
}

/**
 * Issues for the tree and the board. The list always holds every state and person, so parents
 * and progress are whole; the filters the Issues page offers decide which rows show. Whose an
 * issue is comes from a second listing, since a tracker names the viewer only when asked for
 * their issues; "Load more" pages both together.
 */
export function useIssueBrowserData({
  environmentIds,
  projects,
  filters,
  query,
}: {
  environmentIds: ReadonlyArray<EnvironmentId>;
  projects: ReadonlyArray<EnvironmentProject>;
  filters: IssueListPreferences;
  query: string;
}) {
  const m = useMessages();
  const input: IssueListInput = {
    state: "all",
    involvement: "all",
    limit: PAGE_SIZE,
    ...(filters.host ? { host: filters.host } : {}),
    ...(query ? { query } : {}),
    ...(filters.order ? { sort: filters.order } : {}),
  };
  const connections = useAtomValue(environmentSummaries.environmentsAtom);
  const listedIds = new Set(environmentIds);
  const leftOut = leftOutEnvironmentIds(
    connections.filter((connection) => listedIds.has(connection.environmentId)),
  );
  const reachableIds = environmentIds.filter((environmentId) => !leftOut.has(environmentId));
  const targets = issueListTargets(reachableIds, projects, filters.hideProjects, input);
  const main = usePagedIssueList(targets);
  const narrowed = filters.who !== "all";
  const involved = usePagedIssueList(
    narrowed
      ? issueListTargets(reachableIds, projects, filters.hideProjects, {
          ...input,
          involvement: filters.who,
        })
      : [],
  );
  const { list, held } = main;
  // Refreshing a list still loading would cancel it and start over, losing the scopes already read.
  useLiveRefresh(
    () => {
      if (!list.isPending) list.reload();
      if (narrowed && !involved.list.isPending) involved.list.reload();
    },
    { key: JSON.stringify(targets) },
  );

  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  const loadMore = async (environmentId: EnvironmentId, host: string) => {
    if (loadingMore !== null) return;
    setLoadingMore(`${environmentId} ${host}`);
    await Promise.all([
      main.loadNext(environmentId, host),
      narrowed ? involved.loadNext(environmentId, host) : undefined,
    ]);
    setLoadingMore(null);
  };

  const groups = groupIssues(held, query, projects, filters.order ?? "updated");
  const involvedGroups = narrowed
    ? groupIssues(involved.held, query, projects, filters.order ?? "updated")
    : [];
  const involvedUrls = new Set(involvedGroups.flatMap((group) => group.rows.map((row) => row.url)));
  const labels = filters.label ?? [];
  const visible = (entry: EnvironmentIssueEntry) =>
    (filters.status === "all" || entry.state.category === filters.status) &&
    (!narrowed || involvedUrls.has(entry.url)) &&
    labels.every((name) => entry.labels.some((label) => label.name === name)) &&
    (!filters.assignee || entry.assignees.some((actor) => actor.login === filters.assignee));

  const hidden = issueProjectKeys(filters.hideProjects);
  const moreKeys = new Set<string>();
  const more = [...groups, ...involvedGroups].flatMap((group) =>
    group.more.flatMap((environmentId) => {
      const key = `${environmentId} ${group.tracker.host}`;
      if (moreKeys.has(key)) return [];
      moreKeys.add(key);
      const failureIn = (page: HeldIssuePage | undefined) =>
        page ? issueMoreFailureForHost(page, group.tracker.host) : null;
      return [
        {
          environmentId,
          host: group.tracker.host,
          failure:
            failureIn(held.get(environmentId)) ?? failureIn(involved.held.get(environmentId)),
        },
      ];
    }),
  );

  return {
    list,
    held,
    rows: groups.flatMap((group) => group.rows),
    trackers: groups.map((group) => group.tracker),
    // The involvement listing decides which rows show, so its failures are listed too.
    errors: [
      ...groups.flatMap((group) => group.errors),
      ...involvedGroups.flatMap((group) => group.errors),
      ...(narrowed && involved.list.error
        ? [{ projectTitle: m(msg("Your issues")), message: involved.list.error }]
        : []),
    ],
    visible,
    /** Still finding whose issues are whose; rows show once it answers. */
    resolvingInvolvement: narrowed && involved.list.isPending,
    filterScopes: issueFilterScopes(
      held,
      projects.filter((project) => !hidden.has(pullRequestProjectKey(project))),
    ),
    /** Trackers with issues past what is loaded, each with why its last next page failed. */
    more,
    loadMore,
    loadingMore,
  };
}
