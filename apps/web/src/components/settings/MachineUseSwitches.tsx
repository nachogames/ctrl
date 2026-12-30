import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccessClientSession } from "@t3tools/client-runtime/environment-access";
import { useNowSecond } from "../../hooks/useNowSecond";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Button } from "../ui/button";
import { thisMachineNoun } from "./deviceNoun";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import { mSource, T, useGT, Var } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import type { EnvironmentPresentation } from "~/state/environments";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { useAtomCommand } from "~/state/use-atom-command";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useLinkAgentsTo } from "./useLinkAgentsTo";

/** What this app's own machine may do on another machine, when it can run agents at all. */
export interface AgentsOnMachine {
  readonly hostEnvironmentId: EnvironmentId;
  readonly linked: boolean;
  readonly canChange: boolean;
}

/** The machine's own sign-in on this one, when it is connected both ways. */
export interface MachineSignedInHere {
  readonly session: AccessClientSession;
  readonly onSignOut: (sessionId: AccessClientSession["sessionId"]) => Promise<void>;
}

/** The two things another machine is used for, each its own labeled switch. */
export function MachineUseSwitches({
  environment,
  chats,
  agents,
  signedInHere = null,
}: {
  readonly environment: EnvironmentPresentation;
  readonly chats: {
    readonly checked: boolean;
    readonly disabled: boolean;
    readonly onCheckedChange: (checked: boolean) => void;
  };
  readonly agents: AgentsOnMachine | null;
  readonly signedInHere?: MachineSignedInHere | null;
}) {
  const gt = useGT();
  return (
    <div className="mt-2 divide-y divide-border/50 border-t border-border/50">
      {signedInHere ? (
        <SignedInHereLine environment={environment} signedInHere={signedInHere} />
      ) : null}
      <label className="flex min-h-9 cursor-pointer items-center gap-3 py-1.5">
        <span className="min-w-0 flex-1 text-xs font-medium text-foreground">
          <T>Show its chats and projects here</T>
        </span>
        <Switch
          size="sm"
          checked={chats.checked}
          disabled={chats.disabled}
          onCheckedChange={chats.onCheckedChange}
          aria-label={gt`Show ${{ label: environment.label }}'s chats and projects here`}
        />
      </label>
      {agents ? <AgentsSwitch environment={environment} agents={agents} /> : null}
    </div>
  );
}

function SignedInHereLine({
  environment,
  signedInHere,
}: {
  readonly environment: EnvironmentPresentation;
  readonly signedInHere: MachineSignedInHere;
}) {
  const gt = useGT();
  const nowMs = useNowSecond();
  const [busy, setBusy] = useState(false);
  const { session } = signedInHere;
  const used = session.connected
    ? "connected now"
    : session.lastConnectedAt
      ? `used ${formatRelativeTimeLabel(session.lastConnectedAt, mSource, nowMs)}`
      : "not used yet";
  const signOut = async () => {
    const confirmed = await (requestConfirmDialog(
      `Sign ${environment.label} out of this ${thisMachineNoun()}? It stops showing this ${thisMachineNoun()}'s chats until it pairs again.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    await signedInHere.onSignOut(session.sessionId);
    setBusy(false);
  };
  return (
    <div className="flex min-h-9 items-center gap-3 py-1.5">
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          <T>
            Signed in to this <Var>{thisMachineNoun()}</Var>
          </T>
        </span>{" "}
        · {used}
      </span>
      <Button size="xs" variant="outline" disabled={busy} onClick={() => void signOut()}>
        {busy ? gt`Signing out…` : gt`Sign out`}
      </Button>
    </div>
  );
}

function AgentsSwitch({
  environment,
  agents,
}: {
  readonly environment: EnvironmentPresentation;
  readonly agents: AgentsOnMachine;
}) {
  const gt = useGT();
  const linkAgentsTo = useLinkAgentsTo();
  const unlink = useAtomCommand(peerLinkEnvironment.unlink, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const failed = (description: string) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not change what agents can do on ${{ label: environment.label }}`,
        description,
      }),
    );

  const change = async (next: boolean) => {
    if (busy) return;
    if (next) {
      if (environment.connection.phase !== "connected") {
        failed(`Connect to ${environment.label} first: turn on Show its chats and projects here.`);
        return;
      }
      setBusy(true);
      const problem = await linkAgentsTo({
        hostEnvironmentId: agents.hostEnvironmentId,
        target: {
          environmentId: environment.environmentId,
          label: environment.label,
          urls: connectionRoutes(environment.entry)
            .map(routeHttpBaseUrl)
            .filter((url): url is string => url !== null),
        },
      });
      setBusy(false);
      if (problem !== null) failed(problem);
      return;
    }
    const confirmed = await (requestConfirmDialog(
      `Stop agents here from running work on ${environment.label}?`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await unlink({
      environmentId: agents.hostEnvironmentId,
      input: { environmentId: environment.environmentId },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      failed(String(squashAtomCommandFailure(result)));
    }
  };

  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-3 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium text-foreground">
          <T>Agents here can run work there</T>
        </span>
        <span className="block text-2xs text-muted-foreground">
          <T>
            Each task asks for approval on <Var>{environment.label}</Var>.
          </T>
        </span>
      </span>
      <Switch
        size="sm"
        checked={agents.linked}
        disabled={busy || !agents.canChange}
        onCheckedChange={(next) => void change(next)}
        aria-label={gt`Agents here can run work on ${{ label: environment.label }}`}
      />
    </label>
  );
}
