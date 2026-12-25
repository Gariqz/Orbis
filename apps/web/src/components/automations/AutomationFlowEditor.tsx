import {
  type AutomationFlowBrowserAction,
  type AutomationFlowConditionOperator,
  type AutomationFlowGitEventKind,
  type AutomationFlowHttpMethod,
  type AutomationFlowMessagingChannel,
  type AutomationFlowMessagingTriggerChannel,
  type AutomationFlowObsidianNoteMode,
  type AutomationFlowStep,
  type AutomationFlowStepKind,
  type AutomationFlowTrigger,
  type AutomationFlowTriggerKind,
  type EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import {
  validateAutomationHttpUrl,
  validateFolderWatchPath,
} from "@t3tools/shared/automationFlows";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BellRingIcon,
  BotIcon,
  CalendarIcon,
  Code2Icon,
  FileTextIcon,
  FilterIcon,
  FlaskConicalIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GlobeIcon,
  Link2Icon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  SaveIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
  WebhookIcon,
  XIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { STEP_KIND_LABELS } from "./AutomationFlowRunInspector";

export interface AutomationFlowEditorDraft {
  readonly id?: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  readonly trigger: AutomationFlowTrigger;
  readonly steps: ReadonlyArray<AutomationFlowStep>;
  readonly usedFallback?: boolean;
}

export interface AutomationFlowEditorProps {
  readonly environmentId: EnvironmentId;
  readonly draft: AutomationFlowEditorDraft;
  readonly canSave: boolean;
  readonly canRun: boolean;
  readonly busyAction: "save" | "dry_run" | "run" | null;
  readonly errorMessage: string | null;
  readonly onSave: (draft: AutomationFlowEditorDraft) => void;
  readonly onDryRun: (draft: AutomationFlowEditorDraft) => void;
  readonly onRunNow: (draft: AutomationFlowEditorDraft) => void;
  readonly onCancel: () => void;
}

interface HeaderRow {
  readonly id: string;
  readonly key: string;
  readonly value: string;
}

const TRIGGER_KINDS: ReadonlyArray<AutomationFlowTriggerKind> = [
  "schedule",
  "webhook",
  "messaging",
  "folder_watch",
  "calendar_pre_meeting",
  "git_event",
];

export const TRIGGER_KIND_LABELS: Readonly<Record<AutomationFlowTriggerKind, Msg | string>> = {
  schedule: msg("Schedule"),
  webhook: msg("Webhook"),
  messaging: msg("Messaging"),
  folder_watch: msg("Folder Watch"),
  calendar_pre_meeting: msg("Pre-Meeting"),
  git_event: msg("Git Event"),
};

const STEP_KINDS: ReadonlyArray<AutomationFlowStepKind> = [
  "condition",
  "ai_agent",
  "send_message",
  "obsidian_note",
  "http_request",
  "shell_cmd",
  "browser_task",
  "approval_gate",
];

const MESSAGING_TRIGGER_CHANNELS: ReadonlyArray<AutomationFlowMessagingTriggerChannel> = [
  "whatsapp",
  "telegram",
  "discord",
  "slack",
  "any",
];

const MESSAGING_CHANNELS: ReadonlyArray<AutomationFlowMessagingChannel> = [
  "whatsapp",
  "telegram",
  "discord",
  "slack",
];

const CHANNEL_LABELS: Readonly<Record<AutomationFlowMessagingTriggerChannel, Msg | string>> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  any: msg({ context: "any messaging channel" })`Any channel`,
};

const GIT_EVENT_KINDS: ReadonlyArray<AutomationFlowGitEventKind> = [
  "pr_opened",
  "pr_failed",
  "pr_merged",
  "issue_assigned",
];

const GIT_EVENT_LABELS: Readonly<Record<AutomationFlowGitEventKind, Msg | string>> = {
  pr_opened: msg("PR opened"),
  pr_failed: msg("PR checks failed"),
  pr_merged: msg("PR merged"),
  issue_assigned: msg("Issue assigned"),
};

const CONDITION_OPERATORS: ReadonlyArray<AutomationFlowConditionOperator> = [
  "contains",
  "not_contains",
  "equals",
  "regex",
  "gt",
  "lt",
  "exists",
];

const CONDITION_OPERATOR_LABELS: Readonly<Record<AutomationFlowConditionOperator, Msg | string>> = {
  contains: msg("Contains"),
  not_contains: msg("Does not contain"),
  equals: msg("Equals"),
  regex: msg("Matches regex"),
  gt: msg("Greater than"),
  lt: msg("Less than"),
  exists: msg("Exists"),
};

const OBSIDIAN_MODES: ReadonlyArray<AutomationFlowObsidianNoteMode> = [
  "append",
  "create",
  "search",
];

const OBSIDIAN_MODE_LABELS: Readonly<Record<AutomationFlowObsidianNoteMode, Msg | string>> = {
  append: msg("Append to note"),
  create: msg("Create or overwrite note"),
  search: msg("Search notes"),
};

const HTTP_METHODS: ReadonlyArray<AutomationFlowHttpMethod> = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
];

const BROWSER_ACTIONS: ReadonlyArray<AutomationFlowBrowserAction> = [
  "extract_text",
  "screenshot",
  "check_selector",
];

const BROWSER_ACTION_LABELS: Readonly<Record<AutomationFlowBrowserAction, Msg | string>> = {
  extract_text: msg("Extract text"),
  screenshot: msg("Capture screenshot"),
  check_selector: msg("Check selector"),
};

export function describeTriggerSummary(trigger: AutomationFlowTrigger): string {
  switch (trigger.kind) {
    case "schedule":
      return trigger.timeZone
        ? `${trigger.cronExpression} (${trigger.timeZone})`
        : trigger.cronExpression;
    case "webhook":
      return trigger.hookId;
    case "messaging":
      return trigger.keywordContains
        ? `${trigger.channel}: "${trigger.keywordContains}"`
        : trigger.channel;
    case "folder_watch":
      return trigger.folderPath;
    case "calendar_pre_meeting":
      return `${trigger.minutesBefore}m`;
    case "git_event":
      return trigger.eventKind;
  }
}

function renderTriggerIcon(kind: AutomationFlowTriggerKind) {
  switch (kind) {
    case "schedule":
      return <CalendarIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "webhook":
      return <WebhookIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "messaging":
      return <MessageSquareIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "folder_watch":
      return <FolderOpenIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "calendar_pre_meeting":
      return <BellRingIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "git_event":
      return <GitBranchIcon className="size-3.5 text-muted-foreground" aria-hidden />;
  }
}

function renderStepIcon(kind: AutomationFlowStepKind) {
  switch (kind) {
    case "condition":
      return <FilterIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "ai_agent":
      return <BotIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "send_message":
      return <MessageSquareIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "obsidian_note":
      return <FileTextIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "http_request":
      return <Link2Icon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "shell_cmd":
      return <TerminalIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "browser_task":
      return <GlobeIcon className="size-3.5 text-muted-foreground" aria-hidden />;
    case "approval_gate":
      return <ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden />;
  }
}

function createDefaultTrigger(kind: AutomationFlowTriggerKind): AutomationFlowTrigger {
  switch (kind) {
    case "schedule":
      return { kind: "schedule", cronExpression: "0 9 * * *", timeZone: "" };
    case "webhook":
      return { kind: "webhook", hookId: "orbis-webhook" };
    case "messaging":
      return { kind: "messaging", channel: "whatsapp" };
    case "folder_watch":
      return {
        kind: "folder_watch",
        folderPath: "~/Downloads",
        fileExtensions: [".pdf"],
        debounceMs: 2000,
      };
    case "calendar_pre_meeting":
      return { kind: "calendar_pre_meeting", minutesBefore: 15 };
    case "git_event":
      return { kind: "git_event", eventKind: "pr_failed", projectId: null };
  }
}

function createDefaultStep(
  kind: AutomationFlowStepKind,
  id: string,
  label: string,
): AutomationFlowStep {
  switch (kind) {
    case "condition":
      return {
        id,
        label,
        kind: "condition",
        field: "trigger.text",
        operator: "contains",
        value: "",
      };
    case "ai_agent":
      return {
        id,
        label,
        kind: "ai_agent",
        promptTemplate: "Analyze incoming trigger context: {{trigger}}",
        projectId: null,
        useObsidianMemory: true,
      };
    case "send_message":
      return {
        id,
        label,
        kind: "send_message",
        channel: "whatsapp",
        target: "me",
        messageTemplate: "{{trigger}}",
      };
    case "obsidian_note":
      return {
        id,
        label,
        kind: "obsidian_note",
        mode: "append",
        notePath: "Orbis/Automations.md",
        contentTemplate: "{{trigger}}",
      };
    case "http_request":
      return {
        id,
        label,
        kind: "http_request",
        method: "POST",
        urlTemplate: "https://api.example.com/webhook",
        timeoutMs: 10_000,
        allowLocalhost: false,
      };
    case "shell_cmd":
      return {
        id,
        label,
        kind: "shell_cmd",
        commandTemplate: "echo 'Orbis automation step'",
        timeoutMs: 30_000,
        requireApproval: true,
      };
    case "browser_task":
      return {
        id,
        label,
        kind: "browser_task",
        urlTemplate: "https://example.com",
        action: "extract_text",
      };
    case "approval_gate":
      return {
        id,
        label,
        kind: "approval_gate",
        promptTemplate: "Approve continuing this Orbis workflow?",
        timeoutMinutes: 60,
        notifyChannel: null,
      };
  }
}

function buildInitialHeadersMap(
  steps: ReadonlyArray<AutomationFlowStep>,
): Readonly<Record<string, ReadonlyArray<HeaderRow>>> {
  const result: Record<string, ReadonlyArray<HeaderRow>> = {};
  for (const step of steps) {
    if (step.kind === "http_request" && step.headers) {
      result[step.id] = Object.entries(step.headers).map(([key, value]) => ({
        id: randomUUID(),
        key,
        value,
      }));
    }
  }
  return result;
}

function parseExtensionList(raw: string): string[] {
  const list: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length > 0) {
      list.push(trimmed);
    }
  }
  return list;
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function nextUniqueStepId(
  steps: ReadonlyArray<AutomationFlowStep>,
  kind: AutomationFlowStepKind,
): string {
  const used = new Set(steps.map((step) => step.id));
  let counter = steps.length + 1;
  let candidate = `step_${counter}_${kind}`;
  while (used.has(candidate)) {
    counter += 1;
    candidate = `step_${counter}_${kind}`;
  }
  return candidate;
}

function sanitizeTrigger(trigger: AutomationFlowTrigger): AutomationFlowTrigger {
  switch (trigger.kind) {
    case "schedule": {
      const tz = trigger.timeZone?.trim();
      return {
        kind: "schedule",
        cronExpression: trigger.cronExpression.trim(),
        ...(tz && tz.length > 0 ? { timeZone: tz } : {}),
      };
    }
    case "webhook": {
      const secret = trigger.secretToken?.trim();
      const pathFilter = trigger.pathFilter?.trim();
      return {
        kind: "webhook",
        hookId: trigger.hookId.trim(),
        ...(secret && secret.length > 0 ? { secretToken: secret } : {}),
        ...(pathFilter && pathFilter.length > 0 ? { pathFilter } : {}),
      };
    }
    case "messaging": {
      const keyword = trigger.keywordContains?.trim();
      const sender = trigger.senderMatch?.trim();
      return {
        kind: "messaging",
        channel: trigger.channel,
        ...(keyword && keyword.length > 0 ? { keywordContains: keyword } : {}),
        ...(sender && sender.length > 0 ? { senderMatch: sender } : {}),
      };
    }
    case "folder_watch": {
      const extensions = (trigger.fileExtensions ?? [])
        .map((ext) => ext.trim())
        .filter((ext) => ext.length > 0);
      return {
        kind: "folder_watch",
        folderPath: trigger.folderPath.trim(),
        ...(extensions.length > 0 ? { fileExtensions: extensions } : {}),
        ...(trigger.debounceMs !== undefined
          ? { debounceMs: Math.min(300_000, Math.max(0, Math.round(trigger.debounceMs))) }
          : {}),
      };
    }
    case "calendar_pre_meeting": {
      const titleContains = trigger.titleContains?.trim();
      return {
        kind: "calendar_pre_meeting",
        minutesBefore: Math.min(180, Math.max(1, Math.round(trigger.minutesBefore))),
        ...(titleContains && titleContains.length > 0 ? { titleContains } : {}),
      };
    }
    case "git_event":
      return {
        kind: "git_event",
        eventKind: trigger.eventKind,
        projectId: trigger.projectId ?? null,
      };
  }
}

function sanitizeSteps(
  steps: ReadonlyArray<AutomationFlowStep>,
  headersByStepId: Readonly<Record<string, ReadonlyArray<HeaderRow>>>,
): AutomationFlowStep[] {
  const seenIds = new Set<string>();
  return steps.map((step, index) => {
    let baseId = step.id.trim();
    if (baseId.length === 0) {
      baseId = `step_${index + 1}_${step.kind}`;
    }
    let uniqueId = baseId;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${baseId}_${suffix++}`;
    }
    seenIds.add(uniqueId);

    const trimmedLabel = step.label?.trim();
    const labelField = trimmedLabel && trimmedLabel.length > 0 ? { label: trimmedLabel } : {};

    switch (step.kind) {
      case "condition":
        return {
          id: uniqueId,
          ...labelField,
          kind: "condition",
          field: step.field.trim(),
          operator: step.operator,
          value: step.value,
        };
      case "ai_agent": {
        const model = step.model?.trim();
        return {
          id: uniqueId,
          ...labelField,
          kind: "ai_agent",
          promptTemplate: step.promptTemplate,
          projectId: step.projectId ?? null,
          ...(model && model.length > 0 ? { model } : {}),
          useObsidianMemory: Boolean(step.useObsidianMemory),
        };
      }
      case "send_message":
        return {
          id: uniqueId,
          ...labelField,
          kind: "send_message",
          channel: step.channel,
          target: step.target.trim(),
          messageTemplate: step.messageTemplate,
        };
      case "obsidian_note":
        return {
          id: uniqueId,
          ...labelField,
          kind: "obsidian_note",
          mode: step.mode,
          notePath: step.notePath.trim(),
          contentTemplate: step.contentTemplate,
        };
      case "http_request": {
        const headerRows = headersByStepId[step.id] ?? [];
        const headers: Record<string, string> = {};
        for (const row of headerRows) {
          const key = row.key.trim();
          if (key.length > 0) {
            headers[key] = row.value;
          }
        }
        const body = step.bodyTemplate?.trim();
        return {
          id: uniqueId,
          ...labelField,
          kind: "http_request",
          method: step.method,
          urlTemplate: step.urlTemplate.trim(),
          ...(Object.keys(headers).length > 0 ? { headers } : {}),
          ...(body && body.length > 0 ? { bodyTemplate: step.bodyTemplate } : {}),
          ...(step.timeoutMs !== undefined
            ? { timeoutMs: Math.min(120_000, Math.max(100, Math.round(step.timeoutMs))) }
            : {}),
          allowLocalhost: Boolean(step.allowLocalhost),
        };
      }
      case "shell_cmd": {
        const cwd = step.cwd?.trim();
        return {
          id: uniqueId,
          ...labelField,
          kind: "shell_cmd",
          commandTemplate: step.commandTemplate,
          ...(cwd && cwd.length > 0 ? { cwd } : {}),
          ...(step.timeoutMs !== undefined
            ? { timeoutMs: Math.min(600_000, Math.max(100, Math.round(step.timeoutMs))) }
            : {}),
          requireApproval: step.requireApproval,
        };
      }
      case "browser_task": {
        const selector = step.selector?.trim();
        return {
          id: uniqueId,
          ...labelField,
          kind: "browser_task",
          urlTemplate: step.urlTemplate.trim(),
          action: step.action,
          ...(selector && selector.length > 0 ? { selector } : {}),
        };
      }
      case "approval_gate":
        return {
          id: uniqueId,
          ...labelField,
          kind: "approval_gate",
          promptTemplate: step.promptTemplate,
          timeoutMinutes: Math.min(1440, Math.max(1, Math.round(step.timeoutMinutes))),
          notifyChannel: step.notifyChannel ?? null,
        };
    }
  });
}

export function AutomationFlowEditor({
  environmentId,
  draft,
  canSave,
  canRun,
  busyAction,
  errorMessage,
  onSave,
  onDryRun,
  onRunNow,
  onCancel,
}: AutomationFlowEditorProps) {
  const gt = useGT();
  const m = useMessages();
  const editorId = useId();
  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === environmentId,
  );

  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState(draft.description);
  const [enabled, setEnabled] = useState(draft.enabled);
  const [trigger, setTrigger] = useState<AutomationFlowTrigger>(draft.trigger);
  const [fileExtensionsText, setFileExtensionsText] = useState(
    draft.trigger.kind === "folder_watch"
      ? (draft.trigger.fileExtensions ?? []).join(", ")
      : ".pdf",
  );
  const [steps, setSteps] = useState<ReadonlyArray<AutomationFlowStep>>(draft.steps);
  const [headersByStepId, setHeadersByStepId] = useState<
    Readonly<Record<string, ReadonlyArray<HeaderRow>>>
  >(() => buildInitialHeadersMap(draft.steps));
  const [validationError, setValidationError] = useState<string | null>(null);

  const projectTitleById = new Map<string, string>();
  for (const project of environmentProjects) {
    projectTitleById.set(project.id, project.title);
  }

  const updateStepAt = (index: number, nextStep: AutomationFlowStep) => {
    setSteps((prev) => prev.map((candidate, idx) => (idx === index ? nextStep : candidate)));
  };

  const moveStep = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const current = next[index];
      const swapped = next[target];
      if (!current || !swapped) return prev;
      next[index] = swapped;
      next[target] = current;
      return next;
    });
  };

  const deleteStep = (index: number) => {
    setSteps((prev) => prev.filter((_, idx) => idx !== index));
  };

  const addStep = (kind: AutomationFlowStepKind) => {
    const nextId = nextUniqueStepId(steps, kind);
    const label = m(STEP_KIND_LABELS[kind]);
    const newStep = createDefaultStep(kind, nextId, label);
    setSteps((prev) => [...prev, newStep]);
  };

  const switchStepKind = (index: number, nextKind: AutomationFlowStepKind) => {
    const existing = steps[index];
    if (!existing || existing.kind === nextKind) return;
    const label = existing.label ?? m(STEP_KIND_LABELS[nextKind]);
    updateStepAt(index, createDefaultStep(nextKind, existing.id, label));
  };

  const buildValidatedDraft = (): AutomationFlowEditorDraft | null => {
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setValidationError(gt`Workflow name is required.`);
      return null;
    }

    if (trigger.kind === "schedule" && trigger.cronExpression.trim().length === 0) {
      setValidationError(gt`Schedule trigger requires a cron expression.`);
      return null;
    }
    if (trigger.kind === "webhook" && trigger.hookId.trim().length === 0) {
      setValidationError(gt`Webhook trigger requires a hook ID.`);
      return null;
    }
    if (trigger.kind === "folder_watch") {
      const folderCheck = validateFolderWatchPath(trigger.folderPath);
      if (!folderCheck.ok) {
        setValidationError(folderCheck.reason);
        return null;
      }
    }

    for (const step of steps) {
      if (step.kind === "http_request") {
        const urlTrimmed = step.urlTemplate.trim();
        if (urlTrimmed.length === 0) {
          setValidationError(gt`HTTP Request step requires a URL template.`);
          return null;
        }
        if (!urlTrimmed.includes("{{")) {
          const urlCheck = validateAutomationHttpUrl(urlTrimmed, {
            allowLocalhost: Boolean(step.allowLocalhost),
          });
          if (!urlCheck.ok) {
            setValidationError(urlCheck.reason);
            return null;
          }
        }
      }
      if (step.kind === "shell_cmd" && step.commandTemplate.trim().length === 0) {
        setValidationError(gt`Shell Command step requires a command.`);
        return null;
      }
    }

    setValidationError(null);
    return {
      ...(draft.id ? { id: draft.id } : {}),
      name: trimmedName,
      description: description.trim(),
      enabled,
      trigger: sanitizeTrigger(trigger),
      steps: sanitizeSteps(steps, headersByStepId),
    };
  };

  const handleSubmitAction = (action: "save" | "dry_run" | "run") => {
    const validated = buildValidatedDraft();
    if (!validated) return;
    if (action === "save") {
      onSave(validated);
    } else if (action === "dry_run") {
      onDryRun(validated);
    } else {
      onRunNow(validated);
    }
  };

  const folderPathValidation =
    trigger.kind === "folder_watch" && trigger.folderPath.trim().length > 0
      ? validateFolderWatchPath(trigger.folderPath)
      : null;

  return (
    <section
      aria-labelledby={`${editorId}-heading`}
      className="space-y-5 rounded-2xl border border-border bg-card/80 p-4 shadow-xs sm:p-5"
    >
      {/* Editor Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={`${editorId}-heading`} className="text-base font-semibold text-foreground">
              {draft.id ? <T>Edit Workflow</T> : <T>New Workflow</T>}
            </h3>
            {draft.usedFallback ? (
              <Badge variant="secondary" size="sm">
                <Code2Icon className="size-3" aria-hidden />
                <T>Offline deterministic builder</T>
              </Badge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Configure a trigger and sequential steps. Reference prior outputs with{" "}
              <code className="font-mono text-foreground">{"{{steps.<id>.output}}"}</code>.
            </T>
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Label htmlFor={`${editorId}-enabled`}>
            <T>Enabled</T>
          </Label>
          <Switch
            id={`${editorId}-enabled`}
            checked={enabled}
            onCheckedChange={(checked) => setEnabled(Boolean(checked))}
            aria-label={gt`Enable workflow`}
          />
        </div>
      </div>

      {/* Metadata Inputs */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${editorId}-name`}>
            <T>Workflow name</T>
          </Label>
          <Input
            id={`${editorId}-name`}
            size="sm"
            value={name}
            placeholder={gt`Morning Executive Brief`}
            onChange={(event) => {
              setName(event.target.value);
              setValidationError(null);
            }}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${editorId}-description`}>
            <T>Description</T>
          </Label>
          <Input
            id={`${editorId}-description`}
            size="sm"
            value={description}
            placeholder={gt`Brief summary of what this automation accomplishes`}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      </div>

      {/* Trigger -> Steps Vertical Pipeline */}
      <div className="space-y-0">
        {/* Trigger Card */}
        <div className="space-y-3 rounded-xl border border-border/80 bg-background/80 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {renderTriggerIcon(trigger.kind)}
              <Badge variant="info" size="sm">
                <T>Trigger</T>
              </Badge>
              <span className="text-xs font-medium text-foreground">
                {m(TRIGGER_KIND_LABELS[trigger.kind])}
              </span>
            </div>

            <div className="w-48">
              <Select
                value={trigger.kind}
                onValueChange={(nextKind) => {
                  if (
                    nextKind === "schedule" ||
                    nextKind === "webhook" ||
                    nextKind === "messaging" ||
                    nextKind === "folder_watch" ||
                    nextKind === "calendar_pre_meeting" ||
                    nextKind === "git_event"
                  ) {
                    setTrigger(createDefaultTrigger(nextKind));
                    if (nextKind === "folder_watch") {
                      setFileExtensionsText(".pdf");
                    }
                    setValidationError(null);
                  }
                }}
              >
                <SelectTrigger size="xs" aria-label={gt`Trigger kind`}>
                  <SelectValue>{m(TRIGGER_KIND_LABELS[trigger.kind])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {TRIGGER_KINDS.map((kind) => (
                    <SelectItem key={kind} value={kind}>
                      {m(TRIGGER_KIND_LABELS[kind])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>

          {trigger.kind === "schedule" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-cron`}>
                  <T>Cron expression</T>
                </Label>
                <Input
                  id={`${editorId}-cron`}
                  size="sm"
                  font="mono"
                  placeholder="0 7 * * 1-5"
                  value={trigger.cronExpression}
                  onChange={(event) =>
                    setTrigger({ ...trigger, cronExpression: event.target.value })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-tz`}>
                  <T>Time zone (optional)</T>
                </Label>
                <Input
                  id={`${editorId}-tz`}
                  size="sm"
                  font="mono"
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- IANA timezone identifier example
                  placeholder="Asia/Jakarta"
                  value={trigger.timeZone ?? ""}
                  onChange={(event) => setTrigger({ ...trigger, timeZone: event.target.value })}
                />
              </div>
            </div>
          ) : null}

          {trigger.kind === "webhook" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-hook-id`}>
                  <T>Hook ID</T>
                </Label>
                <Input
                  id={`${editorId}-hook-id`}
                  size="sm"
                  font="mono"
                  placeholder="orbis-webhook"
                  value={trigger.hookId}
                  onChange={(event) => setTrigger({ ...trigger, hookId: event.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-hook-path`}>
                  <T>Path filter (optional)</T>
                </Label>
                <Input
                  id={`${editorId}-hook-path`}
                  size="sm"
                  font="mono"
                  placeholder="/events/billing"
                  value={trigger.pathFilter ?? ""}
                  onChange={(event) => setTrigger({ ...trigger, pathFilter: event.target.value })}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-hook-secret`}>
                  <T>Secret token (optional)</T>
                </Label>
                <Input
                  id={`${editorId}-hook-secret`}
                  size="sm"
                  type="password"
                  placeholder="••••••••"
                  value={trigger.secretToken ?? ""}
                  onChange={(event) => setTrigger({ ...trigger, secretToken: event.target.value })}
                />
              </div>
            </div>
          ) : null}

          {trigger.kind === "messaging" ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-msg-channel`}>
                  <T>Channel</T>
                </Label>
                <Select
                  value={trigger.channel}
                  onValueChange={(nextChannel) => {
                    if (
                      nextChannel === "whatsapp" ||
                      nextChannel === "telegram" ||
                      nextChannel === "discord" ||
                      nextChannel === "slack" ||
                      nextChannel === "any"
                    ) {
                      setTrigger({ ...trigger, channel: nextChannel });
                    }
                  }}
                >
                  <SelectTrigger id={`${editorId}-msg-channel`} size="sm">
                    <SelectValue>{m(CHANNEL_LABELS[trigger.channel])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {MESSAGING_TRIGGER_CHANNELS.map((channel) => (
                      <SelectItem key={channel} value={channel}>
                        {m(CHANNEL_LABELS[channel])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-msg-keyword`}>
                  <T>Keyword filter (optional)</T>
                </Label>
                <Input
                  id={`${editorId}-msg-keyword`}
                  size="sm"
                  placeholder={gt`pricing, invoice`}
                  value={trigger.keywordContains ?? ""}
                  onChange={(event) =>
                    setTrigger({ ...trigger, keywordContains: event.target.value })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-msg-sender`}>
                  <T>Sender match (optional)</T>
                </Label>
                <Input
                  id={`${editorId}-msg-sender`}
                  size="sm"
                  placeholder={gt`Name or phone`}
                  value={trigger.senderMatch ?? ""}
                  onChange={(event) => setTrigger({ ...trigger, senderMatch: event.target.value })}
                />
              </div>
            </div>
          ) : null}

          {trigger.kind === "folder_watch" ? (
            <div className="space-y-2">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor={`${editorId}-folder-path`}>
                    <T>Folder path</T>
                  </Label>
                  <Input
                    id={`${editorId}-folder-path`}
                    size="sm"
                    font="mono"
                    placeholder="~/Downloads"
                    value={trigger.folderPath}
                    onChange={(event) => setTrigger({ ...trigger, folderPath: event.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${editorId}-folder-ext`}>
                    <T>File extensions (comma-separated)</T>
                  </Label>
                  <Input
                    id={`${editorId}-folder-ext`}
                    size="sm"
                    font="mono"
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- file extension literal example
                    placeholder=".pdf, .csv"
                    value={fileExtensionsText}
                    onChange={(event) => {
                      const raw = event.target.value;
                      setFileExtensionsText(raw);
                      setTrigger({ ...trigger, fileExtensions: parseExtensionList(raw) });
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${editorId}-folder-debounce`}>
                    <T>Debounce (ms)</T>
                  </Label>
                  <Input
                    id={`${editorId}-folder-debounce`}
                    size="sm"
                    type="number"
                    min={0}
                    max={300_000}
                    value={String(trigger.debounceMs ?? 2000)}
                    onChange={(event) =>
                      setTrigger({
                        ...trigger,
                        debounceMs: clampInt(event.target.value, 0, 300_000, 2000),
                      })
                    }
                  />
                </div>
              </div>
              {folderPathValidation && !folderPathValidation.ok ? (
                <p className="text-xs text-destructive">{folderPathValidation.reason}</p>
              ) : null}
            </div>
          ) : null}

          {trigger.kind === "calendar_pre_meeting" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-cal-minutes`}>
                  <T>Minutes before meeting</T>
                </Label>
                <Input
                  id={`${editorId}-cal-minutes`}
                  size="sm"
                  type="number"
                  min={1}
                  max={180}
                  value={String(trigger.minutesBefore)}
                  onChange={(event) =>
                    setTrigger({
                      ...trigger,
                      minutesBefore: clampInt(event.target.value, 1, 180, 15),
                    })
                  }
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-cal-title`}>
                  <T>Meeting title contains (optional)</T>
                </Label>
                <Input
                  id={`${editorId}-cal-title`}
                  size="sm"
                  placeholder={gt`Sync, Standup, Review`}
                  value={trigger.titleContains ?? ""}
                  onChange={(event) =>
                    setTrigger({ ...trigger, titleContains: event.target.value })
                  }
                />
              </div>
            </div>
          ) : null}

          {trigger.kind === "git_event" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-git-kind`}>
                  <T>Git event</T>
                </Label>
                <Select
                  value={trigger.eventKind}
                  onValueChange={(nextEventKind) => {
                    if (
                      nextEventKind === "pr_opened" ||
                      nextEventKind === "pr_failed" ||
                      nextEventKind === "pr_merged" ||
                      nextEventKind === "issue_assigned"
                    ) {
                      setTrigger({ ...trigger, eventKind: nextEventKind });
                    }
                  }}
                >
                  <SelectTrigger id={`${editorId}-git-kind`} size="sm">
                    <SelectValue>{m(GIT_EVENT_LABELS[trigger.eventKind])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {GIT_EVENT_KINDS.map((kind) => (
                      <SelectItem key={kind} value={kind}>
                        {m(GIT_EVENT_LABELS[kind])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${editorId}-git-project`}>
                  <T>Project scope</T>
                </Label>
                <Select
                  value={trigger.projectId ?? "__all__"}
                  onValueChange={(nextProjectId) => {
                    setTrigger({
                      ...trigger,
                      projectId:
                        !nextProjectId || nextProjectId === "__all__"
                          ? null
                          : ProjectId.make(nextProjectId),
                    });
                  }}
                >
                  <SelectTrigger id={`${editorId}-git-project`} size="sm">
                    <SelectValue>
                      {trigger.projectId
                        ? (projectTitleById.get(trigger.projectId) ?? trigger.projectId)
                        : gt`All projects`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="__all__">
                      <T>All projects</T>
                    </SelectItem>
                    {environmentProjects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
          ) : null}
        </div>

        {/* Sequential Steps */}
        {steps.map((step, index) => {
          const stepKey = `${index}`;
          const httpUrlValidation =
            step.kind === "http_request" &&
            step.urlTemplate.trim().length > 0 &&
            !step.urlTemplate.includes("{{")
              ? validateAutomationHttpUrl(step.urlTemplate, {
                  allowLocalhost: Boolean(step.allowLocalhost),
                })
              : null;

          return (
            <div key={`${stepKey}-${step.id}`}>
              <div className="flex justify-center">
                <div className="h-5 w-px bg-border" aria-hidden />
              </div>

              <div className="space-y-3 rounded-xl border border-border/80 bg-background/80 p-4">
                {/* Step Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge variant="outline" size="sm">
                      <Var>{index + 1}</Var>
                    </Badge>
                    {renderStepIcon(step.kind)}
                    <div className="w-40">
                      <Select
                        value={step.kind}
                        onValueChange={(nextKind) => {
                          if (
                            nextKind === "condition" ||
                            nextKind === "ai_agent" ||
                            nextKind === "send_message" ||
                            nextKind === "obsidian_note" ||
                            nextKind === "http_request" ||
                            nextKind === "shell_cmd" ||
                            nextKind === "browser_task" ||
                            nextKind === "approval_gate"
                          ) {
                            switchStepKind(index, nextKind);
                          }
                        }}
                      >
                        <SelectTrigger size="xs" aria-label={gt`Step kind`}>
                          <SelectValue>{m(STEP_KIND_LABELS[step.kind])}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {STEP_KINDS.map((kind) => (
                            <SelectItem key={kind} value={kind}>
                              {m(STEP_KIND_LABELS[kind])}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      disabled={index === 0}
                      aria-label={gt`Move step up`}
                      onClick={() => moveStep(index, -1)}
                    >
                      <ArrowUpIcon className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      disabled={index === steps.length - 1}
                      aria-label={gt`Move step down`}
                      onClick={() => moveStep(index, 1)}
                    >
                      <ArrowDownIcon className="size-3.5" aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost-destructive"
                      aria-label={gt`Delete step`}
                      onClick={() => deleteStep(index)}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                </div>

                {/* Common Step ID + Label */}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor={`${editorId}-step-${index}-label`}>
                      <T>Step label</T>
                    </Label>
                    <Input
                      id={`${editorId}-step-${index}-label`}
                      size="compact"
                      placeholder={m(STEP_KIND_LABELS[step.kind])}
                      value={step.label ?? ""}
                      onChange={(event) =>
                        updateStepAt(index, { ...step, label: event.target.value })
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`${editorId}-step-${index}-id`}>
                      <T>Step ID (for template variables)</T>
                    </Label>
                    <Input
                      id={`${editorId}-step-${index}-id`}
                      size="compact"
                      font="mono"
                      value={step.id}
                      onChange={(event) => {
                        const nextId = event.target.value;
                        const oldId = step.id;
                        if (step.kind === "http_request" && oldId !== nextId) {
                          setHeadersByStepId((prev) => {
                            const existingRows = prev[oldId];
                            if (!existingRows) return prev;
                            const nextMap = { ...prev, [nextId]: existingRows };
                            delete nextMap[oldId];
                            return nextMap;
                          });
                        }
                        updateStepAt(index, { ...step, id: nextId });
                      }}
                    />
                  </div>
                </div>

                {/* Condition Step */}
                {step.kind === "condition" ? (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-cond-field-${index}`}>
                        <T>Field</T>
                      </Label>
                      <Input
                        id={`${editorId}-cond-field-${index}`}
                        size="sm"
                        font="mono"
                        placeholder="trigger.text"
                        value={step.field}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, field: event.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-cond-op-${index}`}>
                        <T>Operator</T>
                      </Label>
                      <Select
                        value={step.operator}
                        onValueChange={(nextOp) => {
                          if (
                            nextOp === "contains" ||
                            nextOp === "not_contains" ||
                            nextOp === "equals" ||
                            nextOp === "regex" ||
                            nextOp === "gt" ||
                            nextOp === "lt" ||
                            nextOp === "exists"
                          ) {
                            updateStepAt(index, { ...step, operator: nextOp });
                          }
                        }}
                      >
                        <SelectTrigger id={`${editorId}-cond-op-${index}`} size="sm">
                          <SelectValue>{m(CONDITION_OPERATOR_LABELS[step.operator])}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {CONDITION_OPERATORS.map((op) => (
                            <SelectItem key={op} value={op}>
                              {m(CONDITION_OPERATOR_LABELS[op])}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-cond-val-${index}`}>
                        <T>Value</T>
                      </Label>
                      <Input
                        id={`${editorId}-cond-val-${index}`}
                        size="sm"
                        disabled={step.operator === "exists"}
                        placeholder={
                          step.operator === "exists" ? gt`Not needed` : gt`Expected match`
                        }
                        value={step.value}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, value: event.target.value })
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {/* AI Agent Step */}
                {step.kind === "ai_agent" ? (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-ai-prompt-${index}`}>
                        <T>Prompt template</T>
                      </Label>
                      <Textarea
                        id={`${editorId}-ai-prompt-${index}`}
                        size="sm"
                        rows={3}
                        value={step.promptTemplate}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, promptTemplate: event.target.value })
                        }
                      />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-ai-project-${index}`}>
                          <T>Project context</T>
                        </Label>
                        <Select
                          value={step.projectId ?? "__none__"}
                          onValueChange={(nextProjectId) =>
                            updateStepAt(index, {
                              ...step,
                              projectId:
                                !nextProjectId || nextProjectId === "__none__"
                                  ? null
                                  : ProjectId.make(nextProjectId),
                            })
                          }
                        >
                          <SelectTrigger id={`${editorId}-ai-project-${index}`} size="sm">
                            <SelectValue>
                              {step.projectId
                                ? (projectTitleById.get(step.projectId) ?? step.projectId)
                                : gt`None`}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="__none__">
                              <T>None</T>
                            </SelectItem>
                            {environmentProjects.map((project) => (
                              <SelectItem key={project.id} value={project.id}>
                                {project.title}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-ai-model-${index}`}>
                          <T>Model override (optional)</T>
                        </Label>
                        <Input
                          id={`${editorId}-ai-model-${index}`}
                          size="sm"
                          font="mono"
                          placeholder={gt`Default model`}
                          value={step.model ?? ""}
                          onChange={(event) =>
                            updateStepAt(index, { ...step, model: event.target.value })
                          }
                        />
                      </div>
                      <div className="flex items-end pb-1">
                        <div className="flex items-center gap-2">
                          <Switch
                            id={`${editorId}-ai-obsidian-${index}`}
                            checked={Boolean(step.useObsidianMemory)}
                            onCheckedChange={(checked) =>
                              updateStepAt(index, {
                                ...step,
                                useObsidianMemory: Boolean(checked),
                              })
                            }
                          />
                          <Label htmlFor={`${editorId}-ai-obsidian-${index}`}>
                            <T>Use Obsidian memory</T>
                          </Label>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Send Message Step */}
                {step.kind === "send_message" ? (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-send-channel-${index}`}>
                          <T>Channel</T>
                        </Label>
                        <Select
                          value={step.channel}
                          onValueChange={(nextChannel) => {
                            if (
                              nextChannel === "whatsapp" ||
                              nextChannel === "telegram" ||
                              nextChannel === "discord" ||
                              nextChannel === "slack"
                            ) {
                              updateStepAt(index, { ...step, channel: nextChannel });
                            }
                          }}
                        >
                          <SelectTrigger id={`${editorId}-send-channel-${index}`} size="sm">
                            <SelectValue>{m(CHANNEL_LABELS[step.channel])}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {MESSAGING_CHANNELS.map((channel) => (
                              <SelectItem key={channel} value={channel}>
                                {m(CHANNEL_LABELS[channel])}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-send-target-${index}`}>
                          <T>Target recipient</T>
                        </Label>
                        <Input
                          id={`${editorId}-send-target-${index}`}
                          size="sm"
                          placeholder={gt`me or ${{ target: "{{trigger.sender}}" }}`}
                          value={step.target}
                          onChange={(event) =>
                            updateStepAt(index, { ...step, target: event.target.value })
                          }
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-send-msg-${index}`}>
                        <T>Message template</T>
                      </Label>
                      <Textarea
                        id={`${editorId}-send-msg-${index}`}
                        size="sm"
                        rows={2}
                        value={step.messageTemplate}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, messageTemplate: event.target.value })
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {/* Obsidian Note Step */}
                {step.kind === "obsidian_note" ? (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-obs-mode-${index}`}>
                          <T>Vault action</T>
                        </Label>
                        <Select
                          value={step.mode}
                          onValueChange={(nextMode) => {
                            if (
                              nextMode === "append" ||
                              nextMode === "create" ||
                              nextMode === "search"
                            ) {
                              updateStepAt(index, { ...step, mode: nextMode });
                            }
                          }}
                        >
                          <SelectTrigger id={`${editorId}-obs-mode-${index}`} size="sm">
                            <SelectValue>{m(OBSIDIAN_MODE_LABELS[step.mode])}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {OBSIDIAN_MODES.map((mode) => (
                              <SelectItem key={mode} value={mode}>
                                {m(OBSIDIAN_MODE_LABELS[mode])}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-obs-path-${index}`}>
                          <T>Note or folder path</T>
                        </Label>
                        <Input
                          id={`${editorId}-obs-path-${index}`}
                          size="sm"
                          font="mono"
                          // oxlint-disable-next-line t3code/no-untranslated-copy -- file path literal example
                          placeholder="Orbis/Automations.md"
                          value={step.notePath}
                          onChange={(event) =>
                            updateStepAt(index, { ...step, notePath: event.target.value })
                          }
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-obs-content-${index}`}>
                        {step.mode === "search" ? (
                          <T>Search query template</T>
                        ) : (
                          <T>Note content template</T>
                        )}
                      </Label>
                      <Textarea
                        id={`${editorId}-obs-content-${index}`}
                        size="sm"
                        rows={2}
                        value={step.contentTemplate}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, contentTemplate: event.target.value })
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {/* HTTP Request Step */}
                {step.kind === "http_request" ? (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-[8rem_minmax(0,1fr)_8rem]">
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-http-method-${index}`}>
                          <T>Method</T>
                        </Label>
                        <Select
                          value={step.method}
                          onValueChange={(nextMethod) => {
                            if (
                              nextMethod === "GET" ||
                              nextMethod === "POST" ||
                              nextMethod === "PUT" ||
                              nextMethod === "PATCH" ||
                              nextMethod === "DELETE"
                            ) {
                              updateStepAt(index, { ...step, method: nextMethod });
                            }
                          }}
                        >
                          <SelectTrigger id={`${editorId}-http-method-${index}`} size="sm">
                            <SelectValue>{step.method}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {HTTP_METHODS.map((method) => (
                              <SelectItem key={method} value={method}>
                                {method}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-http-url-${index}`}>
                          <T>URL template</T>
                        </Label>
                        <Input
                          id={`${editorId}-http-url-${index}`}
                          size="sm"
                          font="mono"
                          placeholder="https://api.example.com/webhook"
                          value={step.urlTemplate}
                          onChange={(event) =>
                            updateStepAt(index, { ...step, urlTemplate: event.target.value })
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-http-timeout-${index}`}>
                          <T>Timeout (ms)</T>
                        </Label>
                        <Input
                          id={`${editorId}-http-timeout-${index}`}
                          size="sm"
                          type="number"
                          min={100}
                          max={120_000}
                          value={String(step.timeoutMs ?? 10_000)}
                          onChange={(event) =>
                            updateStepAt(index, {
                              ...step,
                              timeoutMs: clampInt(event.target.value, 100, 120_000, 10_000),
                            })
                          }
                        />
                      </div>
                    </div>

                    {httpUrlValidation && !httpUrlValidation.ok ? (
                      <p className="text-xs text-destructive">{httpUrlValidation.reason}</p>
                    ) : null}

                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
                      <div className="space-y-0.5">
                        <Label htmlFor={`${editorId}-http-localhost-${index}`}>
                          <T>Allow localhost URLs</T>
                        </Label>
                        <p className="text-2xs text-muted-foreground">
                          <T>
                            Opt in only for trusted local services; cloud metadata and private LAN
                            IPs remain blocked.
                          </T>
                        </p>
                      </div>
                      <Switch
                        id={`${editorId}-http-localhost-${index}`}
                        checked={Boolean(step.allowLocalhost)}
                        onCheckedChange={(checked) =>
                          updateStepAt(index, { ...step, allowLocalhost: Boolean(checked) })
                        }
                      />
                    </div>

                    {/* Headers editor */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label>
                          <T>Headers (optional)</T>
                        </Label>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            setHeadersByStepId((prev) => ({
                              ...prev,
                              [step.id]: [
                                ...(prev[step.id] ?? []),
                                { id: randomUUID(), key: "", value: "" },
                              ],
                            }))
                          }
                        >
                          <PlusIcon className="size-3" aria-hidden />
                          <T>Add header</T>
                        </Button>
                      </div>
                      {(headersByStepId[step.id] ?? []).map((row, rowIndex) => (
                        <div
                          key={row.id}
                          className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
                        >
                          <Input
                            size="compact"
                            font="mono"
                            // oxlint-disable-next-line t3code/no-untranslated-copy -- HTTP header name literal
                            placeholder="Content-Type"
                            aria-label={gt`Header name`}
                            value={row.key}
                            onChange={(event) =>
                              setHeadersByStepId((prev) => ({
                                ...prev,
                                [step.id]: (prev[step.id] ?? []).map((entry, idx) =>
                                  idx === rowIndex ? { ...entry, key: event.target.value } : entry,
                                ),
                              }))
                            }
                          />
                          <Input
                            size="compact"
                            font="mono"
                            placeholder="application/json"
                            aria-label={gt`Header value`}
                            value={row.value}
                            onChange={(event) =>
                              setHeadersByStepId((prev) => ({
                                ...prev,
                                [step.id]: (prev[step.id] ?? []).map((entry, idx) =>
                                  idx === rowIndex
                                    ? { ...entry, value: event.target.value }
                                    : entry,
                                ),
                              }))
                            }
                          />
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt`Remove header`}
                            onClick={() =>
                              setHeadersByStepId((prev) => ({
                                ...prev,
                                [step.id]: (prev[step.id] ?? []).filter(
                                  (_, idx) => idx !== rowIndex,
                                ),
                              }))
                            }
                          >
                            <XIcon className="size-3" aria-hidden />
                          </Button>
                        </div>
                      ))}
                    </div>

                    {step.method !== "GET" ? (
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-http-body-${index}`}>
                          <T>Body template (optional)</T>
                        </Label>
                        <Textarea
                          id={`${editorId}-http-body-${index}`}
                          size="sm"
                          rows={2}
                          // oxlint-disable-next-line t3code/no-untranslated-copy -- JSON body template literal
                          placeholder='{"summary": "{{trigger.text}}"}'
                          value={step.bodyTemplate ?? ""}
                          onChange={(event) =>
                            updateStepAt(index, { ...step, bodyTemplate: event.target.value })
                          }
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Shell Command Step */}
                {step.kind === "shell_cmd" ? (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-shell-cmd-${index}`}>
                        <T>Command template</T>
                      </Label>
                      <Textarea
                        id={`${editorId}-shell-cmd-${index}`}
                        size="sm"
                        rows={2}
                        value={step.commandTemplate}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, commandTemplate: event.target.value })
                        }
                      />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-shell-cwd-${index}`}>
                          <T>Working directory (optional)</T>
                        </Label>
                        <Input
                          id={`${editorId}-shell-cwd-${index}`}
                          size="sm"
                          font="mono"
                          placeholder="~/projects"
                          value={step.cwd ?? ""}
                          onChange={(event) =>
                            updateStepAt(index, { ...step, cwd: event.target.value })
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-shell-timeout-${index}`}>
                          <T>Timeout (ms)</T>
                        </Label>
                        <Input
                          id={`${editorId}-shell-timeout-${index}`}
                          size="sm"
                          type="number"
                          min={100}
                          max={600_000}
                          value={String(step.timeoutMs ?? 30_000)}
                          onChange={(event) =>
                            updateStepAt(index, {
                              ...step,
                              timeoutMs: clampInt(event.target.value, 100, 600_000, 30_000),
                            })
                          }
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
                      <div className="space-y-0.5">
                        <Label htmlFor={`${editorId}-shell-approval-${index}`}>
                          <T>Require approval before running</T>
                        </Label>
                        <p className="text-2xs text-muted-foreground">
                          <T>
                            Recommended safety gate that pauses for owner sign-off before shell
                            execution.
                          </T>
                        </p>
                      </div>
                      <Switch
                        id={`${editorId}-shell-approval-${index}`}
                        checked={step.requireApproval}
                        onCheckedChange={(checked) =>
                          updateStepAt(index, { ...step, requireApproval: Boolean(checked) })
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {/* Browser Task Step */}
                {step.kind === "browser_task" ? (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-browser-action-${index}`}>
                        <T>Action</T>
                      </Label>
                      <Select
                        value={step.action}
                        onValueChange={(nextAction) => {
                          if (
                            nextAction === "extract_text" ||
                            nextAction === "screenshot" ||
                            nextAction === "check_selector"
                          ) {
                            updateStepAt(index, { ...step, action: nextAction });
                          }
                        }}
                      >
                        <SelectTrigger id={`${editorId}-browser-action-${index}`} size="sm">
                          <SelectValue>{m(BROWSER_ACTION_LABELS[step.action])}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {BROWSER_ACTIONS.map((action) => (
                            <SelectItem key={action} value={action}>
                              {m(BROWSER_ACTION_LABELS[action])}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-browser-url-${index}`}>
                        <T>URL template</T>
                      </Label>
                      <Input
                        id={`${editorId}-browser-url-${index}`}
                        size="sm"
                        font="mono"
                        placeholder="https://example.com"
                        value={step.urlTemplate}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, urlTemplate: event.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-browser-selector-${index}`}>
                        <T>CSS selector (optional)</T>
                      </Label>
                      <Input
                        id={`${editorId}-browser-selector-${index}`}
                        size="sm"
                        font="mono"
                        // oxlint-disable-next-line t3code/no-untranslated-copy -- CSS selector literal example
                        placeholder="main, .pricing"
                        value={step.selector ?? ""}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, selector: event.target.value })
                        }
                      />
                    </div>
                  </div>
                ) : null}

                {/* Approval Gate Step */}
                {step.kind === "approval_gate" ? (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <Label htmlFor={`${editorId}-gate-prompt-${index}`}>
                        <T>Approval prompt template</T>
                      </Label>
                      <Textarea
                        id={`${editorId}-gate-prompt-${index}`}
                        size="sm"
                        rows={2}
                        value={step.promptTemplate}
                        onChange={(event) =>
                          updateStepAt(index, { ...step, promptTemplate: event.target.value })
                        }
                      />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-gate-timeout-${index}`}>
                          <T>Timeout (minutes)</T>
                        </Label>
                        <Input
                          id={`${editorId}-gate-timeout-${index}`}
                          size="sm"
                          type="number"
                          min={1}
                          max={1440}
                          value={String(step.timeoutMinutes)}
                          onChange={(event) =>
                            updateStepAt(index, {
                              ...step,
                              timeoutMinutes: clampInt(event.target.value, 1, 1440, 60),
                            })
                          }
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${editorId}-gate-channel-${index}`}>
                          <T>Notify channel (optional)</T>
                        </Label>
                        <Select
                          value={step.notifyChannel ?? "__none__"}
                          onValueChange={(nextChannel) => {
                            if (!nextChannel || nextChannel === "__none__") {
                              updateStepAt(index, { ...step, notifyChannel: null });
                            } else if (
                              nextChannel === "whatsapp" ||
                              nextChannel === "telegram" ||
                              nextChannel === "discord" ||
                              nextChannel === "slack"
                            ) {
                              updateStepAt(index, { ...step, notifyChannel: nextChannel });
                            }
                          }}
                        >
                          <SelectTrigger id={`${editorId}-gate-channel-${index}`} size="sm">
                            <SelectValue>
                              {step.notifyChannel
                                ? m(CHANNEL_LABELS[step.notifyChannel])
                                : gt`None`}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="__none__">
                              <T>None</T>
                            </SelectItem>
                            {MESSAGING_CHANNELS.map((channel) => (
                              <SelectItem key={channel} value={channel}>
                                {m(CHANNEL_LABELS[channel])}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}

        <div className="flex justify-center">
          <div className="h-5 w-px bg-border" aria-hidden />
        </div>

        {/* Add Step Picker */}
        <div className="space-y-2.5 rounded-xl border border-dashed border-border/80 bg-muted/20 p-3.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <PlusIcon className="size-3.5" aria-hidden />
            <T>Add step</T>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {STEP_KINDS.map((kind) => (
              <Button key={kind} size="xs" variant="outline" onClick={() => addStep(kind)}>
                {renderStepIcon(kind)}
                {m(STEP_KIND_LABELS[kind])}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {validationError ? (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>Check workflow fields</T>
          </AlertTitle>
          <AlertDescription>{validationError}</AlertDescription>
        </Alert>
      ) : null}

      {errorMessage ? (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>Workflow error</T>
          </AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      {/* Bottom Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="default"
            disabled={!canSave || busyAction !== null}
            onClick={() => handleSubmitAction("save")}
          >
            <SaveIcon className="size-3.5" aria-hidden />
            {busyAction === "save" ? <T>Saving…</T> : <T>Save Workflow</T>}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!canSave || !canRun || busyAction !== null}
            onClick={() => handleSubmitAction("dry_run")}
          >
            <FlaskConicalIcon className="size-3.5" aria-hidden />
            {busyAction === "dry_run" ? <T>Running dry run…</T> : <T>Dry Run</T>}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!canSave || !canRun || busyAction !== null}
            onClick={() => handleSubmitAction("run")}
          >
            <PlayIcon className="size-3.5" aria-hidden />
            {busyAction === "run" ? <T>Running…</T> : <T>Run Now</T>}
          </Button>
        </div>

        <Button size="sm" variant="ghost" disabled={busyAction !== null} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
      </div>
    </section>
  );
}
