/** A pinned model file: downloaded once, verified by size and sha256. */
export interface VoiceModelFile {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly url: string;
}

/** Silero VAD (v4): hears when the user starts and stops speaking. */
export const SILERO_VAD_MODEL: VoiceModelFile = {
  name: "silero_vad.onnx",
  bytes: 1807522,
  sha256: "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28",
  url: "https://huggingface.co/csukuangfj/vad/resolve/fba88cd2e921609e7675c3aaf51e0b9b295da4bc/silero_vad.onnx",
};

/** Smart Turn v3.2 (Pipecat, BSD-2-Clause): judges from the last 8 s of audio whether a turn is finished. */
export const SMART_TURN_MODEL: VoiceModelFile = {
  name: "smart-turn-v3.2-cpu.onnx",
  bytes: 8679182,
  sha256: "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f",
  url: "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx",
};
