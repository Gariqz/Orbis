import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { isListedThreadLineage, isWebhookDedupeTemplate } from "@t3tools/contracts";
import {
  type AutomationDeliveryConfig,
  type AutomationDeliveryTarget,
  type AutomationMissedRunPolicy,
  type AutomationPowerPolicy,
  type AutomationPreCheckConfig,
  type AutomationQuietHours,
  EnvironmentId,
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  type MessagingGatewayChannel,
  type ProjectId,
  ScheduledTaskId,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  type ScheduledTaskThreadMode,
  type ScheduledTaskUpsertSchedule,
  scheduledTaskThreadMode,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  parseMaxDeliveryAge,
  parseWebhookFilterDrafts,
  webhookFilterDrafts,
  webhookFilterDraftsChanged,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { describeCronExpression, validateCronExpression } from "@t3tools/shared/cron";
import type { AutomationRecipe } from "@t3tools/shared/harnessPacks";
import { msg, type Msg } from "gt-react";

import {
  resolveProjectSettings,
  type LegacyProjectSettingsFields,
} from "@t3tools/shared/projectSettings";
import { getActiveLocale, m, type MessageResolver } from "../../i18n/messages";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { formatDateTimeTimestamp, formatTimeOfDay } from "../../timestampFormat";

import type { ResolvedSettingsScope } from "./settingsScope";

/** Abbreviated weekday name, 0 = Sunday. */
export function weekdayShortLabel(day: number, locale: string = getActiveLocale()): string {
  // 2024-01-07 was a Sunday.
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(2024, 0, 7 + day)),
  );
}

export function scheduleLabel(
  schedule: ScheduledTaskSchedule,
  timestampFormat: TimestampFormat,
  timeZone?: string,
  runAt?: string | null,
  resolve: MessageResolver = m,
  locale: string = getActiveLocale(),
): string {
  if (schedule.type === "webhook") return resolve(msg("On webhook"));
  if (schedule.type === "cron") {
    const summary = describeCronExpression(schedule.expression);
    const zone = scheduleTimeZoneLabel(schedule.timeZone ?? timeZone, runAt);
    return zone === undefined ? summary : `${summary} ${zone}`;
  }
  if (schedule.type === "url_watch") {
    const minutes = Math.max(1, Math.round(schedule.everyMs / 60_000));
    let host = schedule.url;
    try {
      host = new URL(schedule.url).host || schedule.url;
    } catch {
      // Keep raw string when URL cannot be parsed.
    }
    return resolve(msg`URL watch (${{ host }}) · every ${{ minutes }} min`);
  }
  if (schedule.type === "digest") {
    const zone = scheduleTimeZoneLabel(schedule.timeZone ?? timeZone, runAt);
    if (schedule.expression) {
      const summary = describeCronExpression(schedule.expression);
      return zone === undefined
        ? resolve(msg`Digest · ${{ summary }}`)
        : resolve(msg`Digest · ${{ summary }} ${{ zone }}`);
    }
    if (schedule.timeOfDay) {
      const time = formatTimeOfDay(schedule.timeOfDay, timestampFormat);
      return zone === undefined
        ? resolve(msg`Digest · Daily at ${{ time }}`)
        : resolve(msg`Digest · Daily at ${{ time }} ${{ zone }}`);
    }
    return resolve(msg("Digest"));
  }
  if (schedule.type === "once") {
    return resolve(
      msg`Once, ${{ time: formatDateTimeTimestamp(schedule.runAt, timestampFormat) }}`,
    );
  }
  if (schedule.type === "interval") {
    const minutes = schedule.everyMs / 60_000;
    return Number.isInteger(minutes)
      ? resolve(msg`Every ${{ minutes }} min`)
      : resolve(msg`Every ${{ seconds: Math.round(schedule.everyMs / 1000) }} sec`);
  }
  const weekdays = [...new Set(schedule.weekdays ?? [])]
    .filter((day) => day >= 0 && day <= 6)
    .toSorted((a, b) => a - b);
  const time = formatTimeOfDay(schedule.timeOfDay, timestampFormat);
  const zone = scheduleTimeZoneLabel(timeZone, runAt);
  if (weekdays.length === 0 || weekdays.length === 7) {
    return zone === undefined
      ? resolve(msg`Daily at ${{ time }}`)
      : resolve(msg`Daily at ${{ time }} ${{ zone }}`);
  }
  if (weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5)) {
    return zone === undefined
      ? resolve(msg`Weekdays at ${{ time }}`)
      : resolve(msg`Weekdays at ${{ time }} ${{ zone }}`);
  }
  const days = weekdays.map((day) => weekdayShortLabel(day, locale)).join(", ");
  return zone === undefined
    ? resolve(msg`${{ days }} at ${{ time }}`)
    : resolve(msg`${{ days }} at ${{ time }} ${{ zone }}`);
}

export function matchesScheduledTaskScope(
  scope: ResolvedSettingsScope,
  environmentId: EnvironmentId,
  projectId: ProjectId,
): boolean {
  if (scope.kind === "unavailable" || !scope.environmentIds.includes(environmentId)) return false;
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.some(
      (member) => member.environmentId === environmentId && member.id === projectId,
    );
  }
  return true;
}

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeScheduledTaskId = Schema.decodeUnknownOption(ScheduledTaskId);

export function validateScheduledTasksSearch(raw: Record<string, unknown>): {
  environmentId?: EnvironmentId | undefined;
  taskId?: ScheduledTaskId | undefined;
} {
  // A present but invalid key decodes to explicit undefined so the router's search merge cannot
  // keep the raw value; an absent key stays absent so retainSettingsScope still carries the scope.
  return {
    ...(Object.hasOwn(raw, "environmentId")
      ? { environmentId: Option.getOrUndefined(decodeEnvironmentId(raw.environmentId)) }
      : {}),
    ...(Object.hasOwn(raw, "taskId")
      ? { taskId: Option.getOrUndefined(decodeScheduledTaskId(raw.taskId)) }
      : {}),
  };
}

export type ScheduleMode =
  | "fixed"
  | "cron"
  | "once"
  | "interval"
  | "url_watch"
  | "digest"
  | "webhook";
export type WorkspaceMode = "root" | "worktree" | "existing_worktree";
export type DeliveryTargetChoice = "in_app" | MessagingGatewayChannel | "obsidian_daily_log";
export type PreCheckKindChoice = "none" | AutomationPreCheckConfig["kind"];

export interface DraftState {
  readonly editingId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly scheduleMode: ScheduleMode;
  readonly intervalMinutes: string;
  readonly timeOfDay: string;
  readonly cronExpression: string;
  readonly timeZone: string;
  readonly urlWatchUrl: string;
  readonly urlWatchIntervalMinutes: string;
  readonly urlWatchExtractPath: string;
  readonly urlWatchExtractRegex: string;
  readonly urlWatchAlertOnStatusChange: boolean;
  readonly digestExpression: string;
  readonly digestIncludeProjects: "all" | "task_project";
  readonly allProjects: boolean;
  readonly quietHoursEnabled: boolean;
  readonly quietHoursStart: string;
  readonly quietHoursEnd: string;
  readonly quietHoursMode: "skip" | "defer";
  readonly powerPolicy: AutomationPowerPolicy;
  readonly missedRunPolicy: AutomationMissedRunPolicy;
  readonly preCheckKind: PreCheckKindChoice;
  readonly preCheckCommand: string;
  readonly deliveryTarget: DeliveryTargetChoice;
  readonly deliveryNotifyOnlyOnAction: boolean;
  readonly deliverySuppressIfUnchanged: boolean;
  readonly deliveryFormat: "concise" | "full";
  readonly savedDelivery: AutomationDeliveryConfig | undefined;
  /** Local date and time as a `datetime-local` input value, such as 2026-11-02T15:00. */
  readonly runAt: string;
  /** The stored ISO run time, sent back unchanged when the field was not edited. */
  readonly savedRunAt: string;
  readonly weekdays: ReadonlySet<number>;
  readonly projectId: string;
  readonly threadId: string;
  /** The thread the form opened with, so a save can tell a cleared destination from an unbound one. */
  readonly savedThreadId: string;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly startFromOrigin: boolean;
  readonly existingWorktreePath: string;
  readonly modelSelection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly signatureEnabled: boolean;
  readonly signatureHeader: string;
  readonly signatureEncoding: "hex" | "base64";
  readonly signaturePrefix: string;
  /** Write-only: empty keeps the secret already stored on the server. */
  readonly signatureSecret: string;
  readonly maxDeliveryAgeMinutes: string;
  readonly replayKey: string;
  readonly coalesceKey: string;
  readonly coalesceWindowSeconds: string;
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  /** The filter rows the form opened with. */
  readonly savedFilters: ReadonlyArray<WebhookFilterDraft>;
}

const WEBHOOK_SIGNATURE_DEFAULTS = {
  signatureHeader: "x-hub-signature-256",
  signatureEncoding: "hex",
  signaturePrefix: "sha256=",
} as const;

export function buildEmptyScheduledTaskDraft(overrides: Partial<DraftState> = {}): DraftState {
  return {
    editingId: null,
    title: "",
    prompt: "",
    enabled: true,
    scheduleMode: "cron",
    intervalMinutes: "15",
    timeOfDay: "09:00",
    cronExpression: "0 9 * * 1-5",
    timeZone: "",
    urlWatchUrl: "https://example.com/health",
    urlWatchIntervalMinutes: "15",
    urlWatchExtractPath: "",
    urlWatchExtractRegex: "",
    urlWatchAlertOnStatusChange: true,
    digestExpression: "0 8 * * *",
    digestIncludeProjects: "all",
    allProjects: false,
    quietHoursEnabled: false,
    quietHoursStart: "22:00",
    quietHoursEnd: "07:00",
    quietHoursMode: "skip",
    powerPolicy: "always",
    missedRunPolicy: "skip",
    preCheckKind: "none",
    preCheckCommand: "",
    deliveryTarget: "in_app",
    deliveryNotifyOnlyOnAction: false,
    deliverySuppressIfUnchanged: false,
    deliveryFormat: "concise",
    savedDelivery: undefined,
    runAt: "",
    savedRunAt: "",
    weekdays: new Set([1, 2, 3, 4, 5]),
    projectId: "",
    threadId: "",
    savedThreadId: "",
    threadMode: "new_thread",
    workspaceMode: "worktree",
    baseRef: "",
    startFromOrigin: true,
    existingWorktreePath: "",
    modelSelection: null,
    runtimeMode: "full-access",
    interactionMode: "default",
    signatureEnabled: false,
    ...WEBHOOK_SIGNATURE_DEFAULTS,
    signatureSecret: "",
    maxDeliveryAgeMinutes: "",
    replayKey: "",
    coalesceKey: "",
    coalesceWindowSeconds: "",
    filters: [],
    savedFilters: [],
    ...overrides,
  };
}

export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isValidIanaTimeZone(rawTimeZone: string): boolean {
  const trimmed = rawTimeZone.trim();
  if (!trimmed) return true;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return formatter.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

function isValidHttpUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const TIME_OF_DAY_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/;

export function formatCronRunTimestamp(
  utcMs: number,
  timeZone: string | undefined,
  timestampFormat: TimestampFormat,
  locale: string = getActiveLocale(),
): string {
  const resolvedZone = timeZone?.trim() || undefined;
  const hour12 =
    timestampFormat === "12-hour" ? true : timestampFormat === "24-hour" ? false : undefined;
  try {
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(hour12 !== undefined ? { hour12 } : {}),
      ...(resolvedZone ? { timeZone: resolvedZone } : {}),
    }).format(new Date(utcMs));
  } catch {
    return new Date(utcMs).toLocaleString();
  }
}

/** Formats a date as a `datetime-local` input value in the browser's time zone. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function scheduleDraftErrors(draft: DraftState, resolve: MessageResolver = m) {
  const invalidRunTime = (description: string) => [
    { title: resolve(msg("Invalid run time")), description },
  ];
  if (draft.quietHoursEnabled) {
    if (
      !TIME_OF_DAY_PATTERN.test(draft.quietHoursStart.trim()) ||
      !TIME_OF_DAY_PATTERN.test(draft.quietHoursEnd.trim())
    ) {
      return [
        {
          title: resolve(msg("Invalid quiet hours")),
          description: resolve(msg("Enter valid start and end times (HH:MM).")),
        },
      ];
    }
  }
  if (draft.preCheckKind === "command" && !draft.preCheckCommand.trim()) {
    return [
      {
        title: resolve(msg("Invalid pre-check")),
        description: resolve(msg("Enter a shell command for the pre-check.")),
      },
    ];
  }
  if (draft.scheduleMode === "cron") {
    const cronError = validateCronExpression(draft.cronExpression);
    if (cronError !== null) {
      return [{ title: resolve(msg("Invalid cron expression")), description: cronError }];
    }
    if (!isValidIanaTimeZone(draft.timeZone)) {
      return [
        {
          title: resolve(msg("Invalid time zone")),
          description: resolve(
            msg("Enter a valid IANA time zone, such as America/New_York or UTC."),
          ),
        },
      ];
    }
    return [];
  }
  if (draft.scheduleMode === "digest") {
    const cronError = validateCronExpression(draft.digestExpression);
    if (cronError !== null) {
      return [{ title: resolve(msg("Invalid digest schedule")), description: cronError }];
    }
    if (!isValidIanaTimeZone(draft.timeZone)) {
      return [
        {
          title: resolve(msg("Invalid time zone")),
          description: resolve(
            msg("Enter a valid IANA time zone, such as America/New_York or UTC."),
          ),
        },
      ];
    }
    return [];
  }
  if (draft.scheduleMode === "url_watch") {
    if (!isValidHttpUrl(draft.urlWatchUrl)) {
      return [
        {
          title: resolve(msg("Invalid watched URL")),
          description: resolve(msg("Enter an http:// or https:// URL to watch.")),
        },
      ];
    }
    const everyMs = Math.round(Number(draft.urlWatchIntervalMinutes) * 60_000);
    if (!Number.isSafeInteger(everyMs) || everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS) {
      return [
        {
          title: resolve(msg("Invalid poll interval")),
          description: resolve(msg("Enter a check interval of at least 1 minute.")),
        },
      ];
    }
    return [];
  }
  if (draft.scheduleMode === "once") {
    const runAt = new Date(draft.runAt);
    if (Number.isNaN(runAt.getTime())) return invalidRunTime(resolve(msg("Pick a date and time.")));
    // A time skipped by a daylight saving change parses to a different clock time.
    if (toDateTimeLocalValue(runAt) !== draft.runAt)
      return invalidRunTime(resolve(msg("That time does not exist in your time zone.")));
    return [];
  }
  if (draft.scheduleMode === "fixed") {
    if (!draft.timeOfDay) return invalidRunTime(resolve(msg("Pick a time.")));
    if (!isValidIanaTimeZone(draft.timeZone)) {
      return [
        {
          title: resolve(msg("Invalid time zone")),
          description: resolve(
            msg("Enter a valid IANA time zone, such as America/New_York or UTC."),
          ),
        },
      ];
    }
    return [];
  }
  if (draft.scheduleMode !== "webhook") return [];
  if (parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes) === undefined)
    return [
      {
        title: resolve(msg("Invalid age limit")),
        description: resolve(
          msg`Enter whole minutes from 1 to ${{ max: MAX_WEBHOOK_DELIVERY_AGE_MINUTES }}, or leave it blank.`,
        ),
      },
    ];
  const errors: Array<{ title: string; description: string }> = [];
  for (const [description, value] of [
    [msg("Duplicate request key must contain a valid request placeholder."), draft.replayKey],
    [msg("Coalesce key must contain a valid request placeholder."), draft.coalesceKey],
  ] as const) {
    if (value.trim() && !isWebhookDedupeTemplate(value.trim()))
      errors.push({
        title: resolve(msg("Invalid webhook settings")),
        description: resolve(description),
      });
  }
  const window = draft.coalesceWindowSeconds.trim();
  if (window && (!Number.isInteger(Number(window)) || Number(window) < 10 || Number(window) > 3600))
    errors.push({
      title: resolve(msg("Invalid webhook settings")),
      description: resolve(msg("Coalesce window must be whole seconds from 10 to 3600.")),
    });
  return errors;
}

const WEBHOOK_DELIVERY_LABELS: Record<string, string | Msg> = {
  dispatch_failed: msg("Run failed"),
  duplicate: msg({ context: "webhook delivery outcome" })`Duplicate`,
  coalesced: msg("Coalesced"),
  filtered: msg({ context: "webhook delivery outcome" })`Filtered`,
  rejected_signature: msg("Bad signature"),
  disabled: msg("Task paused"),
  rate_limited: msg("Rate limited"),
  expired: msg("Too old"),
};

export function webhookDeliveryLabel(
  delivery: {
    readonly outcome: string;
    readonly pendingWindow?: boolean | undefined;
  },
  resolve: MessageResolver = m,
) {
  if (delivery.outcome === "accepted") {
    return delivery.pendingWindow
      ? resolve(msg("Opened window"))
      : resolve(msg({ context: "webhook delivery outcome" })`Ran`);
  }
  const label = WEBHOOK_DELIVERY_LABELS[delivery.outcome];
  return label ? resolve(label) : delivery.outcome.replaceAll("_", " ");
}

export function scheduleFromDraft(draft: DraftState): ScheduledTaskUpsertSchedule | null {
  if (scheduleDraftErrors(draft).length > 0) return null;
  if (draft.scheduleMode === "once") {
    const saved = draft.savedRunAt ? new Date(draft.savedRunAt) : null;
    if (saved !== null && toDateTimeLocalValue(saved) === draft.runAt)
      return { type: "once", runAt: draft.savedRunAt };
    // A `datetime-local` value has no offset. In an hour that repeats when clocks go
    // back, keep the saved time's offset; otherwise Date reads it as local time.
    const withSavedOffset =
      saved === null
        ? null
        : new Date(Date.parse(`${draft.runAt}Z`) + saved.getTimezoneOffset() * 60_000);
    return {
      type: "once",
      runAt:
        withSavedOffset !== null && toDateTimeLocalValue(withSavedOffset) === draft.runAt
          ? withSavedOffset.toISOString()
          : new Date(draft.runAt).toISOString(),
    };
  }
  if (draft.scheduleMode === "webhook") {
    const maxDeliveryAgeMinutes = parseMaxDeliveryAge(draft.maxDeliveryAgeMinutes);
    const replayKey = draft.replayKey.trim();
    const coalesceKey = draft.coalesceKey.trim();
    const coalesceWindowSeconds = draft.coalesceWindowSeconds.trim()
      ? Number(draft.coalesceWindowSeconds)
      : undefined;
    if (maxDeliveryAgeMinutes === undefined) return null;
    const parsedFilters = parseWebhookFilterDrafts(draft.filters);
    if (!("filters" in parsedFilters)) return null;
    const secret = draft.signatureSecret.trim();
    return {
      type: "webhook",
      signature: draft.signatureEnabled
        ? {
            header: draft.signatureHeader.trim(),
            encoding: draft.signatureEncoding,
            prefix: draft.signaturePrefix,
            ...(secret ? { secret } : {}),
          }
        : null,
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
  if (draft.scheduleMode === "cron") {
    const timeZone = draft.timeZone.trim();
    return {
      type: "cron",
      expression: draft.cronExpression.trim(),
      ...(timeZone ? { timeZone } : {}),
    };
  }
  if (draft.scheduleMode === "url_watch") {
    const everyMs = Math.round(Number(draft.urlWatchIntervalMinutes) * 60_000);
    const extractPath = draft.urlWatchExtractPath.trim();
    const extractRegex = draft.urlWatchExtractRegex.trim();
    return {
      type: "url_watch",
      url: draft.urlWatchUrl.trim(),
      everyMs,
      ...(extractPath ? { extractPath } : {}),
      ...(extractRegex ? { extractRegex } : {}),
      alertOnStatusChange: draft.urlWatchAlertOnStatusChange,
    };
  }
  if (draft.scheduleMode === "digest") {
    const timeZone = draft.timeZone.trim();
    return {
      type: "digest",
      expression: draft.digestExpression.trim(),
      ...(timeZone ? { timeZone } : {}),
      includeProjects: draft.digestIncludeProjects,
    };
  }
  if (draft.scheduleMode === "interval") {
    const everyMs = Math.round(Number(draft.intervalMinutes) * 60_000);
    return { type: "interval", everyMs };
  }
  const timeZone = draft.timeZone.trim();
  const selectedEveryDay = draft.weekdays.size === 0 || draft.weekdays.size === 7;
  return {
    type: "fixed_time",
    timeOfDay: draft.timeOfDay,
    ...(selectedEveryDay ? {} : { weekdays: [...draft.weekdays].toSorted() }),
    ...(timeZone ? { timeZone } : {}),
  };
}

export function quietHoursFromDraft(draft: DraftState): AutomationQuietHours | undefined {
  if (!draft.quietHoursEnabled) return undefined;
  const timeZone = draft.timeZone.trim();
  return {
    start: draft.quietHoursStart.trim(),
    end: draft.quietHoursEnd.trim(),
    ...(timeZone ? { timeZone } : {}),
    mode: draft.quietHoursMode,
  };
}

export function preCheckFromDraft(draft: DraftState): AutomationPreCheckConfig | undefined {
  if (draft.preCheckKind === "none") return undefined;
  if (draft.preCheckKind === "command") {
    return {
      kind: "command",
      command: draft.preCheckCommand.trim(),
    };
  }
  return { kind: draft.preCheckKind };
}

export function deliveryFromDraft(draft: DraftState): AutomationDeliveryConfig | undefined {
  const targets: AutomationDeliveryTarget[] = [];
  if (draft.deliveryTarget === "in_app") {
    targets.push({ kind: "in_app" });
  } else if (draft.deliveryTarget === "obsidian_daily_log") {
    targets.push({ kind: "obsidian_daily_log" });
  } else {
    const existingChannelTarget = draft.savedDelivery?.targets.find(
      (target) => target.kind === "channel" && target.channel === draft.deliveryTarget,
    );
    targets.push({
      kind: "channel",
      channel: draft.deliveryTarget,
      ...(existingChannelTarget?.kind === "channel" && existingChannelTarget.conversationId
        ? { conversationId: existingChannelTarget.conversationId }
        : {}),
      format: draft.deliveryFormat,
    });
  }

  // Preserve secondary non-primary targets (e.g. approval_gateway or secondary obsidian log) when editing.
  for (const extra of draft.savedDelivery?.targets ?? []) {
    if (extra.kind === "approval_gateway") {
      targets.push(extra);
    } else if (
      extra.kind === "obsidian_daily_log" &&
      draft.deliveryTarget !== "obsidian_daily_log" &&
      draft.deliveryTarget !== "in_app"
    ) {
      targets.push(extra);
    }
  }

  const isDefaultInApp =
    draft.deliveryTarget === "in_app" &&
    targets.length === 1 &&
    !draft.deliveryNotifyOnlyOnAction &&
    !draft.deliverySuppressIfUnchanged &&
    draft.savedDelivery === undefined;
  if (isDefaultInApp) return undefined;

  return {
    targets,
    ...(draft.deliveryNotifyOnlyOnAction ? { notifyOnlyOnAction: true } : {}),
    ...(draft.deliverySuppressIfUnchanged ? { suppressIfUnchanged: true } : {}),
  };
}

function deliveryTargetFromConfig(
  delivery: AutomationDeliveryConfig | undefined,
): DeliveryTargetChoice {
  if (!delivery) return "in_app";
  const channelTarget = delivery.targets.find((target) => target.kind === "channel");
  if (channelTarget?.kind === "channel") return channelTarget.channel;
  if (delivery.targets.some((target) => target.kind === "obsidian_daily_log")) {
    return "obsidian_daily_log";
  }
  return "in_app";
}

function deliveryFormatFromConfig(
  delivery: AutomationDeliveryConfig | undefined,
): "concise" | "full" {
  const channelTarget = delivery?.targets.find((target) => target.kind === "channel");
  return channelTarget?.kind === "channel" && channelTarget.format === "full" ? "full" : "concise";
}

function cronExpressionFromDigest(
  schedule: Extract<ScheduledTaskSchedule, { type: "digest" }>,
): string {
  if (schedule.expression) return schedule.expression;
  if (schedule.timeOfDay) {
    const [hourStr, minStr] = schedule.timeOfDay.split(":");
    const hour = Number(hourStr ?? "8");
    const minute = Number(minStr ?? "0");
    const dow =
      schedule.weekdays && schedule.weekdays.length > 0 && schedule.weekdays.length < 7
        ? [...schedule.weekdays].toSorted((a, b) => a - b).join(",")
        : "*";
    return `${minute} ${hour} * * ${dow}`;
  }
  return "0 8 * * *";
}

export function taskToDraft(task: ScheduledTask): DraftState {
  const schedule = task.schedule;
  const filters = webhookFilterDrafts(schedule.type === "webhook" ? schedule.filters : undefined);
  const weekdays =
    schedule.type === "fixed_time" && schedule.weekdays && schedule.weekdays.length > 0
      ? new Set(schedule.weekdays)
      : new Set([0, 1, 2, 3, 4, 5, 6]);
  const timeZone =
    schedule.type === "cron" || schedule.type === "fixed_time" || schedule.type === "digest"
      ? (schedule.timeZone ?? "")
      : (task.quietHours?.timeZone ?? "");
  return {
    editingId: task.id,
    title: task.title,
    prompt: task.prompt,
    enabled: task.enabled,
    scheduleMode: schedule.type === "fixed_time" ? "fixed" : schedule.type,
    intervalMinutes:
      schedule.type === "interval" ? String(Math.max(1, schedule.everyMs / 60_000)) : "15",
    // A time input shows nothing for an unpadded hour such as 9:05, which agents may save.
    timeOfDay: schedule.type === "fixed_time" ? schedule.timeOfDay.padStart(5, "0") : "09:00",
    cronExpression: schedule.type === "cron" ? schedule.expression : "0 9 * * 1-5",
    timeZone,
    urlWatchUrl: schedule.type === "url_watch" ? schedule.url : "https://example.com/health",
    urlWatchIntervalMinutes:
      schedule.type === "url_watch" ? String(Math.max(1, schedule.everyMs / 60_000)) : "15",
    urlWatchExtractPath: schedule.type === "url_watch" ? (schedule.extractPath ?? "") : "",
    urlWatchExtractRegex: schedule.type === "url_watch" ? (schedule.extractRegex ?? "") : "",
    urlWatchAlertOnStatusChange:
      schedule.type === "url_watch" ? (schedule.alertOnStatusChange ?? true) : true,
    digestExpression: schedule.type === "digest" ? cronExpressionFromDigest(schedule) : "0 8 * * *",
    digestIncludeProjects:
      schedule.type === "digest"
        ? (schedule.includeProjects ?? (task.allProjects ? "all" : "task_project"))
        : task.allProjects
          ? "all"
          : "task_project",
    allProjects: task.allProjects ?? false,
    quietHoursEnabled: task.quietHours !== undefined,
    quietHoursStart: task.quietHours?.start.padStart(5, "0") ?? "22:00",
    quietHoursEnd: task.quietHours?.end.padStart(5, "0") ?? "07:00",
    quietHoursMode: task.quietHours?.mode ?? "skip",
    powerPolicy: task.powerPolicy ?? "always",
    missedRunPolicy: task.missedRunPolicy ?? "skip",
    preCheckKind: task.preCheck?.kind ?? "none",
    preCheckCommand: task.preCheck?.command ?? "",
    deliveryTarget: deliveryTargetFromConfig(task.delivery),
    deliveryNotifyOnlyOnAction: task.delivery?.notifyOnlyOnAction ?? false,
    deliverySuppressIfUnchanged: task.delivery?.suppressIfUnchanged ?? false,
    deliveryFormat: deliveryFormatFromConfig(task.delivery),
    savedDelivery: task.delivery,
    runAt: schedule.type === "once" ? toDateTimeLocalValue(new Date(schedule.runAt)) : "",
    savedRunAt: schedule.type === "once" ? schedule.runAt : "",
    weekdays,
    projectId: task.projectId,
    threadId: task.threadId ?? "",
    savedThreadId: task.threadId ?? "",
    threadMode: scheduledTaskThreadMode(task),
    workspaceMode: task.workspaceStrategy.type,
    baseRef: task.workspaceStrategy.type === "worktree" ? task.workspaceStrategy.baseRef : "",
    startFromOrigin:
      task.workspaceStrategy.type === "worktree"
        ? (task.workspaceStrategy.startFromOrigin ?? false)
        : true,
    existingWorktreePath:
      task.workspaceStrategy.type === "existing_worktree"
        ? task.workspaceStrategy.worktreePath
        : "",
    modelSelection: task.modelSelection,
    runtimeMode: task.runtimeMode,
    interactionMode: task.interactionMode,
    ...(schedule.type === "webhook" && schedule.signature !== null
      ? {
          signatureEnabled: true,
          signatureHeader: schedule.signature.header,
          signatureEncoding: schedule.signature.encoding,
          signaturePrefix: schedule.signature.prefix,
        }
      : { signatureEnabled: false, ...WEBHOOK_SIGNATURE_DEFAULTS }),
    signatureSecret: "",
    replayKey: schedule.type === "webhook" ? (schedule.dedupe?.replayKey ?? "") : "",
    coalesceKey: schedule.type === "webhook" ? (schedule.dedupe?.coalesceKey ?? "") : "",
    coalesceWindowSeconds:
      schedule.type === "webhook" && schedule.dedupe?.coalesceWindowSeconds !== undefined
        ? String(schedule.dedupe.coalesceWindowSeconds)
        : "",
    maxDeliveryAgeMinutes:
      schedule.type === "webhook" && schedule.maxDeliveryAgeMinutes != null
        ? String(schedule.maxDeliveryAgeMinutes)
        : "",
    filters,
    savedFilters: filters,
  };
}

const PREFERRED_CHANNEL_ORDER: ReadonlyArray<MessagingGatewayChannel> = [
  "whatsapp",
  "telegram",
  "discord",
  "slack",
];

export function recipeToScheduledTaskDraft(
  recipe: AutomationRecipe,
  options: {
    readonly projectId?: string;
    readonly connectedChannels?: ReadonlyArray<MessagingGatewayChannel>;
  } = {},
): DraftState {
  const connectedSet = new Set(options.connectedChannels ?? []);
  const preferredChannel = PREFERRED_CHANNEL_ORDER.find((ch) => connectedSet.has(ch)) ?? "whatsapp";

  const targetKinds = recipe.deliveryPolicy?.targetKinds ?? [];
  const deliveryTarget: DeliveryTargetChoice = targetKinds.includes("channel")
    ? preferredChannel
    : targetKinds.includes("obsidian_daily_log")
      ? "obsidian_daily_log"
      : "in_app";

  const extraTargets: AutomationDeliveryTarget[] = [];
  if (targetKinds.includes("obsidian_daily_log") && deliveryTarget !== "obsidian_daily_log") {
    extraTargets.push({ kind: "obsidian_daily_log" });
  }

  const schedule = recipe.schedule;
  let scheduleOverrides: Partial<DraftState> = {
    scheduleMode: "cron",
    cronExpression: "0 9 * * 1-5",
  };
  if (schedule?.type === "cron") {
    scheduleOverrides = {
      scheduleMode: "cron",
      cronExpression: schedule.expression,
      timeZone: schedule.timeZone ?? "",
    };
  } else if (schedule?.type === "digest") {
    scheduleOverrides = {
      scheduleMode: "digest",
      digestExpression: cronExpressionFromDigest(schedule),
      timeZone: schedule.timeZone ?? "",
      digestIncludeProjects:
        schedule.includeProjects ?? (recipe.allProjects ? "all" : "task_project"),
    };
  } else if (schedule?.type === "url_watch") {
    scheduleOverrides = {
      scheduleMode: "url_watch",
      urlWatchUrl: schedule.url,
      urlWatchIntervalMinutes: String(Math.max(1, schedule.everyMs / 60_000)),
      urlWatchExtractPath: schedule.extractPath ?? "",
      urlWatchExtractRegex: schedule.extractRegex ?? "",
      urlWatchAlertOnStatusChange: schedule.alertOnStatusChange ?? true,
    };
  } else if (schedule?.type === "interval") {
    scheduleOverrides = {
      scheduleMode: "interval",
      intervalMinutes: String(Math.max(1, schedule.everyMs / 60_000)),
    };
  } else if (schedule?.type === "fixed_time") {
    scheduleOverrides = {
      scheduleMode: "fixed",
      timeOfDay: schedule.timeOfDay.padStart(5, "0"),
      weekdays:
        schedule.weekdays && schedule.weekdays.length > 0
          ? new Set(schedule.weekdays)
          : new Set([0, 1, 2, 3, 4, 5, 6]),
      timeZone: schedule.timeZone ?? "",
    };
  }

  return buildEmptyScheduledTaskDraft({
    title: recipe.name,
    prompt: recipe.promptTemplate,
    projectId: options.projectId ?? "",
    allProjects: recipe.allProjects ?? false,
    workspaceMode: recipe.useWorktree === false ? "root" : "worktree",
    powerPolicy: recipe.powerPolicy ?? "always",
    preCheckKind: recipe.preCheck?.kind ?? "none",
    preCheckCommand: recipe.preCheck?.command ?? "",
    deliveryTarget,
    deliveryNotifyOnlyOnAction: recipe.deliveryPolicy?.notifyOnlyOnAction ?? false,
    deliverySuppressIfUnchanged: recipe.deliveryPolicy?.suppressIfUnchanged ?? false,
    deliveryFormat: recipe.deliveryPolicy?.format ?? "concise",
    savedDelivery:
      extraTargets.length > 0
        ? {
            targets: extraTargets,
            ...(recipe.deliveryPolicy?.notifyOnlyOnAction ? { notifyOnlyOnAction: true } : {}),
            ...(recipe.deliveryPolicy?.suppressIfUnchanged ? { suppressIfUnchanged: true } : {}),
          }
        : undefined,
    ...scheduleOverrides,
  });
}

export function moveDraftToThread(
  draft: DraftState,
  thread: { readonly id: ThreadId; readonly projectId: ProjectId },
): DraftState {
  return {
    ...draft,
    threadId: thread.id,
    projectId: thread.projectId,
    threadMode: draft.threadMode === "new_thread" ? "continue" : draft.threadMode,
  };
}

/** Leaves the thread but keeps the mode. Matches MCP: new threads stay out of the shared checkout. */
export function unbindDraftFromThread(draft: DraftState): DraftState {
  if (!draft.threadId) return draft;
  return {
    ...draft,
    threadId: "",
    ...(draft.workspaceMode === "root"
      ? { workspaceMode: "worktree" as const, startFromOrigin: true }
      : {}),
  };
}

export function changeDraftProject(draft: DraftState, projectId: string): DraftState {
  if (projectId === draft.projectId) return draft;
  return { ...unbindDraftFromThread(draft), projectId, baseRef: "", existingWorktreePath: "" };
}

/** Threads a task can move to. The current one is left out; the picker always shows it. */
export function scheduledTaskDestinationThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  target: {
    readonly environmentId: EnvironmentId;
    readonly projectId: string;
    readonly currentThreadId: ThreadId | null;
    readonly query: string;
  },
): ReadonlyArray<EnvironmentThreadShell> {
  const search = target.query.trim().toLocaleLowerCase();
  return threads
    .filter(
      (thread) =>
        thread.environmentId === target.environmentId &&
        thread.projectId === target.projectId &&
        thread.id !== target.currentThreadId &&
        thread.archivedAt === null &&
        isListedThreadLineage(thread.lineage) &&
        thread.title.toLocaleLowerCase().includes(search),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function scheduledTaskDefaultModel(
  settings: ServerSettings,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
  entries: readonly ProviderInstanceEntry[],
): ModelSelection | null {
  const available = entries.filter(
    (entry) =>
      entry.enabled &&
      entry.installed &&
      entry.isAvailable &&
      entry.snapshot.auth.status !== "unauthenticated",
  );
  const configured = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  for (const selection of [configured, settings.defaultModelSelection]) {
    if (
      selection &&
      available.some(
        (entry) =>
          entry.instanceId === selection.instanceId &&
          entry.models.find((model) => model.slug === selection.model)?.isLegacy !== true,
      )
    )
      return selection;
  }
  const models = available.flatMap((entry) =>
    entry.models
      .filter((model) => !model.isLegacy)
      .map((model) => ({ instanceId: entry.instanceId, model })),
  );
  const fallback = models.find(({ model }) => model.isDefault) ?? models[0];
  return fallback ? { instanceId: fallback.instanceId, model: fallback.model.slug } : null;
}

/**
 * A new task's project: a pinned open project, then any open one. An archived
 * project only when Settings is scoped to it, so that scope can still save.
 */
export function defaultScheduledTaskProjectId<
  TProject extends {
    readonly id: ProjectId;
    readonly pinnedAt?: string | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(scopedProjects: ReadonlyArray<TProject>, scope: ResolvedSettingsScope): ProjectId | "" {
  const open = scopedProjects.filter((project) => project.archivedAt == null);
  const scopedToProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    (
      open.find((project) => project.pinnedAt != null) ??
      open[0] ??
      (scopedToProject ? scopedProjects[0] : undefined)
    )?.id ?? ""
  );
}
