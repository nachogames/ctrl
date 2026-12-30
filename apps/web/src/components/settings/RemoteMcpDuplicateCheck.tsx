import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDisabledInventory } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { RemoteMcpServer } from "@t3tools/contracts/remoteMcp";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, useMessages, Var } from "gt-react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { findLikelyDuplicates, type DuplicateKind } from "./remoteMcpDuplicates";

const KIND_LABELS: Record<DuplicateKind, string> = {
  connectors: msg("connector"),
  mcpServers: msg("MCP server"),
};

const providerLabel = (provider: ServerProvider) => provider.displayName ?? provider.driver;

/**
 * Asks each agent that can list its own connectors whether it already has one
 * of these servers, so its tools would show up twice. Listing starts the agent
 * and its MCP servers, so this runs only when the user asks.
 */
export function RemoteMcpDuplicateCheck(props: {
  readonly environmentId: EnvironmentId;
  readonly servers: ReadonlyArray<RemoteMcpServer>;
}) {
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(props.environmentId)).filter(
    (provider) => provider.enabled && provider.supportsInventory === true,
  );
  const disabledByInstance = useEnvironmentSettings(
    props.environmentId,
    (settings) => settings.providerInstances,
  );

  return (
    <div className="grid gap-2 border-t px-4 py-3 text-xs sm:px-5">
      <p className="text-muted-foreground">
        <T>
          Agents that already have one of these servers in their own setup see its tools twice.
          Matches are a guess from the name and tool count, so check before switching anything off.
        </T>
      </p>
      {providers.length === 0 ? (
        <p className="text-muted-foreground">
          <T>None of this environment's agents can list their own connectors yet.</T>
        </p>
      ) : (
        providers.map((provider) => (
          <ProviderDuplicates
            key={provider.instanceId}
            environmentId={props.environmentId}
            provider={provider}
            servers={props.servers}
            disabled={disabledByInstance?.[provider.instanceId]?.disabledInventory}
          />
        ))
      )}
    </div>
  );
}

function ProviderDuplicates(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly servers: ReadonlyArray<RemoteMcpServer>;
  readonly disabled: ProviderDisabledInventory | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const label = providerLabel(props.provider);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(
    props.environmentId,
  );
  const query = useEnvironmentQuery(
    serverEnvironment.providerInventory({
      environmentId: props.environmentId,
      input: { instanceId: props.provider.instanceId },
    }),
  );

  if (query.data === null) {
    return query.error ? (
      <p className="text-destructive">
        {label}: {query.error}
      </p>
    ) : (
      <p className="flex items-center gap-2 text-muted-foreground">
        <Spinner size="xs" tone="muted" />
        <T>
          Checking <Var>{label}</Var>…
        </T>
      </p>
    );
  }

  const duplicates = findLikelyDuplicates(props.servers, query.data);
  if (duplicates.length === 0) {
    return (
      <p className="text-muted-foreground">
        <T>
          <Var>{label}</Var>: no duplicates found.
        </T>
      </p>
    );
  }
  return (
    <ul className="grid gap-2">
      {duplicates.map(({ kind, item, server, canDisable }) => {
        const enabledInT3 = !(props.disabled?.[kind] ?? []).includes(item.id);
        const kindLabel = m(KIND_LABELS[kind]);
        const toolCount =
          item.toolCount === undefined ? "" : ` ${gt`(${{ count: item.toolCount }} tools)`}`;
        return (
          <li key={`${kind}:${item.id}`} className="flex items-start justify-between gap-3">
            <span className="min-w-0">
              {canDisable ? (
                <T>
                  <Var>{label}</Var> also has the <Var>{kindLabel}</Var>{" "}
                  <strong>
                    <Var>{item.name}</Var>
                  </strong>
                  <Var>{toolCount}</Var>, which looks like{" "}
                  <strong>
                    <Var>{server.name}</Var>
                  </strong>
                  . Switch it off to have <Var>{label}</Var> use only the copy added here.
                </T>
              ) : (
                <T>
                  <Var>{label}</Var> also has the <Var>{kindLabel}</Var>{" "}
                  <strong>
                    <Var>{item.name}</Var>
                  </strong>
                  <Var>{toolCount}</Var>, which looks like{" "}
                  <strong>
                    <Var>{server.name}</Var>
                  </strong>
                  . <Var>{label}</Var> can't hide it from T3, so remove it from <Var>{label}</Var>
                  's own config to avoid duplicates.
                </T>
              )}
            </span>
            {canDisable && (
              <label className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                <T>In T3</T>
                <Switch
                  checked={enabledInT3}
                  aria-label={gt`Use ${{ label }}'s ${{ name: item.name }} in T3`}
                  onCheckedChange={async (checked) => {
                    const result = await persistProviderInstance({
                      operation: "set-inventory-item",
                      instanceId: props.provider.instanceId,
                      driver: props.provider.driver,
                      kind,
                      itemId: item.id,
                      enabledInT3: Boolean(checked),
                    });
                    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                      const error = squashAtomCommandFailure(result);
                      toastManager.add({
                        type: "error",
                        title: gt`Could not update ${{ label }}`,
                        description:
                          error instanceof Error ? error.message : gt`The settings update failed.`,
                      });
                    }
                  }}
                />
              </label>
            )}
          </li>
        );
      })}
    </ul>
  );
}
