import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  type DictationInstallState,
  type EnvironmentId,
  type SpeechState,
  type SpeechVoiceId,
  CLOUD_VOICE_CATALOG,
  CLOUD_VOICE_PROVIDERS,
  type CloudSpeechVoiceProvider,
  type SpeechProvider,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { PlayIcon, SquareIcon } from "lucide-react";
import { use, useEffect, useState } from "react";

import { type MessageResolver } from "~/i18n/messages";
import { formatBytes } from "~/lib/formatBytes";
import { previewKey, useVoicePreviewPlaying, voicePreview } from "~/speech/voicePreview";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { Input } from "../ui/input";
import { cn } from "~/lib/utils";
import { useLinkedEnvironments } from "~/state/peerLinks";
import { speechEnvironment, useSpeechState } from "~/state/speech";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ScopedSwitch } from "./ScopedSwitch";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const PROVIDERS: ReadonlyArray<{ readonly value: SpeechProvider; readonly label: string }> = [
  { value: "local", label: msg("This machine") },
  ...CLOUD_VOICE_PROVIDERS.map((provider) => ({
    value: provider,
    label: CLOUD_VOICE_CATALOG[provider].label,
  })),
];

/** Kokoro voices, listed before the server state arrives so the picker never jumps. */
const VOICES: ReadonlyArray<{ readonly value: SpeechVoiceId; readonly label: string }> = [
  // oxlint-disable-next-line t3code/no-untranslated-copy -- voice names are proper names
  { value: "af_heart", label: "Heart" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- voice names are proper names
  { value: "af_bella", label: "Bella" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- voice names are proper names
  { value: "af_nicole", label: "Nicole" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- voice names are proper names
  { value: "am_michael", label: "Michael" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- voice names are proper names
  { value: "am_fenrir", label: "Fenrir" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- voice names are proper names
  { value: "am_puck", label: "Puck" },
];

function percent(state: Extract<DictationInstallState, { _tag: "installing" }>): string {
  return state.totalBytes > 0
    ? `${Math.floor((state.receivedBytes / state.totalBytes) * 100)}%`
    : formatBytes(state.receivedBytes);
}

function voiceStatus(
  state: SpeechState,
  resolve: MessageResolver,
): { readonly label: string; readonly failed: boolean } {
  const provider = state.settings.provider;
  if (provider !== "local")
    return state.cloudKeys?.[provider] === true
      ? {
          label: state.settings.enabled
            ? resolve(msg("Ready", { $context: "spoken replies status" }))
            : resolve(msg("Off", { $context: "spoken replies status" })),
          failed: false,
        }
      : {
          label: resolve(
            msg("Needs a {provider} key", { provider: CLOUD_VOICE_CATALOG[provider].label }),
          ),
          failed: false,
        };
  // The Mac voice needs no download.
  if (state.settings.voice === "mac" && state.voices.some((voice) => voice.id === "mac"))
    return {
      label: state.loaded
        ? resolve(msg("Loaded", { $context: "spoken replies status: voice model is in memory" }))
        : state.ready
          ? resolve(msg("Ready", { $context: "spoken replies status" }))
          : resolve(msg("Off", { $context: "spoken replies status" })),
      failed: false,
    };
  const install = state.model.install;
  if (install._tag === "failed")
    return { label: resolve(msg("Failed: {message}", { message: install.message })), failed: true };
  if (state.runtime._tag === "failed")
    return {
      label: resolve(msg("Failed: {message}", { message: state.runtime.message })),
      failed: true,
    };
  if (state.runtime._tag === "installing")
    return {
      label: resolve(msg("Downloading runtime {progress}", { progress: percent(state.runtime) })),
      failed: false,
    };
  if (install._tag === "installing")
    return {
      label: resolve(msg("Downloading {progress}", { progress: percent(install) })),
      failed: false,
    };
  if (install._tag === "not-installed")
    return {
      label: state.settings.enabled
        ? resolve(msg("Waiting to download"))
        : resolve(msg("Downloads when turned on")),
      failed: false,
    };
  if (state.loaded)
    return {
      label: resolve(
        msg("Loaded", { $context: "spoken replies status: voice model is in memory" }),
      ),
      failed: false,
    };
  return {
    label: state.ready
      ? resolve(msg("Ready", { $context: "spoken replies status" }))
      : resolve(msg("Downloaded", { $context: "spoken replies status: voice model is on disk" })),
    failed: false,
  };
}

/**
 * Spoken replies for the environments selected in the settings header.
 * Turning them on downloads the Kokoro voice model; a thread in voice mode then
 * reads each new reply aloud. The model can be removed while
 * spoken replies are off.
 */
export function SpeechSettingsSection() {
  const gt = useGT();
  const messages = useMessages();
  const searchableSetting = useSearchableSetting();
  const { scope, environment, connectedEnvironments } = useSettingsScope();
  const environmentId =
    environment?.connection.phase === "connected" && environment.serverConfig !== null
      ? environment.environmentId
      : null;
  const { state, error } = useSpeechState(environmentId);
  const registry = use(RegistryContext);
  // A server from before spoken replies has no speech methods, so its subscription fails outright.
  const outdated = environmentId !== null && state === null && error !== null;
  const settings = useScopedSettings((unified) => unified.speech);
  const updateSettings = useUpdateScopedSettings();
  const canConfigure = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  // The server shares the voice setup with the environments this one links to.
  const sharedWithLinks = useLinkedEnvironments(environmentId).size > 0;
  const projectScope = scope.kind === "project" || scope.kind === "checkout";
  const unsupported = state?.supported === false || outdated;
  const locked = !canConfigure || projectScope || environmentId === null || unsupported;
  const downloadBytes = state?.model.downloadBytes;
  const voices = state?.voices.map((voice) => ({ value: voice.id, label: voice.label })) ?? VOICES;
  const providers = PROVIDERS.map((provider) =>
    provider.value === "local" ? { ...provider, label: messages(provider.label) } : provider,
  );
  const cloudProvider = settings.provider === "local" ? null : settings.provider;
  const cloudVoices = cloudProvider === null ? null : CLOUD_VOICE_CATALOG[cloudProvider].voices;
  const voiceItems: ReadonlyArray<{ readonly value: string; readonly label: string }> =
    cloudVoices?.map((voice) => ({ value: voice.id, label: voice.label })) ?? voices;
  const selectedVoice =
    cloudVoices === null ? settings.voice : settings.cloudVoice || (cloudVoices[0]?.id ?? "");
  const cloud =
    cloudProvider === null ? undefined : { provider: cloudProvider, voice: selectedVoice };
  const canPreview =
    state?.settings.enabled === true &&
    (cloudProvider === null ? state.ready : state.cloudKeys?.[cloudProvider] === true);
  // Leaving settings silences a preview.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops voice preview audio when settings unmount
  useEffect(() => () => voicePreview.stop(), []);

  return (
    <SettingsSection id="spoken-replies" title={gt("Spoken replies")}>
      <SettingsRow
        {...searchableSetting("speech-replies")}
        serverScoped
        settingKeys={["speech"]}
        description={
          outdated
            ? gt("Update T3 Code on this machine to use spoken replies.")
            : unsupported
              ? gt("This environment's platform has no supported voice model.")
              : `${
                  downloadBytes
                    ? gt(
                        "Read replies aloud in voice mode with the Mac voice (set it to Siri in System Settings → Accessibility → Spoken Content) or a local Kokoro voice ({size} download).",
                        { size: formatBytes(downloadBytes) },
                      )
                    : gt(
                        "Read replies aloud in voice mode with the Mac voice (set it to Siri in System Settings → Accessibility → Spoken Content) or a local Kokoro voice.",
                      )
                } ${
                  cloudProvider === null
                    ? gt("Text is not sent to any other service.")
                    : gt("Reply text is sent to {provider} to be spoken.", {
                        provider: CLOUD_VOICE_CATALOG[cloudProvider].label,
                      })
                }`
        }
        status={connectedEnvironments.map((target) => (
          <SpeechModelStatus
            key={target.environmentId}
            environmentId={target.environmentId}
            label={connectedEnvironments.length > 1 ? target.label : null}
          />
        ))}
        control={
          <ScopedSwitch
            settingKeys={["speech"]}
            checked={settings.enabled}
            disabled={locked}
            aria-label={gt("Spoken replies")}
            onCheckedChange={(checked) => updateSettings({ speech: { enabled: checked } })}
          />
        }
      />
      {unsupported ? null : (
        <>
          <SettingsRow
            {...searchableSetting("speech-voice-provider")}
            serverScoped
            settingKeys={["speech"]}
            control={
              <Select
                items={providers}
                value={settings.provider}
                disabled={locked}
                onValueChange={(provider) => {
                  if (provider === null) return;
                  updateSettings({ speech: { provider, cloudVoice: "" } });
                }}
              >
                <SelectTrigger size="xs" className="w-40" aria-label={gt("Voice provider")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {providers.map((provider) => (
                    <SelectItem key={provider.value} value={provider.value}>
                      {provider.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          {cloudProvider !== null ? (
            <SettingsRow
              {...searchableSetting("speech-voice-key")}
              serverScoped
              description={
                sharedWithLinks
                  ? `${CLOUD_VOICE_CATALOG[cloudProvider].note} ${gt("Shared with your linked computers.")}`
                  : CLOUD_VOICE_CATALOG[cloudProvider].note
              }
              control={
                <CloudKeyControl
                  environmentId={environmentId}
                  provider={cloudProvider}
                  disabled={locked}
                  keySet={state?.cloudKeys?.[cloudProvider] === true}
                />
              }
            />
          ) : null}
          <SettingsRow
            {...searchableSetting("speech-voice")}
            serverScoped
            settingKeys={["speech"]}
            control={
              <span className="flex items-center gap-1">
                <VoicePreviewButton
                  environmentId={environmentId}
                  voice={settings.voice}
                  {...(cloud ? { cloud } : {})}
                  label={
                    voiceItems.find((voice) => voice.value === selectedVoice)?.label ??
                    gt("voice", { $context: "fallback name for the selected reply voice" })
                  }
                  ready={canPreview}
                />
                <Select
                  items={voiceItems}
                  value={selectedVoice}
                  disabled={locked}
                  onValueChange={(next) => {
                    if (next === null) return;
                    if (cloudProvider !== null) {
                      updateSettings({ speech: { cloudVoice: next } });
                      if (canPreview && environmentId !== null)
                        void voicePreview.play({
                          registry,
                          environmentId,
                          voice: settings.voice,
                          cloud: { provider: cloudProvider, voice: next },
                        });
                      return;
                    }
                    const voice = next as SpeechVoiceId;
                    updateSettings({ speech: { voice } });
                    // Picking a voice plays its sample, so choosing is listening.
                    if (canPreview && environmentId !== null) {
                      void voicePreview.play({ registry, environmentId, voice });
                    }
                  }}
                >
                  <SelectTrigger size="xs" className="w-40" aria-label={gt("Reply voice")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {voiceItems.map((voice) => (
                      <SelectItem key={voice.value} value={voice.value}>
                        {voice.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </span>
            }
          />
          {connectedEnvironments.map((target) => (
            <RemovableVoice
              key={target.environmentId}
              environmentId={target.environmentId}
              label={connectedEnvironments.length > 1 ? target.label : null}
            />
          ))}
        </>
      )}
    </SettingsSection>
  );
}

/**
 * Play/stop for the chosen voice's sample, next to the voice picker. Disabled until the
 * environment can synthesize, since that is when the voices are downloaded.
 */
function VoicePreviewButton(props: {
  readonly environmentId: EnvironmentId | null;
  readonly voice: SpeechVoiceId;
  readonly cloud?: { readonly provider: SpeechProvider; readonly voice: string };
  readonly label: string;
  readonly ready: boolean;
}) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const playing = useVoicePreviewPlaying();
  const active = playing === previewKey(props.environmentId, props.voice, props.cloud);
  const environmentId = props.environmentId;
  if (!props.ready || environmentId === null) {
    return (
      <Tooltip>
        <TooltipTrigger render={<span className="inline-flex" />}>
          <Button
            size="icon-xs"
            variant="ghost"
            disabled
            aria-label={gt("Preview {voice}", { voice: props.label })}
          >
            <PlayIcon />
          </Button>
        </TooltipTrigger>
        <TooltipPopup>
          {props.cloud
            ? gt("Turn on Spoken replies and add the API key")
            : gt("Turn on Spoken replies to download the voices")}
        </TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={
        active
          ? gt("Stop {voice}", { voice: props.label })
          : gt("Preview {voice}", { voice: props.label })
      }
      onClick={() => {
        if (active) {
          voicePreview.stop();
          return;
        }
        void voicePreview
          .play({
            registry,
            environmentId,
            voice: props.voice,
            ...(props.cloud ? { cloud: props.cloud } : {}),
          })
          .then((played) => {
            if (!played)
              toastManager.add({
                type: "error",
                title: gt("Could not preview {voice}", { voice: props.label }),
              });
          });
      }}
    >
      {active ? <SquareIcon /> : <PlayIcon />}
    </Button>
  );
}

/** Saves or removes a cloud voice provider's key. The field never shows a stored key. */
function CloudKeyControl(props: {
  readonly environmentId: EnvironmentId | null;
  readonly provider: CloudSpeechVoiceProvider;
  readonly disabled: boolean;
  readonly keySet: boolean;
}) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const { environmentId } = props;
  const label = CLOUD_VOICE_CATALOG[props.provider].label;
  const save = (key: string | null) => {
    if (environmentId === null) return;
    setSaving(true);
    void runAtomCommand(
      registry,
      speechEnvironment.setCloudKey,
      { environmentId, input: { provider: props.provider, key } },
      { reportFailure: false },
    ).then((result) => {
      setSaving(false);
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt("Could not save the {provider} key.", { provider: label }),
        });
        return;
      }
      setDraft("");
    });
  };
  const disabled = props.disabled || environmentId === null || saving;
  return (
    <span className="flex items-center gap-1">
      <Input
        type="password"
        aria-label={gt("{provider} API key", { provider: label })}
        autoComplete="off"
        spellCheck={false}
        className="w-40"
        placeholder={
          props.keySet
            ? gt("Key set", { $context: "an API key is saved" })
            : gt("Paste key", { $context: "API key field placeholder" })
        }
        disabled={disabled}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && draft.trim()) save(draft.trim());
        }}
      />
      {draft.trim() ? (
        <Button size="xs" variant="outline" disabled={disabled} onClick={() => save(draft.trim())}>
          <T context="save the API key">Save</T>
        </Button>
      ) : props.keySet ? (
        <Button size="xs" variant="ghost" disabled={disabled} onClick={() => save(null)}>
          <T context="remove the saved API key">Remove</T>
        </Button>
      ) : null}
    </span>
  );
}

/** The voice model's status on one environment, with Retry after a failed download. */
function SpeechModelStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { state } = useSpeechState(props.environmentId);
  const canRetry = useAtomValue(speechEnvironment.install.permissionAtom(props.environmentId));
  const install = useAtomCommand(speechEnvironment.install, { reportFailure: false });
  if (!state?.supported) return null;
  const status = voiceStatus(state, messages);
  return (
    <span className="flex items-center gap-2 text-xs">
      <span
        className={cn("tabular-nums", status.failed ? "text-destructive" : "text-muted-foreground")}
      >
        {props.label ? `${props.label}: ${status.label}` : status.label}
      </span>
      {status.failed ? (
        <Button
          size="xs"
          variant="outline"
          disabled={!canRetry}
          onClick={() =>
            void install({ environmentId: props.environmentId, input: {} }).then((result) => {
              if (result._tag === "Failure") {
                toastManager.add({ type: "error", title: gt("Could not retry the download") });
              }
            })
          }
        >
          <T context="retry the voice download">Retry</T>
        </Button>
      ) : null}
    </span>
  );
}

/** A downloaded voice on an environment where spoken replies are off, which can be removed. */
function RemovableVoice(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
}) {
  const gt = useGT();
  const { state } = useSpeechState(props.environmentId);
  const canRemove = useAtomValue(speechEnvironment.remove.permissionAtom(props.environmentId));
  const remove = useAtomCommand(speechEnvironment.remove, { reportFailure: false });
  const [removing, setRemoving] = useState(false);
  if (!state?.supported || state.settings.enabled || state.model.install._tag !== "installed")
    return null;
  const sizeBytes = state.model.install.sizeBytes;

  return (
    <SettingsRow
      title={
        props.label
          ? gt("Downloaded voice on {environment}", { environment: props.label })
          : gt("Downloaded voice")
      }
      description={`${state.model.label} · ${formatBytes(sizeBytes)}`}
      control={
        <Button
          size="xs"
          variant="outline"
          disabled={!canRemove || removing}
          onClick={() => {
            setRemoving(true);
            void remove({ environmentId: props.environmentId, input: {} }).then((result) => {
              setRemoving(false);
              if (result._tag === "Failure") {
                toastManager.add({ type: "error", title: gt("Could not remove the voice") });
              }
            });
          }}
        >
          <T context="delete the downloaded voice">Remove</T>
        </Button>
      }
    />
  );
}
