import type { IssueInvolvement, IssueListState } from "@t3tools/contracts/issue";
import { msg } from "gt-react";
import {
  AtSignIcon,
  CircleCheckIcon,
  LayersIcon,
  PenLineIcon,
  UserCheckIcon,
  UsersIcon,
} from "lucide-react";

import type { Unresolved } from "~/i18n/messages";

import type { PullRequestFilterOption } from "../pullRequest/PullRequestListFilters";
import { IssueGlyph } from "./issuePresentation";

export const ISSUE_STATE_OPTIONS = [
  { value: "open", label: msg({ context: "issue state" })`Open`, Icon: IssueGlyph.issue },
  { value: "closed", label: msg({ context: "issue state" })`Closed`, Icon: CircleCheckIcon },
  { value: "all", label: msg({ context: "issue filter" })`All`, Icon: LayersIcon },
] as const satisfies ReadonlyArray<Unresolved<PullRequestFilterOption<IssueListState>>>;

export const ISSUE_INVOLVEMENT_OPTIONS = [
  { value: "all", label: msg({ context: "issue filter" })`Everyone`, Icon: UsersIcon },
  { value: "assigned", label: msg("Assigned to me"), Icon: UserCheckIcon },
  { value: "authored", label: msg("Opened by me"), Icon: PenLineIcon },
  { value: "mentioned", label: msg("Mentioning me"), Icon: AtSignIcon },
] as const satisfies ReadonlyArray<Unresolved<PullRequestFilterOption<IssueInvolvement>>>;
