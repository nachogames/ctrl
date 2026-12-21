import { rawAsset } from "../rawAsset.ts";

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const template = rawAsset("auth/mcpOAuthError.raw.html");

export function renderErrorPage(description: string): string {
  return template.replace("__description__", () => escapeHtml(description));
}

const noticeTemplate = rawAsset("auth/mcpOAuthNotice.raw.html");

/** The page a browser lands on after signing T3 Code in to someone else's MCP server. */
export function renderNoticePage(input: { readonly heading: string; readonly message: string }) {
  const values: Record<string, string> = {
    title: escapeHtml(input.heading),
    heading: escapeHtml(input.heading),
    message: escapeHtml(input.message),
  };
  return noticeTemplate.replace(/__(title|heading|message)__/g, (_, key: string) => values[key]!);
}
