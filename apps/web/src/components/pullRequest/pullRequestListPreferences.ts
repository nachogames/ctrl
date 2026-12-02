import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  ProjectId,
  type PullRequestInvolvement,
  PullRequestListFilters,
  PullRequestListState,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";

export const PullRequestListSort = Schema.Literals([
  "ready",
  "blocked",
  "updated",
  "newest",
  "oldest",
  "largest",
  "smallest",
]);
export type PullRequestListSort = typeof PullRequestListSort.Type;

/**
 * The involvement tabs. "Mine" is a page-only view, never sent to a host: it reads the "all"
 * listing and keeps the Authored and Review requested groups, dropping everyone else's rows.
 */
export const PullRequestListInvolvement = Schema.Literals(["all", "mine", "reviewing", "authored"]);
export type PullRequestListInvolvement = typeof PullRequestListInvolvement.Type;

/** What the hosts are asked for under a tab. */
export function hostPullRequestInvolvement(
  involvement: PullRequestListInvolvement,
): PullRequestInvolvement {
  return involvement === "mine" ? "all" : involvement;
}

/** Rows are grouped by involvement unless the reader asks for one group per project. */
export const PullRequestListGroupBy = Schema.Literals(["involvement", "project"]);
export type PullRequestListGroupBy = typeof PullRequestListGroupBy.Type;

export interface PullRequestListPreferences {
  readonly involvement: PullRequestListInvolvement;
  readonly state: PullRequestListState;
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly host?: string | undefined;
  readonly q?: string | undefined;
  readonly draft?: "only" | "hide";
  readonly review?: NonNullable<PullRequestListFilters["review"]>;
  readonly checks?: NonNullable<PullRequestListFilters["checks"]>;
  readonly author?: string | undefined;
  readonly labels?: ReadonlyArray<string> | undefined;
  readonly sort?: PullRequestListSort;
  readonly groupBy?: PullRequestListGroupBy;
}

export type PullRequestListPreferencePatch = {
  [Key in keyof PullRequestListPreferences]?: PullRequestListPreferences[Key] | undefined;
};

const DEFAULT_PULL_REQUEST_LIST_PREFERENCES = {
  involvement: "all",
  state: "open",
} as const satisfies PullRequestListPreferences;

const TEXT_MAX = 200;
const LABELS_MAX = 10;
const BoundedPreference = Schema.String.check(Schema.isMaxLength(TEXT_MAX));
const bounded = (value: string) =>
  value.slice(0, splitsSurrogatePair(value, TEXT_MAX) ? TEXT_MAX - 1 : TEXT_MAX);
export const PullRequestListPreferencesSchema = Schema.Struct({
  involvement: PullRequestListInvolvement,
  state: PullRequestListState,
  environmentId: Schema.optional(EnvironmentId),
  projectId: Schema.optional(ProjectId),
  host: Schema.optional(BoundedPreference),
  q: Schema.optional(BoundedPreference),
  draft: PullRequestListFilters.fields.draft,
  review: PullRequestListFilters.fields.review,
  checks: PullRequestListFilters.fields.checks,
  author: Schema.optional(BoundedPreference),
  labels: Schema.optional(Schema.Array(BoundedPreference).check(Schema.isMaxLength(LABELS_MAX))),
  sort: Schema.optional(PullRequestListSort),
  groupBy: Schema.optional(PullRequestListGroupBy),
});

const decodePullRequestListPreferences = Schema.decodeUnknownOption(
  PullRequestListPreferencesSchema,
);
const PULL_REQUEST_LIST_PREFERENCES_STORAGE_KEY = "t3.pullRequests.preferences";
type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

function resolvePreferenceStorage(
  storage: PreferenceStorage | undefined,
): PreferenceStorage | undefined {
  return storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
}

export function pullRequestListPreferences(
  search: PullRequestListPreferences | Schema.Schema.Type<typeof PullRequestListPreferencesSchema>,
): PullRequestListPreferences {
  return {
    involvement: search.involvement,
    state: search.state,
    ...(search.environmentId ? { environmentId: search.environmentId } : {}),
    ...(search.projectId ? { projectId: search.projectId } : {}),
    ...(search.host ? { host: bounded(search.host) } : {}),
    ...(search.q ? { q: bounded(search.q) } : {}),
    ...(search.draft ? { draft: search.draft } : {}),
    ...(search.review ? { review: search.review } : {}),
    ...(search.checks ? { checks: search.checks } : {}),
    ...(search.author ? { author: bounded(search.author) } : {}),
    ...(search.labels?.length ? { labels: search.labels.slice(0, LABELS_MAX).map(bounded) } : {}),
    ...(search.sort && search.sort !== "ready" ? { sort: search.sort } : {}),
    ...(search.groupBy === "project" ? { groupBy: search.groupBy } : {}),
  };
}

export function readPullRequestListPreferences(
  storage?: PreferenceStorage,
): PullRequestListPreferences {
  try {
    const raw = resolvePreferenceStorage(storage)?.getItem(
      PULL_REQUEST_LIST_PREFERENCES_STORAGE_KEY,
    );
    if (!raw) return DEFAULT_PULL_REQUEST_LIST_PREFERENCES;
    const decoded = decodePullRequestListPreferences(JSON.parse(raw));
    return decoded._tag === "Some"
      ? pullRequestListPreferences(decoded.value)
      : DEFAULT_PULL_REQUEST_LIST_PREFERENCES;
  } catch {
    return DEFAULT_PULL_REQUEST_LIST_PREFERENCES;
  }
}

export function writePullRequestListPreferences(
  preferences: PullRequestListPreferences,
  storage?: PreferenceStorage,
): void {
  try {
    resolvePreferenceStorage(storage)?.setItem(
      PULL_REQUEST_LIST_PREFERENCES_STORAGE_KEY,
      JSON.stringify(pullRequestListPreferences(preferences)),
    );
  } catch {}
}
