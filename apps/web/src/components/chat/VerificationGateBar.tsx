import { type EnvironmentId } from "@t3tools/contracts";
import { type VerificationGatesConfig } from "@t3tools/contracts/settings";
import {
  buildVerificationGatePrompt,
  getEnabledVerificationGates,
} from "@t3tools/shared/verificationGates";
import { part, plural, T, useGT } from "gt-react";
import { BookOpenIcon, PlayIcon, ShieldCheckIcon } from "lucide-react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export interface VerificationGateBarProps {
  readonly verificationGates?: VerificationGatesConfig | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly onRunVerification: (prompt: string) => void;
  readonly onSyncToVault?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}

export function VerificationGateBar(props: VerificationGateBarProps) {
  if (props.verificationGates !== undefined) {
    return (
      <VerificationGateBarContent
        verificationGates={props.verificationGates}
        onRunVerification={props.onRunVerification}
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
      onRunVerification={props.onRunVerification}
      onSyncToVault={props.onSyncToVault}
      disabled={props.disabled}
    />
  );
}

function EnvironmentVerificationGateBar({
  environmentId,
  onRunVerification,
  onSyncToVault,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly onRunVerification: (prompt: string) => void;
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
      onRunVerification={onRunVerification}
      onSyncToVault={onSyncToVault}
      disabled={disabled}
    />
  );
}

function VerificationGateBarContent({
  verificationGates,
  onRunVerification,
  onSyncToVault,
  disabled = false,
}: {
  readonly verificationGates: VerificationGatesConfig;
  readonly onRunVerification: (prompt: string) => void;
  readonly onSyncToVault?: (() => void) | undefined;
  readonly disabled?: boolean | undefined;
}) {
  const gt = useGT();

  if (!verificationGates.enabled) {
    return null;
  }

  const enabledGates = getEnabledVerificationGates(verificationGates.commands);
  const count = enabledGates.length;
  if (count === 0) {
    return null;
  }

  const handleRunChecks = () => {
    const prompt = buildVerificationGatePrompt({
      gates: enabledGates,
      maxRetries: verificationGates.maxAutoFixRetries,
    });
    if (prompt.length > 0) {
      onRunVerification(prompt);
    }
  };

  return (
    <div
      data-slot="verification-gate-bar"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/35 px-2.5 py-1.5 text-xs"
    >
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

      <div className="flex items-center gap-1.5">
        {onSyncToVault ? (
          <Button size="xs" variant="ghost-muted" disabled={disabled} onClick={onSyncToVault}>
            <BookOpenIcon aria-hidden />
            <T>Sync Vault</T>
          </Button>
        ) : null}
        <Button size="xs" variant="outline" disabled={disabled} onClick={handleRunChecks}>
          <PlayIcon aria-hidden />
          <T>Run checks</T>
        </Button>
      </div>
    </div>
  );
}
