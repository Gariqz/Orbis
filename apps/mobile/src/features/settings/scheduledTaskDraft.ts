import { isWebhookDedupeTemplate, scheduledTaskThreadMode } from "@t3tools/contracts";
import type {
  AutomationDeliveryConfig,
  AutomationDeliveryTarget,
  AutomationMissedRunPolicy,
  AutomationPowerPolicy,
  MessagingGatewayChannel,
  ModelSelection,
  ProjectId,
  RuntimeMode,
  ScheduledTask,
  ScheduledTaskSchedule,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertInput,
  ScheduledTaskUpsertSchedule,
  ScheduledTaskWebhookSignature,
  ServerConfig,
  ThreadId,
} from "@t3tools/contracts";

import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import {
  parseMaxDeliveryAge,
  parseWebhookFilterDrafts,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import { validateCronExpression } from "@t3tools/shared/cron";
import type { AutomationRecipe, AutomationRecipeSchedule } from "@t3tools/shared/harnessPacks";
import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import { msg } from "gt-react-native";
import { m, type MessageResolver } from "../../i18n/messages";
import {
  buildModelOptions,
  resolveDefaultableModelSelection,
  resolveNewTaskModelSelection,
} from "../../lib/modelOptions";

export function scheduledTaskDefaultModel(
  config: ServerConfig | null,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
): ModelSelection | null {
  const settings = config?.settings ?? DEFAULT_SERVER_SETTINGS;
  const configured = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  const projectDefaultSelection =
    resolveDefaultableModelSelection(config, configured, project?.id ?? null) ??
    resolveDefaultableModelSelection(config, settings.defaultModelSelection, project?.id ?? null);
  return resolveNewTaskModelSelection({
    draftSelection: null,
    projectDefaultSelection,
    stickySelection: null,
    modelOptions: buildModelOptions(
      config,
      projectDefaultSelection,
      undefined,
      project?.id ?? null,
    ),
  });
}

export type ScheduleMode =
  | "fixed_time"
  | "once"
  | "interval"
  | "webhook"
  | "cron"
  | "url_watch"
  | "digest";

export type DeliveryTargetChoice = "in_app" | MessagingGatewayChannel | "obsidian_daily_log";

export type ScheduleDraft = {
  readonly mode: ScheduleMode;
  readonly timeOfDay: string;
  /** ISO time for a one-time run. Empty until the user picks the "Once" mode. */
  readonly runAt: string;
  readonly weekdays: ReadonlyArray<number>;
  readonly intervalMinutes: string;
  readonly cronExpression: string;
  readonly timeZone: string;
  readonly watchUrl: string;
  readonly watchExtractPath: string;
  readonly watchExtractRegex: string;
  readonly watchAlertOnStatusChange: boolean;
  readonly digestIncludeProjects: "all" | "task_project";
  readonly signature: ScheduledTaskWebhookSignature | null;
  readonly maxDeliveryAgeMinutes: string;
  readonly replayKey: string;
  readonly coalesceKey: string;
  readonly coalesceWindowSeconds: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
};

export const DEFAULT_SCHEDULE: ScheduleDraft = {
  mode: "fixed_time",
  timeOfDay: "09:00",
  runAt: "",
  weekdays: [1, 2, 3, 4, 5],
  intervalMinutes: "15",
  cronExpression: "0 9 * * 1-5",
  timeZone: "",
  watchUrl: "",
  watchExtractPath: "",
  watchExtractRegex: "",
  watchAlertOnStatusChange: true,
  digestIncludeProjects: "task_project",
  signature: null,
  maxDeliveryAgeMinutes: "",
  replayKey: "",
  coalesceKey: "",
  coalesceWindowSeconds: "",
  filters: [],
  savedFilters: [],
};

export function scheduleDraftForSchedule(
  schedule: ScheduledTaskSchedule | AutomationRecipeSchedule,
): ScheduleDraft {
  switch (schedule.type) {
    case "fixed_time":
      return {
        ...DEFAULT_SCHEDULE,
        timeOfDay: schedule.timeOfDay,
        weekdays: schedule.weekdays?.length
          ? [...new Set(schedule.weekdays)].sort((a, b) => a - b)
          : [0, 1, 2, 3, 4, 5, 6],
        timeZone: schedule.timeZone ?? "",
      };
    case "once":
      return { ...DEFAULT_SCHEDULE, mode: "once", runAt: schedule.runAt };
    case "interval":
      return {
        ...DEFAULT_SCHEDULE,
        mode: "interval",
        intervalMinutes: String(Math.max(1, schedule.everyMs / 60_000)),
      };
    case "cron":
      return {
        ...DEFAULT_SCHEDULE,
        mode: "cron",
        cronExpression: schedule.expression,
        timeZone: schedule.timeZone ?? "",
      };
    case "url_watch":
      return {
        ...DEFAULT_SCHEDULE,
        mode: "url_watch",
        watchUrl: schedule.url,
        intervalMinutes: String(Math.max(1, schedule.everyMs / 60_000)),
        watchExtractPath: schedule.extractPath ?? "",
        watchExtractRegex: schedule.extractRegex ?? "",
        watchAlertOnStatusChange: schedule.alertOnStatusChange ?? false,
      };
    case "digest":
      return {
        ...DEFAULT_SCHEDULE,
        mode: "digest",
        cronExpression: schedule.expression ?? "",
        timeOfDay: schedule.timeOfDay ?? DEFAULT_SCHEDULE.timeOfDay,
        weekdays: schedule.weekdays?.length
          ? [...new Set(schedule.weekdays)].sort((a, b) => a - b)
          : [0, 1, 2, 3, 4, 5, 6],
        timeZone: schedule.timeZone ?? "",
        digestIncludeProjects: schedule.includeProjects ?? "task_project",
      };
    case "webhook":
      return {
        ...DEFAULT_SCHEDULE,
        mode: "webhook",
        signature: schedule.signature,
        replayKey: schedule.dedupe?.replayKey ?? "",
        coalesceKey: schedule.dedupe?.coalesceKey ?? "",
        coalesceWindowSeconds:
          schedule.dedupe?.coalesceWindowSeconds === undefined
            ? ""
            : String(schedule.dedupe.coalesceWindowSeconds),
        maxDeliveryAgeMinutes:
          schedule.maxDeliveryAgeMinutes == null ? "" : String(schedule.maxDeliveryAgeMinutes),
        filters: webhookFilterDrafts(schedule.filters),
        savedFilters: webhookFilterDrafts(schedule.filters),
      };
  }
}

export function scheduleDraftForTask(task: Pick<ScheduledTask, "schedule">): ScheduleDraft {
  return scheduleDraftForSchedule(task.schedule);
}

export function parseIntervalMinutes(value: string): number {
  return Number(value.trim().replace(",", "."));
}

export function validateWatchUrl(raw: string, resolve: MessageResolver = m): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return resolve(msg("Enter a URL to watch."));
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return resolve(msg("URL must start with http:// or https://."));
    }
    return null;
  } catch {
    return resolve(msg("Enter a valid URL (for example https://example.com/health)."));
  }
}

export function validateExtractRegex(raw: string, resolve: MessageResolver = m): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const compiled = new RegExp(trimmed);
    return compiled.source.length >= 0 ? null : null;
  } catch (error) {
    return error instanceof Error ? error.message : resolve(msg("Invalid regular expression."));
  }
}

export function scheduleFromDraft(draft: ScheduleDraft): ScheduledTaskUpsertSchedule | null {
  if (draft.mode === "webhook") {
    const maxDeliveryAgeMinutes = parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes);
    if (maxDeliveryAgeMinutes === undefined) return null;
    const replayKey = draft.replayKey.trim();
    const coalesceKey = draft.coalesceKey.trim();
    if ([replayKey, coalesceKey].some((key) => key && !isWebhookDedupeTemplate(key))) return null;
    const coalesceWindowSeconds = draft.coalesceWindowSeconds?.trim()
      ? Number(draft.coalesceWindowSeconds)
      : undefined;
    if (
      coalesceWindowSeconds !== undefined &&
      (!Number.isInteger(coalesceWindowSeconds) ||
        coalesceWindowSeconds < 10 ||
        coalesceWindowSeconds > 3600)
    )
      return null;
    const parsedFilters = parseWebhookFilterDrafts(draft.filters);
    if (!("filters" in parsedFilters)) return null;
    // No secret is sent, so the server keeps the stored one.
    return {
      type: "webhook",
      signature:
        draft.signature === null
          ? null
          : {
              header: draft.signature.header,
              encoding: draft.signature.encoding,
              prefix: draft.signature.prefix,
            },
      maxDeliveryAgeMinutes,
      ...(replayKey || coalesceKey || coalesceWindowSeconds !== undefined
        ? {
            dedupe: {
              ...(replayKey ? { replayKey } : {}),
              ...(coalesceKey ? { coalesceKey } : {}),
              ...(coalesceWindowSeconds === undefined ? {} : { coalesceWindowSeconds }),
            },
          }
        : { dedupe: {} }),
      // Only edited filters are sent; the server keeps the stored ones otherwise.
      ...(webhookFilterDraftsChanged(draft.savedFilters, draft.filters)
        ? { filters: parsedFilters.filters }
        : {}),
    };
  }
  if (draft.mode === "once") {
    const runAt = new Date(draft.runAt);
    return Number.isNaN(runAt.getTime()) ? null : { type: "once", runAt: runAt.toISOString() };
  }
  if (draft.mode === "interval") {
    const minutes = parseIntervalMinutes(draft.intervalMinutes);
    const everyMs = Math.round(minutes * 60_000);
    return minutes >= 1 && Number.isSafeInteger(everyMs) ? { type: "interval", everyMs } : null;
  }
  const timeZone = draft.timeZone.trim();
  if (draft.mode === "cron") {
    const expression = draft.cronExpression.trim();
    if (validateCronExpression(expression) !== null) return null;
    return {
      type: "cron",
      expression,
      ...(timeZone ? { timeZone } : {}),
    };
  }
  if (draft.mode === "url_watch") {
    const url = draft.watchUrl.trim();
    if (validateWatchUrl(url) !== null) return null;
    const minutes = parseIntervalMinutes(draft.intervalMinutes);
    const everyMs = Math.round(minutes * 60_000);
    if (!(minutes >= 1 && Number.isSafeInteger(everyMs))) return null;
    const extractPath = draft.watchExtractPath.trim();
    const extractRegex = draft.watchExtractRegex.trim();
    if (validateExtractRegex(extractRegex) !== null) return null;
    return {
      type: "url_watch",
      url,
      everyMs,
      ...(extractPath ? { extractPath } : {}),
      ...(extractRegex ? { extractRegex } : {}),
      alertOnStatusChange: draft.watchAlertOnStatusChange,
    };
  }
  if (draft.mode === "digest") {
    const expression = draft.cronExpression.trim();
    if (expression.length > 0) {
      if (validateCronExpression(expression) !== null) return null;
      return {
        type: "digest",
        expression,
        ...(timeZone ? { timeZone } : {}),
        includeProjects: draft.digestIncludeProjects,
      };
    }
    const weekdays = [...new Set(draft.weekdays)].sort((a, b) => a - b);
    if (
      !/^([01]?\d|2[0-3]):[0-5]\d$/.test(draft.timeOfDay) ||
      weekdays.length === 0 ||
      weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    ) {
      return null;
    }
    return {
      type: "digest",
      timeOfDay: draft.timeOfDay,
      ...(weekdays.length === 7 ? {} : { weekdays }),
      ...(timeZone ? { timeZone } : {}),
      includeProjects: draft.digestIncludeProjects,
    };
  }
  const weekdays = [...new Set(draft.weekdays)].sort((a, b) => a - b);
  if (
    !/^([01]?\d|2[0-3]):[0-5]\d$/.test(draft.timeOfDay) ||
    weekdays.length === 0 ||
    weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
  ) {
    return null;
  }
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay,
    ...(weekdays.length === 7 ? {} : { weekdays }),
    ...(timeZone ? { timeZone } : {}),
  };
}

type Workspace = "worktree" | "root" | "existing_worktree";
export type ScheduledTaskDraft = {
  readonly task: ScheduledTask | null;
  readonly title: string;
  readonly prompt: string;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  readonly modelSelection: ModelSelection | null;
  readonly modelSelectionIsExplicit: boolean;
  readonly schedule: ScheduleDraft;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly workspace: Workspace;
  readonly baseRef: string;
  readonly checkoutPath: string;
  readonly enabled: boolean;
  readonly startFromOrigin: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly allProjects: boolean;
  readonly powerPolicy: AutomationPowerPolicy;
  readonly missedRunPolicy: AutomationMissedRunPolicy;
  readonly deliveryTarget: DeliveryTargetChoice;
  readonly deliveryFormat: "concise" | "full";
  readonly notifyOnlyOnAction: boolean;
  readonly suppressIfUnchanged: boolean;
};

function draftSignature(draft: ScheduledTaskDraft): string {
  return JSON.stringify([
    draft.title,
    draft.prompt,
    draft.projectId,
    draft.threadId,
    draft.modelSelection?.instanceId,
    draft.modelSelection?.model,
    [...(draft.modelSelection?.options ?? [])]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((option) => [option.id, option.value]),
    draft.schedule.mode,
    draft.schedule.timeOfDay,
    draft.schedule.runAt,
    [...draft.schedule.weekdays].sort((a, b) => a - b),
    draft.schedule.intervalMinutes,
    draft.schedule.cronExpression,
    draft.schedule.timeZone,
    draft.schedule.watchUrl,
    draft.schedule.watchExtractPath,
    draft.schedule.watchExtractRegex,
    draft.schedule.watchAlertOnStatusChange,
    draft.schedule.digestIncludeProjects,
    draft.schedule.maxDeliveryAgeMinutes,
    draft.schedule.replayKey,
    draft.schedule.coalesceKey,
    draft.schedule.coalesceWindowSeconds,
    draft.schedule.filters.map(({ path, op, value }) => [path, op, value]),
    draft.threadMode,
    draft.workspace,
    draft.baseRef,
    draft.checkoutPath,
    draft.enabled,
    draft.startFromOrigin,
    draft.runtimeMode,
    draft.allProjects,
    draft.powerPolicy,
    draft.missedRunPolicy,
    draft.deliveryTarget,
    draft.deliveryFormat,
    draft.notifyOnlyOnAction,
    draft.suppressIfUnchanged,
  ]);
}

export function hasScheduledTaskDraftChanges(
  initial: ScheduledTaskDraft,
  current: ScheduledTaskDraft,
): boolean {
  return draftSignature(initial) !== draftSignature(current);
}

export function moveDraftToThread(
  draft: ScheduledTaskDraft,
  thread: { readonly id: ThreadId; readonly projectId: ProjectId },
): ScheduledTaskDraft {
  return {
    ...draft,
    threadId: thread.id,
    projectId: thread.projectId,
    threadMode: draft.threadMode === "new_thread" ? "continue" : draft.threadMode,
  };
}

/** Leaves the thread but keeps the mode. Matches MCP: new threads stay out of the shared checkout. */
export function unbindDraftFromThread(draft: ScheduledTaskDraft): ScheduledTaskDraft {
  if (draft.threadId === null) return draft;
  return {
    ...draft,
    threadId: null,
    ...(draft.workspace === "root"
      ? { workspace: "worktree" as const, startFromOrigin: true }
      : {}),
  };
}

export function changeDraftProject(
  draft: ScheduledTaskDraft,
  projectId: ProjectId,
): ScheduledTaskDraft {
  if (projectId === draft.projectId) return draft;
  return { ...unbindDraftFromThread(draft), projectId, baseRef: "", checkoutPath: "" };
}

export function createDraft(
  projectId: ProjectId | null,
  modelSelection: ModelSelection | null,
): ScheduledTaskDraft {
  return {
    task: null,
    title: "",
    prompt: "",
    projectId,
    threadId: null,
    modelSelection,
    modelSelectionIsExplicit: false,
    schedule: DEFAULT_SCHEDULE,
    threadMode: "new_thread",
    workspace: "worktree",
    baseRef: "",
    checkoutPath: "",
    enabled: true,
    startFromOrigin: true,
    runtimeMode: "full-access",
    allProjects: false,
    powerPolicy: "always",
    missedRunPolicy: "skip",
    deliveryTarget: "in_app",
    deliveryFormat: "concise",
    notifyOnlyOnAction: false,
    suppressIfUnchanged: false,
  };
}

function deliverySelectionFromTask(task: ScheduledTask): {
  readonly deliveryTarget: DeliveryTargetChoice;
  readonly deliveryFormat: "concise" | "full";
  readonly notifyOnlyOnAction: boolean;
  readonly suppressIfUnchanged: boolean;
} {
  const targets = task.delivery?.targets ?? [];
  const channelTarget = targets.find((target) => target.kind === "channel");
  const obsidianTarget = targets.find((target) => target.kind === "obsidian_daily_log");
  return {
    deliveryTarget:
      channelTarget?.kind === "channel"
        ? channelTarget.channel
        : obsidianTarget
          ? "obsidian_daily_log"
          : "in_app",
    deliveryFormat:
      channelTarget?.kind === "channel" && channelTarget.format === "full" ? "full" : "concise",
    notifyOnlyOnAction: task.delivery?.notifyOnlyOnAction ?? false,
    suppressIfUnchanged: task.delivery?.suppressIfUnchanged ?? false,
  };
}

export function editDraft(task: ScheduledTask): ScheduledTaskDraft {
  const delivery = deliverySelectionFromTask(task);
  return {
    task,
    title: task.title,
    prompt: task.prompt,
    projectId: task.projectId,
    threadId: task.threadId,
    modelSelection: task.modelSelection,
    modelSelectionIsExplicit: true,
    schedule: scheduleDraftForTask(task),
    threadMode: scheduledTaskThreadMode(task),
    workspace: task.workspaceStrategy.type,
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "",
    checkoutPath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    enabled: task.enabled,
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    runtimeMode: task.runtimeMode,
    allProjects: task.allProjects ?? false,
    powerPolicy: task.powerPolicy ?? "always",
    missedRunPolicy: task.missedRunPolicy ?? "skip",
    ...delivery,
  };
}

const CHANNEL_ORDER: readonly MessagingGatewayChannel[] = [
  "whatsapp",
  "telegram",
  "discord",
  "slack",
];

export function preferredRecipeChannel(
  config: { readonly settings?: ServerConfig["settings"] | undefined } | null | undefined,
): MessagingGatewayChannel {
  const gateways = config?.settings?.messagingGateways;
  if (!gateways) return "whatsapp";
  return CHANNEL_ORDER.find((channel) => gateways[channel].enabled) ?? "whatsapp";
}

export function draftFromAutomationRecipe(
  recipe: AutomationRecipe,
  baseDraft: ScheduledTaskDraft,
  preferredChannel: MessagingGatewayChannel = "whatsapp",
): ScheduledTaskDraft {
  const schedule = recipe.schedule ? scheduleDraftForSchedule(recipe.schedule) : baseDraft.schedule;
  const targetKinds = recipe.deliveryPolicy?.targetKinds ?? [];
  const deliveryTarget: DeliveryTargetChoice = targetKinds.includes("channel")
    ? preferredChannel
    : targetKinds.includes("obsidian_daily_log")
      ? "obsidian_daily_log"
      : "in_app";
  return {
    ...baseDraft,
    task: null,
    title: recipe.name,
    prompt: recipe.promptTemplate,
    schedule,
    workspace: recipe.useWorktree ? "worktree" : baseDraft.workspace,
    allProjects: recipe.allProjects ?? false,
    powerPolicy: recipe.powerPolicy ?? "always",
    deliveryTarget,
    deliveryFormat: recipe.deliveryPolicy?.format ?? "concise",
    notifyOnlyOnAction: recipe.deliveryPolicy?.notifyOnlyOnAction ?? false,
    suppressIfUnchanged: recipe.deliveryPolicy?.suppressIfUnchanged ?? false,
  };
}

export function deliveryFromDraft(draft: ScheduledTaskDraft): AutomationDeliveryConfig {
  const existingTargets = draft.task?.delivery?.targets ?? [];
  const existingChannel =
    draft.deliveryTarget === "whatsapp" ||
    draft.deliveryTarget === "telegram" ||
    draft.deliveryTarget === "discord" ||
    draft.deliveryTarget === "slack"
      ? existingTargets.find(
          (target) => target.kind === "channel" && target.channel === draft.deliveryTarget,
        )
      : undefined;
  const existingObsidian =
    draft.deliveryTarget === "obsidian_daily_log"
      ? existingTargets.find((target) => target.kind === "obsidian_daily_log")
      : undefined;
  const primaryTarget: AutomationDeliveryTarget =
    draft.deliveryTarget === "in_app"
      ? { kind: "in_app" }
      : draft.deliveryTarget === "obsidian_daily_log"
        ? {
            kind: "obsidian_daily_log",
            ...(existingObsidian?.kind === "obsidian_daily_log" && existingObsidian.projectName
              ? { projectName: existingObsidian.projectName }
              : {}),
          }
        : {
            kind: "channel",
            channel: draft.deliveryTarget,
            ...(existingChannel?.kind === "channel" && existingChannel.conversationId
              ? { conversationId: existingChannel.conversationId }
              : {}),
            format: draft.deliveryFormat,
          };
  return {
    targets: [primaryTarget],
    notifyOnlyOnAction: draft.notifyOnlyOnAction,
    suppressIfUnchanged: draft.suppressIfUnchanged,
    ...(draft.task?.delivery?.onSuccess !== undefined
      ? { onSuccess: draft.task.delivery.onSuccess }
      : {}),
    ...(draft.task?.delivery?.onFailure !== undefined
      ? { onFailure: draft.task.delivery.onFailure }
      : {}),
  };
}

export function buildScheduledTaskUpsertInput(args: {
  readonly draft: ScheduledTaskDraft;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly schedule: ScheduledTaskUpsertSchedule;
  readonly worktreeBaseRef: string;
  readonly offersThreadModes: boolean;
  readonly runtimeMode: RuntimeMode;
}): ScheduledTaskUpsertInput {
  const { draft } = args;
  const includeDelivery =
    draft.deliveryTarget !== "in_app" ||
    draft.notifyOnlyOnAction ||
    draft.suppressIfUnchanged ||
    draft.task?.delivery !== undefined;
  return {
    ...(draft.task ? { id: draft.task.id, requireExisting: true } : {}),
    title: draft.title.trim(),
    prompt: draft.prompt.trim(),
    projectId: args.projectId,
    modelSelection: args.modelSelection,
    schedule: args.schedule,
    enabled: draft.enabled,
    threadId: draft.threadId,
    ...(draft.threadId === null && draft.task?.threadId != null ? { unbindThread: true } : {}),
    ...(args.offersThreadModes ? { threadMode: draft.threadMode } : {}),
    workspaceStrategy:
      draft.workspace === "root"
        ? { type: "root" }
        : draft.workspace === "existing_worktree"
          ? { type: "existing_worktree", worktreePath: draft.checkoutPath.trim() }
          : {
              type: "worktree",
              baseRef: args.worktreeBaseRef,
              startFromOrigin: draft.startFromOrigin,
            },
    runtimeMode: args.runtimeMode,
    interactionMode: draft.task?.interactionMode ?? "default",
    creationSource: draft.task?.creationSource ?? "mobile",
    ...(draft.allProjects || draft.task?.allProjects !== undefined
      ? { allProjects: draft.allProjects }
      : {}),
    ...(draft.powerPolicy !== "always" || draft.task?.powerPolicy !== undefined
      ? { powerPolicy: draft.powerPolicy }
      : {}),
    ...(draft.missedRunPolicy !== "skip" || draft.task?.missedRunPolicy !== undefined
      ? { missedRunPolicy: draft.missedRunPolicy }
      : {}),
    ...(includeDelivery ? { delivery: deliveryFromDraft(draft) } : {}),
  };
}
