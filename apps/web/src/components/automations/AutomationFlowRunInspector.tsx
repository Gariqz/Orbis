import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type AutomationFlow,
  type AutomationFlowRun,
  type AutomationFlowStatus,
  type AutomationFlowStepKind,
  type AutomationFlowStepRun,
  type AutomationFlowStepRunStatus,
  type EnvironmentId,
  type TimestampFormat,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { m as standaloneMessages } from "../../i18n/messages";
import { automationFlowsApproveStep } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export const FLOW_STATUS_LABELS: Readonly<Record<AutomationFlowStatus, Msg | string>> = {
  ok: msg({ context: "automation workflow run status" })`Completed`,
  error: msg({ context: "automation workflow run status" })`Error`,
  stopped: msg({ context: "automation workflow run status" })`Stopped`,
  waiting_approval: msg({ context: "automation workflow run status" })`Waiting approval`,
  running: msg({ context: "automation workflow run status" })`Running`,
  dry_run: msg({ context: "automation workflow run status" })`Dry run`,
};

const STEP_RUN_STATUS_LABELS: Readonly<Record<AutomationFlowStepRunStatus, Msg | string>> = {
  ok: msg({ context: "automation step run status" })`OK`,
  error: msg({ context: "automation step run status" })`Error`,
  skipped: msg({ context: "automation step run status" })`Skipped`,
  waiting_approval: msg({ context: "automation step run status" })`Waiting approval`,
  running: msg({ context: "automation step run status" })`Running`,
  dry_run: msg({ context: "automation step run status" })`Dry run`,
};

export const STEP_KIND_LABELS: Readonly<Record<AutomationFlowStepKind, Msg | string>> = {
  condition: msg("Condition"),
  ai_agent: msg("AI Agent"),
  send_message: msg("Send Message"),
  obsidian_note: msg("Obsidian Note"),
  http_request: msg("HTTP Request"),
  shell_cmd: msg("Shell Command"),
  browser_task: msg("Browser Task"),
  approval_gate: msg("Approval Gate"),
};

export function flowStatusBadgeVariant(
  status: AutomationFlowStatus | AutomationFlowStepRunStatus,
): "success" | "error" | "warning" | "info" | "secondary" | "outline" {
  switch (status) {
    case "ok":
      return "success";
    case "error":
      return "error";
    case "stopped":
    case "waiting_approval":
      return "warning";
    case "running":
      return "info";
    case "dry_run":
      return "secondary";
    case "skipped":
      return "outline";
  }
}

export interface AutomationFlowRunInspectorProps {
  readonly environmentId: EnvironmentId;
  readonly flows: ReadonlyArray<AutomationFlow>;
  readonly runs: ReadonlyArray<AutomationFlowRun>;
  readonly stepRunsByRunId: Readonly<Record<string, ReadonlyArray<AutomationFlowStepRun>>>;
  readonly selectedFlowId: string | null;
  readonly onSelectFlowId: (flowId: string | null) => void;
  readonly loading: boolean;
  readonly onRefresh: () => void | Promise<void>;
  readonly timestampFormat: TimestampFormat;
}

export function AutomationFlowRunInspector({
  environmentId,
  flows,
  runs,
  stepRunsByRunId,
  selectedFlowId,
  onSelectFlowId,
  loading,
  onRefresh,
  timestampFormat,
}: AutomationFlowRunInspectorProps) {
  const gt = useGT();
  const m = useMessages();

  const canApproveStep = useAtomValue(automationFlowsApproveStep.permissionAtom(environmentId));
  const runApproveStep = useAtomCommand(automationFlowsApproveStep, {
    reportFailure: false,
  });

  const [toggledRunIds, setToggledRunIds] = useState<Readonly<Record<string, boolean>>>({});
  const [busyStepKey, setBusyStepKey] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [approvalNotice, setApprovalNotice] = useState<string | null>(null);

  const flowNameById = new Map<string, string>();
  for (const flow of flows) {
    flowNameById.set(flow.id, flow.name);
  }

  const filteredRuns =
    selectedFlowId === null ? runs : runs.filter((run) => run.flowId === selectedFlowId);

  const toggleRunExpanded = (runId: string, currentlyExpanded: boolean) => {
    setToggledRunIds((prev) => ({
      ...prev,
      [runId]: !currentlyExpanded,
    }));
  };

  const handleApproveStep = async (runId: string, stepId: string, approved: boolean) => {
    if (!canApproveStep || busyStepKey !== null) return;
    const key = `${runId}:${stepId}`;
    setBusyStepKey(key);
    setApprovalError(null);
    setApprovalNotice(null);

    const result = await runApproveStep({
      environmentId,
      input: {
        runId,
        stepId,
        approved,
      },
    });
    setBusyStepKey(null);

    if (result._tag === "Success") {
      setApprovalNotice(
        approved
          ? result.value.resumed
            ? gt`Step approved and workflow resumed.`
            : gt`Step approved.`
          : gt`Step rejected and workflow stopped.`,
      );
      await onRefresh();
      return;
    }

    const failure = squashAtomCommandFailure(result);
    setApprovalError(
      (failure instanceof Error
        ? (thrownErrorMessage(failure, standaloneMessages) ?? failure.message)
        : null) ?? gt`Failed to submit step approval.`,
    );
  };

  const selectedFlowName =
    selectedFlowId === null
      ? gt`All workflows`
      : (flowNameById.get(selectedFlowId) ?? selectedFlowId);

  return (
    <section
      id="automation-flow-run-inspector"
      aria-labelledby="automation-flow-run-inspector-heading"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ActivityIcon className="size-4 text-muted-foreground" aria-hidden />
          <h3
            id="automation-flow-run-inspector-heading"
            className="text-sm font-semibold text-foreground"
          >
            <T>Run Inspector</T>
          </h3>
          <Badge variant="outline" size="sm">
            {filteredRuns.length}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-52">
            <Select
              value={selectedFlowId ?? "__all__"}
              onValueChange={(value) => {
                if (!value || value === "__all__") {
                  onSelectFlowId(null);
                } else {
                  onSelectFlowId(value);
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Filter runs by workflow`}>
                <SelectValue>{selectedFlowName}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="__all__">
                  <T>All workflows</T>
                </SelectItem>
                {flows.map((flow) => (
                  <SelectItem key={flow.id} value={flow.id}>
                    {flow.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          {selectedFlowId !== null ? (
            <Button size="xs" variant="ghost-muted" onClick={() => onSelectFlowId(null)}>
              <T>Clear filter</T>
            </Button>
          ) : null}

          <Button size="xs" variant="outline" disabled={loading} onClick={() => void onRefresh()}>
            <RefreshCwIcon className="size-3" aria-hidden />
            {loading ? <T>Refreshing…</T> : <T>Refresh</T>}
          </Button>
        </div>
      </div>

      {approvalError ? (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>Approval failed</T>
          </AlertTitle>
          <AlertDescription>{approvalError}</AlertDescription>
        </Alert>
      ) : null}

      {approvalNotice ? (
        <Alert variant="info" size="compact">
          <AlertDescription>{approvalNotice}</AlertDescription>
          <AlertAction>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss notice`}
              onClick={() => setApprovalNotice(null)}
            >
              <XIcon aria-hidden />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {filteredRuns.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border/70 bg-muted/15 px-4 py-6 text-center text-xs text-muted-foreground">
          {loading ? (
            <T>Loading workflow runs…</T>
          ) : selectedFlowId !== null ? (
            <T>No runs recorded for this workflow yet. Use Dry Run or Run Now to test it.</T>
          ) : (
            <T>No workflow runs recorded yet.</T>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredRuns.map((run, index) => {
            const stepRuns = stepRunsByRunId[run.id] ?? [];
            const defaultExpanded =
              index === 0 || run.status === "waiting_approval" || run.status === "error";
            const isExpanded = toggledRunIds[run.id] ?? defaultExpanded;
            const flowName = flowNameById.get(run.flowId) ?? run.flowId;

            return (
              <div
                key={run.id}
                className="space-y-3 rounded-xl border border-border/70 bg-card/60 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-expanded={isExpanded}
                      aria-label={
                        isExpanded
                          ? gt`Collapse run steps for ${{ name: flowName }}`
                          : gt`Expand run steps for ${{ name: flowName }}`
                      }
                      onClick={() => toggleRunExpanded(run.id, isExpanded)}
                    >
                      {isExpanded ? (
                        <ChevronDownIcon className="size-3.5" aria-hidden />
                      ) : (
                        <ChevronRightIcon className="size-3.5" aria-hidden />
                      )}
                    </Button>
                    <span className="truncate text-sm font-medium text-foreground">{flowName}</span>
                    <Badge variant={flowStatusBadgeVariant(run.status)} size="sm">
                      {m(FLOW_STATUS_LABELS[run.status])}
                    </Badge>
                    {run.dryRun ? (
                      <Badge variant="outline" size="sm">
                        <T>Dry run</T>
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                    <span className="font-mono tabular-nums">
                      {formatDateTimeTimestamp(run.startedAt, timestampFormat)}
                    </span>
                  </div>
                </div>

                {run.errorMessage ? (
                  <Alert variant="error" size="compact">
                    <AlertTriangleIcon aria-hidden />
                    <AlertDescription>{run.errorMessage}</AlertDescription>
                  </Alert>
                ) : null}

                {isExpanded ? (
                  stepRuns.length === 0 ? (
                    <p className="pl-7 text-xs text-muted-foreground">
                      <T>No step execution details recorded for this run.</T>
                    </p>
                  ) : (
                    <div className="space-y-0 pl-2">
                      {stepRuns.map((stepRun, stepIndex) => {
                        const isWaiting = stepRun.status === "waiting_approval";
                        const isBusy = busyStepKey === `${run.id}:${stepRun.stepId}`;

                        return (
                          <div key={stepRun.id}>
                            {stepIndex > 0 ? (
                              <div className="flex pl-4">
                                <div className="h-3 w-px bg-border" aria-hidden />
                              </div>
                            ) : null}
                            <div className="space-y-2 rounded-lg border border-border/60 bg-background/70 p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-xs font-medium text-foreground">
                                    {stepRun.stepId}
                                  </span>
                                  <Badge variant="secondary" size="sm">
                                    {m(STEP_KIND_LABELS[stepRun.stepKind])}
                                  </Badge>
                                  <Badge variant={flowStatusBadgeVariant(stepRun.status)} size="sm">
                                    {m(STEP_RUN_STATUS_LABELS[stepRun.status])}
                                  </Badge>
                                </div>

                                <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                                  <T>
                                    <Var>{stepRun.durationMs}</Var> ms
                                  </T>
                                </span>
                              </div>

                              {stepRun.outputText.trim().length > 0 ? (
                                <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border/50 bg-muted/25 px-2.5 py-2 font-mono text-2xs leading-relaxed text-foreground/90">
                                  {stepRun.outputText}
                                </pre>
                              ) : null}

                              {isWaiting ? (
                                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2">
                                  <span className="text-xs text-muted-foreground">
                                    {canApproveStep ? (
                                      <T>This step requires your approval to continue.</T>
                                    ) : (
                                      <T>
                                        Operate permission is required to approve or reject steps.
                                      </T>
                                    )}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <Button
                                      size="xs"
                                      variant="default"
                                      disabled={!canApproveStep || busyStepKey !== null}
                                      onClick={() =>
                                        void handleApproveStep(run.id, stepRun.stepId, true)
                                      }
                                    >
                                      <CheckIcon className="size-3" aria-hidden />
                                      {isBusy ? <T>Submitting…</T> : <T>Approve</T>}
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="outline"
                                      disabled={!canApproveStep || busyStepKey !== null}
                                      onClick={() =>
                                        void handleApproveStep(run.id, stepRun.stepId, false)
                                      }
                                    >
                                      <XIcon className="size-3" aria-hidden />
                                      <T>Reject</T>
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
