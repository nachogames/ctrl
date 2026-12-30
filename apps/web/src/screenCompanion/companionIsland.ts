import type { DesktopScreenCompanionIsland } from "@t3tools/contracts/ipc";
import { DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { SpeechState } from "@t3tools/contracts/speech";
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

/**
 * Screen questions run on the provider's fast model at its lowest reasoning effort, so answers start sooner;
 * Shift's other turns keep the thread's model. Undefined when the provider has
 * no fast model or does not offer it.
 */
export function companionModelSelection(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | undefined {
  // Only for Shift's own model: the fast one is used per screen question and never kept.
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (provider === undefined) return undefined;
  const preferred = DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver];
  const fast = provider.models.some((candidate) => candidate.slug === preferred)
    ? preferred!
    : selection.model;
  const model = provider.models.find((candidate) => candidate.slug === fast);
  // A spoken answer about the screen needs little deliberation; the lowest effort answers soonest.
  const effort = model?.capabilities?.optionDescriptors?.find(
    (descriptor) =>
      (descriptor.id === "reasoningEffort" || descriptor.id === "effort") &&
      descriptor.type === "select",
  );
  const lowest =
    effort?.type === "select"
      ? (effort.options.find((option) => option.id === "low") ?? effort.options[0])
      : undefined;
  // Codex models all take reasoningEffort, even when the client's model list omits their options.
  const option =
    effort && lowest
      ? { id: effort.id, value: lowest.id }
      : provider.driver === "codex"
        ? { id: "reasoningEffort", value: "low" }
        : undefined;
  return {
    instanceId: selection.instanceId,
    model: fast,
    ...(option === undefined ? {} : { options: [option] }),
  };
}

/** A screen question's switch of Shift's thread onto the fast model, so it can be undone. */
export type ModelSwap = { readonly home: ModelSelection; readonly fast: ModelSelection };

export function sameModel(a: ModelSelection, b: ModelSelection): boolean {
  return a.instanceId === b.instanceId && a.model === b.model;
}

/**
 * The model Shift answers on when not in a screen question: what the user picked in
 * Shift's composer, else the thread's own, unless the thread still carries a swap's fast model.
 */
export function shiftHomeModel(input: {
  readonly thread: ModelSelection;
  readonly picked: ModelSelection | null;
  readonly swap: ModelSwap | null;
}): ModelSelection {
  if (input.picked !== null && !sameModel(input.picked, input.thread)) return input.picked;
  if (input.swap !== null && sameModel(input.thread, input.swap.fast)) return input.swap.home;
  return input.thread;
}

/** A tool call as one short line, such as "Drawing on your screen" or "Ember: create task". */
export function toolActivityText(
  toolName: string | null,
  running: boolean,
  resolve: MessageResolver = mSource,
): string {
  if (toolName === null) return running ? resolve(msg("Working")) : resolve(msg("Done"));
  const t3 = resolveT3McpToolDefinition(toolName);
  if (t3 !== null) return `${running ? t3.labels[1] : t3.labels[2]} ${t3.labels[3]}`;
  const parts = toolName.split("__").filter((part) => part !== "");
  const action = (parts.at(-1) ?? toolName).replace(/[_-]+/g, " ").trim();
  const server =
    parts.length >= 3 ? parts[1]!.replace(/^claude_ai_/, "").replace(/[_-]+/g, " ") : "";
  return server === "" ? action : `${server}: ${action}`;
}

/** Reply text as plain words for a caption. */
export function captionText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export type IslandTimings = {
  /** Every value is milliseconds after the keys were let go. */
  readonly heard?: number;
  readonly text?: number;
  readonly voice?: number;
  readonly drawn?: number;
};

export function formatTimings(timings: IslandTimings): string {
  const parts: string[] = [];
  const add = (name: string, ms: number | undefined) => {
    if (ms !== undefined) parts.push(`${name} ${(ms / 1000).toFixed(1)}s`);
  };
  add("heard", timings.heard);
  add("text", timings.text);
  add("voice", timings.voice);
  add("drawn", timings.drawn);
  return parts.join(" · ");
}

export function islandPhase(input: {
  readonly listening: boolean;
  /** A screen question is out and its answer has not settled. */
  readonly asking: boolean;
  readonly speaking: boolean;
  readonly toolRunning: boolean;
  readonly runActive: boolean;
  readonly waitingForClick: boolean;
}): DesktopScreenCompanionIsland["phase"] {
  if (input.listening) return "listening";
  if (!input.asking) return "idle";
  if (input.speaking) return "speaking";
  if (input.toolRunning) return "working";
  if (input.runActive) return "thinking";
  return input.waitingForClick ? "waiting" : "done";
}

/** A line for the island while Shift's voice is still being set up, or null once it can talk. */
export function voiceSetupText(
  speech: SpeechState,
  resolve: MessageResolver = mSource,
): string | null {
  if (!speech.supported || !speech.settings.enabled || speech.ready) return null;
  const steps = [speech.runtime, speech.model.install];
  if (steps.some((step) => step._tag === "failed"))
    return resolve(msg("Shift's voice could not be set up"));
  let received = 0;
  let total = 0;
  for (const step of steps)
    if (step._tag === "installing") {
      received += step.receivedBytes;
      total += step.totalBytes;
    }
  return total > 0
    ? resolve(msg`Setting up Shift's voice (${{ percent: Math.floor((received / total) * 100) }}%)`)
    : resolve(msg("Setting up Shift's voice"));
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
}

/** Words that say nothing about which thing on screen is meant. */
const FILLER_WORDS = new Set(
  "a an the this that these those it its is are was be to of in on at for and or then now here there your you my me i we our click tap press open select choose go see find use".split(
    " ",
  ),
);

/**
 * Whether a spoken sentence carries a mark's words. Shift writes the words before
 * its reply and rarely repeats them exactly, so the mark counts as said once half
 * of its meaningful words have been spoken.
 */
export function sentenceSays(sentence: string, say: string): boolean {
  const wanted = words(say);
  if (wanted.length === 0) return false;
  const heard = words(sentence);
  if (` ${heard.join(" ")} `.includes(` ${wanted.join(" ")} `)) return true;
  const meaningful = wanted.filter((word) => !FILLER_WORDS.has(word));
  if (meaningful.length === 0) return false;
  const present = new Set(heard);
  const found = meaningful.filter((word) => present.has(word)).length;
  return found >= Math.max(1, Math.ceil(meaningful.length / 2));
}

/** A sentence of Shift's script, and the marks in it as offsets into its text. */
export type ScriptLine = {
  readonly text: string;
  readonly marks: ReadonlyArray<{ readonly name: string; readonly at: number }>;
};

const SSML_MARK = /<mark\s+name\s*=\s*["']([^"']*)["']\s*\/?>(?:\s*<\/mark>)?/gi;

/**
 * Splits a spoken script into sentences, without its SSML `<mark name="…"/>` tags,
 * keeping where each mark sat so its stroke is drawn when the voice reaches it.
 */
export function scriptLines(script: string): ScriptLine[] {
  let clean = "";
  let last = 0;
  const marks: Array<{ name: string; at: number }> = [];
  for (const match of script.matchAll(SSML_MARK)) {
    clean += script.slice(last, match.index);
    marks.push({ name: match[1]!, at: clean.length });
    last = match.index + match[0].length;
  }
  clean += script.slice(last);
  const lines: Array<{
    text: string;
    from: number;
    to: number;
    start: number;
    marks: ScriptLine["marks"][number][];
  }> = [];
  for (const match of clean.matchAll(/[^.!?]+(?:[.!?]+["')\]]*|$)/g)) {
    const raw = match[0];
    const text = raw.trim();
    if (text === "") continue;
    const start = match.index + raw.length - raw.trimStart().length;
    lines.push({ text, from: match.index, to: match.index + raw.length, start, marks: [] });
  }
  for (const mark of marks) {
    const line = lines.find((candidate) => mark.at < candidate.to) ?? lines.at(-1);
    if (line === undefined) continue;
    line.marks.push({
      name: mark.name,
      at: Math.min(line.text.length, Math.max(0, mark.at - line.start)),
    });
  }
  return lines.map(({ text, marks: lineMarks }) => ({ text, marks: lineMarks }));
}
