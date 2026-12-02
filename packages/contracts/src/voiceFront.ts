/** Which voice Shift talks through: Codex's realtime voice, or Ctrl's own Direct loop. */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Older settings files may still carry removed quick-voice fields; decoding ignores them. */
export const VoiceFrontSettings = Schema.Struct({
  /** Shift talks through Codex's realtime voice when it runs on Codex; off, it uses Direct. */
  codexVoice: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type VoiceFrontSettings = typeof VoiceFrontSettings.Type;

export const VoiceFrontSettingsPatch = Schema.Struct({
  codexVoice: Schema.optionalKey(Schema.Boolean),
});
export type VoiceFrontSettingsPatch = typeof VoiceFrontSettingsPatch.Type;
