import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_DIRECT_PUSH_ALERT_KINDS,
  type DirectPushAlertKind,
} from "@t3tools/contracts/directPush";
import { useAtomValue } from "@effect/atom-react";
import { settleAsyncResult } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { Alert, Linking } from "react-native";

import { supportsAgentAwarenessPush } from "../agent-awareness/capabilities";
import {
  type DirectPushEnvironmentStatus,
  getDirectPushStatuses,
  requestDirectPushRegistration,
  resetDirectPushRelay,
  subscribeDirectPushStatuses,
} from "../agent-awareness/directPushRegistration";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import { runtime } from "../../lib/runtime";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const STATUS_TEXT: Record<DirectPushEnvironmentStatus, string | Msg> = {
  registered: msg({ context: "push alert status" })`Ready`,
  "no-credentials": msg("Not ready: update this server or add push keys"),
  unavailable: msg("Not available from this server"),
};

const ALERT_KIND_ROWS: ReadonlyArray<{
  readonly kind: DirectPushAlertKind;
  readonly label: string | Msg;
  readonly subtitle: string | Msg;
}> = [
  {
    kind: "input",
    label: msg({ context: "push alert kind" })`Questions`,
    subtitle: msg("An agent asks you something"),
  },
  {
    kind: "approval",
    label: msg({ context: "push alert kind" })`Approvals`,
    subtitle: msg("An agent needs permission to continue"),
  },
  {
    kind: "completed",
    label: msg({ context: "push alert kind" })`Finished`,
    subtitle: msg("An agent finishes its work"),
  },
  {
    kind: "failed",
    label: msg({ context: "push alert kind" })`Failed`,
    subtitle: msg("An agent run fails"),
  },
];

/** Alerts pushed by the connected servers themselves, with no T3 Connect account. */
export function DirectPushSettingsSection() {
  const gt = useGT();
  const resolveMessage = useMessages();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const { savedConnectionsById } = useSavedRemoteConnections();
  const statuses = useSyncExternalStore(
    subscribeDirectPushStatuses,
    getDirectPushStatuses,
    getDirectPushStatuses,
  );
  const enabled =
    AsyncResult.isSuccess(preferencesResult) && preferencesResult.value.directPushEnabled === true;
  const alertOn =
    (AsyncResult.isSuccess(preferencesResult)
      ? preferencesResult.value.directPushAlertOn
      : undefined) ?? DEFAULT_DIRECT_PUSH_ALERT_KINDS;
  const setAlertKind = useCallback(
    async (kind: DirectPushAlertKind, on: boolean) => {
      const next = ALERT_KIND_ROWS.map((row) => row.kind).filter((candidate) =>
        candidate === kind ? on : alertOn.includes(candidate),
      );
      const saved = await savePreferences({ directPushAlertOn: next });
      if (saved._tag === "Success") requestDirectPushRegistration();
    },
    [alertOn, savePreferences],
  );
  const connections = useMemo(() => Object.values(savedConnectionsById), [savedConnectionsById]);

  const setEnabled = useCallback(
    async (next: boolean) => {
      if (next) {
        const permission = await settleAsyncResult(() =>
          runtime.runPromiseExit(requestAgentNotificationPermission),
        );
        if (permission._tag === "Failure" || permission.value.type !== "granted") {
          Alert.alert(
            resolveMessage(msg("Notifications disabled")),
            resolveMessage(
              msg("Allow notifications for this app in Settings to receive agent alerts."),
            ),
            [
              { text: resolveMessage(msg("Cancel")), style: "cancel" },
              {
                text: resolveMessage(msg("Open Settings")),
                onPress: () => void Linking.openSettings(),
              },
            ],
          );
          return;
        }
      }
      // Registration reads the stored preference, so wait for the write.
      const saved = await savePreferences({ directPushEnabled: next });
      if (saved._tag === "Success") requestDirectPushRegistration();
    },
    [resolveMessage, savePreferences],
  );

  return (
    <SettingsSection title={gt`From your servers`}>
      <SettingsSwitchRow
        icon="bell.badge"
        label={gt`Server Notifications`}
        subtitle={gt`Your servers send alerts straight to this device. No T3 Connect account needed.`}
        disabled={!supportsAgentAwarenessPush() || !AsyncResult.isSuccess(preferencesResult)}
        value={enabled}
        onValueChange={(next) => void setEnabled(next)}
      />
      {enabled
        ? ALERT_KIND_ROWS.map((row) => (
            <SettingsSwitchRow
              key={row.kind}
              icon="bell.badge"
              label={resolveMessage(row.label)}
              subtitle={resolveMessage(row.subtitle)}
              value={alertOn.includes(row.kind)}
              onValueChange={(on) => void setAlertKind(row.kind, on)}
            />
          ))
        : null}
      {enabled
        ? connections.map((connection) => {
            const status = statuses.get(connection.environmentId as EnvironmentId);
            return (
              <SettingsRow
                key={connection.environmentId}
                icon="server.rack"
                label={connection.environmentLabel}
                value={status ? resolveMessage(STATUS_TEXT[status]) : gt`Waiting for connection`}
                valuePosition="below"
              />
            );
          })
        : null}
      {enabled ? (
        <SettingsRow
          icon="arrow.clockwise"
          label={gt`Reset alerts`}
          value={gt`Get a new alert address. Computers you are not connected to right now stop reaching this phone.`}
          valuePosition="below"
          onPress={() =>
            Alert.alert(
              gt`Reset alerts?`,
              gt`Connected computers update automatically. Others stop alerting this phone until you connect them again.`,
              [
                { text: gt`Cancel`, style: "cancel" },
                {
                  text: gt({ context: "verb, reset push alerts" })`Reset`,
                  style: "destructive",
                  onPress: resetDirectPushRelay,
                },
              ],
            )
          }
        />
      ) : null}
    </SettingsSection>
  );
}
