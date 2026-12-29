import { describe, expect, it } from "vite-plus/test";

import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { scriptLines, sentenceSays, shiftHomeModel } from "./companionIsland";

describe("sentenceSays", () => {
  it.each([
    ["Click your **profile picture** in the top right.", "profile picture", true],
    ["Then choose Manage your Google Account.", "Manage your Google account", true],
    ["Then choose Manage your Google Account.", "manage the google account", true],
    ["Click your profile picture in the top right.", "Manage your Google account", false],
    ["I think you mean LowSpoons Dev.", "Click LowSpoons Dev", true],
    ["Which one's icon do you want to change?", "Which app icon?", true],
    ["Click its app card to open the app settings.", "Click LowSpoons Dev", false],
    ["Open settings.", "settings", true],
    ["Open the settingsmenu.", "settings", false],
    ["Anything at all.", "", false],
  ])("%s / %s", (sentence, say, expected) => {
    expect(sentenceSays(sentence, say)).toBe(expected);
  });
});

describe("scriptLines", () => {
  it("drops the marks and keeps where each one sits in its sentence", () => {
    expect(
      scriptLines(
        'First <mark name="1"/>open LowSpoons Dev. Then <mark name=\'2\'/>click Settings, <mark name="3"/>at the top.',
      ),
    ).toEqual([
      { text: "First open LowSpoons Dev.", marks: [{ name: "1", at: 6 }] },
      {
        text: "Then click Settings, at the top.",
        marks: [
          { name: "2", at: 5 },
          { name: "3", at: 21 },
        ],
      },
    ]);
  });

  it("reads a script without marks, and puts a trailing mark on the last sentence", () => {
    expect(scriptLines('That is the Elements panel <mark name="x"/>')).toEqual([
      { text: "That is the Elements panel", marks: [{ name: "x", at: 26 }] },
    ]);
  });
});

describe("shiftHomeModel", () => {
  const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6" };
  const luna = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" };
  const haiku = { instanceId: ProviderInstanceId.make("claude"), model: "claude-haiku-5-5" };

  it("keeps a fast model the user picked instead of undoing it", () => {
    expect(shiftHomeModel({ thread: haiku, picked: null, swap: { home: codex, fast: luna } })).toBe(
      haiku,
    );
  });

  it("uses the model picked in Shift's composer before it is sent", () => {
    expect(shiftHomeModel({ thread: codex, picked: haiku, swap: null })).toBe(haiku);
  });

  it("looks past the fast model a screen question left on the thread", () => {
    expect(shiftHomeModel({ thread: luna, picked: luna, swap: { home: codex, fast: luna } })).toBe(
      codex,
    );
  });
});
