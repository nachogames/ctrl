import { providerSlashCommandNeedsPromptStart } from "@t3tools/client-runtime/providerSkills";
import { foldSearchText } from "@t3tools/shared/path";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
} from "@t3tools/shared/searchRanking";

import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { scoreProviderSkill } from "../../providerSkillSearch";

type SlashSearchItem = Extract<
  ComposerCommandItem,
  { type: "slash-command" | "provider-slash-command" | "plugin-command" | "skill" }
>;

export const PROMPT_START_ONLY_HINT = "Works at the start of a message";

function isMidMessageSkill(item: SlashSearchItem): boolean {
  return (
    item.type === "skill" ||
    (item.type === "provider-slash-command" && !providerSlashCommandNeedsPromptStart(item.command))
  );
}

/**
 * Mid-message, skills lead: picking one inserts a `$` mention the server dispatches
 * anywhere. Commands that only expand at the message start stay listed last, with a hint.
 * `/side`, `/btw`, `/fork` and `/clear` work only at the message start, so they are left out.
 */
export function slashCommandItemsForPromptPosition(
  items: ReadonlyArray<SlashSearchItem>,
  isAtPromptStart: boolean,
): SlashSearchItem[] {
  if (isAtPromptStart) {
    return [...items];
  }
  const skills = items.filter(isMidMessageSkill);
  // Built-in and plugin commands act on the composer or the app, so they work anywhere;
  // `/side`, `/btw`, `/fork` and `/clear` work only at the message start.
  const builtIns = items.filter(
    (item) =>
      (item.type === "slash-command" &&
        item.command !== "side" &&
        item.command !== "btw" &&
        item.command !== "fork" &&
        item.command !== "clear") ||
      item.type === "plugin-command",
  );
  const startOnly = items.flatMap((item) =>
    item.type === "provider-slash-command" && !isMidMessageSkill(item)
      ? [{ ...item, hint: PROMPT_START_ONLY_HINT }]
      : [],
  );
  return [...skills, ...builtIns, ...startOnly];
}

function scoreSlashCommandItem(item: SlashSearchItem, query: string): number | null {
  if (item.type === "skill") {
    if (query === "skill") {
      return 0;
    }
    const skillQuery = query.startsWith("skill:") ? query.slice("skill:".length) : query;
    const skillScore = skillQuery ? scoreProviderSkill(item.skill, skillQuery) : 0;
    if (skillScore !== null) {
      return skillScore;
    }
    return "skill".startsWith(query) ? Number.MAX_SAFE_INTEGER : null;
  }

  const name = item.type === "slash-command" ? item.command : item.command.name;
  const isExactName = name.normalize("NFC").toLowerCase() === query.normalize("NFC");
  const description = foldSearchText(item.description);
  const commandQuery = foldSearchText(query);

  const scores = [
    scoreQueryMatch({
      value: foldSearchText(name),
      query: commandQuery,
      // "/résumé" typed in full must rank above "/resume".
      exactBase: isExactName ? 0 : 1,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: description,
      query: commandQuery,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
  ].filter((score): score is number => score !== null);

  if (scores.length === 0) {
    return null;
  }

  return Math.min(...scores);
}

export function searchSlashCommandItems(
  items: ReadonlyArray<SlashSearchItem>,
  query: string,
): SlashSearchItem[] {
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\/+/ });
  if (!normalizedQuery) {
    return [...items];
  }

  const ranked: Array<{
    item: SlashSearchItem;
    score: number;
    tieBreaker: string;
  }> = [];

  for (const item of items) {
    const score = scoreSlashCommandItem(item, normalizedQuery);
    if (score === null) {
      continue;
    }

    insertRankedSearchResult(
      ranked,
      {
        item,
        score,
        tieBreaker:
          item.type === "slash-command"
            ? `0\u0000${item.command}`
            : item.type === "provider-slash-command"
              ? `1\u0000${item.command.name}\u0000${item.provider}`
              : item.type === "plugin-command"
                ? `2\u0000${item.command.name}\u0000${item.pluginId}`
                : `3\u0000${item.skill.name}\u0000${item.provider}`,
      },
      Number.POSITIVE_INFINITY,
    );
  }

  return ranked.map((entry) => entry.item);
}
