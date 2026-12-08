import { describe, expect, it } from "vite-plus/test";

import { applyAppIconToDocument, resolveAppIconWebAssets } from "./appIcon";

const makeDocument = () => {
  const doc = document.implementation.createHTMLDocument();
  doc.head.innerHTML =
    '<link rel="icon" href="/favicon.ico" sizes="48x48" /><link rel="apple-touch-icon" href="/apple-touch-icon.png" /><link rel="manifest" href="/manifest.webmanifest" />';
  doc.body.innerHTML = '<img id="boot-shell-logo" src="/apple-touch-icon.png" />';
  return doc;
};

const iconLinks = (doc: Document) =>
  [...doc.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')].map((link) => [
    link.getAttribute("sizes"),
    link.getAttribute("href"),
  ]);

describe("app icon document sync", () => {
  it("resolves per-design public URLs", () => {
    expect(resolveAppIconWebAssets("outline")).toEqual({
      favicon16: "/app-icons/outline/favicon-16x16.png",
      favicon32: "/app-icons/outline/favicon-32x32.png",
      appleTouch: "/app-icons/outline/apple-touch-icon.png",
    });
  });

  it("swaps favicon links, the touch icon and the splash logo", () => {
    const doc = makeDocument();
    applyAppIconToDocument(doc, "mac");
    expect(iconLinks(doc)).toEqual([
      ["32x32", "/app-icons/mac/favicon-32x32.png"],
      ["16x16", "/app-icons/mac/favicon-16x16.png"],
    ]);
    expect(doc.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href")).toBe(
      "/app-icons/mac/apple-touch-icon.png",
    );
    expect(doc.getElementById("boot-shell-logo")?.getAttribute("src")).toBe(
      "/app-icons/mac/apple-touch-icon.png",
    );
    expect(doc.querySelector('link[rel="manifest"]')).not.toBeNull();
  });

  it("stays idempotent across repeated switches", () => {
    const doc = makeDocument();
    applyAppIconToDocument(doc, "outline");
    applyAppIconToDocument(doc, "solid");
    expect(iconLinks(doc)).toEqual([
      ["32x32", "/app-icons/solid/favicon-32x32.png"],
      ["16x16", "/app-icons/solid/favicon-16x16.png"],
    ]);
  });
});
