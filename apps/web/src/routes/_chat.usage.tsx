import { useAtomValue } from "@effect/atom-react";
import { createFileRoute } from "@tanstack/react-router";
import type { EnvironmentId, UsageFleetAggregateResult } from "@t3tools/contracts";
import { formatCount, formatTokens, formatUsd, makeWindow } from "@t3tools/shared/usageFormat";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useLocale, Var, plural, part } from "gt-react";
import { ServerIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";

import { Badge } from "../components/ui/badge";
import { UsagePage } from "../components/usage/UsagePage";
import { readUsagePagePreferences } from "../components/usage/usagePagePreferences";
import { usageFleetAggregate } from "../rpc/commands";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useAtomCommand } from "../state/use-atom-command";
import { useUsage, type EnvironmentUsageStatus } from "../state/usage";

function FleetUsageStrip() {
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const preferences = readUsagePagePreferences();
  const [window] = useState(() =>
    makeWindow(preferences.windowDays, undefined, preferences.windowDays === 1 ? "hour" : "day"),
  );
  const { environments } = useUsage(window);
  const answeredEnvironments = environments.filter((entry) => entry.summary !== null);
  const hasMultipleEnvironments = environments.length > 1 && answeredEnvironments.length > 1;
  const targetEnvironmentId = localEnvironmentId ?? answeredEnvironments[0]?.environmentId ?? null;

  if (!hasMultipleEnvironments || targetEnvironmentId === null) {
    return null;
  }

  return (
    <FleetUsageStripConnected
      targetEnvironmentId={targetEnvironmentId}
      answeredEnvironments={answeredEnvironments}
    />
  );
}

function FleetUsageStripConnected({
  targetEnvironmentId,
  answeredEnvironments,
}: {
  readonly targetEnvironmentId: EnvironmentId;
  readonly answeredEnvironments: ReadonlyArray<EnvironmentUsageStatus>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const canAggregateFleet = useAtomValue(usageFleetAggregate.permissionAtom(targetEnvironmentId));
  const runFleetAggregate = useAtomCommand(usageFleetAggregate, { reportFailure: false });
  const executeFleetAggregate = useEffectEvent(runFleetAggregate);

  const [fleetResult, setFleetResult] = useState<{
    readonly key: string;
    readonly data: UsageFleetAggregateResult;
  } | null>(null);
  const [portalHost, setPortalHost] = useState<HTMLDivElement | null>(null);

  const requestKey = `${targetEnvironmentId}:${answeredEnvironments
    .map((entry) => `${entry.environmentId}:${entry.summary?.readAt ?? ""}`)
    .join("|")}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts a portal host inside the Usage modal container without modifying UsagePage
  useEffect(() => {
    let cancelled = false;
    let host: HTMLDivElement | null = null;
    let observer: MutationObserver | null = null;

    const attach = () => {
      if (cancelled || host !== null) return true;
      const container = document.querySelector<HTMLElement>("[data-app-modal] .max-w-5xl");
      if (container === null) return false;
      host = document.createElement("div");
      host.dataset.fleetUsageHost = "true";
      container.prepend(host);
      setPortalHost(host);
      return true;
    };

    if (!attach()) {
      observer = new MutationObserver(() => {
        if (attach() && observer !== null) {
          observer.disconnect();
          observer = null;
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      cancelled = true;
      observer?.disconnect();
      if (host !== null) {
        host.remove();
      }
      setPortalHost(null);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aggregates connected peer summaries over the fleet RPC when multi-machine data changes
  useEffect(() => {
    if (!canAggregateFleet) {
      return;
    }

    let cancelled = false;
    const localEntry = answeredEnvironments.find(
      (entry) => entry.environmentId === targetEnvironmentId,
    );
    const remoteEntries = answeredEnvironments.filter(
      (entry) => entry.environmentId !== targetEnvironmentId,
    );

    void executeFleetAggregate({
      environmentId: targetEnvironmentId,
      input: {
        ...(localEntry?.summary
          ? {
              local: {
                environmentId: localEntry.environmentId,
                label: localEntry.label,
                summary: localEntry.summary,
              },
            }
          : {}),
        remotes: remoteEntries.flatMap((entry) =>
          entry.summary === null
            ? []
            : [
                {
                  environmentId: entry.environmentId,
                  label: entry.label,
                  summary: entry.summary,
                },
              ],
        ),
      },
    }).then((result) => {
      if (cancelled) return;
      if (AsyncResult.isSuccess(result)) {
        setFleetResult({ key: requestKey, data: result.value });
      }
    });

    return () => {
      cancelled = true;
    };
  }, [answeredEnvironments, canAggregateFleet, requestKey, targetEnvironmentId]);

  if (portalHost === null || fleetResult === null) {
    return null;
  }

  const fleet = fleetResult.data;
  if (fleet.machines.length < 2) {
    return null;
  }

  const machineCountLabel = gt`${plural(
    { count: fleet.machines.length },
    {
      one: part`${{ formatted: formatCount(fleet.machines.length, locale) }} machine`,
      other: part`${{ formatted: formatCount(fleet.machines.length, locale) }} machines`,
    },
  )}`;

  return createPortal(
    <section
      aria-label={gt`Fleet Usage`}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card/50 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ServerIcon className="size-4 text-muted-foreground" aria-hidden />
          <h2 className="text-sm font-medium text-foreground">
            <T>Fleet Usage</T>
          </h2>
          <Badge size="sm" variant="secondary">
            {machineCountLabel}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground tabular-nums">
          <span>
            <T>
              Total cost:{" "}
              <Var>
                <strong className="font-medium text-foreground">
                  {formatUsd(fleet.costUsd, locale)}
                </strong>
              </Var>
            </T>
          </span>
          <span>
            <T>
              Tokens:{" "}
              <Var>
                <strong className="font-medium text-foreground">
                  {formatTokens(fleet.totalTokens)}
                </strong>
              </Var>
            </T>
          </span>
          <span>
            {gt`${plural(
              { count: fleet.sessions },
              {
                one: part`${{ formatted: formatCount(fleet.sessions, locale) }} session`,
                other: part`${{ formatted: formatCount(fleet.sessions, locale) }} sessions`,
              },
            )}`}
          </span>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {fleet.machines.map((machine) => (
          <div
            key={machine.environmentId}
            className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-background/60 px-3 py-2 text-xs"
          >
            <span className="min-w-0 truncate font-medium text-foreground">{machine.label}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">
              {formatUsd(machine.costUsd, locale)} · {formatTokens(machine.totalTokens)}
            </span>
          </div>
        ))}
      </div>
    </section>,
    portalHost,
  );
}

function UsageRoutePage() {
  return (
    <>
      <UsagePage />
      <FleetUsageStrip />
    </>
  );
}

export const Route = createFileRoute("/_chat/usage")({
  component: UsageRoutePage,
});
