/** Reading the audio a cloud voice provider sends back; the requests are in @t3tools/shared. */
import {
  base64AudioAt,
  CLOUD_VOICE_SAMPLE_RATE,
  type CloudVoiceAudio,
} from "@t3tools/shared/cloudVoiceRequest";
import {
  CLOUD_VOICE_CATALOG,
  CLOUD_VOICE_PROVIDERS,
  type CloudSpeechVoiceProvider,
} from "@t3tools/contracts/speech";

export { CLOUD_VOICE_PROVIDERS };

export interface CloudAudio {
  readonly samples: Float32Array;
  readonly sampleRate: number;
}

const SAMPLE_RATE = CLOUD_VOICE_SAMPLE_RATE;

export function defaultCloudVoice(provider: CloudSpeechVoiceProvider): string {
  return CLOUD_VOICE_CATALOG[provider].voices[0]?.id ?? "";
}

/** Headerless 16-bit little-endian mono PCM. */
function decodePcm16(bytes: Uint8Array, sampleRate: number): CloudAudio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Float32Array(Math.floor(bytes.byteLength / 2));
  for (let index = 0; index < samples.length; index++)
    samples[index] = view.getInt16(index * 2, true) / 32768;
  return { samples, sampleRate };
}

/** A 16-bit PCM WAV file; takes the first channel when there are more. */
export function decodeWav(bytes: Uint8Array): CloudAudio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + 4).values());
  if (bytes.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE")
    throw new Error("Not a WAV file.");
  let sampleRate = SAMPLE_RATE;
  let channels = 1;
  let bits = 16;
  for (let offset = 12; offset + 8 <= bytes.byteLength;) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === "data") {
      if (bits !== 16) throw new Error(`Unsupported WAV sample size: ${bits} bits.`);
      // Streamed WAVs can declare an unknown (0 or max) data size; read to the end then.
      const end = size === 0 || body + size > bytes.byteLength ? bytes.byteLength : body + size;
      const frames = Math.floor((end - body) / (2 * channels));
      const samples = new Float32Array(frames);
      for (let frame = 0; frame < frames; frame++)
        samples[frame] = view.getInt16(body + frame * 2 * channels, true) / 32768;
      return { samples, sampleRate };
    }
    offset = body + size + (size % 2);
  }
  throw new Error("The WAV file has no audio.");
}

/** Decodes a provider's reply, whose audio is described by `audio`. */
export function decodeCloudAudio(audio: CloudVoiceAudio, bytes: Uint8Array): CloudAudio {
  if (audio.kind === "pcm") return decodePcm16(bytes, SAMPLE_RATE);
  const base64 = base64AudioAt(JSON.parse(new TextDecoder().decode(bytes)), audio.path);
  const data = new Uint8Array(Buffer.from(base64, "base64"));
  return data.byteLength >= 12 && new TextDecoder().decode(data.subarray(0, 4)) === "RIFF"
    ? decodeWav(data)
    : decodePcm16(data, SAMPLE_RATE);
}
