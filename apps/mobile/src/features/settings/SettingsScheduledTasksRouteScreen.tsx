import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react-native";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  clampManagedRuntimeMode,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import { readEnvironmentScope } from "../../state/session";
import type {
  AutomationMissedRunPolicy,
  AutomationPowerPolicy,
  EnvironmentId,
  ProjectId,
  ScheduledTask,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import {
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
  trimAsciiWhitespace,
} from "@t3tools/contracts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import type { MenuAction } from "@react-native-menu/menu";
import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  describeCronExpression,
  previewNextCronRuns,
  validateCronExpression,
} from "@t3tools/shared/cron";
import { BUILTIN_AUTOMATION_RECIPES, type AutomationRecipe } from "@t3tools/shared/harnessPacks";
import { resolvePastedPath } from "@t3tools/shared/path";
import {
  DEFAULT_WEBHOOK_PROMPT,
  emptyWebhookFilterDraft,
  parseMaxDeliveryAge,
  parseWebhookFilterDrafts,
  removeWebhookFilterDraft,
  WEBHOOK_FILTER_OPS,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import { scheduledTaskWorktreeBaseRef } from "@t3tools/client-runtime/scheduled-task-worktree";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import type { MessageResolver } from "../../i18n/messages";
import { useRef, useState, type ReactNode } from "react";
import { useFocusEffect, useNavigation, usePreventRemove } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  AppState,
  Platform,
  Pressable,
  ScrollView as RNScrollView,
  TextInput as RNTextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import {
  EnvironmentMachineSymbol,
  ENVIRONMENT_MACHINE_SYMBOLS,
} from "../../components/EnvironmentMachineSymbol";
import { Menu } from "../../components/ui/Menu";
import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { webhookAddress } from "@t3tools/client-runtime/webhook-address";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { usePreparedConnection } from "../../state/session";
import { buildModelOptions } from "../../lib/modelOptions";
import { withImplicitFastModeSelection } from "../../lib/providerOptions";
import { useProjects, useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { usePaginatedBranches } from "../../state/queries";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveNewTaskBranchLabel } from "../threads/new-task-context-presentation";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { ScheduledTaskPromptField } from "./components/ScheduledTaskPromptField";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import {
  buildScheduledTaskUpsertInput,
  changeDraftProject,
  draftFromAutomationRecipe,
  editDraft,
  parseIntervalMinutes,
  preferredRecipeChannel,
  scheduledTaskDefaultModel,
  scheduleFromDraft,
  unbindDraftFromThread,
  validateExtractRegex,
  validateWatchUrl,
  type DeliveryTargetChoice,
  type ScheduleMode,
  type ScheduledTaskDraft as Draft,
} from "./scheduledTaskDraft";
import { settingsTargetsForProject } from "./settings-environment-filter.logic";
import {
  useScheduledTaskDestinationLabel,
  useScheduledTaskEditor,
  useScheduledTaskThread,
} from "./scheduled-task-editor";
import {
  discardScheduledTaskEditor,
  markScheduledTaskEditorSaved,
} from "./scheduled-task-editor-state";
import {
  formatNextScheduledTaskRun,
  formatScheduledTaskInterval,
} from "./scheduledTaskPresentation";

type ScheduledTaskRoutes = {
  SettingsScheduledTaskNew: undefined;
  SettingsScheduledTaskEdit: undefined;
  SettingsScheduledTaskModel: undefined;
  SettingsScheduledTaskBranch: undefined;
  SettingsScheduledTaskThread: undefined;
  SettingsMessagingGateways: { readonly environmentId: EnvironmentId };
};

const DAYS = [1, 2, 3, 4, 5, 6, 0].map((index) => ({ index }));

// 2024-01-07 was a Sunday, so day index 0 to 6 maps onto Sunday to Saturday.
function weekdayLabel(index: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
    Date.UTC(2024, 0, 7 + index),
  );
}

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: msg("New thread each run"),
  continue: msg("One thread, same conversation"),
  fresh_session: msg("One thread, fresh session"),
};

const DELIVERY_TARGET_OPTIONS: ReadonlyArray<{
  readonly id: DeliveryTargetChoice;
  readonly label: string;
}> = [
  { id: "in_app", label: msg("In-App only") },
  { id: "whatsapp", label: msg("WhatsApp") },
  { id: "telegram", label: msg("Telegram") },
  { id: "discord", label: msg("Discord") },
  { id: "slack", label: msg("Slack") },
  { id: "obsidian_daily_log", label: msg("Obsidian Daily Note") },
];

const POWER_POLICY_OPTIONS: ReadonlyArray<{
  readonly id: AutomationPowerPolicy;
  readonly label: string;
}> = [
  { id: "always", label: msg("Always") },
  { id: "skip_on_battery", label: msg("Skip on battery") },
  { id: "pause_on_low_battery", label: msg("Pause on low battery") },
];

const MISSED_RUN_POLICY_OPTIONS: ReadonlyArray<{
  readonly id: AutomationMissedRunPolicy;
  readonly label: string;
}> = [
  { id: "skip", label: msg("Skip missed runs") },
  { id: "catch_up_once", label: msg("Catch up once") },
];

const CRON_PRESETS: ReadonlyArray<{
  readonly expression: string;
  readonly label: string;
}> = [
  { expression: "0 8 * * *", label: msg("Daily 08:00") },
  { expression: "0 9 * * 1-5", label: msg("Weekdays 09:00") },
  { expression: "*/15 * * * *", label: msg("Every 15m") },
  { expression: "0 20 * * 0", label: msg("Sun 20:00") },
];

function formatWatchTarget(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname && parsed.pathname !== "/"
      ? `${parsed.host}${parsed.pathname}`
      : parsed.host;
  } catch {
    return rawUrl;
  }
}

function describeSchedule(
  task: ScheduledTask,
  timeZone: string | undefined,
  resolve: MessageResolver,
  locale: string,
): string {
  switch (task.schedule.type) {
    case "webhook":
      return resolve(msg("On webhook"));
    case "once": {
      const runAt = new Date(task.schedule.runAt);
      return resolve(
        msg`Once, ${{ date: formatRunAtDate(runAt) }} at ${{ time: formatRunAtTime(runAt) }}`,
      );
    }
    case "interval":
      return formatScheduledTaskInterval(task.schedule.everyMs, resolve);
    case "cron": {
      const cronText = describeCronExpression(task.schedule.expression);
      const zone = scheduleTimeZoneLabel(task.schedule.timeZone ?? timeZone, task.nextRunAt);
      return zone === undefined ? cronText : resolve(msg`${{ cron: cronText }} ${{ zone }}`);
    }
    case "url_watch": {
      const interval = formatScheduledTaskInterval(task.schedule.everyMs, resolve);
      const target = formatWatchTarget(task.schedule.url);
      return resolve(msg`Watch ${{ target }} · ${{ interval }}`);
    }
    case "digest": {
      const zone = scheduleTimeZoneLabel(task.schedule.timeZone ?? timeZone, task.nextRunAt);
      if (task.schedule.expression !== undefined) {
        const cronText = describeCronExpression(task.schedule.expression);
        return zone === undefined
          ? resolve(msg`Digest · ${{ schedule: cronText }}`)
          : resolve(msg`Digest · ${{ schedule: cronText }} ${{ zone }}`);
      }
      const days = task.schedule.weekdays?.length
        ? repeatLabel(task.schedule.weekdays, resolve, locale)
        : resolve(msg("Every day"));
      const time = formatTime(task.schedule.timeOfDay ?? "09:00");
      return zone === undefined
        ? resolve(msg`Digest · ${{ days }} at ${{ time }}`)
        : resolve(msg`Digest · ${{ days }} at ${{ time }} ${{ zone }}`);
    }
    case "fixed_time": {
      const days = task.schedule.weekdays?.length
        ? repeatLabel(task.schedule.weekdays, resolve, locale)
        : resolve(msg("Every day"));
      const zone = scheduleTimeZoneLabel(task.schedule.timeZone ?? timeZone, task.nextRunAt);
      const time = formatTime(task.schedule.timeOfDay);
      return zone === undefined
        ? resolve(msg`${{ days }} at ${{ time }}`)
        : resolve(msg`${{ days }} at ${{ time }} ${{ zone }}`);
    }
  }
}

function deliveryBadgeLabel(task: ScheduledTask, resolve: MessageResolver): string | null {
  const targets = task.delivery?.targets ?? [];
  const channelTarget = targets.find((target) => target.kind === "channel");
  if (channelTarget?.kind === "channel") {
    switch (channelTarget.channel) {
      case "whatsapp":
        return resolve(msg("WhatsApp"));
      case "telegram":
        return resolve(msg("Telegram"));
      case "discord":
        return resolve(msg("Discord"));
      case "slack":
        return resolve(msg("Slack"));
    }
  }
  if (targets.some((target) => target.kind === "obsidian_daily_log")) {
    return resolve(msg("Obsidian"));
  }
  return null;
}

// A stored wall time names no date or zone, so format it in UTC where nothing can shift it.
function formatTime(value: string): string {
  const [hours, minutes] = value.split(":").map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return value;
  return new Date(Date.UTC(2000, 0, 1, hours ?? 9, minutes ?? 0)).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

function formatRunAtDate(value: Date): string {
  return value.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function formatRunAtTime(value: Date): string {
  return value.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatCronPreviewTimestamp(timestampMs: number, timeZone?: string): string {
  const resolvedZone = timeZone?.trim();
  try {
    return new Date(timestampMs).toLocaleString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(resolvedZone ? { timeZone: resolvedZone } : {}),
    });
  } catch {
    return new Date(timestampMs).toLocaleString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }
}

function timePickerValue(value: string): Date {
  const [hours, minutes] = value.split(":").map(Number);
  // Native pickers read local hours, and 2000-01-01 has no DST change in any zone, unlike today.
  const time = new Date(2000, 0, 1);
  time.setHours(
    Number.isInteger(hours) ? (hours ?? 9) : 9,
    Number.isInteger(minutes) ? (minutes ?? 0) : 0,
    0,
    0,
  );
  return time;
}

function isWeekdays(weekdays: ReadonlyArray<number>): boolean {
  const days = new Set(weekdays);
  return days.size === 5 && [1, 2, 3, 4, 5].every((day) => days.has(day));
}

function repeatLabel(
  weekdays: ReadonlyArray<number>,
  resolve: MessageResolver,
  locale: string,
): string {
  const days = new Set(weekdays);
  if (days.size === 7) return resolve(msg("Every day"));
  if (isWeekdays(weekdays)) return resolve(msg("Weekdays"));
  return (
    DAYS.filter((day) => days.has(day.index))
      .map((day) => weekdayLabel(day.index, locale))
      .join(", ") || resolve(msg("Choose days"))
  );
}

function FormField(props: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly keyboardType?: "decimal-pad" | "number-pad" | "url";
  readonly autoCapitalize?: "none" | "sentences" | "words" | "characters";
  readonly autoCorrect?: boolean;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly borderTop?: boolean;
}) {
  return (
    <View
      className={
        props.borderTop ? "gap-2 border-t border-border-subtle px-4 py-3" : "gap-2 px-4 py-3"
      }
    >
      <Text className="text-sm text-foreground-muted">{props.label}</Text>
      <RNTextInput
        accessibilityLabel={props.label}
        value={props.value}
        readOnly={props.disabled}
        onChangeText={props.onChange}
        textAlignVertical="center"
        keyboardType={props.keyboardType}
        autoCapitalize={props.autoCapitalize}
        autoCorrect={props.autoCorrect}
        placeholder={props.placeholder}
        placeholderTextColorClassName="accent-foreground-muted"
        className="min-h-8 font-sans text-base text-foreground"
      />
    </View>
  );
}

function recipeCategoryTone(recipe: AutomationRecipe, resolve: MessageResolver): StatusTone {
  switch (recipe.category) {
    case "digest":
      return {
        label: resolve(msg("Digest")),
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "backlog":
      return {
        label: resolve(msg("Backlog")),
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "security":
      return {
        label: resolve(msg("Security")),
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "memory":
      return {
        label: resolve(msg("Memory")),
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
    case "monitor":
      return {
        label: resolve(msg("Monitor")),
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "ci":
      return {
        label: resolve(msg("CI")),
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
  }
}

function describeRecipeSchedule(recipe: AutomationRecipe, resolve: MessageResolver): string {
  const schedule = recipe.schedule;
  if (!schedule) return resolve(msg("Event hook"));
  switch (schedule.type) {
    case "cron":
      return describeCronExpression(schedule.expression);
    case "digest":
      return schedule.expression
        ? describeCronExpression(schedule.expression)
        : resolve(msg("Daily digest"));
    case "url_watch":
      return formatScheduledTaskInterval(schedule.everyMs, resolve);
    case "interval":
      return formatScheduledTaskInterval(schedule.everyMs, resolve);
    case "fixed_time":
      return formatTime(schedule.timeOfDay);
  }
}

function AutomationRecipesStrip({
  onSelectRecipe,
}: {
  readonly onSelectRecipe: (recipe: AutomationRecipe) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const recipes = BUILTIN_AUTOMATION_RECIPES.filter(
    (recipe) => recipe.kind === "scheduled_task" && recipe.schedule !== undefined,
  );
  if (recipes.length === 0) return null;
  return (
    <View className="gap-2.5">
      <View className="flex-row items-center justify-between px-1">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {gt`Recipes`}
        </Text>
        <Text textRole="caption" className="text-foreground-muted">
          {gt`Tap to create in 2 taps`}
        </Text>
      </View>
      <RNScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        className="-mx-5"
        contentContainerClassName="gap-3 px-5"
      >
        {recipes.map((recipe) => {
          const tone = recipeCategoryTone(recipe, m);
          const scheduleSummary = describeRecipeSchedule(recipe, m);
          const routesChannel = recipe.deliveryPolicy?.targetKinds.includes("channel");
          const routesObsidian = recipe.deliveryPolicy?.targetKinds.includes("obsidian_daily_log");
          return (
            <Pressable
              key={recipe.id}
              accessibilityRole="button"
              accessibilityLabel={gt`Use recipe: ${{ name: recipe.name }}`}
              accessibilityHint={gt`Opens a new scheduled task pre-filled with this recipe`}
              onPress={() => onSelectRecipe(recipe)}
              className="w-[232px] justify-between gap-2.5 rounded-2xl border border-border-subtle bg-grouped-card p-3.5 active:opacity-75"
            >
              <View className="gap-2">
                <View className="flex-row items-center justify-between gap-2">
                  <StatusPill {...tone} size="compact" />
                  <SymbolView
                    name="arrow.up.right"
                    size={13}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                </View>
                <Text
                  textRole="body"
                  className="font-t3-semibold text-foreground"
                  numberOfLines={2}
                >
                  {recipe.name}
                </Text>
                <Text textRole="caption" className="text-foreground-muted" numberOfLines={2}>
                  {recipe.description}
                </Text>
              </View>
              <View className="flex-row items-center justify-between gap-2 border-t border-border-subtle pt-2">
                <Text
                  textRole="caption"
                  className="min-w-0 flex-1 text-foreground-muted"
                  numberOfLines={1}
                >
                  {scheduleSummary}
                </Text>
                {routesChannel ? (
                  <Text
                    textRole="caption"
                    className="font-t3-medium text-primary-text"
                    numberOfLines={1}
                  >
                    {gt`Channel`}
                  </Text>
                ) : routesObsidian ? (
                  <Text
                    textRole="caption"
                    className="font-t3-medium text-foreground-secondary"
                    numberOfLines={1}
                  >
                    {gt`Obsidian`}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </RNScrollView>
    </View>
  );
}

function CronPreviewDetails({
  expression,
  timeZone,
  disabled,
  onSelectPreset,
}: {
  readonly expression: string;
  readonly timeZone?: string;
  readonly disabled: boolean;
  readonly onSelectPreset: (expression: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [now] = useState(Date.now);
  const trimmed = expression.trim();
  const cronError = trimmed
    ? validateCronExpression(trimmed)
    : gt`Enter a 5-field cron expression.`;
  const nextRuns = cronError === null ? previewNextCronRuns(trimmed, 3, now, timeZone) : [];
  const description = cronError === null ? describeCronExpression(trimmed) : null;
  const zoneLabel = scheduleTimeZoneLabel(timeZone);

  return (
    <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
      <View className="flex-row flex-wrap gap-2">
        {CRON_PRESETS.map((preset) => {
          const selected = trimmed === preset.expression;
          return (
            <Pressable
              key={preset.expression}
              accessibilityRole="button"
              accessibilityLabel={gt`Use cron preset ${{ preset: m(preset.label) }}`}
              accessibilityState={{ selected, disabled }}
              disabled={disabled}
              onPress={() => onSelectPreset(preset.expression)}
              className={
                selected
                  ? "rounded-2xl bg-primary px-3 py-1 active:opacity-70 disabled:opacity-45"
                  : "rounded-2xl bg-subtle px-3 py-1 active:opacity-70 disabled:opacity-45"
              }
            >
              <Text
                textRole="caption"
                className={selected ? "text-primary-foreground" : "text-foreground-muted"}
              >
                {m(preset.label)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {cronError !== null ? (
        <Text className="text-sm text-danger-foreground">{cronError}</Text>
      ) : (
        <View className="gap-1">
          <Text className="text-sm font-t3-medium text-foreground">
            {zoneLabel
              ? gt`${{ summary: description ?? trimmed }} (${{ zone: zoneLabel }})`
              : (description ?? trimmed)}
          </Text>
          {nextRuns.length > 0 ? (
            <View className="gap-0.5">
              <Text className="text-xs text-foreground-muted">{gt`Next runs:`}</Text>
              {nextRuns.map((runMs) => (
                <Text key={runMs} className="text-xs text-foreground-muted">
                  {`• ${formatCronPreviewTimestamp(runMs, timeZone)}`}
                </Text>
              ))}
            </View>
          ) : (
            <Text className="text-xs text-foreground-muted">
              {gt`No upcoming run found in the next 4 years.`}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

function SelectRow(props: {
  readonly label: string;
  readonly value: string;
  readonly valueIcon?: ReactNode;
  readonly actions: MenuAction[];
  readonly onSelect: (id: string) => void;
  readonly borderTop?: boolean;
}) {
  const gt = useGT();
  const value = (
    <View className="min-w-0 flex-1 flex-row items-center justify-end gap-2">
      {props.valueIcon}
      <Text
        textRole="footnote"
        className="shrink text-right text-foreground-muted"
        numberOfLines={1}
      >
        {props.value}
      </Text>
    </View>
  );
  if (props.actions.length === 0) {
    return (
      <View
        className={
          props.borderTop
            ? "min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3"
            : "min-h-14 flex-row items-center gap-3 px-4 py-3"
        }
      >
        <Text textRole="body" className="text-foreground">
          {props.label}
        </Text>
        {value}
      </View>
    );
  }
  return (
    <Menu
      actions={props.actions}
      onPressAction={({ nativeEvent }) => props.onSelect(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ label: props.label }}, ${{ value: props.value }}`}
        className={
          props.borderTop
            ? "min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
            : "min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70"
        }
      >
        <Text textRole="body" className="text-foreground">
          {props.label}
        </Text>
        {value}
        <SymbolView
          name="chevron.down"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
    </Menu>
  );
}

function WebhookFilterRows(props: {
  readonly filters: ReadonlyArray<WebhookFilterDraft>;
  readonly disabled: boolean;
  readonly onChange: (
    update: (filters: ReadonlyArray<WebhookFilterDraft>) => ReadonlyArray<WebhookFilterDraft>,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const update = (id: WebhookFilterDraft["id"], patch: Partial<WebhookFilterDraft>) =>
    props.onChange((filters) =>
      filters.map((filter) => (filter.id === id ? { ...filter, ...patch } : filter)),
    );
  return (
    <>
      {props.filters.map((filter, index) => (
        <View key={filter.id}>
          <View className="flex-row items-center gap-3 border-t border-border-subtle px-4 pt-3">
            <Text className="min-w-0 flex-1 text-sm text-foreground-muted">
              <T>
                Filter <Var>{index + 1}</Var>
              </T>
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Remove filter ${{ number: index + 1 }}`}
              disabled={props.disabled}
              hitSlop={8}
              onPress={() =>
                props.onChange((filters) => removeWebhookFilterDraft(filters, filter.id))
              }
              className="active:opacity-70"
            >
              <SymbolView name="trash" size={16} tintColorClassName="accent-danger-foreground" />
            </Pressable>
          </View>
          <FormField
            label={gt({ context: "webhook payload field path" })`Path`}
            value={filter.path}
            placeholder="body.action"
            disabled={props.disabled}
            onChange={(path) => update(filter.id, { path })}
          />
          <SelectRow
            label={gt({ context: "noun, the comparison a webhook filter applies" })`Test`}
            value={m(WEBHOOK_FILTER_OPS.find((option) => option.op === filter.op)?.label ?? "")}
            actions={WEBHOOK_FILTER_OPS.map((option) => ({
              id: option.op,
              title: m(option.label),
              state: option.op === filter.op ? ("on" as const) : undefined,
            }))}
            onSelect={(id) => {
              const known = WEBHOOK_FILTER_OPS.find((option) => option.op === id);
              if (known) update(filter.id, { op: known.op });
            }}
          />
          {filter.op === "exists" ? null : (
            <FormField
              label={filter.op === "in" ? gt`Values, comma-separated` : gt`Value`}
              value={filter.value}
              // oxlint-disable-next-line t3code/no-untranslated-copy -- webhook action values
              placeholder={filter.op === "in" ? "opened, reopened" : "opened"}
              disabled={props.disabled}
              onChange={(value) => update(filter.id, { value })}
            />
          )}
        </View>
      ))}
      {props.filters.length < MAX_WEBHOOK_FILTERS ? (
        <Pressable
          accessibilityRole="button"
          disabled={props.disabled}
          onPress={() =>
            props.onChange((filters) =>
              filters.length < MAX_WEBHOOK_FILTERS
                ? [...filters, emptyWebhookFilterDraft()]
                : filters,
            )
          }
          className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
        >
          <Text textRole="body" className="min-w-0 flex-1 text-foreground">
            <T>Add filter</T>
          </Text>
          <SymbolView name="plus" size={16} tintColorClassName="accent-icon" />
        </Pressable>
      ) : null}
      {props.filters.length > 0 ? (
        <Text className="px-4 pb-3 text-sm text-foreground-muted">
          <T>
            Runs only when every filter matches. Other requests are logged as filtered. Separate “is
            one of” values with commas; a value can't contain a comma.
          </T>
        </Text>
      ) : null}
    </>
  );
}

function PickerRow(props: {
  readonly label: string;
  readonly value: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly borderTop?: boolean;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label: props.label }}, ${{ value: props.value }}`}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className={
        props.borderTop
          ? "min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70 disabled:opacity-50"
          : "min-h-14 flex-row items-center gap-3 px-4 py-3 active:opacity-70 disabled:opacity-50"
      }
    >
      <Text textRole="body" className="text-foreground">
        {props.label}
      </Text>
      <Text
        textRole="footnote"
        className="min-w-0 flex-1 text-right text-foreground-muted"
        numberOfLines={1}
      >
        {props.value}
      </Text>
      <SymbolView
        name="chevron.right"
        size={14}
        tintColorClassName="accent-chevron"
        type="monochrome"
      />
    </Pressable>
  );
}

export function SettingsScheduledTasksRouteScreen() {
  const gt = useGT();
  const [now, setNow] = useState(Date.now);
  useFocusEffect(() => {
    const updateNow = () => setNow(Date.now());
    updateNow();
    const timer = setInterval(updateNow, 60_000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") updateNow();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  });
  const { availableTargets, selectedTargets, selectedProjectKey, projectGroups } =
    useSettingsEnvironmentFilter();
  const selectedGroup = projectGroups.find((group) => group.key === selectedProjectKey);
  const visibleEnvironments = settingsTargetsForProject(
    selectedTargets,
    selectedProjectKey === null ? null : selectedGroup,
  );
  const { startEditor, resetEditor, draftForEnvironment } = useScheduledTaskEditor();
  const navigation = useNavigation<NativeStackNavigationProp<ScheduledTaskRoutes>>();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const newTask = () => {
    if (visibleEnvironments.length === 0) return;
    resetEditor();
    navigation.navigate("SettingsScheduledTaskNew");
  };
  const openMessagingGateways = () => {
    const target = visibleEnvironments[0];
    if (!target) return;
    navigation.navigate("SettingsMessagingGateways", { environmentId: target.environmentId });
  };
  const startFromRecipe = (recipe: AutomationRecipe) => {
    const target = visibleEnvironments[0];
    if (!target) return;
    const baseDraft = draftForEnvironment(target.environmentId);
    const preferredChannel = preferredRecipeChannel(target.serverConfig);
    startEditor({
      environmentId: target.environmentId,
      environmentLabel: target.label,
      draft: draftFromAutomationRecipe(recipe, baseDraft, preferredChannel),
    });
    navigation.navigate("SettingsScheduledTaskNew");
  };

  return (
    <SettingsScreen
      title={gt`Scheduled tasks`}
      actions={[
        {
          accessibilityLabel: gt`Manage channels`,
          icon: "bubble.left.and.bubble.right",
          disabled: visibleEnvironments.length === 0,
          onPress: openMessagingGateways,
        },
        {
          accessibilityLabel: gt`New task`,
          icon: "plus",
          disabled: visibleEnvironments.length === 0,
          onPress: newTask,
        },
      ]}
      menus={[environmentMenu]}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {visibleEnvironments.length > 0 ? (
          <>
            <AutomationRecipesStrip onSelectRecipe={startFromRecipe} />
            {visibleEnvironments.map((environment) => (
              <EnvironmentTasks
                key={environment.environmentId}
                environment={environment}
                now={now}
                projectIds={
                  selectedProjectKey === null
                    ? null
                    : (selectedGroup?.members
                        .filter(
                          (member) => member.project.environmentId === environment.environmentId,
                        )
                        .map((member) => member.project.id) ?? [])
                }
                onEdit={(task) => {
                  startEditor({
                    environmentId: environment.environmentId,
                    environmentLabel: environment.label,
                    draft: editDraft(task),
                  });
                  navigation.navigate("SettingsScheduledTaskEdit");
                }}
              />
            ))}
          </>
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            {availableTargets.length === 0
              ? gt`Connect an environment to view and create scheduled tasks.`
              : gt`No environments match these filters. Change the filter above.`}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

// The "New task" action and takeScheduledTaskNewLink clear the editor before
// this screen opens, so it starts from the default target.
export function SettingsScheduledTaskNewRouteScreen() {
  const gt = useGT();
  return <SettingsScheduledTaskEditorScreen title={gt`New scheduled task`} />;
}

export function SettingsScheduledTaskEditRouteScreen() {
  const gt = useGT();
  return <SettingsScheduledTaskEditorScreen title={gt`Edit scheduled task`} />;
}

function SettingsScheduledTaskEditorScreen({ title }: { readonly title: string }) {
  const gt = useGT();
  const {
    editor,
    voiceOwnerKey,
    readEditor,
    setEditor,
    hasChanges,
    saving,
    setSaving,
    draftForEnvironment,
  } = useScheduledTaskEditor();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  // Set once the save lands, so the removal guard lets the editor close.
  const saved = useRef(false);
  const ownerKey = editor ? `${voiceOwnerKey}:${editor.environmentId}` : null;
  const prompt = editor?.draft.prompt ?? "";
  const [selectionState, setSelectionState] = useState<{
    readonly ownerKey: string | null;
    readonly selection: ComposerEditorSelection;
  } | null>(null);
  const selection =
    selectionState?.ownerKey === ownerKey
      ? selectionState.selection
      : { start: prompt.length, end: prompt.length };
  const setSelection = (next: ComposerEditorSelection) =>
    setSelectionState({ ownerKey, selection: next });
  const setPrompt = (next: string) =>
    setEditor((current) =>
      current
        ? {
            ...current,
            draft: { ...current.draft, prompt: next },
          }
        : current,
    );
  const voiceInput = useVoiceInputController({
    ownerKey,
    label: editor?.draft.title.trim() || title,
    selection,
    readDraftMessage: () => {
      const current = readEditor();
      if (current?.environmentId !== editor?.environmentId) return null;
      return current?.draft.prompt ?? null;
    },
    onChangeSelection: setSelection,
    onChangeDraftMessage: (text) => {
      if (readEditor()?.environmentId === editor?.environmentId) setPrompt(text);
    },
    disabled: saving,
  });
  const preventRemove = hasChanges || saving;
  usePreventRemove(preventRemove, ({ data }) => {
    if (saved.current) {
      navigation.dispatch(data.action);
      return;
    }
    if (saving) {
      Dialog.alert(gt`Saving task`, gt`Wait for the task to finish saving before leaving.`);
      return;
    }
    Dialog.alert(gt`Discard changes?`, gt`Your unsaved changes will be lost.`, [
      { text: gt`Keep editing`, style: "cancel" },
      {
        text: gt`Discard changes`,
        style: "destructive",
        onPress: () => {
          if (voiceInput.isBusy) voiceInput.cancel();
          discardScheduledTaskEditor();
          navigation.dispatch(data.action);
        },
      },
    ]);
  });
  return (
    <SettingsScreen
      title={title}
      // Native Back pops before removal guards; a bar action lets the guard run first.
      guardBack={preventRemove}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {editor ? (
          <TaskForm
            key={editor.environmentId}
            environmentId={editor.environmentId}
            environmentLabel={
              availableTargets.find((target) => target.environmentId === editor.environmentId)
                ?.label ?? editor.environmentLabel
            }
            availableTargets={availableTargets}
            draft={editor.draft}
            saving={saving}
            setSaving={setSaving}
            dictationPending={voiceInput.blocksSubmission}
            promptField={
              <ScheduledTaskPromptField
                value={prompt}
                onChange={setPrompt}
                selection={selection}
                onChangeSelection={setSelection}
                disabled={saving}
                voiceInput={voiceInput}
              />
            }
            setDraft={(update) => {
              if (!saving)
                setEditor((current) =>
                  current ? { ...current, draft: update(current.draft) } : current,
                );
            }}
            setEnvironmentDraft={(update) => {
              if (!saving)
                setEditor((current) =>
                  current && current.environmentId === editor.environmentId
                    ? { ...current, draft: update(current.draft) }
                    : current,
                );
            }}
            onSaved={() => {
              saved.current = true;
              markScheduledTaskEditorSaved();
              if (navigation.isFocused()) navigation.goBack();
            }}
            onChangeEnvironment={(target) => {
              setEditor((current) =>
                !current || target.environmentId === current.environmentId
                  ? current
                  : {
                      environmentId: target.environmentId,
                      environmentLabel: target.label,
                      draft: {
                        ...draftForEnvironment(target.environmentId),
                        title: current.draft.title,
                        prompt: current.draft.prompt,
                        schedule: current.draft.schedule,
                        enabled: current.draft.enabled,
                        allProjects: current.draft.allProjects,
                        powerPolicy: current.draft.powerPolicy,
                        missedRunPolicy: current.draft.missedRunPolicy,
                        deliveryTarget: current.draft.deliveryTarget,
                        deliveryFormat: current.draft.deliveryFormat,
                        notifyOnlyOnAction: current.draft.notifyOnlyOnAction,
                        suppressIfUnchanged: current.draft.suppressIfUnchanged,
                      },
                    },
              );
            }}
          />
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            {availableTargets.length === 0
              ? gt`Connect an environment to create a scheduled task.`
              : gt`No environments match the current filters. Change the filters to create a task.`}
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function TaskForm({
  environmentId,
  environmentLabel,
  availableTargets,
  draft,
  saving,
  setSaving,
  dictationPending,
  promptField,
  setDraft,
  setEnvironmentDraft,
  onSaved,
  onChangeEnvironment,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly availableTargets: readonly SettingsTarget[];
  readonly draft: Draft;
  readonly saving: boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly dictationPending: boolean;
  readonly promptField: ReactNode;
  readonly setDraft: (update: (current: Draft) => Draft) => void;
  readonly setEnvironmentDraft: (update: (current: Draft) => Draft) => void;
  readonly onSaved: () => void;
  readonly onChangeEnvironment: (target: SettingsTarget) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const { readEditor } = useScheduledTaskEditor();
  const navigation = useNavigation<NativeStackNavigationProp<ScheduledTaskRoutes>>();
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  // Pinned first. The chosen project stays listed after it is archived.
  const projects = useProjects()
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        (project.archivedAt == null ||
          project.id === draft.projectId ||
          project.id === draft.task?.projectId),
    )
    .sort((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const automaticBaseRef = draft.workspace === "worktree" && !trimAsciiWhitespace(draft.baseRef);
  const automaticBaseRefCwd = automaticBaseRef
    ? (projects.find((project) => project.id === draft.projectId)?.workspaceRoot ?? null)
    : null;
  const automaticBaseRefs = usePaginatedBranches({
    environmentId,
    cwd: automaticBaseRefCwd,
    query: "",
  });
  const worktreeBaseRef = scheduledTaskWorktreeBaseRef(draft.baseRef, automaticBaseRefs.refs);
  // Until the project's refs load, the automatic base would save as `main`. A failed lookup falls back to it.
  const automaticBaseRefLoading =
    automaticBaseRefCwd !== null &&
    automaticBaseRefs.data === null &&
    automaticBaseRefs.error === null;
  const config = useEnvironmentServerConfig(environmentId);
  const destinationLabel = useScheduledTaskDestinationLabel(environmentId, draft.threadId);
  const boundThread = useScheduledTaskThread(environmentId, draft.threadId);
  // Bound runs use the thread's current model, so the locked row shows that one.
  const shownSelection =
    draft.threadId === null ? draft.modelSelection : (boundThread?.modelSelection ?? null);
  const modelOptions = buildModelOptions(config, null, undefined, draft.projectId);
  // Existing webhook tasks keep the option so they can still switch to a timer.
  const webhookDenial = managedCapabilityDenial(config?.managedPolicy, "webhookTasks", m);
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
    reportFailure: false,
  });
  const submissionPending = useRef(false);
  const [timePickerOpen, setTimePickerOpen] = useState(false);
  const [runAtPicker, setRunAtPicker] = useState<"date" | "time" | null>(null);
  const taskMissing =
    draft.task !== null &&
    tasks.data !== null &&
    !tasks.data.tasks.some((task) => task.id === draft.task?.id);
  const runAtZone = scheduleTimeZoneLabel(tasks.data?.timeZone);
  const environmentUnavailable = !availableTargets.some(
    (target) => target.environmentId === environmentId,
  );

  const failure = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(title, String(squashAtomCommandFailure(result)));
    }
  };

  const offersOnce =
    config?.environment.capabilities.oneTimeSchedules === true ||
    draft.task?.schedule.type === "once";
  const selectScheduleMode = (mode: ScheduleMode) => {
    setTimePickerOpen(false);
    setRunAtPicker(null);
    setDraft((current) => ({
      ...current,
      prompt:
        mode === "webhook" && !current.prompt.trim() ? DEFAULT_WEBHOOK_PROMPT : current.prompt,
      schedule: {
        ...current.schedule,
        mode,
        cronExpression:
          mode === "digest" && !current.schedule.cronExpression.trim()
            ? "0 8 * * *"
            : current.schedule.cronExpression,
        runAt:
          mode === "once" && !current.schedule.runAt
            ? new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000).toISOString()
            : current.schedule.runAt,
      },
    }));
  };
  const showTimeAndRepeat =
    draft.schedule.mode === "fixed_time" ||
    (draft.schedule.mode === "digest" && draft.schedule.cronExpression.trim().length === 0);
  const watchUrlError =
    draft.schedule.mode === "url_watch" && draft.schedule.watchUrl.trim().length > 0
      ? validateWatchUrl(draft.schedule.watchUrl, m)
      : null;
  const watchRegexError =
    draft.schedule.mode === "url_watch"
      ? validateExtractRegex(draft.schedule.watchExtractRegex, m)
      : null;
  const selectedDeliveryLabel =
    m(DELIVERY_TARGET_OPTIONS.find((option) => option.id === draft.deliveryTarget)?.label ?? "") ||
    gt`In-App only`;
  const selectedPowerPolicyLabel =
    m(POWER_POLICY_OPTIONS.find((option) => option.id === draft.powerPolicy)?.label ?? "") ||
    gt`Always`;
  const selectedMissedRunLabel =
    m(
      MISSED_RUN_POLICY_OPTIONS.find((option) => option.id === draft.missedRunPolicy)?.label ?? "",
    ) || gt`Skip missed runs`;
  const offersThreadModes = config?.environment.capabilities.scheduledTaskThreadModes === true;
  const save = async () => {
    const current = readEditor();
    if (!current || current.environmentId !== environmentId) return;
    const draft = current.draft;
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      submissionPending.current ||
      saving ||
      dictationPending ||
      taskMissing ||
      environmentUnavailable ||
      automaticBaseRefLoading
    )
      return;
    // Preserve signatures edited on other clients by sending the task's current value.
    const liveTask = tasks.data?.tasks.find((task) => task.id === draft.task?.id);
    const schedule = scheduleFromDraft(
      draft.schedule.mode === "webhook" && liveTask?.schedule.type === "webhook"
        ? { ...draft.schedule, signature: liveTask.schedule.signature }
        : draft.schedule,
    );
    if (
      draft.schedule.mode === "webhook" &&
      parseMaxDeliveryAge(draft.schedule.maxDeliveryAgeMinutes) === undefined
    ) {
      Dialog.alert(
        gt`Invalid age limit`,
        gt`Enter whole minutes from 1 to ${{ max: MAX_WEBHOOK_DELIVERY_AGE_MINUTES }}, or leave it blank.`,
      );
      return;
    }
    if (draft.schedule.mode === "once" && !offersOnce) {
      Dialog.alert(
        gt`Once is not available here`,
        gt`This environment runs an older ${{ product: "Orbis" }}. Update it to schedule a one-time task, or pick another schedule.`,
      );
      return;
    }
    if (
      draft.schedule.mode === "cron" &&
      validateCronExpression(draft.schedule.cronExpression) !== null
    ) {
      Dialog.alert(
        gt`Invalid cron expression`,
        validateCronExpression(draft.schedule.cronExpression) ??
          gt`Enter a valid 5-field cron expression.`,
      );
      return;
    }
    if (
      draft.schedule.mode === "digest" &&
      draft.schedule.cronExpression.trim().length > 0 &&
      validateCronExpression(draft.schedule.cronExpression) !== null
    ) {
      Dialog.alert(
        gt`Invalid cron expression`,
        validateCronExpression(draft.schedule.cronExpression) ??
          gt`Enter a valid 5-field cron expression.`,
      );
      return;
    }
    if (draft.schedule.mode === "url_watch") {
      const urlError = validateWatchUrl(draft.schedule.watchUrl, m);
      if (urlError !== null) {
        Dialog.alert(gt`Invalid URL`, urlError);
        return;
      }
      const regexError = validateExtractRegex(draft.schedule.watchExtractRegex, m);
      if (regexError !== null) {
        Dialog.alert(gt`Invalid regular expression`, regexError);
        return;
      }
    }
    const parsedFilters = parseWebhookFilterDrafts(draft.schedule.filters, m);
    if (draft.schedule.mode === "webhook" && "error" in parsedFilters) {
      Dialog.alert(gt`Invalid filter`, parsedFilters.error);
      return;
    }
    if (draft.schedule.mode === "webhook" && schedule === null) {
      Dialog.alert(
        gt`Invalid webhook settings`,
        gt`Each dedupe key must contain a valid request placeholder. The coalesce window must be whole seconds from 10 to 3600, or blank.`,
      );
      return;
    }
    if (
      !draft.title.trim() ||
      !draft.prompt.trim() ||
      !draft.projectId ||
      !draft.modelSelection ||
      !schedule ||
      (draft.workspace === "existing_worktree" && !draft.checkoutPath.trim())
    ) {
      Dialog.alert(
        gt`Incomplete task`,
        gt`Add a name, prompt, project, model, valid schedule, and checkout path if needed.`,
      );
      return;
    }
    if (!projects.some((project) => project.id === draft.projectId)) {
      Dialog.alert(gt`Project unavailable`, gt`Choose a project in this environment.`);
      return;
    }
    const input: ScheduledTaskUpsertInput = buildScheduledTaskUpsertInput({
      draft,
      projectId: draft.projectId,
      modelSelection: withImplicitFastModeSelection(draft.modelSelection, config?.providers ?? []),
      schedule,
      worktreeBaseRef,
      offersThreadModes,
      // Tasks have no mode picker; a mode above the administrator's ceiling is refused.
      runtimeMode:
        clampManagedRuntimeMode(config?.managedPolicy, draft.runtimeMode) ?? draft.runtimeMode,
    });
    submissionPending.current = true;
    setSaving(true);
    const result = await upsert({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      submissionPending.current = false;
      failure(gt`Could not save task`, result);
      return;
    }
    onSaved();
  };

  return (
    <View className="gap-5">
      <View
        className="gap-5"
        pointerEvents={saving ? "none" : "auto"}
        accessibilityElementsHidden={saving}
        importantForAccessibility={saving ? "no-hide-descendants" : "auto"}
      >
        {taskMissing ? (
          <Text className="px-1 text-base text-danger-foreground">
            <T>This task no longer exists.</T>
          </Text>
        ) : null}

        {environmentUnavailable ? (
          <Text className="px-1 text-base text-danger-foreground">
            <T>This environment is disconnected. Reconnect before saving.</T>
          </Text>
        ) : null}
        <SettingsSection>
          <SelectRow
            label={gt`Runs on`}
            value={environmentLabel}
            valueIcon={
              <EnvironmentMachineSymbol
                kind={resolveEnvironmentMachineKind(config)}
                size={18}
                tintColorClassName="accent-foreground-muted"
              />
            }
            actions={
              draft.task || saving || dictationPending
                ? []
                : availableTargets.map((target) => ({
                    id: target.environmentId,
                    title: target.label,
                    image:
                      ENVIRONMENT_MACHINE_SYMBOLS[
                        resolveEnvironmentMachineKind(target.serverConfig)
                      ],
                    state: target.environmentId === environmentId ? "on" : undefined,
                  }))
            }
            onSelect={(id) => {
              const target = availableTargets.find((entry) => entry.environmentId === id);
              if (target) onChangeEnvironment(target);
            }}
          />
        </SettingsSection>
        <SettingsSection title={gt({ context: "section heading for a scheduled task" })`Task`}>
          <FormField
            label={gt`Name`}
            disabled={saving}
            value={draft.title}
            placeholder={gt`Check for issues`}
            onChange={(title) => setDraft((current) => ({ ...current, title }))}
          />
          {promptField}
        </SettingsSection>

        <SettingsSection title={gt({ context: "section heading: project and model" })`Context`}>
          <SelectRow
            label={gt`Project`}
            value={
              projects.find((project) => project.id === draft.projectId)?.title ??
              (projects.length ? gt`Choose project` : gt`No projects available`)
            }
            actions={projects.map((project) => ({
              id: project.id,
              title: project.title,
              state: project.id === draft.projectId ? "on" : undefined,
            }))}
            onSelect={(id) => {
              const project = projects.find((item) => item.id === id);
              if (!project) return;
              setEnvironmentDraft((current) => {
                const keepsExplicitModel =
                  current.modelSelectionIsExplicit &&
                  (current.modelSelection === null ||
                    !config?.settings ||
                    resolveProjectProviderInstanceEnabled(
                      config.settings,
                      project.id,
                      current.modelSelection.instanceId,
                    ));
                return {
                  ...changeDraftProject(current, project.id),
                  modelSelection: keepsExplicitModel
                    ? current.modelSelection
                    : scheduledTaskDefaultModel(config, project),
                  modelSelectionIsExplicit: keepsExplicitModel,
                };
              });
            }}
          />
          <PickerRow
            label={gt`Model`}
            borderTop
            value={
              modelOptions.find(
                (option) =>
                  option.selection.instanceId === shownSelection?.instanceId &&
                  option.selection.model === shownSelection?.model,
              )?.label ??
              shownSelection?.model ??
              (modelOptions.length ? gt`Choose model` : gt`No models available`)
            }
            onPress={() => navigation.navigate("SettingsScheduledTaskModel")}
            // The saved selection only seeds new threads; bound runs ignore it.
            disabled={
              saving || dictationPending || environmentUnavailable || draft.threadId !== null
            }
          />
          <SelectRow
            label={gt`Scope`}
            borderTop
            value={draft.allProjects ? gt`All projects` : gt`Selected project`}
            actions={[
              {
                id: "selected",
                title: gt`Selected project`,
                state: !draft.allProjects ? "on" : undefined,
              },
              {
                id: "all",
                title: gt`All projects`,
                state: draft.allProjects ? "on" : undefined,
              },
            ]}
            onSelect={(id) =>
              setDraft((current) => ({
                ...current,
                allProjects: id === "all",
                schedule: {
                  ...current.schedule,
                  digestIncludeProjects: id === "all" ? "all" : "task_project",
                },
              }))
            }
          />
        </SettingsSection>

        <SettingsSection
          title={gt`Destination`}
          footer={
            draft.threadMode === "new_thread"
              ? gt`Each run starts a new thread.`
              : draft.threadMode === "continue"
                ? draft.threadId === null
                  ? gt`Runs continue one conversation. The first run starts the thread. Deleting it also deletes this task.`
                  : gt`Runs continue one conversation. Deleting it also deletes this task.`
                : draft.threadId === null
                  ? gt`Runs share one thread, each in a fresh session without earlier runs' context. The first run starts the thread. Deleting it also deletes this task.`
                  : gt`Runs share one thread, each in a fresh session without earlier runs' context. Deleting it also deletes this task.`
          }
        >
          {offersThreadModes ? (
            <SelectRow
              label={gt`Runs go to`}
              value={m(THREAD_MODE_LABELS[draft.threadMode])}
              actions={(Object.keys(THREAD_MODE_LABELS) as ScheduledTaskThreadMode[]).map(
                (mode) => ({
                  id: mode,
                  title: m(THREAD_MODE_LABELS[mode]),
                  state: draft.threadMode === mode ? "on" : undefined,
                }),
              )}
              onSelect={(id) => {
                if (id === "new_thread")
                  setDraft((current) => ({ ...unbindDraftFromThread(current), threadMode: id }));
                else if (id === "continue" || id === "fresh_session")
                  setDraft((current) => ({ ...current, threadMode: id }));
              }}
            />
          ) : null}
          {!offersThreadModes || draft.threadMode !== "new_thread" ? (
            <PickerRow
              label={gt`Thread`}
              borderTop={offersThreadModes}
              value={
                draft.threadId === null && draft.threadMode !== "new_thread"
                  ? gt`Started by the first run`
                  : destinationLabel
              }
              onPress={() => navigation.navigate("SettingsScheduledTaskThread")}
              disabled={!draft.projectId || saving || dictationPending || environmentUnavailable}
            />
          ) : null}
        </SettingsSection>

        <SettingsSection title={gt`Workspace`}>
          <SelectRow
            label={gt`Run in`}
            value={
              draft.workspace === "worktree"
                ? gt`New worktree`
                : draft.workspace === "root"
                  ? gt`Project checkout`
                  : gt`Specific checkout`
            }
            actions={[
              {
                id: "worktree",
                title: gt`New worktree`,
                state: draft.workspace === "worktree" ? "on" : undefined,
              },
              {
                id: "root",
                title: gt`Project checkout`,
                state: draft.workspace === "root" ? "on" : undefined,
              },
              {
                id: "existing_worktree",
                title: gt`Specific checkout`,
                state: draft.workspace === "existing_worktree" ? "on" : undefined,
              },
            ]}
            onSelect={(id) => {
              if (id === "worktree" || id === "root" || id === "existing_worktree")
                setDraft((current) => ({ ...current, workspace: id }));
            }}
          />
          {draft.workspace === "worktree" ? (
            <PickerRow
              label={gt`Base branch`}
              value={resolveNewTaskBranchLabel(
                {
                  branchName: automaticBaseRefLoading ? null : worktreeBaseRef,
                  startFromOrigin: draft.startFromOrigin,
                  workspaceMode: "worktree",
                },
                m,
              )}
              borderTop
              disabled={!draft.projectId || saving || dictationPending || environmentUnavailable}
              onPress={() => navigation.navigate("SettingsScheduledTaskBranch")}
            />
          ) : null}
          {draft.workspace === "existing_worktree" ? (
            <FormField
              label={gt`Checkout path`}
              disabled={saving}
              value={draft.checkoutPath}
              borderTop
              onChange={(checkoutPath) =>
                setEnvironmentDraft((current) => ({
                  ...current,
                  checkoutPath: resolvePastedPath(current.checkoutPath, checkoutPath),
                }))
              }
            />
          ) : null}
        </SettingsSection>

        <SettingsSection title={gt({ context: "noun, section heading" })`Schedule`}>
          <View className="gap-2 px-4 py-3">
            <SegmentedControl<ScheduleMode>
              variant="card"
              options={[
                { value: "fixed_time", label: gt`At a time` },
                // Older servers reject one-time schedules on save.
                ...(offersOnce || draft.schedule.mode === "once"
                  ? [
                      {
                        value: "once" as const,
                        label: gt({ context: "one-time schedule option" })`Once`,
                      },
                    ]
                  : []),
                { value: "interval", label: gt`Interval` },
                { value: "cron", label: gt`Cron` },
              ]}
              selected={draft.schedule.mode}
              onSelect={selectScheduleMode}
            />
            <SegmentedControl<ScheduleMode>
              variant="card"
              size="compact"
              options={[
                { value: "digest", label: gt`Digest` },
                { value: "url_watch", label: gt`URL Watch` },
                ...(webhookDenial === undefined || draft.schedule.mode === "webhook"
                  ? [{ value: "webhook" as const, label: gt`On webhook` }]
                  : []),
              ]}
              selected={draft.schedule.mode}
              onSelect={selectScheduleMode}
            />
          </View>
          {draft.schedule.mode === "digest" ? (
            <>
              <SelectRow
                label={gt`Projects`}
                borderTop
                value={
                  draft.schedule.digestIncludeProjects === "all"
                    ? gt`All projects`
                    : gt`Selected project`
                }
                actions={[
                  {
                    id: "all",
                    title: gt`All projects`,
                    state: draft.schedule.digestIncludeProjects === "all" ? "on" : undefined,
                  },
                  {
                    id: "task_project",
                    title: gt`Selected project`,
                    state:
                      draft.schedule.digestIncludeProjects === "task_project" ? "on" : undefined,
                  },
                ]}
                onSelect={(id) => {
                  const includeProjects = id === "all" ? "all" : "task_project";
                  setDraft((current) => ({
                    ...current,
                    allProjects: includeProjects === "all",
                    schedule: {
                      ...current.schedule,
                      digestIncludeProjects: includeProjects,
                    },
                  }));
                }}
              />
              <FormField
                label={gt`Cron expression (optional)`}
                value={draft.schedule.cronExpression}
                placeholder="0 8 * * *"
                autoCapitalize="none"
                autoCorrect={false}
                disabled={saving}
                borderTop
                onChange={(cronExpression) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, cronExpression },
                  }))
                }
              />
              {draft.schedule.cronExpression.trim().length > 0 ? (
                <CronPreviewDetails
                  expression={draft.schedule.cronExpression}
                  timeZone={draft.schedule.timeZone || tasks.data?.timeZone}
                  disabled={saving}
                  onSelectPreset={(cronExpression) =>
                    setDraft((current) => ({
                      ...current,
                      schedule: { ...current.schedule, cronExpression },
                    }))
                  }
                />
              ) : null}
            </>
          ) : null}
          {draft.schedule.mode === "cron" ? (
            <>
              <FormField
                label={gt`Cron expression`}
                value={draft.schedule.cronExpression}
                placeholder="0 9 * * 1-5"
                autoCapitalize="none"
                autoCorrect={false}
                disabled={saving}
                borderTop
                onChange={(cronExpression) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, cronExpression },
                  }))
                }
              />
              <CronPreviewDetails
                expression={draft.schedule.cronExpression}
                timeZone={draft.schedule.timeZone || tasks.data?.timeZone}
                disabled={saving}
                onSelectPreset={(cronExpression) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, cronExpression },
                  }))
                }
              />
            </>
          ) : showTimeAndRepeat ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  runAtZone
                    ? gt`Time, ${{ time: formatTime(draft.schedule.timeOfDay) }} ${{ zone: runAtZone }}`
                    : gt`Time, ${{ time: formatTime(draft.schedule.timeOfDay) }}`
                }
                onPress={() => setTimePickerOpen((open) => !open)}
                className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
              >
                <Text textRole="body" className="text-foreground">
                  {gt({ context: "time of day" })`Time`}
                </Text>
                <Text
                  textRole="footnote"
                  className="min-w-0 flex-1 text-right text-foreground-muted"
                >
                  {formatTime(draft.schedule.timeOfDay)}
                  {runAtZone ? ` ${runAtZone}` : ""}
                </Text>
                <SymbolView
                  name="chevron.right"
                  size={14}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </Pressable>
              {timePickerOpen ? (
                <DateTimePicker
                  value={timePickerValue(draft.schedule.timeOfDay)}
                  mode="time"
                  display={Platform.OS === "ios" ? "spinner" : "default"}
                  onDismiss={() => setTimePickerOpen(false)}
                  onValueChange={(_, selected) => {
                    if (Platform.OS === "android") setTimePickerOpen(false);
                    const timeOfDay = `${String(selected.getHours()).padStart(2, "0")}:${String(selected.getMinutes()).padStart(2, "0")}`;
                    setDraft((current) => ({
                      ...current,
                      schedule: { ...current.schedule, timeOfDay },
                    }));
                  }}
                />
              ) : null}
              <SelectRow
                label={gt({ context: "noun, which days a task repeats on" })`Repeat`}
                value={repeatLabel(draft.schedule.weekdays, m, locale)}
                borderTop
                actions={[
                  {
                    id: "every_day",
                    title: gt`Every day`,
                    state: draft.schedule.weekdays.length === 7 ? "on" : undefined,
                  },
                  {
                    id: "weekdays",
                    title: gt`Weekdays`,
                    state: isWeekdays(draft.schedule.weekdays) ? "on" : undefined,
                  },
                  ...DAYS.map((day) => ({
                    id: String(day.index),
                    title: weekdayLabel(day.index, locale),
                    attributes: { keepsMenuPresented: true },
                    state: draft.schedule.weekdays.includes(day.index)
                      ? ("on" as const)
                      : undefined,
                  })),
                ]}
                onSelect={(id) => {
                  setDraft((current) => {
                    const weekdays =
                      id === "every_day"
                        ? DAYS.map((day) => day.index)
                        : id === "weekdays"
                          ? [1, 2, 3, 4, 5]
                          : (() => {
                              const day = DAYS.find((item) => String(item.index) === id);
                              if (!day) return current.schedule.weekdays;
                              return current.schedule.weekdays.includes(day.index)
                                ? current.schedule.weekdays.filter((index) => index !== day.index)
                                : [...current.schedule.weekdays, day.index];
                            })();
                    return { ...current, schedule: { ...current.schedule, weekdays } };
                  });
                }}
              />
            </>
          ) : draft.schedule.mode === "webhook" && webhookDenial !== undefined && draft.enabled ? (
            <Text className="border-t border-border-subtle px-4 py-3 text-sm text-foreground-muted">
              {gt`${{ reason: webhookDenial }} Switch the task to a timer, or turn it off, to save it.`}
            </Text>
          ) : draft.schedule.mode === "once" ? (
            (["date", "time"] as const).map((field) => {
              const runAt = new Date(draft.schedule.runAt);
              const label = field === "date" ? formatRunAtDate(runAt) : formatRunAtTime(runAt);
              return (
                <View key={field}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      field === "date" ? gt`Date, ${{ date: label }}` : gt`Time, ${{ time: label }}`
                    }
                    onPress={() => setRunAtPicker((open) => (open === field ? null : field))}
                    className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
                  >
                    <Text textRole="body" className="text-foreground">
                      {field === "date" ? gt`Date` : gt({ context: "time of day" })`Time`}
                    </Text>
                    <Text
                      textRole="footnote"
                      className="min-w-0 flex-1 text-right text-foreground-muted"
                    >
                      {label}
                    </Text>
                    <SymbolView
                      name="chevron.right"
                      size={14}
                      tintColorClassName="accent-chevron"
                      type="monochrome"
                    />
                  </Pressable>
                  {runAtPicker === field ? (
                    <DateTimePicker
                      value={runAt}
                      mode={field}
                      display={Platform.OS === "ios" ? "spinner" : "default"}
                      onDismiss={() => setRunAtPicker(null)}
                      onValueChange={(_, selected) => {
                        // Android shows a dialog that closes on pick; iOS stays inline.
                        if (Platform.OS === "android") setRunAtPicker(null);
                        setDraft((current) => ({
                          ...current,
                          schedule: { ...current.schedule, runAt: selected.toISOString() },
                        }));
                      }}
                    />
                  ) : null}
                </View>
              );
            })
          ) : draft.schedule.mode === "webhook" ? (
            <>
              <WebhookScheduleDetails
                environmentId={environmentId}
                // Use the live row for rotated URLs; hide the URL once a loaded list no longer contains the task.
                task={
                  tasks.data
                    ? (tasks.data.tasks.find((task) => task.id === draft.task?.id) ?? null)
                    : draft.task
                }
                signatureConfigured={draft.schedule.signature !== null}
                disabled={!canOperate || saving || environmentUnavailable}
              />
              <FormField
                label={gt`Skip requests older than (minutes)`}
                value={draft.schedule.maxDeliveryAgeMinutes}
                placeholder={gt`Run every request`}
                keyboardType="number-pad"
                disabled={saving}
                borderTop
                onChange={(maxDeliveryAgeMinutes) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, maxDeliveryAgeMinutes },
                  }))
                }
              />
              <WebhookFilterRows
                filters={draft.schedule.filters}
                disabled={saving}
                onChange={(update) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, filters: update(current.schedule.filters) },
                  }))
                }
              />
              <FormField
                label={gt`Duplicate request key`}
                value={draft.schedule.replayKey}
                placeholder="{{headers.delivery-id}}"
                disabled={saving}
                borderTop
                onChange={(replayKey) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, replayKey },
                  }))
                }
              />
              <Text className="px-4 pb-3 text-sm text-foreground-muted">
                <T>Requests with the same key run only once within 7 days.</T>
              </Text>
              <FormField
                label={gt`Coalesce key template`}
                value={draft.schedule.coalesceKey}
                placeholder="{{body.id}}"
                disabled={saving}
                borderTop
                onChange={(coalesceKey) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, coalesceKey },
                  }))
                }
              />
              <FormField
                label={gt`Coalesce window (seconds, 10–3600)`}
                value={draft.schedule.coalesceWindowSeconds}
                placeholder="120"
                keyboardType="number-pad"
                disabled={saving}
                borderTop
                onChange={(coalesceWindowSeconds) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, coalesceWindowSeconds },
                  }))
                }
              />
              <Text className="px-4 pb-3 text-sm text-foreground-muted">
                <T>
                  Coalescing runs the latest payload when the window from the first delivery closes.
                  Empty keys run normally.
                </T>
              </Text>
            </>
          ) : draft.schedule.mode === "url_watch" ? (
            <>
              <FormField
                label={gt`URL to watch`}
                value={draft.schedule.watchUrl}
                placeholder="https://example.com/health"
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                disabled={saving}
                borderTop
                onChange={(watchUrl) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, watchUrl },
                  }))
                }
              />
              {watchUrlError ? (
                <Text className="px-4 pb-3 text-sm text-danger-foreground">{watchUrlError}</Text>
              ) : null}
              <FormField
                label={gt`Check every (minutes)`}
                value={draft.schedule.intervalMinutes}
                keyboardType="decimal-pad"
                disabled={saving}
                borderTop
                onChange={(intervalMinutes) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, intervalMinutes },
                  }))
                }
              />
              {!(parseIntervalMinutes(draft.schedule.intervalMinutes) >= 1) ? (
                <Text className="px-4 pb-3 text-sm text-danger-foreground">
                  <T>Intervals must be at least 1 minute. Update this interval before saving.</T>
                </Text>
              ) : null}
              <FormField
                label={gt`JSON path (optional)`}
                value={draft.schedule.watchExtractPath}
                placeholder="status"
                autoCapitalize="none"
                autoCorrect={false}
                disabled={saving}
                borderTop
                onChange={(watchExtractPath) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, watchExtractPath },
                  }))
                }
              />
              <FormField
                label={gt`Regex pattern (optional)`}
                value={draft.schedule.watchExtractRegex}
                placeholder="ok|healthy"
                autoCapitalize="none"
                autoCorrect={false}
                disabled={saving}
                borderTop
                onChange={(watchExtractRegex) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, watchExtractRegex },
                  }))
                }
              />
              {watchRegexError ? (
                <Text className="px-4 pb-3 text-sm text-danger-foreground">{watchRegexError}</Text>
              ) : null}
              <SelectRow
                label={gt`Alert trigger`}
                borderTop
                value={
                  draft.schedule.watchAlertOnStatusChange
                    ? gt`Status or value change`
                    : gt`Every poll`
                }
                actions={[
                  {
                    id: "change",
                    title: gt`Status or value change`,
                    state: draft.schedule.watchAlertOnStatusChange ? "on" : undefined,
                  },
                  {
                    id: "every",
                    title: gt`Every poll`,
                    state: !draft.schedule.watchAlertOnStatusChange ? "on" : undefined,
                  },
                ]}
                onSelect={(id) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: {
                      ...current.schedule,
                      watchAlertOnStatusChange: id === "change",
                    },
                  }))
                }
              />
            </>
          ) : draft.schedule.mode === "interval" ? (
            <>
              <FormField
                label={gt`Minutes between runs`}
                value={draft.schedule.intervalMinutes}
                keyboardType="decimal-pad"
                disabled={saving}
                borderTop
                onChange={(intervalMinutes) =>
                  setDraft((current) => ({
                    ...current,
                    schedule: { ...current.schedule, intervalMinutes },
                  }))
                }
              />
              {!(parseIntervalMinutes(draft.schedule.intervalMinutes) >= 1) ? (
                <Text className="px-4 pb-3 text-sm text-danger-foreground">
                  <T>Intervals must be at least 1 minute. Update this interval before saving.</T>
                </Text>
              ) : draft.task?.schedule.type === "interval" &&
                draft.task.schedule.everyMs < 60_000 ? (
                <Text className="px-4 pb-3 text-sm text-foreground-muted">
                  <T>
                    This task previously ran more than once per minute. Saving requires an interval
                    of at least 1 minute.
                  </T>
                </Text>
              ) : null}
            </>
          ) : null}
          <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
            <Text textRole="body" className="min-w-0 flex-1 text-foreground">
              {gt({ context: "switch label, whether the task runs" })`Enabled`}
            </Text>
            <ThemedSwitch
              accessibilityLabel={gt`Task enabled`}
              value={draft.enabled}
              onValueChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
            />
          </View>
        </SettingsSection>
        {showTimeAndRepeat || draft.schedule.mode === "cron" || draft.schedule.mode === "digest" ? (
          <Text className="px-2 text-sm text-foreground-muted">
            <T>Time uses the environment's time zone, which may differ from your phone's.</T>
          </Text>
        ) : null}

        <SettingsSection title={gt`Delivery`}>
          <SelectRow
            label={gt`Deliver result to`}
            value={selectedDeliveryLabel}
            actions={DELIVERY_TARGET_OPTIONS.map((option) => ({
              id: option.id,
              title: m(option.label),
              state: draft.deliveryTarget === option.id ? "on" : undefined,
            }))}
            onSelect={(id) => {
              const matched = DELIVERY_TARGET_OPTIONS.find((option) => option.id === id);
              if (!matched) return;
              setDraft((current) => ({ ...current, deliveryTarget: matched.id }));
            }}
          />
          <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text textRole="body" className="text-foreground">
                {gt`Only notify if actionable`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {gt`Skip alerts when nothing needs your attention.`}
              </Text>
            </View>
            <ThemedSwitch
              accessibilityLabel={gt`Only notify if actionable`}
              value={draft.notifyOnlyOnAction}
              onValueChange={(notifyOnlyOnAction) =>
                setDraft((current) => ({ ...current, notifyOnlyOnAction }))
              }
            />
          </View>
          <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
            <View className="min-w-0 flex-1 gap-0.5">
              <Text textRole="body" className="text-foreground">
                {gt`Suppress if unchanged`}
              </Text>
              <Text className="text-xs text-foreground-muted">
                {gt`Skip delivery when the result matches the previous run.`}
              </Text>
            </View>
            <ThemedSwitch
              accessibilityLabel={gt`Suppress if unchanged`}
              value={draft.suppressIfUnchanged}
              onValueChange={(suppressIfUnchanged) =>
                setDraft((current) => ({ ...current, suppressIfUnchanged }))
              }
            />
          </View>
        </SettingsSection>

        <SettingsSection title={gt`Policies`}>
          <SelectRow
            label={gt`Power policy`}
            value={selectedPowerPolicyLabel}
            actions={POWER_POLICY_OPTIONS.map((option) => ({
              id: option.id,
              title: m(option.label),
              state: draft.powerPolicy === option.id ? "on" : undefined,
            }))}
            onSelect={(id) => {
              const matched = POWER_POLICY_OPTIONS.find((option) => option.id === id);
              if (matched) setDraft((current) => ({ ...current, powerPolicy: matched.id }));
            }}
          />
          <SelectRow
            label={gt`Missed runs`}
            borderTop
            value={selectedMissedRunLabel}
            actions={MISSED_RUN_POLICY_OPTIONS.map((option) => ({
              id: option.id,
              title: m(option.label),
              state: draft.missedRunPolicy === option.id ? "on" : undefined,
            }))}
            onSelect={(id) => {
              const matched = MISSED_RUN_POLICY_OPTIONS.find((option) => option.id === id);
              if (matched) setDraft((current) => ({ ...current, missedRunPolicy: matched.id }));
            }}
          />
        </SettingsSection>
      </View>
      <Button
        tone="primary"
        fullWidth
        loading={saving}
        disabled={
          !canOperate ||
          dictationPending ||
          taskMissing ||
          environmentUnavailable ||
          automaticBaseRefLoading ||
          // The server refuses an enabled webhook task under this policy.
          (draft.enabled && draft.schedule.mode === "webhook" && webhookDenial !== undefined)
        }
        onPress={() => void save()}
        label={saving ? gt`Saving…` : draft.task ? gt`Save changes` : gt`Create task`}
      />
    </View>
  );
}

function WebhookScheduleDetails({
  environmentId,
  task,
  signatureConfigured,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly signatureConfigured: boolean;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [rotating, setRotating] = useState(false);
  const rotate = useAtomCommand(serverEnvironment.rotateScheduledTaskWebhookToken, {
    label: "scheduled task rotate webhook token",
    reportFailure: false,
  });
  const preparedConnection = usePreparedConnection(environmentId);
  const httpBaseUrl =
    preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null;
  const webhook = task?.schedule.type === "webhook" ? task.webhook : undefined;
  const resolved = webhook ? webhookAddress(webhook, httpBaseUrl, m) : null;
  return (
    <View className="gap-2 border-t border-border-subtle px-4 py-3">
      <Text className="text-sm text-foreground-muted">
        {gt`The prompt can use ${{ body: "{{body.a.b}}" }}, ${{ headers: "{{headers.name}}" }}, ${{ query: "{{query.name}}" }}, ${{ wholeBody: "{{body}}" }} and ${{ request: "{{request}}" }}. The filled-in prompt is all the agent sees.`}
      </Text>
      {task === null || resolved === null ? (
        <Text className="text-sm text-foreground-muted">
          <T>Save the task to get its webhook URL.</T>
        </Text>
      ) : (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Copy webhook URL`}
            accessibilityHint={gt`Copies the URL to the clipboard`}
            disabled={!resolved.copyable}
            onPress={() => void tryCopyTextWithHaptic(resolved.address)}
            className="gap-1 active:opacity-70"
          >
            <Text textRole="body" className="text-foreground">
              {resolved.copyable ? gt`Webhook URL` : gt`Webhook path`}
            </Text>
            <Text className="text-sm text-foreground-muted" numberOfLines={2} selectable>
              {resolved.address}
            </Text>
          </Pressable>
          {resolved.note !== null ? (
            <Text className="text-sm text-foreground-muted">{resolved.note}</Text>
          ) : null}
          <Button
            label={rotating ? gt`Rotating…` : gt`Rotate URL`}
            tone="danger"
            disabled={disabled || rotating}
            onPress={() =>
              Dialog.alert(gt`Rotate URL?`, gt`The current URL stops working immediately.`, [
                { text: gt`Cancel`, style: "cancel" },
                {
                  text: gt({ context: "verb, replace the webhook URL" })`Rotate`,
                  style: "destructive",
                  onPress: () => {
                    setRotating(true);
                    void rotate({ environmentId, input: { id: task.id } }).then((result) => {
                      setRotating(false);
                      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
                        Dialog.alert(
                          gt`Could not rotate URL`,
                          String(squashAtomCommandFailure(result)),
                        );
                      }
                    });
                  },
                },
              ])
            }
            loading={rotating}
          />
        </>
      )}
      {signatureConfigured ? (
        <Text className="text-sm text-foreground-muted">
          <T>Signature check configured on desktop/web.</T>
        </Text>
      ) : null}
    </View>
  );
}

function EnvironmentTasks({
  environment,
  now,
  projectIds,
  onEdit,
}: {
  readonly environment: SettingsTarget;
  readonly now: number;
  readonly projectIds: readonly ProjectId[] | null;
  readonly onEdit: (task: ScheduledTask) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const environmentId = environment.environmentId;
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const visibleTasks = tasks.data?.tasks.filter(
    (task) => projectIds === null || projectIds.includes(task.projectId),
  );
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run",
    reportFailure: false,
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
    reportFailure: false,
  });
  const selectDetail = useSelectWorkspaceDetail();
  const failure = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(title, String(squashAtomCommandFailure(result)));
    }
  };

  const act = async (task: ScheduledTask, action: "run" | "toggle" | "delete") => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    const result =
      action === "run"
        ? await runNow({ environmentId, input: { id: task.id } })
        : action === "toggle"
          ? await setEnabled({ environmentId, input: { id: task.id, enabled: !task.enabled } })
          : await remove({ environmentId, input: { id: task.id } });
    failure(
      action === "run"
        ? gt`Could not run task`
        : action === "toggle"
          ? gt`Could not update task`
          : gt`Could not delete task`,
      result,
    );
  };

  return (
    <SettingsSection
      title={environment.label}
      titleIcon={
        <EnvironmentMachineSymbol
          kind={resolveEnvironmentMachineKind(environment.serverConfig)}
          size={16}
          tintColorClassName={
            Platform.OS === "android" ? "accent-primary" : "accent-foreground-muted"
          }
        />
      }
    >
      {tasks.error ? (
        <Text className="p-4 text-base text-danger-foreground">{tasks.error}</Text>
      ) : !tasks.data ? (
        <Text className="p-4 text-base text-foreground-muted">
          <T>Loading tasks…</T>
        </Text>
      ) : visibleTasks?.length === 0 ? (
        <Text className="p-4 text-base text-foreground-muted">
          {projectIds === null ? gt`No scheduled tasks yet.` : gt`No tasks in this project.`}
        </Text>
      ) : (
        visibleTasks?.map((task, index) => {
          const deliveryBadge = deliveryBadgeLabel(task, m);
          return (
            <View
              key={task.id}
              className={
                index === 0
                  ? "flex-row items-start gap-2 px-4 py-3"
                  : "flex-row items-start gap-2 border-t border-border-subtle px-4 py-3"
              }
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Edit ${{ title: task.title }}`}
                onPress={() => {
                  onEdit(task);
                }}
                className="min-w-0 flex-1 gap-1 active:opacity-70"
              >
                <View className="flex-row items-center gap-2">
                  <Text
                    textRole="body"
                    className="min-w-0 shrink text-foreground"
                    numberOfLines={1}
                  >
                    {task.title}
                  </Text>
                  {deliveryBadge ? (
                    <StatusPill
                      label={deliveryBadge}
                      pillClassName="bg-subtle"
                      textClassName="text-foreground-secondary"
                      size="compact"
                    />
                  ) : null}
                </View>
                <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                  {!task.enabled
                    ? gt`${{ schedule: describeSchedule(task, tasks.data?.timeZone, m, locale) }} · Paused`
                    : task.nextRunAt
                      ? gt`${{ schedule: describeSchedule(task, tasks.data?.timeZone, m, locale) }} · ${{ nextRun: formatNextScheduledTaskRun(task.nextRunAt, now, m) }}`
                      : describeSchedule(task, tasks.data?.timeZone, m, locale)}
                </Text>
                {task.blockedByPolicy ? (
                  <Text className="text-sm text-foreground-muted" numberOfLines={2}>
                    {task.blockedByPolicy}
                  </Text>
                ) : null}
                {task.lastRunError ? (
                  <Text className="text-sm text-danger-foreground" numberOfLines={2}>
                    <T>
                      Last run failed: <Var>{task.lastRunError}</Var>
                    </T>
                  </Text>
                ) : null}
              </Pressable>
              <View className="flex-row items-center gap-1.5">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    task.enabled
                      ? gt`Pause ${{ title: task.title }}`
                      : gt`Resume ${{ title: task.title }}`
                  }
                  disabled={!canOperate}
                  hitSlop={4}
                  onPress={() => void act(task, "toggle")}
                  className="h-9 w-9 items-center justify-center rounded-full bg-subtle active:opacity-70 disabled:opacity-40"
                >
                  <SymbolView
                    name={task.enabled ? "pause" : "play"}
                    size={15}
                    tintColorClassName={task.enabled ? "accent-icon" : "accent-primary"}
                    type="monochrome"
                  />
                </Pressable>
                {task.schedule.type === "webhook" ? null : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Run ${{ title: task.title }} now`}
                    disabled={!canOperate}
                    hitSlop={4}
                    onPress={() => void act(task, "run")}
                    className="h-9 w-9 items-center justify-center rounded-full bg-subtle active:opacity-70 disabled:opacity-40"
                  >
                    <SymbolView
                      name="bolt.circle"
                      size={16}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                    />
                  </Pressable>
                )}
                <Menu
                  actions={[
                    { id: "edit", title: gt`Edit` },
                    ...(task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread"
                      ? [{ id: "thread", title: gt`Open thread` }]
                      : []),
                    {
                      id: "toggle",
                      title: task.enabled ? gt`Pause` : gt`Resume`,
                      attributes: { disabled: !canOperate },
                    },
                    ...(task.schedule.type === "webhook"
                      ? []
                      : [{ id: "run", title: gt`Run now`, attributes: { disabled: !canOperate } }]),
                    {
                      id: "delete",
                      title: gt`Delete`,
                      attributes: { destructive: true, disabled: !canOperate },
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    const action = nativeEvent.event;
                    if (action === "edit") {
                      onEdit(task);
                    } else if (action === "thread" && task.threadId !== null) {
                      selectDetail({
                        name: "Thread",
                        params: {
                          environmentId: String(environmentId),
                          threadId: String(task.threadId),
                        },
                      });
                    } else if (action === "delete") {
                      Dialog.alert(gt`Delete task?`, task.title, [
                        { text: gt`Cancel`, style: "cancel" },
                        {
                          text: gt`Delete`,
                          style: "destructive",
                          onPress: () => void act(task, "delete"),
                        },
                      ]);
                    } else if (action === "toggle" || action === "run") {
                      void act(task, action);
                    }
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Actions for ${{ title: task.title }}`}
                    className="h-9 w-9 items-center justify-center"
                  >
                    <SymbolView
                      name="ellipsis"
                      size={18}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                    />
                  </Pressable>
                </Menu>
              </View>
            </View>
          );
        })
      )}
    </SettingsSection>
  );
}
