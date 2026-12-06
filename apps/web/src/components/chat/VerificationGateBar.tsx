import {
  type EnvironmentId,
  type VerificationGateCommandResult,
  type VerificationGateCommandStatus,
  type VerificationGateRunInput,
  type VerificationGateRunResult,
} from "@t3tools/contracts";
import { type VerificationGatesConfig } from "@t3tools/contracts/settings";
import {
  buildVerificationGatePrompt,
  getEnabledVerificationGates,
} from "@t3tools/shared/verificationGates";
import { part, plural, T, useGT } from "gt-react";
import {
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ClockIcon,
  MinusCircleIcon,
  PlayIcon,
  SendIcon,
  ShieldCheckIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { recordVerificationRun } from "./verificationRunHistory";

const MAX_FAILURE_PREVIEW_CHARS = 4_000;

export interface VerificationGateBarProps {
  readonly verificationGates?: VerificationGatesConfig | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly onRunVerification: (prompt: string) => void;
  readonly onRunServerGates?:
    | ((input: VerificationGateRunInput) => Promise<VerificationGateRunResult | null>)
    | undefined;
  readonly onSyncToVault?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}

export function VerificationGateBar(props: VerificationGateBarProps) {
  if (props.verificationGates !== undefined) {
    return (
      <VerificationGateBarContent
        verificationGates={props.verificationGates}
        cwd={props.cwd}
        onRunVerification={props.onRunVerification}
        onRunServerGates={props.onRunServerGates}
        onSyncToVault={props.onSyncToVault}
        disabled={props.disabled}
      />
    );
  }

  return <ConnectedVerificationGateBar {...props} />;
}

function ConnectedVerificationGateBar(props: VerificationGateBarProps) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = props.environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return null;
  }

  return (
    <EnvironmentVerificationGateBar
      environmentId={resolvedEnvironmentId}
      cwd={props.cwd}
      onRunVerification={props.onRunVerification}
      onRunServerGates={props.onRunServerGates}
      onSyncToVault={props.onSyncToVault}
      disabled={props.disabled}
    />
  );
}

function EnvironmentVerificationGateBar({
  environmentId,
  cwd,
  onRunVerification,
  onRunServerGates,
  onSyncToVault,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | null | undefined;
  readonly onRunVerification: (prompt: string) => void;
  readonly onRunServerGates?:
    | ((input: VerificationGateRunInput) => Promise<VerificationGateRunResult | null>)
    | undefined;
  readonly onSyncToVault?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}) {
  const verificationGates = useEnvironmentSettings(
    environmentId,
    (settings) => settings.verificationGates,
  );

  return (
    <VerificationGateBarContent
      verificationGates={verificationGates}
      cwd={cwd}
      onRunVerification={onRunVerification}
      onRunServerGates={onRunServerGates}
      onSyncToVault={onSyncToVault}
      disabled={disabled}
    />
  );
}

function formatGateDuration(durationMs: number): string {
  if (durationMs < 1_000) {
    return `${Math.max(0, Math.round(durationMs))}ms`;
  }
  return `${(durationMs / 1_000).toFixed(1)}s`;
}

function getStatusBadgeVariant(
  status: VerificationGateCommandStatus,
): "success" | "error" | "warning" | "secondary" {
  switch (status) {
    case "passed":
      return "success";
    case "failed":
      return "error";
    case "timed_out":
      return "warning";
    case "skipped":
      return "secondary";
  }
}

function renderStatusIcon(status: VerificationGateCommandStatus) {
  switch (status) {
    case "passed":
      return <CheckCircle2Icon aria-hidden />;
    case "failed":
      return <XCircleIcon aria-hidden />;
    case "timed_out":
      return <ClockIcon aria-hidden />;
    case "skipped":
      return <MinusCircleIcon aria-hidden />;
  }
}

function getStatusLabel(
  status: VerificationGateCommandStatus,
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "passed":
      return gt`passed`;
    case "failed":
      return gt`failed`;
    case "timed_out":
      return gt`timed out`;
    case "skipped":
      return gt`skipped`;
  }
}

function formatFailingGateOutput(
  failingResults: ReadonlyArray<VerificationGateCommandResult>,
): string {
  if (failingResults.length === 0) {
    return "";
  }
  const combined = failingResults
    .map((entry) => {
      const statusDetail =
        entry.status === "timed_out"
          ? "timed out"
          : `exited with code ${entry.exitCode ?? "unknown"}`;
      const header = `[${entry.label}] (${entry.command}) ${statusDetail}`;
      const trimmedOutput = entry.output.trim();
      return trimmedOutput.length > 0 ? `${header}\n${trimmedOutput}` : header;
    })
    .join("\n\n");

  if (combined.length <= MAX_FAILURE_PREVIEW_CHARS) {
    return combined;
  }
  return combined.slice(combined.length - MAX_FAILURE_PREVIEW_CHARS);
}

function VerificationGateBarContent({
  verificationGates,
  cwd,
  onRunVerification,
  onRunServerGates,
  onSyncToVault,
  disabled = false,
}: {
  readonly verificationGates: VerificationGatesConfig;
  readonly cwd?: string | null | undefined;
  readonly onRunVerification: (prompt: string) => void;
  readonly onRunServerGates?:
    | ((input: VerificationGateRunInput) => Promise<VerificationGateRunResult | null>)
    | undefined;
  readonly onSyncToVault?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}) {
  const gt = useGT();
  const [isRunningServerGates, setIsRunningServerGates] = useState(false);
  const [runResult, setRunResult] = useState<VerificationGateRunResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [outputOpen, setOutputOpen] = useState(false);

  if (!verificationGates.enabled) {
    return null;
  }

  const enabledGates = getEnabledVerificationGates(verificationGates.commands);
  const count = enabledGates.length;
  if (count === 0) {
    return null;
  }

  const trimmedCwd = cwd?.trim() ?? "";
  const canRunServerGates = trimmedCwd.length > 0 && onRunServerGates !== undefined;
  const isActionDisabled = disabled || isRunningServerGates;

  const handleSendToAgent = () => {
    const prompt = buildVerificationGatePrompt({
      gates: enabledGates,
      maxRetries: verificationGates.maxAutoFixRetries,
    });
    if (prompt.length > 0) {
      onRunVerification(prompt);
    }
  };

  const handleRunServerChecks = () => {
    if (!canRunServerGates || isRunningServerGates) {
      return;
    }
    setIsRunningServerGates(true);
    setRunError(null);
    void onRunServerGates({
      cwd: trimmedCwd,
      commands: enabledGates,
    }).then(
      (result) => {
        setIsRunningServerGates(false);
        if (result !== null) {
          recordVerificationRun(result);
          setRunResult(result);
          setOutputOpen(!result.passed);
        }
      },
      (error: unknown) => {
        setIsRunningServerGates(false);
        setRunError(
          error instanceof Error ? error.message : gt`Failed to run verification checks.`,
        );
      },
    );
  };

  const failingResults =
    runResult !== null
      ? runResult.results.filter(
          (entry) => entry.status === "failed" || entry.status === "timed_out",
        )
      : [];
  const failedOutput = formatFailingGateOutput(failingResults);
  const failingVisualDiffs = failingResults.filter(
    (entry): entry is VerificationGateCommandResult & { readonly diffImageDataUrl: string } =>
      typeof entry.diffImageDataUrl === "string" && entry.diffImageDataUrl.length > 0,
  );

  const handleFixFailures = () => {
    const prompt = buildVerificationGatePrompt({
      gates: enabledGates,
      maxRetries: verificationGates.maxAutoFixRetries,
      failedOutput: failedOutput.length > 0 ? failedOutput : undefined,
    });
    if (prompt.length > 0) {
      onRunVerification(prompt);
    }
  };

  return (
    <div
      data-slot="verification-gate-bar"
      className="flex flex-col gap-2 rounded-xl border border-border/70 bg-muted/35 px-2.5 py-1.5 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheckIcon className="size-3.5 shrink-0 text-success-foreground" aria-hidden />
          <span className="font-medium text-foreground">
            <T>Verify &amp; Fix</T>
          </span>
          <Badge variant="secondary" size="sm">
            {gt`${plural(
              { count },
              {
                one: part`${{ count }} gate`,
                other: part`${{ count }} gates`,
              },
            )}`}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onSyncToVault ? (
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={isActionDisabled}
              onClick={onSyncToVault}
            >
              <BookOpenIcon aria-hidden />
              <T>Sync Vault</T>
            </Button>
          ) : null}
          {canRunServerGates ? (
            <>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={isActionDisabled}
                onClick={handleSendToAgent}
              >
                <SendIcon aria-hidden />
                <T>Send to agent</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={isActionDisabled}
                onClick={handleRunServerChecks}
              >
                <PlayIcon aria-hidden />
                {isRunningServerGates ? <T>Running...</T> : <T>Run checks</T>}
              </Button>
              {failingResults.length > 0 ? (
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={isActionDisabled}
                  onClick={handleFixFailures}
                >
                  <WrenchIcon aria-hidden />
                  <T>Fix failures</T>
                </Button>
              ) : null}
            </>
          ) : (
            <Button size="xs" variant="outline" disabled={disabled} onClick={handleSendToAgent}>
              <PlayIcon aria-hidden />
              <T>Run checks</T>
            </Button>
          )}
        </div>
      </div>

      {runError !== null ? (
        <div className="text-2xs text-destructive-foreground">{runError}</div>
      ) : null}

      {runResult !== null && runResult.results.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {runResult.results.map((gateResult) => (
            <Badge key={gateResult.id} variant={getStatusBadgeVariant(gateResult.status)} size="sm">
              {renderStatusIcon(gateResult.status)}
              <span>{gateResult.label}</span>
              <span>{getStatusLabel(gateResult.status, gt)}</span>
              <span>{formatGateDuration(gateResult.durationMs)}</span>
            </Badge>
          ))}
        </div>
      ) : null}

      {failingResults.length > 0 && failedOutput.length > 0 ? (
        <Collapsible open={outputOpen} onOpenChange={setOutputOpen}>
          <CollapsibleTrigger className="flex items-center gap-1 text-2xs font-medium text-muted-foreground hover:text-foreground">
            <ChevronDownIcon
              className={
                outputOpen
                  ? "size-3 rotate-180 transition-transform"
                  : "size-3 transition-transform"
              }
              aria-hidden
            />
            {outputOpen ? <T>Hide failure output</T> : <T>Show failure output</T>}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg border border-border/60 bg-background/80 p-2 font-mono text-2xs whitespace-pre-wrap break-words text-foreground">
              {failedOutput}
            </pre>
            {failingVisualDiffs.map((result) => (
              <div key={result.id} className="mt-2 space-y-1">
                <img
                  src={result.diffImageDataUrl}
                  alt={gt`Visual diff overlay for ${{ label: result.label }}`}
                  className="mt-2 max-h-64 w-auto rounded border border-border object-contain"
                />
                {result.diffImagePath ? (
                  <div className="font-mono text-2xs text-muted-foreground">
                    {result.diffImagePath}
                  </div>
                ) : null}
              </div>
            ))}
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}
