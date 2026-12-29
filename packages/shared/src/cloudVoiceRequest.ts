/**
 * One request per cloud voice provider: where to send a sentence and where the
 * audio is in the reply. Every provider is asked for 24 kHz 16-bit mono PCM,
 * raw or in WAV, so replies play the same whichever is chosen. Shared by the
 * server and by clients that call the provider themselves.
 */
import type { CloudSpeechVoiceProvider } from "@t3tools/contracts/speech";

export const CLOUD_VOICE_SAMPLE_RATE = 24_000;

/** Where the audio is: the whole body as raw PCM, or base64 (WAV or raw PCM) at a JSON path. */
export type CloudVoiceAudio =
  | { readonly kind: "pcm" }
  | { readonly kind: "base64"; readonly path: ReadonlyArray<string | number> };

export interface CloudVoiceRequest {
  readonly method: "POST";
  readonly url: string;
  readonly headers: Record<string, string>;
  /** The JSON request body, already encoded. */
  readonly body: string;
  readonly audio: CloudVoiceAudio;
}

const PCM: CloudVoiceAudio = { kind: "pcm" };

export function cloudVoiceRequest(
  provider: CloudSpeechVoiceProvider,
  key: string,
  voice: string,
  text: string,
): CloudVoiceRequest {
  const { body, ...rest } = cloudVoiceRequestParts(provider, key, voice, text);
  return { ...rest, body: JSON.stringify(body) };
}

/** The base64 string at `path` in a JSON reply. */
export function base64AudioAt(json: unknown, path: ReadonlyArray<string | number>): string {
  let value = json;
  for (const key of path) value = (value as Record<string | number, unknown> | null)?.[key];
  if (typeof value !== "string" || value.length === 0) throw new Error("No audio in the reply.");
  return value;
}

function cloudVoiceRequestParts(
  provider: CloudSpeechVoiceProvider,
  key: string,
  voice: string,
  text: string,
): Omit<CloudVoiceRequest, "body"> & { readonly body: unknown } {
  const rate = CLOUD_VOICE_SAMPLE_RATE;
  switch (provider) {
    case "elevenlabs":
      return {
        method: "POST",
        url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=pcm_24000`,
        headers: { "xi-api-key": key },
        body: { text, model_id: "eleven_flash_v2_5" },
        audio: PCM,
      };
    case "xai":
      return {
        method: "POST",
        url: "https://api.x.ai/v1/tts",
        headers: { authorization: `Bearer ${key}` },
        body: {
          text,
          language: "en",
          voice_id: voice,
          output_format: { codec: "pcm", sample_rate: rate },
        },
        audio: PCM,
      };
    case "gemini":
      return {
        method: "POST",
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent",
        headers: { "x-goog-api-key": key },
        body: {
          contents: [{ role: "user", parts: [{ text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          },
        },
        audio: {
          kind: "base64",
          path: ["candidates", 0, "content", "parts", 0, "inlineData", "data"],
        },
      };
    case "google":
      return {
        method: "POST",
        url: "https://texttospeech.googleapis.com/v1/text:synthesize",
        headers: { "x-goog-api-key": key },
        body: {
          input: { text },
          voice: { languageCode: "en-US", name: voice },
          audioConfig: { audioEncoding: "LINEAR16", sampleRateHertz: rate },
        },
        audio: { kind: "base64", path: ["audioContent"] },
      };
    case "openai":
      return {
        method: "POST",
        url: "https://api.openai.com/v1/audio/speech",
        headers: { authorization: `Bearer ${key}` },
        body: { model: "gpt-4o-mini-tts", voice, input: text, response_format: "pcm" },
        audio: PCM,
      };
    case "cartesia":
      return {
        method: "POST",
        url: "https://api.cartesia.ai/tts/bytes",
        headers: { authorization: `Bearer ${key}`, "cartesia-version": "2026-08-14" },
        body: {
          model_id: "sonic-3.6",
          transcript: text,
          voice: { id: voice },
          language: "en",
          output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: rate },
        },
        audio: PCM,
      };
    case "inworld":
      return {
        method: "POST",
        url: "https://api.inworld.ai/tts/v1/voice",
        headers: { authorization: `Basic ${key}` },
        body: {
          text,
          voiceId: voice,
          modelId: "inworld-tts-2-flash",
          audioConfig: { audioEncoding: "PCM", sampleRateHertz: rate },
        },
        audio: { kind: "base64", path: ["audioContent"] },
      };
  }
}
