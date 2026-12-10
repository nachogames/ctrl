/**
 * The editable start of the local review's first message (the localReviewPrompt setting).
 * `{url}` and `{round}` name the pull request and round; `{review}` is the review step for the
 * chat's provider. The user's Review rules and the hand-in step are always added after it.
 */
export const DEFAULT_LOCAL_REVIEW_PROMPT = `You are the independent local review of {url} (round {round}).

- Do not read the pull request's review comments or threads, and do not call review_session_read. Another reviewer's comments must not shape this review.
- Do not change any code.

{review}`;

/** `template` with its placeholders filled; an empty template is the default. */
export function renderLocalReviewPrompt(
  template: string,
  values: { readonly url: string; readonly round: number; readonly review: string },
): string {
  const text = template.trim() === "" ? DEFAULT_LOCAL_REVIEW_PROMPT : template;
  return text.replace(/\{(url|round|review)\}/g, (_, key: "url" | "round" | "review") =>
    String(values[key]),
  );
}
