import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { ChevronUpIcon } from "lucide-react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { composerFloatingLayerProps } from "./composerEventScope";

type ShiftVoice = "codex" | "direct";

/** Picks how Shift talks when it runs on Codex: Codex's realtime voice, or Direct. */
export function VoiceEnginePicker(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const codexVoice = useAtomValue(
    serverEnvironment.settingsValueAtom(props.environmentId),
    (settings) => settings?.voiceFront.codexVoice ?? null,
  );
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    label: "Change Shift's voice",
  });
  if (codexVoice === null) return null;
  const choices: ReadonlyArray<{ id: ShiftVoice; label: string; description: string }> = [
    {
      id: "codex",
      label: gt`Codex voice`,
      description: gt`Codex's own realtime voice, on your ChatGPT plan.`,
    },
    {
      id: "direct",
      label: gt`Direct`,
      description: gt`Shift's model answers, read aloud as it streams.`,
    },
  ];
  const value: ShiftVoice = codexVoice ? "codex" : "direct";
  const label = gt`Shift's voice`;

  return (
    <Menu modal={false}>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`${label}: ${choices.find((choice) => choice.id === value)?.label}`}
          />
        }
      >
        <ChevronUpIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup side="top" align="end" className="max-w-64" {...composerFloatingLayerProps}>
        <MenuGroup>
          <MenuGroupLabel>{label}</MenuGroupLabel>
          <MenuRadioGroup
            aria-label={label}
            value={value}
            onValueChange={(next: string) => {
              if (next === value) return;
              void update({
                environmentId: props.environmentId,
                input: { patch: { voiceFront: { codexVoice: next === "codex" } } },
              });
            }}
          >
            {choices.map((choice) => (
              <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
                <span className="flex items-center gap-3">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{choice.label}</span>
                    <span className="text-muted-foreground text-xs">{choice.description}</span>
                  </span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
