import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type AutomationFlow,
  type AutomationFlowRun,
  type AutomationFlowStepRun,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  STARTER_AUTOMATION_FLOWS,
  type AutomationFlowStarterTemplate,
} from "@t3tools/shared/automationFlows";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BotIcon,
  Edit3Icon,
  FlaskConicalIcon,
  GitBranchIcon,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import {
  CODING_AUTOPILOT_PLAYBOOKS,
  type CodingAutopilotPlaybook,
} from "@t3tools/shared/sentryAutopilot";

import { useClientSettings } from "../../hooks/useSettings";
import { m as standaloneMessages } from "../../i18n/messages";
import { usePrimaryEnvironmentId } from "../../state/environments";
import {
  automationFlowsDelete,
  automationFlowsGenerateFromPrompt,
  automationFlowsList,
  automationFlowsRunNow,
  automationFlowsRunsList,
  automationFlowsSetEnabled,
  automationFlowsUpsert,
} from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import {
  AutomationFlowEditor,
  describeTriggerSummary,
  TRIGGER_KIND_LABELS,
  type AutomationFlowEditorDraft,
} from "./AutomationFlowEditor";
import {
  AutomationFlowRunInspector,
  FLOW_STATUS_LABELS,
  flowStatusBadgeVariant,
} from "./AutomationFlowRunInspector";

const ACTIVE_RUN_POLL_INTERVAL_MS = 3_000;

function extractFailureMessage(failure: unknown, fallback: string): string {
  if (failure instanceof Error) {
    return thrownErrorMessage(failure, standaloneMessages) ?? failure.message;
  }
  return fallback;
}

function createBlankDraft(): AutomationFlowEditorDraft {
  return {
    name: "",
    description: "",
    enabled: true,
    trigger: {
      kind: "schedule",
      cronExpression: "0 9 * * *",
    },
    steps: [
      {
        id: "step_1_ai",
        label: standaloneMessages(msg("Orbis AI Step")),
        kind: "ai_agent",
        promptTemplate: "Summarize today's context: {{trigger}}",
        projectId: null,
        useObsidianMemory: true,
      },
    ],
  };
}

function draftFromTemplate(template: AutomationFlowStarterTemplate): AutomationFlowEditorDraft {
  return {
    name: template.name,
    description: template.description,
    enabled: true,
    trigger: template.trigger,
    steps: template.steps,
  };
}

function draftFromFlow(flow: AutomationFlow): AutomationFlowEditorDraft {
  return {
    id: flow.id,
    name: flow.name,
    description: flow.description,
    enabled: flow.enabled,
    trigger: flow.trigger,
    steps: flow.steps,
  };
}

export function AutomationFlowStudio({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return (
      <SettingsSection
        id="automation-flow-studio"
        title={gt`Workflows`}
        icon={<WorkflowIcon className="size-4" aria-hidden />}
      >
        <SettingsRow
          title={gt`Workflows unavailable`}
          description={gt`Connect an environment to build, run, and inspect visual automation workflows.`}
        />
      </SettingsSection>
    );
  }

  return <AutomationFlowStudioContent environmentId={resolvedEnvironmentId} />;
}

function AutomationFlowStudioContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const studioId = useId();
  const clientSettings = useClientSettings();
  const timestampFormat = clientSettings.timestampFormat;

  const canListFlows = useAtomValue(automationFlowsList.permissionAtom(environmentId));
  const canUpsertFlow = useAtomValue(automationFlowsUpsert.permissionAtom(environmentId));
  const canDeleteFlow = useAtomValue(automationFlowsDelete.permissionAtom(environmentId));
  const canSetEnabled = useAtomValue(automationFlowsSetEnabled.permissionAtom(environmentId));
  const canRunNow = useAtomValue(automationFlowsRunNow.permissionAtom(environmentId));
  const canGenerate = useAtomValue(automationFlowsGenerateFromPrompt.permissionAtom(environmentId));
  const canListRuns = useAtomValue(automationFlowsRunsList.permissionAtom(environmentId));

  const fetchFlows = useAtomCommand(automationFlowsList, {
    reportFailure: false,
  });
  const upsertFlow = useAtomCommand(automationFlowsUpsert, {
    reportFailure: false,
  });
  const deleteFlow = useAtomCommand(automationFlowsDelete, {
    reportFailure: false,
  });
  const setFlowEnabled = useAtomCommand(automationFlowsSetEnabled, {
    reportFailure: false,
  });
  const runFlowNow = useAtomCommand(automationFlowsRunNow, {
    reportFailure: false,
  });
  const generateFromPrompt = useAtomCommand(automationFlowsGenerateFromPrompt, {
    reportFailure: false,
  });
  const fetchRuns = useAtomCommand(automationFlowsRunsList, {
    reportFailure: false,
  });

  const [prompt, setPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [flows, setFlows] = useState<ReadonlyArray<AutomationFlow>>([]);
  const [runs, setRuns] = useState<ReadonlyArray<AutomationFlowRun>>([]);
  const [stepRunsByRunId, setStepRunsByRunId] = useState<
    Readonly<Record<string, ReadonlyArray<AutomationFlowStepRun>>>
  >({});
  const [loading, setLoading] = useState(false);
  const [editingDraft, setEditingDraft] = useState<AutomationFlowEditorDraft | null>(null);
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const [editorBusyAction, setEditorBusyAction] = useState<"save" | "dry_run" | "run" | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [busyFlowId, setBusyFlowId] = useState<string | null>(null);
  const [busyPlaybookId, setBusyPlaybookId] = useState<string | null>(null);
  const [inspectorFlowId, setInspectorFlowId] = useState<string | null>(null);
  const [studioError, setStudioError] = useState<string | null>(null);
  const [studioNotice, setStudioNotice] = useState<string | null>(null);

  const loadStudioData = async () => {
    if (!canListFlows && !canListRuns) return;
    setLoading(true);
    setStudioError(null);

    if (canListFlows) {
      const flowsResult = await fetchFlows({ environmentId, input: {} });
      if (flowsResult._tag === "Success") {
        setFlows(flowsResult.value.flows);
      } else {
        setStudioError(
          extractFailureMessage(
            squashAtomCommandFailure(flowsResult),
            gt`Failed to load workflows.`,
          ),
        );
      }
    }

    if (canListRuns) {
      const runsResult = await fetchRuns({ environmentId, input: { limit: 40 } });
      if (runsResult._tag === "Success") {
        setRuns(runsResult.value.runs);
        setStepRunsByRunId(runsResult.value.stepRunsByRunId);
      } else {
        setStudioError(
          extractFailureMessage(
            squashAtomCommandFailure(runsResult),
            gt`Failed to load workflow runs.`,
          ),
        );
      }
    }

    setLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads saved automation workflows and recent runs when mounting or switching environment.
  useEffect(() => {
    if (!canListFlows && !canListRuns) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      if (canListFlows) {
        const flowsResult = await fetchFlows({ environmentId, input: {} });
        if (cancelled) return;
        if (flowsResult._tag === "Success") {
          setFlows(flowsResult.value.flows);
          setStudioError(null);
        } else {
          setStudioError(
            extractFailureMessage(
              squashAtomCommandFailure(flowsResult),
              gt`Failed to load workflows.`,
            ),
          );
        }
      }

      if (canListRuns) {
        const runsResult = await fetchRuns({ environmentId, input: { limit: 40 } });
        if (cancelled) return;
        if (runsResult._tag === "Success") {
          setRuns(runsResult.value.runs);
          setStepRunsByRunId(runsResult.value.stepRunsByRunId);
        } else {
          setStudioError(
            extractFailureMessage(
              squashAtomCommandFailure(runsResult),
              gt`Failed to load workflow runs.`,
            ),
          );
        }
      }

      if (!cancelled) {
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canListFlows, canListRuns, environmentId, fetchFlows, fetchRuns, gt]);

  const hasRunningRun = canListRuns && runs.some((run) => run.status === "running");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls active automation runs every 3 s via an external interval timer only while at least one run is in the running state.
  useEffect(() => {
    if (!hasRunningRun) return;
    let cancelled = false;
    let inFlight = false;

    const pollActiveRuns = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      const runsResult = await fetchRuns({ environmentId, input: { limit: 40 } });
      if (cancelled) return;
      if (runsResult._tag === "Success") {
        setRuns(runsResult.value.runs);
        setStepRunsByRunId(runsResult.value.stepRunsByRunId);
      }
      if (canListFlows) {
        const flowsResult = await fetchFlows({ environmentId, input: {} });
        if (cancelled) return;
        if (flowsResult._tag === "Success") {
          setFlows(flowsResult.value.flows);
        }
      }
    };

    const intervalId = window.setInterval(() => {
      void pollActiveRuns().finally(() => {
        inFlight = false;
      });
    }, ACTIVE_RUN_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [canListFlows, environmentId, fetchFlows, fetchRuns, hasRunningRun]);

  const openEditorWithDraft = (draft: AutomationFlowEditorDraft) => {
    setEditorError(null);
    setEditingDraft(draft);
    setEditorSessionKey((prev) => prev + 1);
  };

  const handleGenerateFromPrompt = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = prompt.trim();
    if (!canGenerate || generating || trimmed.length === 0) return;

    setGenerating(true);
    setStudioError(null);
    setStudioNotice(null);

    const result = await generateFromPrompt({
      environmentId,
      input: { prompt: trimmed },
    });
    setGenerating(false);

    if (result._tag === "Success") {
      openEditorWithDraft({
        name: result.value.draft.name,
        description: result.value.draft.description,
        enabled: true,
        trigger: result.value.draft.trigger,
        steps: result.value.draft.steps,
        usedFallback: result.value.usedFallback,
      });
      return;
    }

    setStudioError(
      extractFailureMessage(
        squashAtomCommandFailure(result),
        gt`Failed to build workflow from prompt.`,
      ),
    );
  };

  const persistDraft = async (draft: AutomationFlowEditorDraft): Promise<AutomationFlow | null> => {
    if (!canUpsertFlow) return null;
    const result = await upsertFlow({
      environmentId,
      input: {
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        description: draft.description,
        enabled: draft.enabled,
        trigger: draft.trigger,
        steps: draft.steps,
      },
    });
    if (result._tag === "Success") {
      return result.value.flow;
    }
    setEditorError(
      extractFailureMessage(squashAtomCommandFailure(result), gt`Failed to save workflow.`),
    );
    return null;
  };

  const executeRunForFlow = async (flowId: string, dryRun: boolean): Promise<boolean> => {
    if (!canRunNow) return false;
    const result = await runFlowNow({
      environmentId,
      input: {
        flowId,
        dryRun,
      },
    });

    if (result._tag === "Success") {
      const { run, stepRuns } = result.value;
      setRuns((prev) => [run, ...prev.filter((candidate) => candidate.id !== run.id)]);
      setStepRunsByRunId((prev) => ({
        ...prev,
        [run.id]: stepRuns,
      }));
      setInspectorFlowId(flowId);
      setStudioNotice(
        dryRun
          ? gt`Dry run finished with status: ${{ status: m(FLOW_STATUS_LABELS[run.status]) }}.`
          : gt`Workflow run finished with status: ${{ status: m(FLOW_STATUS_LABELS[run.status]) }}.`,
      );
      await loadStudioData();
      return true;
    }

    const message = extractFailureMessage(
      squashAtomCommandFailure(result),
      dryRun ? gt`Dry run failed.` : gt`Workflow run failed.`,
    );
    setEditorError(message);
    setStudioError(message);
    return false;
  };

  const handleEditorSave = async (draft: AutomationFlowEditorDraft) => {
    if (!canUpsertFlow || editorBusyAction !== null) return;
    setEditorBusyAction("save");
    setEditorError(null);
    setStudioNotice(null);

    const saved = await persistDraft(draft);
    setEditorBusyAction(null);
    if (!saved) return;

    setEditingDraft(null);
    setStudioNotice(gt`Saved workflow "${{ name: saved.name }}".`);
    await loadStudioData();
  };

  const handleEditorRun = async (draft: AutomationFlowEditorDraft, dryRun: boolean) => {
    if (!canUpsertFlow || !canRunNow || editorBusyAction !== null) return;
    setEditorBusyAction(dryRun ? "dry_run" : "run");
    setEditorError(null);
    setStudioNotice(null);

    const saved = await persistDraft(draft);
    if (!saved) {
      setEditorBusyAction(null);
      return;
    }

    setEditingDraft(draftFromFlow(saved));
    await executeRunForFlow(saved.id, dryRun);
    setEditorBusyAction(null);
  };

  const handleToggleEnabled = async (flow: AutomationFlow, enabled: boolean) => {
    if (!canSetEnabled || busyFlowId !== null) return;
    setBusyFlowId(flow.id);
    setStudioError(null);

    const result = await setFlowEnabled({
      environmentId,
      input: { id: flow.id, enabled },
    });
    setBusyFlowId(null);

    if (result._tag === "Success") {
      setFlows((prev) =>
        prev.map((candidate) =>
          candidate.id === result.value.flow.id ? result.value.flow : candidate,
        ),
      );
      return;
    }

    setStudioError(
      extractFailureMessage(
        squashAtomCommandFailure(result),
        gt`Failed to update workflow status.`,
      ),
    );
  };

  const handleFlowCardRun = async (flow: AutomationFlow, dryRun: boolean) => {
    if (!canRunNow || busyFlowId !== null) return;
    setBusyFlowId(flow.id);
    setStudioError(null);
    setStudioNotice(null);
    await executeRunForFlow(flow.id, dryRun);
    setBusyFlowId(null);
  };

  const handleDeleteFlow = async (flow: AutomationFlow) => {
    if (!canDeleteFlow || busyFlowId !== null) return;
    setBusyFlowId(flow.id);
    setStudioError(null);
    setStudioNotice(null);

    const result = await deleteFlow({
      environmentId,
      input: { id: flow.id },
    });
    setBusyFlowId(null);

    if (result._tag === "Success") {
      if (editingDraft?.id === flow.id) {
        setEditingDraft(null);
      }
      if (inspectorFlowId === flow.id) {
        setInspectorFlowId(null);
      }
      setStudioNotice(gt`Deleted workflow "${{ name: flow.name }}".`);
      await loadStudioData();
      return;
    }

    setStudioError(
      extractFailureMessage(squashAtomCommandFailure(result), gt`Failed to delete workflow.`),
    );
  };

  const handleQuickCreatePlaybook = async (playbook: CodingAutopilotPlaybook) => {
    if (!canUpsertFlow || busyPlaybookId !== null) return;
    setBusyPlaybookId(playbook.id);
    setStudioError(null);
    setStudioNotice(null);

    const result = await upsertFlow({
      environmentId,
      input: {
        name: playbook.name,
        description: playbook.description,
        enabled: true,
        trigger: playbook.trigger,
        steps: playbook.steps,
      },
    });
    setBusyPlaybookId(null);

    if (result._tag === "Success") {
      setInspectorFlowId(result.value.flow.id);
      setStudioNotice(gt`Created coding autopilot workflow "${{ name: result.value.flow.name }}".`);
      await loadStudioData();
      return;
    }

    setStudioError(
      extractFailureMessage(
        squashAtomCommandFailure(result),
        gt`Failed to create playbook workflow.`,
      ),
    );
  };

  const openInspectorForFlow = (flowId: string) => {
    setInspectorFlowId(flowId);
    document
      .getElementById("automation-flow-run-inspector")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="space-y-8">
      {/* Top Natural-Language Creator Bar */}
      <section
        aria-labelledby={`${studioId}-creator-heading`}
        className="space-y-3 rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <WorkflowIcon className="size-4 text-muted-foreground" aria-hidden />
              <h2
                id={`${studioId}-creator-heading`}
                className="text-base font-semibold text-foreground"
              >
                <T>Orbis Automation Studio</T>
              </h2>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Describe an automation in plain English or Indonesian to generate a step-by-step
                workflow, or start from a template below.
              </T>
            </p>
          </div>

          <Button
            size="xs"
            variant="outline"
            disabled={!canUpsertFlow}
            onClick={() => openEditorWithDraft(createBlankDraft())}
          >
            <PlusIcon className="size-3.5" aria-hidden />
            <T>Blank workflow</T>
          </Button>
        </div>

        <form
          onSubmit={(event) => void handleGenerateFromPrompt(event)}
          className="flex flex-wrap gap-2"
        >
          <div className="min-w-60 flex-1">
            <Input
              id={`${studioId}-nl-prompt`}
              aria-label={gt`Describe an automation`}
              value={prompt}
              disabled={!canGenerate || generating}
              placeholder={gt`Describe an automation in plain English or Indonesian...`}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={!canGenerate || generating || prompt.trim().length === 0}
          >
            <BotIcon className="size-3.5" aria-hidden />
            {generating ? <T>Building…</T> : <T>Build Workflow</T>}
          </Button>
        </form>

        {!canGenerate ? (
          <p className="text-xs text-muted-foreground">
            <T>Operate permission is required to generate and save workflows.</T>
          </p>
        ) : null}
      </section>

      {studioError ? (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>Workflow Studio error</T>
          </AlertTitle>
          <AlertDescription>{studioError}</AlertDescription>
        </Alert>
      ) : null}

      {studioNotice ? (
        <Alert variant="info" size="compact">
          <AlertDescription>{studioNotice}</AlertDescription>
          <AlertAction>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss notice`}
              onClick={() => setStudioNotice(null)}
            >
              <XIcon aria-hidden />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {/* Visual Workflow Editor */}
      {editingDraft !== null ? (
        <AutomationFlowEditor
          key={editorSessionKey}
          environmentId={environmentId}
          draft={editingDraft}
          canSave={canUpsertFlow}
          canRun={canRunNow}
          busyAction={editorBusyAction}
          errorMessage={editorError}
          onSave={(draft) => void handleEditorSave(draft)}
          onDryRun={(draft) => void handleEditorRun(draft, true)}
          onRunNow={(draft) => void handleEditorRun(draft, false)}
          onCancel={() => {
            setEditingDraft(null);
            setEditorError(null);
          }}
        />
      ) : null}

      {/* 8 Starter Templates Strip */}
      <section aria-labelledby={`${studioId}-templates-heading`} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2">
            <LayersIcon className="size-4 text-muted-foreground" aria-hidden />
            <h3
              id={`${studioId}-templates-heading`}
              className="text-sm font-semibold text-foreground"
            >
              <T>Starter Templates</T>
            </h3>
            <Badge variant="outline" size="sm">
              {STARTER_AUTOMATION_FLOWS.length}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>One-click multi-step workflows ready to customize.</T>
          </p>
        </div>

        <div className="space-y-2.5 rounded-xl border border-border/70 bg-muted/20 p-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranchIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <h4 className="text-xs font-semibold text-foreground">
                <T>1-Click Coding Autopilot Playbooks</T>
              </h4>
              <Badge variant="outline" size="sm">
                {CODING_AUTOPILOT_PLAYBOOKS.length}
              </Badge>
            </div>
            <p className="text-2xs text-muted-foreground">
              <T>
                Pre-wired isolated worktree coding workflows that inspect, fix, test, and stage a
                PR.
              </T>
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {CODING_AUTOPILOT_PLAYBOOKS.map((playbook) => {
              const isCreating = busyPlaybookId === playbook.id;
              return (
                <div
                  key={playbook.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/75 p-3.5"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="secondary" size="sm">
                          {m(TRIGGER_KIND_LABELS[playbook.trigger.kind])}
                        </Badge>
                        <Badge variant="outline" size="sm">
                          <GitBranchIcon className="size-2.5" aria-hidden />
                          <T>Worktree</T>
                        </Badge>
                      </div>
                      <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                        {gt`${plural(
                          { count: playbook.steps.length },
                          {
                            one: part`${{ count: playbook.steps.length }} step`,
                            other: part`${{ count: playbook.steps.length }} steps`,
                          },
                        )}`}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm font-medium leading-snug text-foreground">
                        {playbook.shortTitle}
                      </p>
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {playbook.description}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <span className="truncate text-2xs text-muted-foreground">
                      {playbook.badge}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!canUpsertFlow || busyPlaybookId !== null}
                        onClick={() => openEditorWithDraft(draftFromTemplate(playbook))}
                      >
                        <T>Customize</T>
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        disabled={!canUpsertFlow || busyPlaybookId !== null}
                        onClick={() => void handleQuickCreatePlaybook(playbook)}
                      >
                        {isCreating ? <T>Creating…</T> : <T>1-Click Add</T>}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {STARTER_AUTOMATION_FLOWS.map((template) => (
            <div
              key={template.id}
              className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/60 p-3.5"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <Badge variant="secondary" size="sm">
                    {m(TRIGGER_KIND_LABELS[template.trigger.kind])}
                  </Badge>
                  <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                    {gt`${plural(
                      { count: template.steps.length },
                      {
                        one: part`${{ count: template.steps.length }} step`,
                        other: part`${{ count: template.steps.length }} steps`,
                      },
                    )}`}
                  </span>
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium leading-snug text-foreground">
                    {template.name}
                  </p>
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {template.description}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="truncate text-2xs text-muted-foreground">{template.category}</span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canUpsertFlow}
                  onClick={() => openEditorWithDraft(draftFromTemplate(template))}
                >
                  <T>Use Template</T>
                </Button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Saved Workflows List */}
      <section aria-labelledby={`${studioId}-saved-heading`} className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <WorkflowIcon className="size-4 text-muted-foreground" aria-hidden />
            <h3 id={`${studioId}-saved-heading`} className="text-sm font-semibold text-foreground">
              <T>Saved Workflows</T>
            </h3>
            <Badge variant="outline" size="sm">
              {flows.length}
            </Badge>
          </div>

          <Button
            size="xs"
            variant="ghost"
            disabled={loading || (!canListFlows && !canListRuns)}
            onClick={() => void loadStudioData()}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            {loading ? <T>Refreshing…</T> : <T>Refresh</T>}
          </Button>
        </div>

        {!canListFlows ? (
          <p className="text-xs text-muted-foreground">
            <T>Read permission is required to view saved workflows.</T>
          </p>
        ) : flows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/70 bg-muted/15 px-4 py-6 text-center text-xs text-muted-foreground">
            {loading ? (
              <T>Loading saved workflows…</T>
            ) : (
              <T>
                No saved workflows yet. Build one from a prompt or pick a starter template above.
              </T>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {flows.map((flow) => {
              const isBusy = busyFlowId === flow.id;
              return (
                <div
                  key={flow.id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border/70 bg-card/60 p-4 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {flow.name}
                      </span>
                      <Badge variant="secondary" size="sm">
                        {m(TRIGGER_KIND_LABELS[flow.trigger.kind])}
                      </Badge>
                      <span className="font-mono text-2xs text-muted-foreground">
                        {describeTriggerSummary(flow.trigger)}
                      </span>
                      <Badge variant="outline" size="sm">
                        {gt`${plural(
                          { count: flow.steps.length },
                          {
                            one: part`${{ count: flow.steps.length }} step`,
                            other: part`${{ count: flow.steps.length }} steps`,
                          },
                        )}`}
                      </Badge>
                      {flow.lastStatus ? (
                        <Badge variant={flowStatusBadgeVariant(flow.lastStatus)} size="sm">
                          {m(FLOW_STATUS_LABELS[flow.lastStatus])}
                        </Badge>
                      ) : null}
                    </div>

                    {flow.description.trim().length > 0 ? (
                      <p className="line-clamp-1 text-xs text-muted-foreground">
                        {flow.description}
                      </p>
                    ) : null}

                    {flow.lastRunAt ? (
                      <p className="font-mono text-2xs text-muted-foreground">
                        <T>
                          Last run:{" "}
                          <Var>{formatDateTimeTimestamp(flow.lastRunAt, timestampFormat)}</Var>
                        </T>
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Switch
                      size="sm"
                      checked={flow.enabled}
                      disabled={!canSetEnabled || isBusy}
                      aria-label={
                        flow.enabled
                          ? gt`Disable workflow ${{ name: flow.name }}`
                          : gt`Enable workflow ${{ name: flow.name }}`
                      }
                      onCheckedChange={(checked) =>
                        void handleToggleEnabled(flow, Boolean(checked))
                      }
                    />
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canUpsertFlow || isBusy}
                      onClick={() => openEditorWithDraft(draftFromFlow(flow))}
                    >
                      <Edit3Icon className="size-3" aria-hidden />
                      <T>Edit</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canRunNow || isBusy}
                      onClick={() => void handleFlowCardRun(flow, true)}
                    >
                      <FlaskConicalIcon className="size-3" aria-hidden />
                      <T>Dry Run</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      disabled={!canRunNow || isBusy}
                      onClick={() => void handleFlowCardRun(flow, false)}
                    >
                      <PlayIcon className="size-3" aria-hidden />
                      <T>Run Now</T>
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => openInspectorForFlow(flow.id)}>
                      <ActivityIcon className="size-3" aria-hidden />
                      <T>Runs</T>
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-destructive"
                      disabled={!canDeleteFlow || isBusy}
                      aria-label={gt`Delete workflow ${{ name: flow.name }}`}
                      onClick={() => void handleDeleteFlow(flow)}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Run Inspector */}
      <AutomationFlowRunInspector
        environmentId={environmentId}
        flows={flows}
        runs={runs}
        stepRunsByRunId={stepRunsByRunId}
        selectedFlowId={inspectorFlowId}
        onSelectFlowId={setInspectorFlowId}
        loading={loading}
        onRefresh={loadStudioData}
        timestampFormat={timestampFormat}
      />
    </div>
  );
}
