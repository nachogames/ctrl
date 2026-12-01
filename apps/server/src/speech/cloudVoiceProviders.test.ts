import { describe, expect, it } from "vite-plus/test";

import { cloudVoiceRequest } from "@t3tools/shared/cloudVoiceRequest";

import { decodeCloudAudio, decodeWav } from "./cloudVoiceProviders.ts";
import { encodeWav } from "./wav.ts";

describe("cloud voice audio", () => {
  it("reads a WAV's rate and samples, skipping chunks before the data", () => {
    const wav = new Uint8Array(encodeWav(new Float32Array([0, 0.5, -0.5]), 16_000));
    const audio = decodeWav(wav);
    expect(audio.sampleRate).toBe(16_000);
    expect([...audio.samples].map((sample) => Math.round(sample * 10) / 10)).toEqual([
      0, 0.5, -0.5,
    ]);
  });

  it("reads Gemini's base64 audio from the JSON reply, as WAV or raw PCM", () => {
    const { audio } = cloudVoiceRequest("gemini", "key", "Kore", "Hi.");
    const decode = (bytes: Uint8Array) => decodeCloudAudio(audio, bytes);
    const reply = (data: Uint8Array) =>
      new TextEncoder().encode(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ inlineData: { data: Buffer.from(data).toString("base64") } }] },
            },
          ],
        }),
      );
    const wav = new Uint8Array(encodeWav(new Float32Array([0.25, 0.25]), 24_000));
    expect(decode(reply(wav)).samples.length).toBe(2);
    expect(decode(reply(new Uint8Array([0, 64, 0, 64, 0, 64]))).samples.length).toBe(3);
  });
});
