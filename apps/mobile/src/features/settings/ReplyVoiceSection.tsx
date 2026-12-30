import { useGT } from "gt-react-native";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  CLOUD_VOICE_CATALOG,
  CLOUD_VOICE_PROVIDERS,
  type SpeechProvider,
  type SpeechSettingsPatch,
  type SpeechState,
  type SpeechVoiceId,
} from "@t3tools/contracts/speech";
import { useState } from "react";
import { ScrollView } from "react-native";

import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useSpeechState } from "../../state/speech";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

/** The voice replies are read in, as its provider label and voice label. */
function describe(state: SpeechState, environment: string) {
  const { provider, cloudVoice, voice } = state.settings;
  if (provider === "local")
    return {
      provider: environment,
      voice: state.voices.find((entry) => entry.id === voice)?.label ?? voice,
    };
  const catalog = CLOUD_VOICE_CATALOG[provider];
  return {
    provider: catalog.label,
    voice:
      catalog.voices.find((entry) => entry.id === cloudVoice)?.label ??
      catalog.voices[0]?.label ??
      cloudVoice,
  };
}

/**
 * Which voice reads replies aloud in voice conversations, per environment. Keys are
 * entered on the computer; a cloud voice without one is shown but cannot be chosen.
 */
export function ReplyVoiceSection({
  environments,
}: {
  environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const gt = useGT();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  if (connected.length === 0) return null;
  return (
    <SettingsSection title={gt`Reply voice`}>
      {connected.map((environment, index) => (
        <ReplyVoiceRow key={environment.environmentId} environment={environment} index={index} />
      ))}
    </SettingsSection>
  );
}

function ReplyVoiceRow({
  environment,
  index,
}: {
  environment: EnvironmentPresentation;
  index: number;
}) {
  const gt = useGT();
  const state = useSpeechState(environment.environmentId);
  const [open, setOpen] = useState(false);
  if (state === null || !state.supported) return null;
  const current = describe(state, environment.label);
  return (
    <>
      <ListChoiceRow
        label={environment.label}
        description={
          state.settings.enabled
            ? gt`${{ provider: current.provider }} · ${{ voice: current.voice }}`
            : gt`Spoken replies are off on this computer`
        }
        selected={false}
        separated={index > 0}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <ReplyVoiceSheet environment={environment} state={state} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function ReplyVoiceSheet({
  environment,
  state,
  onClose,
}: {
  environment: EnvironmentPresentation;
  state: SpeechState;
  onClose: () => void;
}) {
  const gt = useGT();
  const id = environment.environmentId;
  const canManage = useEnvironmentScope(id, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "reply voice update",
    reportFailure: true,
  });
  const save = (speech: SpeechSettingsPatch) =>
    void updateSettings({ environmentId: id, input: { patch: { speech } } });
  const { provider, cloudVoice, voice, enabled } = state.settings;
  const providers: ReadonlyArray<SpeechProvider> = ["local", ...CLOUD_VOICE_PROVIDERS];
  const voices =
    provider === "local"
      ? state.voices.map((entry) => ({ id: entry.id, label: entry.label }))
      : CLOUD_VOICE_CATALOG[provider].voices;
  const chosenVoice = provider === "local" ? voice : cloudVoice || (voices[0]?.id ?? "");
  return (
    <Sheet title={gt`Reply voice`} onClose={onClose}>
      <ScrollView contentContainerClassName="gap-4 px-5 pt-2 pb-8">
        <ListSection>
          <ListChoiceRow
            label={gt`Spoken replies`}
            description={
              enabled
                ? gt({ context: "setting is turned on" })`On`
                : gt({ context: "setting is turned off" })`Off`
            }
            selected={enabled}
            disabled={!canManage}
            onPress={() => save({ enabled: !enabled })}
          />
        </ListSection>
        <ListSection
          title={gt`Provider`}
          footer={gt`Add API keys on ${{ environment: environment.label }} under Settings → Devices → Spoken replies.`}
        >
          {providers.map((option, index) => {
            const hasKey = option === "local" || state.cloudKeys?.[option] === true;
            return (
              <ListChoiceRow
                key={option}
                label={option === "local" ? environment.label : CLOUD_VOICE_CATALOG[option].label}
                description={
                  option === "local"
                    ? gt`The computer's own voice`
                    : hasKey
                      ? gt`API key saved`
                      : gt`No API key`
                }
                selected={option === provider}
                separated={index > 0}
                disabled={!canManage || !hasKey}
                onPress={() => {
                  if (option !== provider) save({ provider: option, cloudVoice: "" });
                }}
              />
            );
          })}
        </ListSection>
        <ListSection title={gt`Voice`}>
          {voices.map((entry, index) => (
            <ListChoiceRow
              key={entry.id}
              label={entry.label}
              selected={entry.id === chosenVoice}
              separated={index > 0}
              disabled={!canManage}
              onPress={() =>
                save(
                  provider === "local"
                    ? { voice: entry.id as SpeechVoiceId }
                    : { cloudVoice: entry.id },
                )
              }
            />
          ))}
        </ListSection>
      </ScrollView>
    </Sheet>
  );
}
