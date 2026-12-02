import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("./directVoice", () => ({ directVoice: {}, directVoiceSupported: true }));
vi.mock("../voice-mode/voiceMode", () => ({ voiceMode: {} }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/speech", () => ({ useSpeechState: () => null }));

const { chooseThreadVoice, codexVoiceEngine, directVoiceEngine } = await import("./threadVoice");

const choice = (offered: boolean) => ({ offered, phase: "idle" as const, toggle: () => {} });

describe("chooseThreadVoice", () => {
  it("uses Direct on a regular thread when it is offered", () => {
    const chosen = chooseThreadVoice({
      isShift: false,
      prefersCodex: true,
      codex: choice(true),
      direct: choice(true),
    });
    expect(chosen.engine).toBe(directVoiceEngine);
  });

  it("keeps Codex voice on a Codex thread where Direct is not offered", () => {
    const chosen = chooseThreadVoice({
      isShift: false,
      prefersCodex: false,
      codex: choice(true),
      direct: choice(false),
    });
    expect(chosen.engine).toBe(codexVoiceEngine);
    expect(chosen.offered).toBe(true);
  });

  it("uses Codex voice for Shift when the setting prefers it", () => {
    const chosen = chooseThreadVoice({
      isShift: true,
      prefersCodex: true,
      codex: choice(true),
      direct: choice(true),
    });
    expect(chosen.engine).toBe(codexVoiceEngine);
  });
});
