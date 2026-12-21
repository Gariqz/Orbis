import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type EventHookConfig,
  type EventHookKind,
  type ProjectId,
  type TaskQueueItem,
  type TaskQueueStatus,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ListTodoIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { m } from "../../i18n/messages";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const EVENT_HOOK_KINDS: ReadonlyArray<EventHookKind> = [
  "pr.ci_failed",
  "pr.review_requested",
  "pr.merged",
  "issue.assigned",
  "run.settled",
  "verification.exhausted",
  "automation.run_settled",
];

function taskStatusBadgeVariant(
  status: TaskQueueStatus,
): "info" | "warning" | "success" | "destructive" | "outline" {
  switch (status) {
    case "queued":
      return "outline";
    case "running":
    case "verifying":
      return "info";
    case "completed":
      return "success";
    case "blocked":
      return "warning";
    case "failed":
      return "destructive";
    case "cancelled":
      return "outline";
  }
}

function clampPriority(raw: string): number {
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return 50;
  return Math.min(100, Math.max(0, Math.round(parsed)));
}

export interface EventHookPrefill {
  readonly signal: number;
  readonly kind: EventHookKind;
  readonly promptTemplate: string;
  readonly useWorktree: boolean;
}

export function TaskBacklogPanel({
  environmentId,
  section = "all",
  prefillHook = null,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly section?: "all" | "backlog" | "hooks" | undefined;
  readonly prefillHook?: EventHookPrefill | null | undefined;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return (
      <div className="space-y-8">
        <SettingsSection
          id={section === "hooks" ? "event-hooks" : "task-backlog"}
          title={section === "hooks" ? gt`Declarative event hooks` : gt`Overnight task backlog`}
          icon={
            section === "hooks" ? (
              <WebhookIcon className="size-4" aria-hidden />
            ) : (
              <ListTodoIcon className="size-4" aria-hidden />
            )
          }
        >
          <SettingsRow
            title={section === "hooks" ? gt`Event hooks unavailable` : gt`Task backlog unavailable`}
            description={gt`Connect an environment to queue overnight tasks and configure event hooks.`}
          />
        </SettingsSection>
      </div>
    );
  }

  return (
    <TaskBacklogPanelContent
      environmentId={resolvedEnvironmentId}
      section={section}
      prefillHook={prefillHook}
    />
  );
}

function TaskBacklogPanelContent({
  environmentId,
  section,
  prefillHook,
}: {
  readonly environmentId: EnvironmentId;
  readonly section: "all" | "backlog" | "hooks";
  readonly prefillHook: EventHookPrefill | null;
}) {
  const gt = useGT();
  const formId = useId();
  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === environmentId,
  );

  const canListBacklog = useAtomValue(
    serverEnvironment.taskBacklogList.permissionAtom(environmentId),
  );
  const canEnqueueBacklog = useAtomValue(
    serverEnvironment.taskBacklogEnqueue.permissionAtom(environmentId),
  );
  const canCancelBacklog = useAtomValue(
    serverEnvironment.taskBacklogCancel.permissionAtom(environmentId),
  );
  const canListHooks = useAtomValue(serverEnvironment.eventHooksList.permissionAtom(environmentId));
  const canUpsertHook = useAtomValue(
    serverEnvironment.eventHooksUpsert.permissionAtom(environmentId),
  );
  const canDeleteHook = useAtomValue(
    serverEnvironment.eventHooksDelete.permissionAtom(environmentId),
  );

  const listBacklog = useAtomCommand(serverEnvironment.taskBacklogList, { reportFailure: false });
  const enqueueBacklog = useAtomCommand(serverEnvironment.taskBacklogEnqueue, {
    reportFailure: false,
  });
  const cancelBacklog = useAtomCommand(serverEnvironment.taskBacklogCancel, {
    reportFailure: false,
  });
  const listHooks = useAtomCommand(serverEnvironment.eventHooksList, { reportFailure: false });
  const upsertHook = useAtomCommand(serverEnvironment.eventHooksUpsert, { reportFailure: false });
  const deleteHook = useAtomCommand(serverEnvironment.eventHooksDelete, { reportFailure: false });

  const [selectedProjectId, setSelectedProjectId] = useState<ProjectId | null>(
    () => environmentProjects[0]?.id ?? null,
  );
  const resolvedProjectId =
    selectedProjectId !== null && environmentProjects.some((p) => p.id === selectedProjectId)
      ? selectedProjectId
      : (environmentProjects[0]?.id ?? null);

  const [items, setItems] = useState<ReadonlyArray<TaskQueueItem>>([]);
  const [hooks, setHooks] = useState<ReadonlyArray<EventHookConfig>>([]);
  const [loading, setLoading] = useState(false);
  const [backlogError, setBacklogError] = useState<string | null>(null);
  const [hooksError, setHooksError] = useState<string | null>(null);

  const [taskTitle, setTaskTitle] = useState("");
  const [taskPrompt, setTaskPrompt] = useState("");
  const [taskPriority, setTaskPriority] = useState("50");
  const [taskUseWorktree, setTaskUseWorktree] = useState(true);
  const [taskVerificationRequired, setTaskVerificationRequired] = useState(true);
  const [enqueueing, setEnqueueing] = useState(false);
  const [cancellingTaskId, setCancellingTaskId] = useState<string | null>(null);

  const [hookKind, setHookKind] = useState<EventHookKind>(prefillHook?.kind ?? "pr.ci_failed");
  const [hookPromptTemplate, setHookPromptTemplate] = useState(
    prefillHook?.promptTemplate ??
      "Investigate the CI failure on {{pr.title}} and push a minimal fix.",
  );
  const [hookUseWorktree, setHookUseWorktree] = useState(prefillHook?.useWorktree ?? true);
  const [seenPrefillSignal, setSeenPrefillSignal] = useState(prefillHook?.signal ?? 0);
  if (prefillHook !== null && prefillHook.signal > 0 && prefillHook.signal !== seenPrefillSignal) {
    setSeenPrefillSignal(prefillHook.signal);
    setHookKind(prefillHook.kind);
    setHookPromptTemplate(prefillHook.promptTemplate);
    setHookUseWorktree(prefillHook.useWorktree);
  }
  const [savingHook, setSavingHook] = useState(false);
  const [mutatingHookId, setMutatingHookId] = useState<string | null>(null);

  const eventHookLabels: Readonly<Record<EventHookKind, string>> = {
    "pr.ci_failed": gt`PR CI failed (pr.ci_failed)`,
    "pr.review_requested": gt`PR review requested (pr.review_requested)`,
    "pr.merged": gt`PR merged (pr.merged)`,
    "issue.assigned": gt`Issue assigned (issue.assigned)`,
    "run.settled": gt`Run settled (run.settled)`,
    "verification.exhausted": gt`Verification exhausted (verification.exhausted)`,
    "automation.run_settled": gt`Automation run settled (automation.run_settled)`,
  };

  const taskStatusLabels: Readonly<Record<TaskQueueStatus, string>> = {
    queued: gt`Queued`,
    running: gt`Running`,
    verifying: gt`Verifying`,
    completed: gt`Completed`,
    failed: gt`Failed`,
    blocked: gt`Blocked`,
    cancelled: gt`Cancelled`,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches initial backlog items and declarative hooks when the Task Backlog panel mounts
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (canListBacklog) {
        const res = await listBacklog({ environmentId, input: {} });
        if (!cancelled) {
          if (res._tag === "Success") {
            setItems(res.value.items);
            setBacklogError(null);
          } else {
            const failure = squashAtomCommandFailure(res);
            setBacklogError(
              (failure instanceof Error
                ? (thrownErrorMessage(failure, m) ?? failure.message)
                : null) ?? gt`Failed to load task backlog.`,
            );
          }
        }
      }
      if (canListHooks) {
        const res = await listHooks({ environmentId, input: {} });
        if (!cancelled) {
          if (res._tag === "Success") {
            setHooks(res.value.hooks);
            setHooksError(null);
          } else {
            const failure = squashAtomCommandFailure(res);
            setHooksError(
              (failure instanceof Error
                ? (thrownErrorMessage(failure, m) ?? failure.message)
                : null) ?? gt`Failed to load event hooks.`,
            );
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canListBacklog, canListHooks, environmentId, gt, listBacklog, listHooks]);

  const handleRefresh = async () => {
    if (loading) return;
    setLoading(true);
    if (canListBacklog) {
      const res = await listBacklog({ environmentId, input: {} });
      if (res._tag === "Success") {
        setItems(res.value.items);
        setBacklogError(null);
      } else {
        const failure = squashAtomCommandFailure(res);
        setBacklogError(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load task backlog.`,
        );
      }
    }
    if (canListHooks) {
      const res = await listHooks({ environmentId, input: {} });
      if (res._tag === "Success") {
        setHooks(res.value.hooks);
        setHooksError(null);
      } else {
        const failure = squashAtomCommandFailure(res);
        setHooksError(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load event hooks.`,
        );
      }
    }
    setLoading(false);
  };

  const handleEnqueue = async () => {
    const trimmedTitle = taskTitle.trim();
    const trimmedPrompt = taskPrompt.trim();
    if (!canEnqueueBacklog || !resolvedProjectId || !trimmedTitle || !trimmedPrompt || enqueueing) {
      return;
    }
    setEnqueueing(true);
    setBacklogError(null);
    const result = await enqueueBacklog({
      environmentId,
      input: {
        projectId: resolvedProjectId,
        title: trimmedTitle,
        prompt: trimmedPrompt,
        priority: clampPriority(taskPriority),
        useWorktree: taskUseWorktree,
        verificationRequired: taskVerificationRequired,
      },
    });
    setEnqueueing(false);
    if (result._tag === "Success") {
      setItems((current) => [result.value, ...current]);
      setTaskTitle("");
      setTaskPrompt("");
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setBacklogError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to enqueue task.`,
    );
  };

  const handleCancelTask = async (taskId: string) => {
    if (!canCancelBacklog || cancellingTaskId !== null) return;
    setCancellingTaskId(taskId);
    setBacklogError(null);
    const result = await cancelBacklog({
      environmentId,
      input: { id: taskId },
    });
    setCancellingTaskId(null);
    if (result._tag === "Success") {
      const updated = result.value.item;
      if (updated) {
        setItems((current) =>
          current.map((candidate) => (candidate.id === updated.id ? updated : candidate)),
        );
      }
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setBacklogError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to cancel task.`,
    );
  };

  const handleAddHook = async () => {
    const trimmedTemplate = hookPromptTemplate.trim();
    if (!canUpsertHook || !resolvedProjectId || !trimmedTemplate || savingHook) return;
    setSavingHook(true);
    setHooksError(null);
    const result = await upsertHook({
      environmentId,
      input: {
        projectId: resolvedProjectId,
        kind: hookKind,
        enabled: true,
        promptTemplate: trimmedTemplate,
        useWorktree: hookUseWorktree,
      },
    });
    setSavingHook(false);
    if (result._tag === "Success") {
      const saved = result.value;
      setHooks((current) => {
        const exists = current.some((candidate) => candidate.id === saved.id);
        return exists
          ? current.map((candidate) => (candidate.id === saved.id ? saved : candidate))
          : [saved, ...current];
      });
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setHooksError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to save event hook.`,
    );
  };

  const handleToggleHook = async (hook: EventHookConfig, enabled: boolean) => {
    if (!canUpsertHook || mutatingHookId !== null) return;
    setMutatingHookId(hook.id);
    setHooksError(null);
    const result = await upsertHook({
      environmentId,
      input: {
        id: hook.id,
        projectId: hook.projectId,
        kind: hook.kind,
        enabled,
        promptTemplate: hook.promptTemplate,
        useWorktree: hook.useWorktree,
      },
    });
    setMutatingHookId(null);
    if (result._tag === "Success") {
      setHooks((current) =>
        current.map((candidate) => (candidate.id === result.value.id ? result.value : candidate)),
      );
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setHooksError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to update event hook.`,
    );
  };

  const handleDeleteHook = async (hookId: string) => {
    if (!canDeleteHook || mutatingHookId !== null) return;
    setMutatingHookId(hookId);
    setHooksError(null);
    const result = await deleteHook({
      environmentId,
      input: { id: hookId },
    });
    setMutatingHookId(null);
    if (result._tag === "Success") {
      setHooks((current) => current.filter((candidate) => candidate.id !== hookId));
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setHooksError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to delete event hook.`,
    );
  };

  const projectNameById = new Map(
    environmentProjects.map((project) => [project.id, project.title] as const),
  );
  const resolvedProjectName =
    resolvedProjectId !== null
      ? (projectNameById.get(resolvedProjectId) ?? gt`Select project`)
      : gt`No projects available`;

  return (
    <div className="space-y-8">
      {section === "all" || section === "backlog" ? (
        <SettingsSection
          id="task-backlog"
          title={gt`Overnight task backlog`}
          icon={<ListTodoIcon className="size-4" aria-hidden />}
          headerAction={
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={loading}
              onClick={() => void handleRefresh()}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden />
              <T>Refresh</T>
            </Button>
          }
        >
          <SettingsRow
            id="task-backlog-enqueue"
            title={gt`Enqueue task`}
            description={gt`Queue background engineering tasks with priority ordering, isolated worktrees, and post-run verification gates.`}
            serverScoped
          >
            <div className="pb-3">
              {environmentProjects.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>Add a project first before enqueueing backlog tasks.</T>
                </p>
              ) : (
                <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
                    <div className="space-y-1">
                      <Label htmlFor={`${formId}-project`}>
                        <T>Project</T>
                      </Label>
                      <Select
                        value={resolvedProjectId ?? ""}
                        onValueChange={(nextValue) => {
                          if (nextValue) setSelectedProjectId(nextValue as ProjectId);
                        }}
                      >
                        <SelectTrigger id={`${formId}-project`} size="sm">
                          <SelectValue>{resolvedProjectName}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {environmentProjects.map((project) => (
                            <SelectItem key={project.id} value={project.id}>
                              {project.title}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor={`${formId}-priority`}>
                        <T>Priority (0–100)</T>
                      </Label>
                      <Input
                        id={`${formId}-priority`}
                        size="sm"
                        type="number"
                        min={0}
                        max={100}
                        value={taskPriority}
                        onChange={(event) => setTaskPriority(event.target.value)}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor={`${formId}-title`}>
                      <T>Task title</T>
                    </Label>
                    <Input
                      id={`${formId}-title`}
                      size="sm"
                      value={taskTitle}
                      placeholder={gt`Refactor API client retries`}
                      onChange={(event) => setTaskTitle(event.target.value)}
                    />
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor={`${formId}-prompt`}>
                      <T>Prompt instructions</T>
                    </Label>
                    <Textarea
                      id={`${formId}-prompt`}
                      rows={3}
                      value={taskPrompt}
                      placeholder={gt`Describe scope, acceptance checks, and target files...`}
                      onChange={(event) => setTaskPrompt(event.target.value)}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-2 text-xs text-foreground">
                        <Switch
                          checked={taskUseWorktree}
                          onCheckedChange={setTaskUseWorktree}
                          aria-label={gt`Run in isolated worktree`}
                        />
                        <T>Isolated worktree</T>
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs text-foreground">
                        <Switch
                          checked={taskVerificationRequired}
                          onCheckedChange={setTaskVerificationRequired}
                          aria-label={gt`Require verification gates`}
                        />
                        <T>Verification required</T>
                      </label>
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        !canEnqueueBacklog ||
                        !resolvedProjectId ||
                        taskTitle.trim().length === 0 ||
                        taskPrompt.trim().length === 0 ||
                        enqueueing
                      }
                      onClick={() => void handleEnqueue()}
                    >
                      <PlusIcon className="size-3.5" aria-hidden />
                      {enqueueing ? <T>Queueing...</T> : <T>Enqueue task</T>}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </SettingsRow>

          <SettingsRow
            id="task-backlog-items"
            title={gt`Queued & recent tasks`}
            description={gt`Inspect task priority order, worktree isolation, and cancel queued items before execution.`}
            serverScoped
          >
            <div className="pb-3">
              {backlogError ? (
                <p className="mb-2 text-xs text-destructive" role="alert">
                  {backlogError}
                </p>
              ) : null}
              {items.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No queued or recent backlog tasks.</T>
                </p>
              ) : (
                <div className="space-y-2">
                  {items.map((item) => {
                    const canCancel =
                      canCancelBacklog &&
                      (item.status === "queued" ||
                        item.status === "blocked" ||
                        item.status === "running" ||
                        item.status === "verifying");
                    return (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-foreground">
                              {item.title}
                            </span>
                            <Badge variant={taskStatusBadgeVariant(item.status)}>
                              {taskStatusLabels[item.status]}
                            </Badge>
                            <Badge variant="outline">
                              <T>
                                P<Var>{item.priority}</Var>
                              </T>
                            </Badge>
                            {item.useWorktree ? (
                              <Badge variant="outline">
                                <T>Worktree</T>
                              </Badge>
                            ) : null}
                            {item.verificationRequired ? (
                              <Badge variant="outline">
                                <T>Verify</T>
                              </Badge>
                            ) : null}
                          </div>
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {item.prompt}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                            <span>{projectNameById.get(item.projectId) ?? item.projectId}</span>
                            {item.error ? (
                              <span className="text-destructive">{item.error}</span>
                            ) : null}
                          </div>
                        </div>

                        {canCancel ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={cancellingTaskId === item.id}
                            onClick={() => void handleCancelTask(item.id)}
                          >
                            <XIcon className="size-3" aria-hidden />
                            <T>Cancel</T>
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </SettingsRow>
        </SettingsSection>
      ) : null}

      {section === "all" || section === "hooks" ? (
        <SettingsSection
          id="event-hooks"
          title={gt`Declarative event hooks`}
          icon={<WebhookIcon className="size-4" aria-hidden />}
          headerAction={
            section === "hooks" ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={loading}
                onClick={() => void handleRefresh()}
              >
                <RefreshCwIcon className="size-3.5" aria-hidden />
                <T>Refresh</T>
              </Button>
            ) : undefined
          }
        >
          <SettingsRow
            id="event-hooks-list"
            title={gt`Trigger hooks on repository events`}
            description={gt`Automatically dispatch follow-up runs when pull requests fail CI, receive review requests, merge, or issues are assigned.`}
            serverScoped
          >
            <div className="pb-3">
              {hooksError ? (
                <p className="mb-2 text-xs text-destructive" role="alert">
                  {hooksError}
                </p>
              ) : null}
              {hooks.length === 0 ? (
                <p className="mb-3 text-xs text-muted-foreground">
                  <T>No declarative event hooks configured yet.</T>
                </p>
              ) : (
                <div className="mb-3 space-y-2">
                  {hooks.map((hook) => (
                    <div
                      key={hook.id}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" size="sm">
                            <span className="font-mono">{hook.kind}</span>
                          </Badge>
                          <span className="text-xs font-medium text-foreground">
                            {projectNameById.get(hook.projectId) ?? hook.projectId}
                          </span>
                          {hook.useWorktree ? (
                            <Badge variant="outline">
                              <T>Worktree</T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">{hook.promptTemplate}</p>
                      </div>

                      <div className="flex items-center gap-2">
                        <Switch
                          checked={hook.enabled}
                          disabled={!canUpsertHook || mutatingHookId === hook.id}
                          aria-label={gt`Enable hook ${{ kind: hook.kind }}`}
                          onCheckedChange={(checked) => void handleToggleHook(hook, checked)}
                        />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          disabled={!canDeleteHook || mutatingHookId === hook.id}
                          aria-label={gt`Delete hook ${{ kind: hook.kind }}`}
                          onClick={() => void handleDeleteHook(hook.id)}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {environmentProjects.length > 0 ? (
                <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor={`${formId}-hook-kind`}>
                        <T>Event trigger</T>
                      </Label>
                      <Select
                        value={hookKind}
                        onValueChange={(nextKind) => {
                          if (nextKind && EVENT_HOOK_KINDS.includes(nextKind as EventHookKind)) {
                            setHookKind(nextKind as EventHookKind);
                          }
                        }}
                      >
                        <SelectTrigger id={`${formId}-hook-kind`} size="sm">
                          <SelectValue>{eventHookLabels[hookKind]}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {EVENT_HOOK_KINDS.map((kind) => (
                            <SelectItem key={kind} value={kind}>
                              {eventHookLabels[kind]}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>

                    <div className="flex items-end">
                      <label className="inline-flex h-8 items-center gap-2 text-xs text-foreground">
                        <Switch
                          checked={hookUseWorktree}
                          onCheckedChange={setHookUseWorktree}
                          aria-label={gt`Run hook in worktree`}
                        />
                        <T>Run in isolated worktree</T>
                      </label>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor={`${formId}-hook-template`}>
                      <T>Prompt template</T>
                    </Label>
                    <Textarea
                      id={`${formId}-hook-template`}
                      rows={2}
                      value={hookPromptTemplate}
                      onChange={(event) => setHookPromptTemplate(event.target.value)}
                    />
                  </div>

                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={
                        !canUpsertHook ||
                        !resolvedProjectId ||
                        hookPromptTemplate.trim().length === 0 ||
                        savingHook
                      }
                      onClick={() => void handleAddHook()}
                    >
                      <PlusIcon className="size-3.5" aria-hidden />
                      {savingHook ? <T>Saving...</T> : <T>Add event hook</T>}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </SettingsRow>
        </SettingsSection>
      ) : null}
    </div>
  );
}
