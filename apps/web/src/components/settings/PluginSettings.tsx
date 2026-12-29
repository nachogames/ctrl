import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PluginSummary } from "@t3tools/contracts/plugins";
import { T, msg, useGT, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";

import { useEnvironmentScope } from "~/state/session";
import { pluginEnvironment } from "~/state/plugins";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";

const STATE_LABELS: Record<PluginSummary["state"], string> = {
  ready: msg("Loaded"),
  starting: msg("Starting"),
  running: msg("Running"),
  restarting: msg("Restarting after a crash"),
  error: msg("Failed to load"),
  disabled: msg("Off"),
};

/**
 * The selected environment's local plugins. Plugins are folders an agent or
 * a person writes; this lists them, shows why one failed, and turns them on
 * or off. Turning one on runs its code on that machine.
 */
export function PluginSettings() {
  const { environment: selected } = useSettingsScope();
  const connected = selected?.connection.phase === "connected" && selected.serverConfig !== null;
  const environmentId = connected ? selected.environmentId : null;
  return <PluginSettingsSection environmentId={environmentId} />;
}

function PluginSettingsSection(props: { readonly environmentId: EnvironmentId | null }) {
  const { environmentId } = props;
  const gt = useGT();
  const m = useMessages();
  const snapshot = useEnvironmentQuery(
    environmentId === null ? null : pluginEnvironment.snapshot({ environmentId, input: {} }),
  ).data;
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const setEnabled = useAtomCommand(pluginEnvironment.setEnabled, "Change plugin");
  const reload = useAtomCommand(pluginEnvironment.reload, "Reload plugins");

  return (
    <SettingsSection
      id="plugins"
      title={gt`Plugins`}
      headerAction={
        environmentId === null ? null : (
          <Button
            size="xs"
            variant="ghost"
            disabled={!canManage}
            onClick={() => void reload({ environmentId, input: {} })}
          >
            <RefreshCwIcon />
            <T>Reload</T>
          </Button>
        )
      }
    >
      <SettingsRow
        title={gt`Plugins folder`}
        description={
          snapshot
            ? gt`Plugins add views, thread statuses, toasts, composer bands and / commands. Each one is a folder here with a t3-plugin.json; ask an agent to write one. ${{ pluginsDir: snapshot.pluginsDir }}`
            : gt`Connect to an environment to see its plugins.`
        }
      />
      {(snapshot?.plugins ?? []).map((plugin) => (
        <SettingsRow
          key={plugin.id}
          title={plugin.version ? `${plugin.name} ${plugin.version}` : plugin.name}
          description={
            plugin.error
              ? `${m(STATE_LABELS[plugin.state])}: ${plugin.error}`
              : [m(STATE_LABELS[plugin.state]), plugin.description].filter(Boolean).join(" · ")
          }
          control={
            environmentId === null ? null : (
              <Switch
                aria-label={
                  plugin.enabled
                    ? gt`Turn ${{ name: plugin.name }} off`
                    : gt`Turn ${{ name: plugin.name }} on`
                }
                checked={plugin.enabled}
                disabled={!canManage}
                onCheckedChange={(enabled) =>
                  void setEnabled({ environmentId, input: { pluginId: plugin.id, enabled } })
                }
              />
            )
          }
        />
      ))}
    </SettingsSection>
  );
}
