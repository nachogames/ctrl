import { FileDiff } from "@pierre/diffs/react";

import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { useTheme } from "~/hooks/useTheme";
import {
  buildFileDiffIdentityKey,
  getRenderablePatch,
  resolveDiffThemeName,
} from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { trimReviewExcerpt } from "./pullRequestReview.logic";

/** Render captured review hunks with their original line numbers, without fetching source. */
export function ReviewPointExcerpt({
  path,
  line,
  excerpt,
}: {
  path: string | null;
  line: number | null;
  excerpt: string | null;
}) {
  const { resolvedTheme } = useTheme();
  const shown = excerpt ? trimReviewExcerpt(excerpt.trimStart()) : null;
  // GitHub's diffHunk omits file headers. Use a neutral parser path; the actual path is below.
  const patch = shown
    ? getRenderablePatch(
        shown.startsWith("@@")
          ? `diff --git a/review b/review\n--- a/review\n+++ b/review\n${shown}`
          : shown,
        "review-point",
      )
    : null;
  if (!path && !excerpt) return null;
  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      {path ? (
        <div className="break-all border-b border-border/60 bg-muted/40 px-3 py-2 font-mono text-xs">
          {path}
          {line === null ? "" : `:${line}`}
        </div>
      ) : null}
      {patch?.kind === "files" ? (
        <DiffWorkerPoolProvider>
          {patch.files.map((file) => (
            <FileDiff
              key={buildFileDiffIdentityKey(file)}
              fileDiff={file}
              options={{
                disableFileHeader: true,
                diffStyle: "unified",
                overflow: "scroll",
                theme: resolveDiffThemeName(resolvedTheme),
                themeType: resolvedTheme,
                preferredHighlighter: PREFERRED_HIGHLIGHTER,
              }}
            />
          ))}
        </DiffWorkerPoolProvider>
      ) : shown ? (
        <pre className="overflow-x-auto py-3 text-xs">
          {keyedLines(shown).map(({ key, text }) => (
            <span
              key={key}
              className={`block min-w-max px-3 ${
                text.startsWith("+") && !text.startsWith("+++")
                  ? "bg-diff-addition/15 text-diff-addition-foreground"
                  : text.startsWith("-") && !text.startsWith("---")
                    ? "bg-diff-deletion/15 text-diff-deletion-foreground"
                    : ""
              }`}
            >
              {text || " "}
            </span>
          ))}
        </pre>
      ) : null}
    </div>
  );
}

/** Each line keyed by its text and how many times that text came before, so repeats stay unique. */
function keyedLines(text: string) {
  const seen = new Map<string, number>();
  return text.split("\n").map((line) => {
    const occurrence = seen.get(line) ?? 0;
    seen.set(line, occurrence + 1);
    return { key: `${occurrence}:${line}`, text: line };
  });
}
