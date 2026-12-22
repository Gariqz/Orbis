import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import { useAtomValue } from "@effect/atom-react";
import { connectionStatusTitle } from "@t3tools/client-runtime/connection";
import { AsyncResult } from "effect/reactivity";
import {
  ChevronDownIcon,
  Clock3Icon,
  CopyIcon,
  HistoryIcon,
  InboxIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  AutomationMissedRunPolicy,
  AutomationPowerPolicy,
  EnvironmentId,
  MessagingGatewayChannel,
  MessagingGatewayConnectionState,
  MessagingGatewaysStatusResult,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProjectId,
  ScheduledTask,
  ScheduledTaskId,
  ScheduledTaskThreadMode,
  ScheduledTaskUpsertInput,
  ScheduledTaskWebhookDeliverySummary,
  ThreadId,
} from "@t3tools/contracts";
import {
  describeCronExpression,
  previewNextCronRuns,
  validateCronExpression,
} from "@t3tools/shared/cron";
import type { AutomationRecipe } from "@t3tools/shared/harnessPacks";
import {
  DEFAULT_WEBHOOK_PROMPT,
  emptyWebhookFilterDraft,
  parseWebhookFilterDrafts,
  removeWebhookFilterDraft,
  WEBHOOK_FILTER_OPS,
  type WebhookFilterDraft,
} from "@t3tools/client-runtime/scheduled-task-webhook";
import { scheduleTimeZoneLabel } from "@t3tools/client-runtime/scheduled-task-time-zone";
import { scheduledTaskWorktreeBaseRef } from "@t3tools/client-runtime/scheduled-task-worktree";
import {
  MAX_WEBHOOK_DELIVERY_AGE_MINUTES,
  MAX_WEBHOOK_FILTERS,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ProviderInstanceId,
  resolveEnvironmentMachineKind,
  scheduledTaskThreadMode,
  trimAsciiWhitespace,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, useLocale, useMessages, Var, plural, part, type Msg } from "gt-react";
import { m, type MessageResolver } from "../../i18n/messages";

import { formatDateTimeTimestamp, formatRelativeTime } from "../../timestampFormat";
import { cn } from "../../lib/utils";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { usePrimaryCloudLinkState } from "../../cloud/cloudLinkState";
import { requestConfirmDialog } from "../../confirmDialog";
import { webhookAddress } from "@t3tools/client-runtime/webhook-address";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useNowMinute } from "../../hooks/useNowMinute";
import {
  useEnvironment,
  useEnvironmentHttpBaseUrl,
  type EnvironmentPresentation,
} from "../../state/environments";
import {
  useProjects,
  useQuietThreadShell,
  useThreadShell,
  useVisibleThreadShells,
} from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { usePaginatedBranches, useThreadSearch } from "../../state/queries";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { threadFamilies } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { GoalAutopilotPresetsRow } from "./GoalAutopilotPresetsRow";
import { WorktreeBaseBranchPicker } from "../WorktreeBaseBranchPicker";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { ConnectionStatusDot, connectionPhaseDotClassName } from "../ConnectionStatusDot";
import { AuthOrchestrationOperateScope, clampManagedRuntimeMode } from "@t3tools/contracts";
import { resolvePastedPath } from "@t3tools/shared/path";
import { useManagedPolicy } from "~/state/managedPolicy";
import { ManagedNotice } from "../ManagedPolicy";
import { readEnvironmentScope } from "~/state/session";
import { useSettingsScope } from "./SettingsScopeContext";
import { EnvironmentRow, useEnvironmentTransportLabel } from "./EnvironmentRow";
import { SettingsGroup } from "./SettingsGroup";
import { MessagingGatewaysSettings } from "./MessagingGatewaysSettings";
import { settingsScopeEnvironmentLabel, settingsScopeEnvironmentLabels } from "./settingsScopeAxis";
import {
  buildEmptyScheduledTaskDraft,
  changeDraftProject,
  deliveryFromDraft,
  formatCronRunTimestamp,
  getBrowserTimeZone,
  isValidIanaTimeZone,
  moveDraftToThread,
  preCheckFromDraft,
  quietHoursFromDraft,
  recipeToScheduledTaskDraft,
  scheduleDraftErrors,
  scheduledTaskDestinationThreads,
  toDateTimeLocalValue,
  webhookDeliveryLabel,
  defaultScheduledTaskProjectId,
  matchesScheduledTaskScope,
  scheduleFromDraft,
  scheduleLabel,
  scheduledTaskDefaultModel,
  weekdayShortLabel,
  taskToDraft,
  unbindDraftFromThread,
  type DeliveryTargetChoice,
  type DraftState,
  type PreCheckKindChoice,
  type ScheduleMode,
  type WorkspaceMode,
} from "./scheduledTasksSettings.logic";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Label } from "../ui/label";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuSeparator } from "../ui/menu";
import { ToggleGroup, Toggle } from "../ui/toggle-group";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyMedia } from "../ui/empty";
import { Skeleton } from "../ui/skeleton";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { createModelSelection } from "@t3tools/shared/model";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useSearchableSetting } from "./settingsSearch";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
} from "./settingsLayout";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT = [
  msg({ context: "two-letter Sunday" })`Su`,
  msg({ context: "two-letter Monday" })`Mo`,
  msg({ context: "two-letter Tuesday" })`Tu`,
  msg({ context: "two-letter Wednesday" })`We`,
  msg({ context: "two-letter Thursday" })`Th`,
  msg({ context: "two-letter Friday" })`Fr`,
  msg({ context: "two-letter Saturday" })`Sa`,
] as const;

// Thread ids are trimmed, so the leading space keeps this from matching one.
const NEW_THREAD_DESTINATION = " new-thread";

const WORKSPACE_MODE_LABELS: Record<WorkspaceMode, string> = {
  worktree: msg("Create a new worktree"),
  root: msg("Use the project checkout"),
  existing_worktree: msg("Use a specific checkout"),
};

const SCOPE_SUMMARY_TEMPLATES: Record<string, (values: { environments: string }) => string | Msg> =
  {
    "Not connected:": ({ environments }: { environments: string }) =>
      msg`Not connected: ${{ environments }}`,
    "Loading scheduled tasks on": ({ environments }: { environments: string }) =>
      msg`Loading scheduled tasks on ${{ environments }}`,
    "Could not load scheduled tasks:": ({ environments }: { environments: string }) =>
      msg`Could not load scheduled tasks: ${{ environments }}`,
    "No tasks on": ({ environments }: { environments: string }) =>
      msg`No tasks on ${{ environments }}`,
  };

const EMPTY_DRAFT: DraftState = buildEmptyScheduledTaskDraft({
  scheduleMode: "fixed",
});

const CRON_PRESETS: ReadonlyArray<{
  readonly id: string;
  readonly label: string | Msg;
  readonly mode: ScheduleMode;
  readonly cron?: string;
}> = [
  { id: "hourly", label: msg("Hourly"), mode: "cron", cron: "0 * * * *" },
  { id: "daily-8", label: msg("Daily 08:00"), mode: "cron", cron: "0 8 * * *" },
  { id: "weekdays-9", label: msg("Weekdays 09:00"), mode: "cron", cron: "0 9 * * 1-5" },
  { id: "weekly-sun", label: msg("Weekly Sun 20:00"), mode: "cron", cron: "0 20 * * 0" },
  { id: "custom-cron", label: msg("Custom cron"), mode: "cron" },
  { id: "interval", label: msg("Every N min"), mode: "interval" },
  { id: "once", label: msg("Once"), mode: "once" },
  { id: "url-watch", label: msg("URL Watch"), mode: "url_watch" },
  { id: "digest", label: msg("Digest"), mode: "digest" },
  { id: "webhook", label: msg("Webhook"), mode: "webhook" },
];

const POWER_POLICY_LABELS: Readonly<Record<AutomationPowerPolicy, string | Msg>> = {
  always: msg("Always run"),
  skip_on_battery: msg("Skip on battery"),
  pause_on_low_battery: msg("Pause on low battery"),
};

const MISSED_RUN_POLICY_LABELS: Readonly<Record<AutomationMissedRunPolicy, string | Msg>> = {
  skip: msg("Skip missed runs"),
  catch_up_once: msg("Catch up once on wake"),
};

const PRE_CHECK_LABELS: Readonly<Record<PreCheckKindChoice, string | Msg>> = {
  none: msg("None (always run agent)"),
  git_dirty: msg("Only if git working tree is dirty"),
  git_ahead_behind: msg("Only if branch is ahead or behind remote"),
  command: msg("Custom shell check command"),
};

const DELIVERY_TARGET_LABELS: Readonly<Record<DeliveryTargetChoice, string | Msg>> = {
  in_app: msg("In-App only"),
  whatsapp: msg("WhatsApp"),
  telegram: msg("Telegram"),
  discord: msg("Discord"),
  slack: msg("Slack"),
  obsidian_daily_log: msg("Obsidian Daily Note"),
};

const GATEWAY_STATE_LABELS: Readonly<Record<MessagingGatewayConnectionState, string | Msg>> = {
  connected: msg("Connected"),
  qr_ready: msg("Scan QR"),
  connecting: msg("Connecting…"),
  error: msg("Error"),
  disconnected: msg("Disconnected"),
};

const COMMON_IANA_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Jakarta",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
] as const;

function gatewayStatusBadgeVariant(
  state: MessagingGatewayConnectionState,
): "success" | "info" | "warning" | "error" | "outline" {
  switch (state) {
    case "connected":
      return "success";
    case "qr_ready":
    case "connecting":
      return "info";
    case "error":
      return "error";
    case "disconnected":
      return "outline";
  }
}

function isGatewayChannel(target: DeliveryTargetChoice): target is MessagingGatewayChannel {
  return (
    target === "whatsapp" || target === "telegram" || target === "discord" || target === "slack"
  );
}

function WebhookFiltersField({
  filters,
  onChange,
}: {
  filters: ReadonlyArray<WebhookFilterDraft>;
  onChange: (filters: ReadonlyArray<WebhookFilterDraft>) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const update = (index: number, patch: Partial<WebhookFilterDraft>) =>
    onChange(filters.map((filter, at) => (at === index ? { ...filter, ...patch } : filter)));
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <Label>
            <T>Filters</T>
          </Label>
          <p className="text-sm text-muted-foreground">
            <T>
              Run only when every filter matches. Other requests are logged as filtered. Separate
              “is one of” values with commas; a value can't contain a comma.
            </T>
          </p>
        </div>
        <Button
          className="shrink-0"
          variant="outline"
          size="sm"
          disabled={filters.length >= MAX_WEBHOOK_FILTERS}
          onClick={() => onChange([...filters, emptyWebhookFilterDraft()])}
        >
          <PlusIcon />
          <T>Add filter</T>
        </Button>
      </div>
      {filters.map((filter, index) => (
        // Always stacked: the dialog stays narrow on wide windows, so a single line
        // would cut off typical paths and values. The grid wrappers size each control
        // without restyling it; a grid item stretches to its minmax(0, 1fr) track.
        <div key={filter.id} className="space-y-2 pt-1">
          <div className="flex items-center gap-2">
            <div className="grid min-w-0 flex-1 grid-cols-1">
              <Input
                aria-label={gt`Filter ${{ number: index + 1 }} path`}
                placeholder="body.action"
                value={filter.path}
                onChange={(event) => update(index, { path: event.target.value })}
              />
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Remove filter ${{ number: index + 1 }}`}
              onClick={() => onChange(removeWebhookFilterDraft(filters, filter.id))}
            >
              <Trash2Icon />
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={filter.op}
              onValueChange={(op) => {
                const known = WEBHOOK_FILTER_OPS.find((option) => option.op === op);
                if (known) update(index, { op: known.op });
              }}
            >
              <div className="grid w-44 shrink-0 grid-cols-1">
                <SelectTrigger size="sm" aria-label={gt`Filter ${{ number: index + 1 }} test`}>
                  <SelectValue>
                    {messages(WEBHOOK_FILTER_OPS.find((option) => option.op === filter.op)?.label)}
                  </SelectValue>
                </SelectTrigger>
              </div>
              <SelectPopup>
                {WEBHOOK_FILTER_OPS.map((option) => (
                  <SelectItem key={option.op} value={option.op}>
                    {messages(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            {filter.op === "exists" ? null : (
              <div className="grid min-w-0 flex-1 grid-cols-1">
                <Input
                  aria-label={gt`Filter ${{ number: index + 1 }} value`}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- webhook action values, matched literally
                  placeholder={filter.op === "in" ? "opened, reopened" : "opened"}
                  value={filter.value}
                  onChange={(event) => update(index, { value: event.target.value })}
                />
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label className="flex items-baseline justify-between" htmlFor={htmlFor}>
        <span>{label}</span>
        {hint ? (
          <span className="font-normal text-2xs text-muted-foreground/80">{hint}</span>
        ) : null}
      </Label>
      {children}
    </div>
  );
}

/** formatRelativeTime handles only the past; upcoming runs need future labels. */
function relativeLabel(value: string | null, nowMs: number, resolve: MessageResolver = m): string {
  if (!value) return resolve(msg("Not scheduled"));
  const diffMs = new Date(value).getTime() - nowMs;
  if (diffMs <= 0) {
    const relative = formatRelativeTime(value, nowMs, resolve);
    if (!relative) return resolve(msg("Not scheduled"));
    return relative.label;
  }
  const minutes = Math.ceil(diffMs / 60_000);
  if (minutes < 2) return resolve(msg("in under a minute"));
  if (minutes < 60) return resolve(msg`in ${{ minutes }}m`);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return resolve(msg`in ${{ hours }}h`);
  return resolve(msg`in ${{ days: Math.round(hours / 24) }}d`);
}

// Use the label's minute tick because the compiler caches render-time Date.now() on the timestamp.
export function ScheduledRelativeLabel(props: { value: string | null }) {
  const messages = useMessages();
  const nowMinute = useNowMinute();
  return relativeLabel(props.value, Date.parse(`${nowMinute}:00.000Z`), messages);
}

function deliveryOutcomeVariant(outcome: string) {
  if (outcome === "accepted") return "success";
  if (
    outcome === "duplicate" ||
    outcome === "coalesced" ||
    outcome === "disabled" ||
    outcome === "rate_limited" ||
    outcome === "expired"
  ) {
    return "warning";
  }
  if (outcome === "dispatch_failed" || outcome === "rejected_signature") return "error";
  return "outline";
}

const RUN_STATUS_LABELS: Record<ScheduledTask["lastRunStatus"], string | Msg> = {
  never: msg("Never run"),
  running: msg({ context: "scheduled task run status" })`Running`,
  succeeded: msg("Succeeded"),
  failed: msg({ context: "scheduled task run status" })`Failed`,
};

function statusVariant(status: ScheduledTask["lastRunStatus"]) {
  if (status === "failed") return "error";
  if (status === "succeeded") return "success";
  if (status === "running") return "info";
  return "outline";
}

export function ScheduledTasksSettings(target: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly view?: "schedules" | "history" | undefined;
  readonly openNewSignal?: number | undefined;
  readonly initialRecipe?: AutomationRecipe | null | undefined;
  readonly initialThreadId?: ThreadId | undefined;
  readonly collapseAdvancedExecution?: boolean | undefined;
  readonly embedded?: boolean | undefined;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const view = target.view ?? "schedules";
  const { scope, environments, connectedEnvironments, environment } = useSettingsScope();
  const [editor, setEditor] = useState<{
    environmentId: EnvironmentId;
    task: ScheduledTask | null;
    recipe: AutomationRecipe | null;
    threadId: ThreadId | null;
  } | null>(null);
  const openForEdit = (environmentId: EnvironmentId, task: ScheduledTask) => {
    setEditor({ environmentId, task, recipe: null, threadId: null });
  };
  const defaultEnvironment = environment ?? connectedEnvironments[0];
  const linkedEnvironmentId = target.environmentId ?? defaultEnvironment?.environmentId;
  const linkedEnvironmentConnected = environments.some(
    (entry) =>
      entry.environmentId === linkedEnvironmentId &&
      entry.connection.phase === "connected" &&
      entry.serverConfig !== null,
  );
  const linkedTasksQuery = useEnvironmentQuery(
    target.taskId !== undefined && linkedEnvironmentId !== undefined && linkedEnvironmentConnected
      ? serverEnvironment.scheduledTasksLive({ environmentId: linkedEnvironmentId, input: {} })
      : null,
  );
  const linkedTask = linkedTasksQuery.data?.tasks.find(
    (task) =>
      task.id === target.taskId &&
      linkedEnvironmentId !== undefined &&
      matchesScheduledTaskScope(scope, linkedEnvironmentId, task.projectId),
  );
  // A `taskId` link opens its editor once, the first time the task loads. The editor then owns
  // the session until close, so a disconnect that disables the query cannot drop unsaved edits.
  // An editor the user already opened wins: a late-loading link must not replace its draft.
  const [openedLinkTaskId, setOpenedLinkTaskId] = useState<ScheduledTaskId | undefined>();
  if (target.taskId === undefined && openedLinkTaskId !== undefined) {
    setOpenedLinkTaskId(undefined);
  }
  if (linkedTask && linkedEnvironmentId !== undefined && openedLinkTaskId !== target.taskId) {
    setOpenedLinkTaskId(target.taskId);
    if (editor === null) {
      setEditor({
        environmentId: linkedEnvironmentId,
        task: linkedTask,
        recipe: null,
        threadId: null,
      });
    }
  }
  const navigate = useNavigate();
  const closeEditor = () => {
    setEditor(null);
    if (target.taskId === undefined) return;
    void navigate({
      to: target.embedded ? "/automations" : "/settings/scheduled-tasks",
      search: ({ taskId: _closed, ...rest }: Record<string, unknown>) => rest,
      replace: true,
    });
  };
  const createPermissions = useAtomValue(
    scheduledTaskCreatePermissionsAtom(
      environmentIdsKey(connectedEnvironments.map((entry) => entry.environmentId)),
    ),
  );
  const permittedEnvironments = connectedEnvironments.filter(
    (_entry, index) => createPermissions[index],
  );
  const creationEnvironment =
    permittedEnvironments.find(
      (entry) => entry.environmentId === defaultEnvironment?.environmentId,
    ) ?? permittedEnvironments[0];

  const [seenOpenNewSignal, setSeenOpenNewSignal] = useState(0);
  if (
    target.openNewSignal !== undefined &&
    target.openNewSignal > 0 &&
    target.openNewSignal !== seenOpenNewSignal &&
    creationEnvironment !== undefined
  ) {
    setSeenOpenNewSignal(target.openNewSignal);
    setEditor({
      environmentId: creationEnvironment.environmentId,
      task: null,
      recipe: target.initialRecipe ?? null,
      threadId: target.initialThreadId ?? null,
    });
  }

  const section = (
    <SettingsSection
      {...(target.embedded
        ? {
            id: view === "history" ? "automation-run-history" : "automation-schedules",
            title: view === "history" ? gt`Run history` : gt`Schedules`,
            icon:
              view === "history" ? (
                <HistoryIcon className="size-4" aria-hidden />
              ) : (
                <Clock3Icon className="size-4" aria-hidden />
              ),
          }
        : setting("scheduled-tasks"))}
      variant="plain"
      headerAction={
        view === "history" ? null : (
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={!creationEnvironment}
            onClick={() =>
              creationEnvironment &&
              setEditor({
                environmentId: creationEnvironment.environmentId,
                task: null,
                recipe: null,
                threadId: null,
              })
            }
          >
            <PlusIcon className="size-3" />
            <T>New task</T>
          </Button>
        )
      }
    >
      {scope.kind === "unavailable" ? (
        <SettingsSection title={gt`Unavailable selection`}>
          <SettingsRow title={scope.message} />
        </SettingsSection>
      ) : environments.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Clock3Icon />
            </EmptyMedia>
            <EmptyTitle>
              <T>No environments available</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Connect an environment to manage scheduled tasks.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : environments.length > 1 ? (
        <ScheduledTaskEnvironmentList
          environmentId={linkedEnvironmentId}
          taskId={target.taskId}
          view={view}
          onEdit={openForEdit}
        />
      ) : (
        <div className="space-y-8">
          {environments.map((entry) => (
            <ScheduledTaskEnvironmentSection
              key={entry.environmentId}
              environment={entry}
              taskId={linkedEnvironmentId === entry.environmentId ? target.taskId : undefined}
              view={view}
              onEdit={openForEdit}
            />
          ))}
        </div>
      )}
    </SettingsSection>
  );

  return (
    <>
      {target.embedded ? section : <SettingsPageContainer>{section}</SettingsPageContainer>}
      {editor ? (
        <ScheduledTaskEditorDialog
          key={`${editor.environmentId}:${editor.task?.id ?? "new"}:${editor.recipe?.id ?? "none"}:${editor.threadId ?? "unbound"}`}
          initialEnvironmentId={editor.environmentId}
          task={editor.task}
          initialRecipe={editor.recipe}
          initialThreadId={editor.threadId}
          collapseAdvancedExecution={target.collapseAdvancedExecution ?? false}
          onClose={closeEditor}
        />
      ) : null}
    </>
  );
}

const scheduledTaskCreatePermissionsAtom = environmentAtomList(
  "web-scheduled-task-create-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

const scheduledTasksListAtom = environmentAtomList("web-scheduled-tasks-list", (environmentId) =>
  serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

function filterAndSortHistoryTasks(
  tasks: ReadonlyArray<ScheduledTask>,
): ReadonlyArray<ScheduledTask> {
  return tasks
    .filter(
      (task) => task.runCount > 0 || task.lastRunAt !== null || task.lastRunStatus !== "never",
    )
    .toSorted((left, right) => (right.lastRunAt ?? "").localeCompare(left.lastRunAt ?? ""));
}

function ScheduledTaskEnvironmentList({
  environmentId,
  taskId,
  view,
  onEdit,
}: {
  readonly environmentId: EnvironmentId | undefined;
  readonly taskId: ScheduledTaskId | undefined;
  readonly view: "schedules" | "history";
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const { scope, environments } = useSettingsScope();
  const connectedIds = environments.flatMap((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig !== null
      ? [environment.environmentId]
      : [],
  );
  const queries = useAtomValue(scheduledTasksListAtom(environmentIdsKey(connectedIds)));
  const states = environments.map((environment) => {
    const index = connectedIds.indexOf(environment.environmentId);
    const query = index < 0 ? null : queries[index]!;
    const data = query === null ? null : AsyncResult.getOrElse(query, () => null);
    const scopedTasks = data?.tasks.filter((task) =>
      matchesScheduledTaskScope(scope, environment.environmentId, task.projectId),
    );
    return {
      environment,
      connected: index >= 0,
      timeZone: data?.timeZone,
      tasks:
        scopedTasks && view === "history" ? filterAndSortHistoryTasks(scopedTasks) : scopedTasks,
      error: query?._tag === "Failure" ? formatEnvironmentQueryError(query.cause, messages) : null,
    };
  });
  const linkedState = states.find((state) => state.environment.environmentId === environmentId);
  const linkedTask = linkedState?.tasks?.find((task) => task.id === taskId);

  const loaded = states.filter((state) => state.connected && state.error === null && state.tasks);
  const populated = loaded.filter((state) => state.tasks && state.tasks.length > 0);
  const loading = states.some((state) => state.connected && state.error === null && !state.tasks);
  // Until one machine has tasks to show, rows stand in for the list instead of a status line.
  const placeholder = loading && populated.length === 0;
  const summaries: Record<string, string[]> = {
    "Not connected:": [],
    "Loading scheduled tasks on": [],
    "Could not load scheduled tasks:": [],
    "No tasks on": [],
  };
  for (const { environment, connected, tasks, error } of states) {
    const label = settingsScopeEnvironmentLabel(environment, environments);
    if (!connected) {
      summaries["Not connected:"]!.push(
        `${label} (${connectionStatusTitle(environment.connection, messages)})`,
      );
    } else if (error !== null) {
      summaries["Could not load scheduled tasks:"]!.push(`${label}: ${error}`);
    } else if (!tasks) {
      if (!placeholder) summaries["Loading scheduled tasks on"]!.push(label);
    } else if (tasks.length === 0 && populated.length > 0) {
      summaries["No tasks on"]!.push(label);
    }
  }

  return (
    <SettingsGroup>
      {populated.map(({ environment, tasks, timeZone }) => {
        const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
        return (
          <div key={environment.environmentId} className="divide-y divide-border/50">
            <EnvironmentRow
              kind={resolveEnvironmentMachineKind(environment.serverConfig)}
              label={primary}
              subtitle={
                <ScheduledTaskEnvironmentSubtitle environment={environment} secondary={secondary} />
              }
            >
              <ConnectionStatusDot
                dotClassName={connectionPhaseDotClassName(environment.connection.phase)}
                tooltipText={connectionStatusTitle(environment.connection, messages)}
              />
              <span className="text-xs text-muted-foreground">
                {connectionStatusTitle(environment.connection, messages)}
              </span>
            </EnvironmentRow>
            {tasks?.map((task) =>
              view === "history" ? (
                <ScheduledTaskHistoryRow
                  key={task.id}
                  environmentId={environment.environmentId}
                  task={task}
                  timeZone={timeZone}
                  onEdit={() => onEdit(environment.environmentId, task)}
                />
              ) : (
                <ScheduledTaskRow
                  key={task.id}
                  environmentId={environment.environmentId}
                  task={task}
                  timeZone={timeZone}
                  onEdit={() => onEdit(environment.environmentId, task)}
                />
              ),
            )}
          </div>
        );
      })}
      {taskId && linkedState?.tasks && linkedState.error === null && !linkedTask ? (
        <SettingsRow
          title={gt`Task unavailable`}
          description={gt`This task was deleted or belongs to a different project. Check your project filter.`}
          role="status"
        />
      ) : null}
      {placeholder ? <ScheduledTaskRowsSkeleton /> : null}
      {populated.length === 0 && loaded.length > 0 && !loading ? (
        <SettingsRow
          title={view === "history" ? gt`No automation runs yet` : gt`No scheduled tasks`}
          description={
            view === "history"
              ? gt`Runs will appear here after an automation executes.`
              : gt`No tasks match this environment and project selection.`
          }
        />
      ) : null}
      {Object.entries(summaries).map(([label, entries]) => {
        if (entries.length === 0) return null;
        const summary = messages(
          SCOPE_SUMMARY_TEMPLATES[label]?.({ environments: entries.join(", ") }) ?? label,
        );
        return (
          <SharedTooltipTrigger
            key={label}
            render={
              <p
                className="truncate px-3 py-2.5 text-xs text-muted-foreground sm:px-4"
                role="status"
              />
            }
            label={summary}
          >
            {summary}
          </SharedTooltipTrigger>
        );
      })}
    </SettingsGroup>
  );
}

function ScheduledTaskEnvironmentSubtitle({
  environment,
  secondary,
}: {
  readonly environment: EnvironmentPresentation;
  readonly secondary: string;
}) {
  const transport = useEnvironmentTransportLabel(environment);
  return (
    <>
      {secondary && secondary !== transport ? (
        <span className="block truncate">{secondary}</span>
      ) : null}
      <span className="block truncate">{transport}</span>
    </>
  );
}

function ScheduledTaskEnvironmentSection({
  environment,
  taskId,
  view,
  onEdit,
}: {
  readonly environment: EnvironmentPresentation;
  readonly taskId?: ScheduledTaskId | undefined;
  readonly view: "schedules" | "history";
  readonly onEdit: (environmentId: EnvironmentId, task: ScheduledTask) => void;
}) {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const connected =
    environment.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected
      ? serverEnvironment.scheduledTasksLive({
          environmentId: environment.environmentId,
          input: {},
        })
      : null,
    useMessages(),
  );
  const scopedTasks = tasksQuery.data?.tasks.filter((task) =>
    matchesScheduledTaskScope(scope, environment.environmentId, task.projectId),
  );
  const tasks =
    scopedTasks && view === "history" ? filterAndSortHistoryTasks(scopedTasks) : scopedTasks;
  const linkedTask = scopedTasks?.find((task) => task.id === taskId);
  return (
    <SettingsSection
      title={environment.label}
      hideTitle
      icon={
        <EnvironmentMachineIcon
          kind={resolveEnvironmentMachineKind(environment.serverConfig)}
          className="size-3.5"
        />
      }
    >
      {!connected ? (
        <SettingsRow
          title={gt`Environment disconnected`}
          description={gt`Reconnect ${{ label: environment.label }} to view its scheduled tasks.`}
        />
      ) : tasksQuery.error ? (
        <SettingsRow title={gt`Could not load scheduled tasks`} description={tasksQuery.error} />
      ) : !tasks ? (
        <ScheduledTaskRowsSkeleton />
      ) : (
        <>
          {taskId && !linkedTask ? (
            <SettingsRow
              title={gt`Task unavailable`}
              description={gt`This task was deleted or belongs to a different project. Check your project filter.`}
              role="status"
            />
          ) : null}
          {tasks.length === 0 ? (
            <SettingsRow
              title={view === "history" ? gt`No automation runs yet` : gt`No scheduled tasks`}
              description={
                view === "history"
                  ? gt`Runs will appear here after an automation executes.`
                  : gt`No tasks match this environment and project selection.`
              }
            />
          ) : (
            tasks.map((task) =>
              view === "history" ? (
                <ScheduledTaskHistoryRow
                  key={task.id}
                  environmentId={environment.environmentId}
                  task={task}
                  timeZone={tasksQuery.data?.timeZone}
                  onEdit={() => onEdit(environment.environmentId, task)}
                />
              ) : (
                <ScheduledTaskRow
                  key={task.id}
                  environmentId={environment.environmentId}
                  task={task}
                  timeZone={tasksQuery.data?.timeZone}
                  onEdit={() => onEdit(environment.environmentId, task)}
                />
              ),
            )
          )}
        </>
      )}
    </SettingsSection>
  );
}

function ScheduledTaskHistoryRow({
  environmentId,
  task,
  timeZone,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly onEdit: () => void;
}) {
  const messages = useMessages();
  const locale = useLocale();
  const gt = useGT();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });

  const handleRunNow = async () => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    setBusy(true);
    const result = await run({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not run scheduled task`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };

  const isWebhook = task.schedule.type === "webhook";

  return (
    <SettingsRow
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>{task.title}</span>
          <Badge variant={statusVariant(task.lastRunStatus)}>
            {messages(RUN_STATUS_LABELS[task.lastRunStatus])}
          </Badge>
          <Badge variant="outline" size="sm">
            {gt`${plural(
              { count: task.runCount },
              {
                one: part`${{ count: task.runCount }} run`,
                other: part`${{ count: task.runCount }} runs`,
              },
            )}`}
          </Badge>
        </span>
      }
      description={
        task.lastRunError ? (
          <span className="text-destructive">{task.lastRunError}</span>
        ) : undefined
      }
      status={
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {scheduleLabel(
              task.schedule,
              timestampFormat,
              timeZone,
              task.nextRunAt,
              messages,
              locale,
            )}
          </span>
          {task.lastRunAt ? (
            <>
              <span aria-hidden>·</span>
              <span>
                <T>
                  Last run <ScheduledRelativeLabel value={task.lastRunAt} />
                </T>{" "}
                ({formatDateTimeTimestamp(task.lastRunAt, timestampFormat)})
              </span>
            </>
          ) : null}
          {task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread" ? (
            <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
          ) : null}
        </div>
      }
      control={
        <div className="flex items-center gap-1.5">
          {isWebhook ? (
            <Button size="xs" variant="outline" onClick={() => setDeliveriesOpen(true)}>
              <InboxIcon className="size-3" aria-hidden />
              <T>Deliveries</T>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canOperate || task.lastRunStatus === "running"}
              onClick={() => void handleRunNow()}
            >
              <PlayIcon className="size-3" aria-hidden />
              <T>Run now</T>
            </Button>
          )}
          <Button size="xs" variant="ghost" disabled={busy || !canOperate} onClick={onEdit}>
            <PencilIcon className="size-3" aria-hidden />
            <T>Edit</T>
          </Button>
          {deliveriesOpen ? (
            <WebhookDeliveriesDialog
              environmentId={environmentId}
              task={task}
              onClose={() => setDeliveriesOpen(false)}
            />
          ) : null}
        </div>
      }
    />
  );
}

const SKELETON_ROWS = [0, 1] as const;

function ScheduledTaskRowsSkeleton() {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={gt`Loading scheduled tasks…`}
      className="divide-y divide-border/50"
    >
      {SKELETON_ROWS.map((row) => (
        <div
          key={row}
          aria-hidden
          className="flex items-center justify-between gap-3 px-3 py-3 sm:px-4"
        >
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton shape="pill" className="h-4 w-40" />
            <Skeleton shape="pill" className="h-3 w-full max-w-sm" />
            <Skeleton shape="pill" className="h-3 w-48" />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Skeleton shape="pill" className="h-5 w-9" />
            <Skeleton className="size-7" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ScheduledTaskRow({
  environmentId,
  task,
  timeZone,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly timeZone: string | undefined;
  readonly onEdit: () => void;
}) {
  const messages = useMessages();
  const locale = useLocale();
  const gt = useGT();
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [busy, setBusy] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const isWebhook = task.schedule.type === "webhook";
  const toggle = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "scheduled task enabled",
  });
  const run = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "scheduled task run now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "scheduled task delete",
  });
  const act = async (action: "toggle" | "run" | "delete") => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
    if (action === "delete") {
      const message = `${gt`Delete "${{ title: task.title }}"?`}\n${gt`This cannot be undone.`}`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return;
    }
    setBusy(true);
    const result =
      action === "toggle"
        ? await toggle({ environmentId, input: { id: task.id, enabled: !task.enabled } })
        : action === "run"
          ? await run({ environmentId, input: { id: task.id } })
          : await remove({ environmentId, input: { id: task.id } });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update scheduled task`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  return (
    <SettingsRow
      title={task.title}
      description={<span className="line-clamp-2">{task.prompt}</span>}
      status={
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {scheduleLabel(
              task.schedule,
              timestampFormat,
              timeZone,
              task.nextRunAt,
              messages,
              locale,
            )}{" "}
            ·{" "}
            {task.blockedByPolicy !== undefined ? (
              task.blockedByPolicy
            ) : !task.enabled ? (
              gt`Paused`
            ) : isWebhook ? (
              gt`Listening`
            ) : task.nextRunAt ? (
              <T>
                Next run <ScheduledRelativeLabel value={task.nextRunAt} />
              </T>
            ) : (
              gt`Not scheduled`
            )}
          </span>
          {task.lastRunStatus !== "never" ? (
            <Badge variant={statusVariant(task.lastRunStatus)}>
              {messages(RUN_STATUS_LABELS[task.lastRunStatus])}
            </Badge>
          ) : null}
          {task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread" ? (
            <ScheduledTaskThreadLink environmentId={environmentId} threadId={task.threadId} />
          ) : null}
          {task.lastRunError ? <span className="text-destructive">{task.lastRunError}</span> : null}
        </div>
      }
      control={
        <div className="flex items-center gap-2">
          <Switch
            checked={task.enabled}
            disabled={busy || !canOperate}
            aria-label={gt`Enable ${{ title: task.title }}`}
            onCheckedChange={() => void act("toggle")}
          />
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={busy || !canOperate}
                  aria-label={gt`Actions for ${{ title: task.title }}`}
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={onEdit}>
                <PencilIcon />
                <T>Edit</T>
              </MenuItem>
              {isWebhook ? (
                <MenuItem onClick={() => setDeliveriesOpen(true)}>
                  <InboxIcon />
                  <T>Deliveries</T>
                </MenuItem>
              ) : (
                <MenuItem onClick={() => void act("run")}>
                  <PlayIcon />
                  <T>Run now</T>
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem onClick={() => void act("delete")}>
                <Trash2Icon />
                <T context="verb, delete the scheduled task">Delete</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
          {deliveriesOpen ? (
            <WebhookDeliveriesDialog
              environmentId={environmentId}
              task={task}
              onClose={() => setDeliveriesOpen(false)}
            />
          ) : null}
        </div>
      }
    />
  );
}

function ScheduledTaskThreadLink({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(environmentId, threadId);
  const title = useQuietThreadShell(ref)?.title.trim();
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(ref)}
      className="max-w-64 truncate underline underline-offset-2 hover:text-foreground"
    >
      {title || gt`Open thread`}
    </Link>
  );
}

function WebhookDeliveriesDialog({
  environmentId,
  task,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask;
  readonly onClose: () => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  const deliveriesQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTaskWebhookDeliveries({
      environmentId,
      input: { id: task.id, acceptAnyOutcome: true },
    }),
    messages,
  );
  const [selectedId, setSelectedId] = useState<ScheduledTaskWebhookDeliverySummary["id"] | null>(
    null,
  );
  const selectedQuery = useEnvironmentQuery(
    selectedId === null
      ? null
      : serverEnvironment.scheduledTaskWebhookDelivery({
          environmentId,
          input: { id: task.id, deliveryId: selectedId, acceptAnyOutcome: true },
        }),
    messages,
  );
  const deliveries = deliveriesQuery.data?.deliveries ?? null;
  const selected = selectedQuery.data?.delivery ?? null;
  const error = selectedId === null ? deliveriesQuery.error : selectedQuery.error;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>
              Deliveries · <Var>{task.title}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>Recent requests to this task's webhook URL.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {selectedId !== null && selected === null && selectedQuery.error === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              <T>Loading delivery…</T>
            </p>
          ) : selected ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge
                  variant={deliveryOutcomeVariant(
                    selected.pendingWindow ? "coalesced" : selected.outcome,
                  )}
                >
                  {webhookDeliveryLabel(selected, messages)}
                </Badge>
                <span>
                  {selected.method} · <ScheduledRelativeLabel value={selected.receivedAt} />
                </span>
                {selected.signatureVerified ? (
                  <span className="text-muted-foreground">
                    <T>Signature verified</T>
                  </span>
                ) : null}
              </div>
              {selected.error ? (
                <p
                  className={
                    selected.outcome === "filtered"
                      ? "text-sm text-muted-foreground"
                      : "text-sm text-destructive"
                  }
                >
                  {selected.error}
                </p>
              ) : null}
              <DeliveryBlock
                title={selected.pendingWindow ? gt`Scheduled run` : gt`Prompt sent to the agent`}
              >
                {selected.renderedPrompt ??
                  (selected.pendingWindow
                    ? gt`Run scheduled when the window closes; no run started yet.`
                    : gt`No run was started for this request.`)}
              </DeliveryBlock>
              {selected.missingFields.length > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {gt`Empty placeholders: ${{ fields: selected.missingFields.join(", ") }}`}
                </p>
              ) : null}
              <DeliveryBlock title={gt`Headers`}>
                {Object.entries(selected.headers)
                  .map(([name, value]) => `${name}: ${value}`)
                  .join("\n")}
              </DeliveryBlock>
              {selected.query ? (
                <DeliveryBlock title={gt`Query`}>{selected.query}</DeliveryBlock>
              ) : null}
              <DeliveryBlock title={selected.bodyTruncated ? gt`Body (truncated)` : gt`Body`}>
                {selected.body || gt`(empty)`}
              </DeliveryBlock>
            </div>
          ) : selectedId !== null ? null : deliveries === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              <T>Loading deliveries…</T>
            </p>
          ) : deliveries.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <T>No requests yet.</T>
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {deliveries.map((delivery) => (
                <li key={delivery.id}>
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-center gap-2 py-2 text-left text-sm hover:bg-accent/40"
                    onClick={() => setSelectedId(delivery.id)}
                  >
                    <Badge
                      variant={deliveryOutcomeVariant(
                        delivery.pendingWindow ? "coalesced" : delivery.outcome,
                      )}
                    >
                      {webhookDeliveryLabel(delivery, messages)}
                    </Badge>
                    <span>{delivery.method}</span>
                    <span className="text-muted-foreground">
                      <ScheduledRelativeLabel value={delivery.receivedAt} />
                    </span>
                    {delivery.outcome === "filtered" && delivery.error ? (
                      <span className="text-muted-foreground">{delivery.error}</span>
                    ) : null}
                    {delivery.missingFields.length > 0 ? (
                      <span className="text-muted-foreground">
                        {gt`${plural(
                          { count: delivery.missingFields.length },
                          {
                            one: part`${{ count: delivery.missingFields.length }} empty placeholder`,
                            other: part`${{ count: delivery.missingFields.length }} empty placeholders`,
                          },
                        )}`}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogPanel>
        <DialogFooter>
          {selectedId !== null ? (
            <Button variant="outline" size="sm" onClick={() => setSelectedId(null)}>
              <T>Back</T>
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={deliveriesQuery.isPending}
              onClick={deliveriesQuery.refresh}
            >
              <T>Refresh</T>
            </Button>
          )}
          <DialogClose render={<Button size="sm" />}>
            <T>Done</T>
          </DialogClose>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function DeliveryBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>{title}</Label>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
        {children}
      </pre>
    </div>
  );
}

function WebhookEndpointField({
  environmentId,
  task,
}: {
  readonly environmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canRotate = useAtomValue(
    serverEnvironment.rotateScheduledTaskWebhookToken.permissionAtom(environmentId),
  );
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "webhook URL",
      unavailableMessage: msg("Clipboard API is unavailable while copying webhook URL."),
      failureMessage: msg("Failed to copy webhook URL to the clipboard."),
    },
  });
  const rotate = useAtomCommand(serverEnvironment.rotateScheduledTaskWebhookToken, {
    label: "scheduled task rotate webhook token",
  });
  const [rotating, setRotating] = useState(false);
  const endpoint = task?.webhook;
  if (!task || !endpoint) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>The URL appears after you save.</T>
      </p>
    );
  }
  const { address: url, copyable, note } = webhookAddress(endpoint, httpBaseUrl, messages);
  const rotateUrl = async () => {
    const confirmed =
      (await requestConfirmDialog(
        `${gt`Rotate this webhook URL?`}\n${gt`The current URL stops working.`}`,
        {
          variant: "destructive",
        },
      )) ?? window.confirm(gt`Rotate this webhook URL? The current URL stops working.`);
    if (!confirmed) return;
    setRotating(true);
    const result = await rotate({ environmentId, input: { id: task.id } });
    setRotating(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not rotate webhook URL`,
          description: String(squashAtomCommandFailure(result)),
        }),
      );
    }
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          aria-label={gt`Webhook URL`}
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={!copyable}
          onClick={() => copyToClipboard(url, undefined)}
        >
          <CopyIcon />
          {isCopied ? gt`Copied` : gt`Copy`}
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          disabled={rotating || !canRotate}
          onClick={() => void rotateUrl()}
        >
          <T context="verb, replace the webhook URL">Rotate</T>
        </Button>
      </div>
      {note !== null ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      {endpoint.url !== null ? <WebhookDeliveryMode environmentId={environmentId} /> : null}
    </div>
  );
}

function WebhookDeliveryMode({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const cloudLink = usePrimaryCloudLinkState();
  if (cloudLink.target?.environmentId !== environmentId || cloudLink.data === null) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {cloudLink.data.holdWebhooksWhileOffline
        ? gt`Held for up to 24 hours while this environment is offline. `
        : gt`Forwarded live. Requests fail while this environment is offline. `}
      <Link to="/settings/access" className="underline underline-offset-2">
        <T>Change in Sharing & access</T>
      </Link>
    </p>
  );
}

function ScheduledTaskEditorDialog({
  initialEnvironmentId,
  task,
  initialRecipe,
  initialThreadId,
  collapseAdvancedExecution,
  onClose,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly initialRecipe: AutomationRecipe | null;
  readonly initialThreadId: ThreadId | null;
  readonly collapseAdvancedExecution: boolean;
  readonly onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      // A stray click outside would discard the unsaved draft; Escape and Cancel still close it.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      {/* The form owns the draft so a keystroke re-renders it, not the dialog chrome. */}
      <DialogPopup className="max-w-2xl">
        <ScheduledTaskEditorForm
          initialEnvironmentId={initialEnvironmentId}
          task={task}
          initialRecipe={initialRecipe}
          initialThreadId={initialThreadId}
          collapseAdvancedExecution={collapseAdvancedExecution}
          saving={saving}
          onSavingChange={setSaving}
          onClose={onClose}
        />
      </DialogPopup>
    </Dialog>
  );
}

const THREAD_MODE_LABELS: Record<ScheduledTaskThreadMode, string> = {
  new_thread: msg("New thread each run"),
  continue: msg("One thread, continuing the conversation"),
  fresh_session: msg("One thread, fresh session each run"),
};

function useScheduledTaskThread(environmentId: EnvironmentId, threadId: ThreadId | null) {
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shell = useThreadShell(ref);
  // The shell can omit older settled threads; their family read still carries the row.
  const family = useEnvironmentQuery(
    ref !== null && shell === null ? threadFamilies.familyAtom(environmentId, ref.threadId) : null,
  );
  return shell ?? family.data?.threads.find((row) => row.id === threadId) ?? null;
}

function ScheduledTaskDestination({
  environmentId,
  projectId,
  threadId,
  threadMode,
  disabled,
  onSelect,
  onThreadModeChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly threadId: ThreadId | null;
  readonly threadMode: ScheduledTaskThreadMode;
  readonly disabled: boolean;
  readonly onSelect: (thread: { id: ThreadId; projectId: ProjectId } | null) => void;
  /** Absent on servers that predate thread modes. */
  readonly onThreadModeChange: ((mode: ScheduledTaskThreadMode) => void) | undefined;
}) {
  const messages = useMessages();
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const thread = useScheduledTaskThread(environmentId, threadId);
  const currentLabel =
    ref !== null
      ? thread?.title.trim() || gt`Thread ${{ id: ref.threadId }}`
      : threadMode === "new_thread"
        ? gt`New thread each run`
        : gt`Started by the first run`;
  const shells = useVisibleThreadShells(open);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch(open && projectId ? [environmentId] : [], query, {
    titlesOnly: true,
    projectIds: [projectId as ProjectId],
  });
  const threads = scheduledTaskDestinationThreads(shells, {
    environmentId,
    projectId,
    currentThreadId: threadId,
    query,
  });
  const search = query.trim().toLocaleLowerCase();
  const items: ReadonlyArray<string> = [
    ...(search ? [] : [NEW_THREAD_DESTINATION]),
    ...(threadId !== null && currentLabel.toLocaleLowerCase().includes(search) ? [threadId] : []),
    ...threads.map((row) => row.id),
  ];
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const detail =
    threadMode === "new_thread"
      ? gt`Each run starts a new thread with the workspace and model below.`
      : ref === null
        ? threadMode === "continue"
          ? gt`The first run starts a thread with the workspace and model below. Later runs continue that conversation.`
          : gt`The first run starts a thread with the workspace and model below. Later runs post there, each in a fresh session without earlier runs' context.`
        : threadMode === "continue"
          ? gt`Each run continues this conversation, in its workspace and with its current model.`
          : gt`Each run starts a fresh session in this thread, without earlier runs' context.`;
  return (
    <Field label={gt`Destination`} htmlFor="scheduled-task-destination">
      {onThreadModeChange ? (
        <Select
          value={threadMode}
          onValueChange={(value) => onThreadModeChange(value as ScheduledTaskThreadMode)}
        >
          <SelectTrigger size="sm" id="scheduled-task-destination">
            <SelectValue>{messages(THREAD_MODE_LABELS[threadMode])}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(Object.keys(THREAD_MODE_LABELS) as ScheduledTaskThreadMode[]).map((mode) => (
              <SelectItem key={mode} value={mode}>
                {messages(THREAD_MODE_LABELS[mode])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {!onThreadModeChange || threadMode !== "new_thread" ? (
        <Combobox
          items={items}
          filteredItems={items}
          filter={null}
          autoHighlight
          open={open && !disabled}
          onOpenChange={handleOpenChange}
          value={threadId ?? (threadMode === "new_thread" ? NEW_THREAD_DESTINATION : null)}
          onValueChange={(value) => {
            if (value === NEW_THREAD_DESTINATION) {
              onSelect(null);
              handleOpenChange(false);
              return;
            }
            const picked = threads.find((row) => row.id === value);
            if (picked) onSelect(picked);
            handleOpenChange(false);
          }}
        >
          <ComboboxTrigger
            id={
              onThreadModeChange
                ? "scheduled-task-destination-thread"
                : "scheduled-task-destination"
            }
            aria-label={onThreadModeChange ? gt`Destination thread` : undefined}
            disabled={disabled}
            render={<Button variant="outline" size="sm" />}
            className="w-full justify-between"
          >
            <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left">{currentLabel}</span>
            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </ComboboxTrigger>
          <ComboboxPopup align="start" side="bottom" className="w-80">
            <ComboboxSearchInput
              aria-label={gt`Search threads`}
              placeholder={gt`Search all threads...`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <ComboboxEmpty>
              <T>No threads found.</T>
            </ComboboxEmpty>
            <ComboboxList scrollAreaClassName="max-h-72">
              {items.map((value, index) => (
                <ComboboxItem key={value} index={index} value={value}>
                  <span className="block truncate">
                    {value === NEW_THREAD_DESTINATION
                      ? gt`New thread each run`
                      : value === threadId
                        ? currentLabel
                        : threads.find((row) => row.id === value)?.title || gt`Untitled thread`}
                  </span>
                </ComboboxItem>
              ))}
            </ComboboxList>
          </ComboboxPopup>
        </Combobox>
      ) : null}
      <div className="space-y-1 text-sm">
        <p className="text-muted-foreground">{detail}</p>
        {threadMode !== "new_thread" ? (
          <p className="text-muted-foreground">
            <T>Deleting the thread also deletes this task.</T>
          </p>
        ) : null}
      </div>
    </Field>
  );
}

function EditorBlock({
  step,
  title,
  description,
  children,
}: {
  readonly step: string;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-xl border border-border/70 bg-muted/15 p-4">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-semibold tabular-nums text-muted-foreground">
            {step}
          </span>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        </div>
        {description ? <p className="pl-7 text-xs text-muted-foreground">{description}</p> : null}
      </div>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function ScheduledTaskEditorForm({
  initialEnvironmentId,
  task,
  initialRecipe,
  initialThreadId,
  collapseAdvancedExecution,
  saving,
  onSavingChange: setSaving,
  onClose,
}: {
  readonly initialEnvironmentId: EnvironmentId;
  readonly task: ScheduledTask | null;
  readonly initialRecipe: AutomationRecipe | null;
  readonly initialThreadId: ThreadId | null;
  readonly collapseAdvancedExecution: boolean;
  readonly saving: boolean;
  readonly onSavingChange: (saving: boolean) => void;
  readonly onClose: () => void;
}) {
  const messages = useMessages();
  const locale = useLocale();
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const { scope, connectedEnvironments } = useSettingsScope();
  const [environmentId, setEnvironmentId] = useState(initialEnvironmentId);
  const environment = useEnvironment(environmentId);
  // Older servers reject one-time schedules, so offer Once only where it can save.
  const offersOnce =
    environment?.serverConfig?.environment.capabilities.oneTimeSchedules === true ||
    task?.schedule.type === "once";
  const offersThreadModes =
    environment?.serverConfig?.environment.capabilities.scheduledTaskThreadModes === true;
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const tasksQuery = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    messages,
  );
  const allProjects = useProjects();
  const projectsOn = (id: EnvironmentId) =>
    allProjects.filter(
      (project) => project.environmentId === id && matchesScheduledTaskScope(scope, id, project.id),
    );
  const scopedProjects = projectsOn(environmentId);
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const canOperate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const canReadGateways = useAtomValue(
    serverEnvironment.gatewaysStatus.permissionAtom(environmentId),
  );
  const upsertTask = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "scheduled task upsert",
  });
  const fetchGatewaysStatus = useAtomCommand(serverEnvironment.gatewaysStatus, {
    reportFailure: false,
  });
  const webhookDenial = managedCapabilityDenial(
    useManagedPolicy(environmentId),
    "webhookTasks",
    messages,
  );
  const initialThread = useScheduledTaskThread(environmentId, initialThreadId);
  const [gatewaysStatus, setGatewaysStatus] = useState<MessagingGatewaysStatusResult | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live messaging gateway states for inline delivery status pills
  useEffect(() => {
    if (!connected || !canReadGateways) return;
    let cancelled = false;
    void (async () => {
      const result = await fetchGatewaysStatus({ environmentId, input: {} });
      if (!cancelled && result._tag === "Success") {
        setGatewaysStatus(result.value);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canReadGateways, connected, environmentId, fetchGatewaysStatus]);

  const [draft, setDraft] = useState<DraftState>(() => {
    const defaultProject = defaultScheduledTaskProjectId(scopedProjects, scope);
    if (task) return taskToDraft(task);
    if (initialRecipe) {
      return recipeToScheduledTaskDraft(initialRecipe, {
        projectId: defaultProject,
      });
    }
    if (initialThreadId !== null) {
      return buildEmptyScheduledTaskDraft({
        projectId: initialThread?.projectId ?? defaultProject,
        threadId: initialThreadId,
        threadMode: "continue",
      });
    }
    return {
      ...EMPTY_DRAFT,
      projectId: defaultProject,
    };
  });
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(!collapseAdvancedExecution);
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  // Pinned first. The chosen project stays listed after it is archived.
  const projects = scopedProjects
    .filter(
      (project) =>
        project.archivedAt == null ||
        project.id === draft.projectId ||
        project.id === task?.projectId,
    )
    .sort((left, right) => Number(right.pinnedAt != null) - Number(left.pinnedAt != null));
  const submissionPending = useRef(false);
  const editingTaskMissing =
    draft.editingId !== null &&
    tasksQuery.data !== null &&
    !tasksQuery.data.tasks.some((entry) => entry.id === draft.editingId);
  const runAtZone = scheduleTimeZoneLabel(tasksQuery.data?.timeZone);
  const liveTask = tasksQuery.data
    ? (tasksQuery.data.tasks.find((entry) => entry.id === draft.editingId) ?? null)
    : task;
  const selectedProjectId = draft.projectId || projects[0]?.id || "";
  const selectedProject = projects.find((project) => project.id === selectedProjectId);
  const automaticBaseRef =
    draft.workspaceMode === "worktree" && !trimAsciiWhitespace(draft.baseRef);
  const automaticBaseRefs = usePaginatedBranches({
    environmentId,
    cwd: automaticBaseRef ? (selectedProject?.workspaceRoot ?? null) : null,
    query: "",
  });
  const worktreeBaseRef = scheduledTaskWorktreeBaseRef(draft.baseRef, automaticBaseRefs.refs);
  // Until the project's refs load, the automatic base would save as `main`. A failed lookup falls back to it.
  const automaticBaseRefLoading =
    automaticBaseRef &&
    selectedProject !== undefined &&
    automaticBaseRefs.data === null &&
    automaticBaseRefs.error === null;
  const instanceEntries = providerInstanceEntriesFor(
    providers,
    settings,
    selectedProject?.id ?? null,
  );

  const firstInstance = instanceEntries[0];
  const draftSelection = draft.modelSelection;
  const activeSelection =
    draftSelection &&
    instanceEntries.some((entry) => entry.instanceId === draftSelection.instanceId && entry.enabled)
      ? draftSelection
      : scheduledTaskDefaultModel(settings, selectedProject ?? null, instanceEntries);
  const activeInstanceId =
    activeSelection?.instanceId ?? firstInstance?.instanceId ?? ("" as ProviderInstanceId);
  const activeModel = activeSelection?.model ?? "";
  const boundThread = useScheduledTaskThread(
    environmentId,
    draft.threadId ? (draft.threadId as ThreadId) : null,
  );
  // Bound runs use the thread's current model, so the locked picker shows that one.
  const shownSelection = draft.threadId
    ? (boundThread?.modelSelection ?? null)
    : { instanceId: activeInstanceId, model: activeModel };
  const shownInstanceId = shownSelection?.instanceId ?? activeInstanceId;
  const shownModel = shownSelection?.model ?? "";
  const activeEntry = instanceEntries.find((entry) => entry.instanceId === activeInstanceId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shownInstanceId,
    shownModel,
  );

  const browserTimeZone = getBrowserTimeZone();
  const effectiveTimeZone =
    draft.timeZone.trim() || tasksQuery.data?.timeZone || browserTimeZone || "UTC";
  const timeZoneOptions = [
    ...new Set(
      [browserTimeZone, tasksQuery.data?.timeZone, ...COMMON_IANA_TIMEZONES].filter(
        (zone): zone is string => Boolean(zone && zone.trim()),
      ),
    ),
  ];

  const activeCronExpression =
    draft.scheduleMode === "digest" ? draft.digestExpression : draft.cronExpression;
  const cronValidationError =
    draft.scheduleMode === "cron" || draft.scheduleMode === "digest"
      ? validateCronExpression(activeCronExpression)
      : null;
  const timeZoneValid = isValidIanaTimeZone(draft.timeZone);
  const nextCronRuns =
    (draft.scheduleMode === "cron" || draft.scheduleMode === "digest") &&
    cronValidationError === null &&
    timeZoneValid
      ? previewNextCronRuns(activeCronExpression, 3, nowMs, effectiveTimeZone)
      : [];

  const selectedGatewayChannel = isGatewayChannel(draft.deliveryTarget)
    ? draft.deliveryTarget
    : null;
  const selectedGatewayStatus =
    selectedGatewayChannel !== null
      ? gatewaysStatus?.channels.find((ch) => ch.channel === selectedGatewayChannel)
      : undefined;
  const selectedGatewayState: MessagingGatewayConnectionState =
    selectedGatewayStatus?.state ?? "disconnected";

  const reportFailure = (title: string, error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : String(error),
      }),
    );
  };

  const submit = async () => {
    if (
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      submissionPending.current ||
      saving ||
      editingTaskMissing ||
      !connected ||
      tasksQuery.data === null ||
      automaticBaseRefLoading
    )
      return;
    const selection = activeSelection;
    if (
      !draft.title.trim() ||
      !draft.prompt.trim() ||
      !projects.some((project) => project.id === selectedProjectId) ||
      selection === null
    ) {
      reportFailure(gt`Scheduled task is incomplete`, gt`Add a title, prompt, project, and model.`);
      return;
    }
    const parsedFilters = parseWebhookFilterDrafts(draft.filters, m);
    if (draft.scheduleMode === "webhook" && "error" in parsedFilters) {
      reportFailure(gt`Invalid filter`, parsedFilters.error);
      return;
    }
    const schedule = scheduleFromDraft(draft);
    if (schedule === null) {
      for (const error of scheduleDraftErrors(draft)) reportFailure(error.title, error.description);
      return;
    }
    if (
      schedule.type === "webhook" &&
      schedule.signature &&
      (!schedule.signature.header ||
        (!schedule.signature.secret &&
          !(liveTask?.schedule.type === "webhook" && liveTask.webhook?.hasSecret)))
    ) {
      reportFailure(gt`Signing secret is required`, gt`Enter the signature header and secret.`);
      return;
    }
    if (
      schedule.type === "interval" &&
      (!Number.isSafeInteger(schedule.everyMs) || schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS)
    ) {
      reportFailure(gt`Invalid interval`, gt`Enter an interval of at least one minute.`);
      return;
    }
    if (schedule.type === "once" && !offersOnce) {
      reportFailure(
        gt`Once is not available here`,
        gt`This environment runs an older Orbis. Update it to schedule a one-time task, or pick another schedule.`,
      );
      return;
    }
    if (draft.workspaceMode === "existing_worktree" && !draft.existingWorktreePath.trim()) {
      reportFailure(gt`Checkout path is required`, gt`Enter the path of the checkout to run in.`);
      return;
    }
    const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
      draft.workspaceMode === "root"
        ? { type: "root" }
        : draft.workspaceMode === "existing_worktree"
          ? { type: "existing_worktree", worktreePath: draft.existingWorktreePath.trim() }
          : {
              type: "worktree",
              baseRef: worktreeBaseRef,
              startFromOrigin: draft.startFromOrigin,
            };
    const delivery = deliveryFromDraft(draft);
    const quietHours = quietHoursFromDraft(draft);
    const preCheck = preCheckFromDraft(draft);
    const input: ScheduledTaskUpsertInput = {
      ...(draft.editingId ? { id: draft.editingId as ScheduledTaskId, requireExisting: true } : {}),
      title: draft.title.trim(),
      prompt: draft.prompt.trim(),
      enabled: draft.enabled,
      schedule,
      projectId: selectedProjectId as ProjectId,
      threadId: draft.threadId ? (draft.threadId as ThreadId) : null,
      ...(draft.threadId === "" && draft.savedThreadId !== "" ? { unbindThread: true } : {}),
      ...(offersThreadModes ? { threadMode: draft.threadMode } : {}),
      workspaceStrategy,
      modelSelection: selection,
      // Tasks have no mode picker; a mode above the administrator's ceiling would fail every run.
      runtimeMode:
        clampManagedRuntimeMode(environment?.serverConfig?.managedPolicy, draft.runtimeMode) ??
        draft.runtimeMode,
      interactionMode: draft.interactionMode,
      creationSource: "web",
      ...(draft.allProjects
        ? { allProjects: true }
        : liveTask?.allProjects
          ? { allProjects: false }
          : {}),
      ...(delivery !== undefined ? { delivery } : {}),
      ...(quietHours !== undefined ? { quietHours } : {}),
      ...(draft.powerPolicy !== "always" || liveTask?.powerPolicy
        ? { powerPolicy: draft.powerPolicy }
        : {}),
      ...(draft.missedRunPolicy !== "skip" || liveTask?.missedRunPolicy
        ? { missedRunPolicy: draft.missedRunPolicy }
        : {}),
      ...(preCheck !== undefined ? { preCheck } : {}),
    };
    // Lock before React renders, and keep successful creates locked until the form closes.
    submissionPending.current = true;
    setSaving(true);
    const result = await upsertTask({ environmentId, input });
    setSaving(false);
    if (result._tag === "Failure") {
      submissionPending.current = false;
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(gt`Could not save scheduled task`, squashAtomCommandFailure(result));
      }
      return;
    }
    onClose();
  };

  const applySchedulePreset = (preset: (typeof CRON_PRESETS)[number]) => {
    setDraft((current) => {
      const suggested =
        preset.mode === "once" && !current.runAt
          ? new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000)
          : null;
      return {
        ...current,
        scheduleMode: preset.mode,
        ...(preset.cron !== undefined ? { cronExpression: preset.cron } : {}),
        ...(suggested === null
          ? {}
          : {
              runAt: toDateTimeLocalValue(suggested),
              savedRunAt: suggested.toISOString(),
            }),
        prompt:
          preset.mode === "webhook" && !current.prompt.trim()
            ? DEFAULT_WEBHOOK_PROMPT
            : current.prompt,
      };
    });
  };

  const isPresetSelected = (preset: (typeof CRON_PRESETS)[number]) => {
    if (preset.id === "custom-cron") {
      return (
        draft.scheduleMode === "cron" &&
        !CRON_PRESETS.some(
          (candidate) =>
            candidate.id !== "custom-cron" &&
            candidate.cron !== undefined &&
            candidate.cron === draft.cronExpression.trim(),
        )
      );
    }
    if (preset.cron !== undefined) {
      return draft.scheduleMode === "cron" && draft.cronExpression.trim() === preset.cron;
    }
    return draft.scheduleMode === preset.mode;
  };

  const advancedSummary = [
    environment?.label ?? gt`Environment`,
    draft.threadId
      ? gt`Bound thread`
      : draft.threadMode === "new_thread"
        ? gt`New thread`
        : gt`Single thread`,
    draft.workspaceMode === "worktree"
      ? gt`Worktree`
      : draft.workspaceMode === "root"
        ? gt`Project checkout`
        : gt`Specific checkout`,
    shownModel || gt`Default model`,
  ].join(" · ");

  return (
    <>
      <DialogHeader>
        <DialogTitle>{draft.editingId ? gt`Edit task` : gt`New task`}</DialogTitle>
        <DialogDescription>
          <T>Configure what the agent does, when it runs, and where results are delivered.</T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        {/* Fieldsets default to min-width: min-content, which lets one wide control widen the form past the dialog. */}
        <fieldset disabled={saving} className="min-w-0 space-y-4">
          {!connected ? (
            <p className="text-sm text-destructive">
              <T>Reconnect this environment before saving.</T>
            </p>
          ) : null}
          {tasksQuery.error ? (
            <p className="text-sm text-destructive" role="status">
              {tasksQuery.error}
            </p>
          ) : null}
          {editingTaskMissing ? (
            <p className="text-xs text-destructive" role="status">
              <T>This scheduled task no longer exists.</T>
            </p>
          ) : null}
          {!draft.editingId && initialRecipe === null ? (
            <GoalAutopilotPresetsRow
              selectedPresetId={selectedPresetId}
              disabled={saving || !connected}
              onSelectPreset={(preset) => {
                setSelectedPresetId(preset.id);
                setDraft((current) => ({
                  ...current,
                  title: preset.title,
                  prompt: preset.prompt,
                  workspaceMode: preset.recommendedWorktree ? "worktree" : current.workspaceMode,
                  interactionMode: "default",
                }));
              }}
            />
          ) : null}

          <EditorBlock
            step="1"
            title={gt`What & Where`}
            description={gt`Name the automation, describe the prompt, and pick which project scope it runs against.`}
          >
            <Field label={gt`Name`} htmlFor="scheduled-task-title">
              <Input
                id="scheduled-task-title"
                placeholder={gt`e.g. Check for Sentry issues`}
                value={draft.title}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, title: event.target.value }))
                }
              />
            </Field>

            <Field label={gt`Prompt`} htmlFor="scheduled-task-prompt">
              <Textarea
                id="scheduled-task-prompt"
                className="max-h-64 overflow-y-auto"
                placeholder={gt`What should the agent do each time this runs?`}
                value={draft.prompt}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, prompt: event.target.value }))
                }
              />
            </Field>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 bg-background/60 px-3 py-2">
                <div className="min-w-0 space-y-0.5">
                  <Label htmlFor="scheduled-task-all-projects">
                    <T>All active projects</T>
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    <T>Run across every active project instead of scoping to one repository.</T>
                  </p>
                </div>
                <Switch
                  id="scheduled-task-all-projects"
                  checked={draft.allProjects}
                  onCheckedChange={(allProjects) =>
                    setDraft((current) => ({
                      ...current,
                      allProjects,
                      digestIncludeProjects: allProjects ? "all" : "task_project",
                    }))
                  }
                />
              </div>

              <Field
                label={draft.allProjects ? gt`Fallback project` : gt`Project`}
                htmlFor="scheduled-task-project"
              >
                <Select
                  value={selectedProjectId}
                  onValueChange={(projectId) =>
                    setDraft((current) => changeDraftProject(current, projectId ?? ""))
                  }
                >
                  <SelectTrigger size="sm" id="scheduled-task-project">
                    <SelectValue placeholder={gt`Select a project`}>
                      {selectedProject?.title}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id} label={project.title}>
                        <span className="block truncate">{project.title}</span>
                        {allProjects.some(
                          (other) =>
                            other.title === project.title &&
                            (other.environmentId !== project.environmentId ||
                              other.id !== project.id),
                        ) ? (
                          <span className="block max-w-72 truncate text-xs text-muted-foreground">
                            {project.workspaceRoot}
                          </span>
                        ) : null}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </Field>
            </div>
          </EditorBlock>

          <EditorBlock
            step="2"
            title={gt`When & Power`}
            description={gt`Pick a cadence preset or custom cron expression, quiet hours, and battery behavior.`}
          >
            <div className="space-y-3">
              {task?.schedule.type === "interval" &&
              task.schedule.everyMs < MIN_SCHEDULED_TASK_INTERVAL_MS ? (
                <p className="text-sm text-muted-foreground" role="status">
                  <T>
                    This task uses a legacy interval below one minute. Saving updates it to at least
                    one minute.
                  </T>
                </p>
              ) : null}

              <div className="space-y-1.5">
                <Label>
                  <T>Schedule</T>
                </Label>
                <div
                  role="group"
                  aria-label={gt`Schedule presets`}
                  className="flex flex-wrap gap-1.5"
                >
                  {CRON_PRESETS.filter(
                    (preset) =>
                      preset.mode !== "once" || offersOnce || draft.scheduleMode === "once",
                  ).map((preset) => {
                    const selected = isPresetSelected(preset);
                    const disabled =
                      preset.mode === "webhook" &&
                      webhookDenial !== undefined &&
                      draft.scheduleMode !== "webhook";
                    return (
                      <Button
                        key={preset.id}
                        type="button"
                        size="xs"
                        variant={selected ? "secondary" : "outline"}
                        aria-pressed={selected}
                        disabled={disabled}
                        onClick={() => applySchedulePreset(preset)}
                      >
                        {messages(preset.label)}
                      </Button>
                    );
                  })}
                  {draft.scheduleMode === "fixed" ? (
                    <Button type="button" size="xs" variant="secondary" aria-pressed={true}>
                      <T>At a time</T>
                    </Button>
                  ) : null}
                </div>
              </div>

              {webhookDenial !== undefined ? (
                <ManagedNotice>
                  {draft.scheduleMode === "webhook"
                    ? gt`${{ webhookDenial }} Switch this task to a time or an interval, or turn it off, to save it.`
                    : webhookDenial}
                </ManagedNotice>
              ) : null}

              {/* A disabled task still saves, so keep its fields reachable for fixing. */}
              {draft.scheduleMode === "webhook" &&
              webhookDenial !== undefined &&
              draft.enabled ? null : draft.scheduleMode === "webhook" ? (
                <div className="space-y-4">
                  <WebhookEndpointField environmentId={environmentId} task={liveTask} />
                  <p className="text-xs text-muted-foreground">
                    {gt`Each request runs the prompt. Use ${{ bodyPath: "{{body.path}}" }}, ${{ headerName: "{{headers.name}}" }}, ${{ queryName: "{{query.name}}" }}, ${{ body: "{{body}}" }} or ${{ request: "{{request}}" }} in the prompt; only what it names reaches the agent.`}
                  </p>
                  <Field
                    label={gt`Skip requests older than`}
                    hint={gt`minutes, optional`}
                    htmlFor="scheduled-task-max-age"
                  >
                    <Input
                      id="scheduled-task-max-age"
                      type="number"
                      nativeInput
                      min={1}
                      max={MAX_WEBHOOK_DELIVERY_AGE_MINUTES}
                      placeholder={gt`Run every request`}
                      value={draft.maxDeliveryAgeMinutes}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          maxDeliveryAgeMinutes: event.target.value,
                        }))
                      }
                    />
                  </Field>
                  <WebhookFiltersField
                    filters={draft.filters}
                    onChange={(filters) => setDraft((current) => ({ ...current, filters }))}
                  />
                  <Field
                    label={gt`Duplicate request key`}
                    hint={gt`template, optional`}
                    htmlFor="scheduled-task-replay-key"
                  >
                    <Input
                      id="scheduled-task-replay-key"
                      placeholder="{{headers.delivery-id}}"
                      value={draft.replayKey}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, replayKey: event.target.value }))
                      }
                    />
                  </Field>
                  <p className="text-xs text-muted-foreground">
                    <T>Requests with the same key run only once within 7 days.</T>
                  </p>
                  <Field
                    label={gt`Coalesce key`}
                    hint={gt`template, optional`}
                    htmlFor="scheduled-task-coalesce-key"
                  >
                    <Input
                      id="scheduled-task-coalesce-key"
                      placeholder="{{body.id}}"
                      value={draft.coalesceKey}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, coalesceKey: event.target.value }))
                      }
                    />
                  </Field>
                  <Field
                    label={gt`Coalesce window`}
                    hint={gt`seconds, 10–3600`}
                    htmlFor="scheduled-task-coalesce-window"
                  >
                    <Input
                      id="scheduled-task-coalesce-window"
                      type="number"
                      nativeInput
                      min={10}
                      max={3600}
                      placeholder="120"
                      value={draft.coalesceWindowSeconds}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          coalesceWindowSeconds: event.target.value,
                        }))
                      }
                    />
                  </Field>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Coalescing runs the latest payload once when the window from the first
                      delivery closes. Empty keys run normally.
                    </T>
                  </p>
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-1">
                      <Label htmlFor="scheduled-task-signature">
                        <T>Require signature</T>
                      </Label>
                      <p className="text-sm text-muted-foreground">
                        <T>Reject requests without a valid HMAC-SHA256 signature of the body.</T>
                      </p>
                    </div>
                    <Switch
                      id="scheduled-task-signature"
                      checked={draft.signatureEnabled}
                      onCheckedChange={(signatureEnabled) =>
                        setDraft((current) => ({ ...current, signatureEnabled }))
                      }
                    />
                  </div>
                  {draft.signatureEnabled ? (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label={gt`Header`} htmlFor="scheduled-task-signature-header">
                        <Input
                          id="scheduled-task-signature-header"
                          value={draft.signatureHeader}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              signatureHeader: event.target.value,
                            }))
                          }
                        />
                      </Field>
                      <Field label={gt`Prefix`} htmlFor="scheduled-task-signature-prefix">
                        <Input
                          id="scheduled-task-signature-prefix"
                          value={draft.signaturePrefix}
                          placeholder={gt`None`}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              signaturePrefix: event.target.value,
                            }))
                          }
                        />
                      </Field>
                      <Field label={gt`Encoding`} htmlFor="scheduled-task-signature-encoding">
                        <Select
                          value={draft.signatureEncoding}
                          onValueChange={(value) =>
                            setDraft((current) => ({
                              ...current,
                              signatureEncoding: value === "base64" ? "base64" : "hex",
                            }))
                          }
                        >
                          <SelectTrigger size="sm" id="scheduled-task-signature-encoding">
                            <SelectValue>{draft.signatureEncoding}</SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="hex">hex</SelectItem>
                            <SelectItem value="base64">base64</SelectItem>
                          </SelectPopup>
                        </Select>
                      </Field>
                      <Field label={gt`Secret`} htmlFor="scheduled-task-signature-secret">
                        <Input
                          id="scheduled-task-signature-secret"
                          type="password"
                          autoComplete="off"
                          value={draft.signatureSecret}
                          placeholder={
                            liveTask?.schedule.type === "webhook" && liveTask.webhook?.hasSecret
                              ? gt`Unchanged`
                              : gt`Shared secret`
                          }
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              signatureSecret: event.target.value,
                            }))
                          }
                        />
                      </Field>
                    </div>
                  ) : null}
                </div>
              ) : draft.scheduleMode === "cron" || draft.scheduleMode === "digest" ? (
                <div className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field
                      label={
                        draft.scheduleMode === "digest"
                          ? gt`Digest cron (5-field)`
                          : gt`Cron expression`
                      }
                      hint={gt`min hour dom mon dow`}
                      htmlFor="scheduled-task-cron"
                    >
                      <Input
                        id="scheduled-task-cron"
                        placeholder="0 9 * * 1-5"
                        value={
                          draft.scheduleMode === "digest"
                            ? draft.digestExpression
                            : draft.cronExpression
                        }
                        onChange={(event) =>
                          setDraft((current) =>
                            current.scheduleMode === "digest"
                              ? { ...current, digestExpression: event.target.value }
                              : { ...current, cronExpression: event.target.value },
                          )
                        }
                      />
                    </Field>
                    <Field label={gt`Time zone`} hint={gt`IANA`} htmlFor="scheduled-task-timezone">
                      <Input
                        id="scheduled-task-timezone"
                        list="scheduled-task-tz-options"
                        placeholder={effectiveTimeZone}
                        value={draft.timeZone}
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, timeZone: event.target.value }))
                        }
                      />
                      <datalist id="scheduled-task-tz-options">
                        {timeZoneOptions.map((zone) => (
                          <option key={zone} value={zone} />
                        ))}
                      </datalist>
                    </Field>
                  </div>

                  {draft.scheduleMode === "digest" ? (
                    <Field label={gt`Digest scope`} htmlFor="scheduled-task-digest-scope">
                      <Select
                        value={draft.digestIncludeProjects}
                        onValueChange={(value) =>
                          setDraft((current) => ({
                            ...current,
                            digestIncludeProjects:
                              value === "task_project" ? "task_project" : "all",
                            allProjects: value !== "task_project",
                          }))
                        }
                      >
                        <SelectTrigger size="sm" id="scheduled-task-digest-scope">
                          <SelectValue>
                            {draft.digestIncludeProjects === "all"
                              ? gt`All active projects`
                              : gt`Selected project only`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="all">
                            <T>All active projects</T>
                          </SelectItem>
                          <SelectItem value="task_project">
                            <T>Selected project only</T>
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </Field>
                  ) : null}

                  <div className="rounded-lg border border-border/60 bg-background/60 px-3 py-2 text-xs">
                    {cronValidationError !== null ? (
                      <p className="text-destructive" role="status">
                        {cronValidationError}
                      </p>
                    ) : !timeZoneValid ? (
                      <p className="text-destructive" role="status">
                        <T>Invalid IANA time zone.</T>
                      </p>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-foreground">
                            {describeCronExpression(activeCronExpression)}
                          </span>
                          <span className="text-muted-foreground">{effectiveTimeZone}</span>
                        </div>
                        {nextCronRuns.length > 0 ? (
                          <p className="text-muted-foreground">
                            <T>Next 3 runs:</T>{" "}
                            {nextCronRuns
                              .map((ts) =>
                                formatCronRunTimestamp(
                                  ts,
                                  effectiveTimeZone,
                                  timestampFormat,
                                  locale,
                                ),
                              )
                              .join(" · ")}
                          </p>
                        ) : null}
                      </div>
                    )}
                  </div>
                </div>
              ) : draft.scheduleMode === "url_watch" ? (
                <div className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
                    <Field label={gt`Watched URL`} htmlFor="scheduled-task-url-watch-url">
                      <Input
                        id="scheduled-task-url-watch-url"
                        type="url"
                        placeholder="https://example.com/health"
                        value={draft.urlWatchUrl}
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, urlWatchUrl: event.target.value }))
                        }
                      />
                    </Field>
                    <Field label={gt`Every (min)`} htmlFor="scheduled-task-url-watch-interval">
                      <Input
                        id="scheduled-task-url-watch-interval"
                        type="number"
                        nativeInput
                        min={1}
                        value={draft.urlWatchIntervalMinutes}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            urlWatchIntervalMinutes: event.target.value,
                          }))
                        }
                      />
                    </Field>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field
                      label={gt`JSON path`}
                      hint={gt`optional`}
                      htmlFor="scheduled-task-url-watch-path"
                    >
                      <Input
                        id="scheduled-task-url-watch-path"
                        placeholder="status.ok"
                        value={draft.urlWatchExtractPath}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            urlWatchExtractPath: event.target.value,
                          }))
                        }
                      />
                    </Field>
                    <Field
                      label={gt`Regex filter`}
                      hint={gt`optional`}
                      htmlFor="scheduled-task-url-watch-regex"
                    >
                      <Input
                        id="scheduled-task-url-watch-regex"
                        placeholder="degraded|error"
                        value={draft.urlWatchExtractRegex}
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            urlWatchExtractRegex: event.target.value,
                          }))
                        }
                      />
                    </Field>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <Label htmlFor="scheduled-task-url-watch-status-change">
                      <T>Trigger agent on HTTP status change</T>
                    </Label>
                    <Switch
                      id="scheduled-task-url-watch-status-change"
                      checked={draft.urlWatchAlertOnStatusChange}
                      onCheckedChange={(urlWatchAlertOnStatusChange) =>
                        setDraft((current) => ({ ...current, urlWatchAlertOnStatusChange }))
                      }
                    />
                  </div>
                </div>
              ) : draft.scheduleMode === "once" ? (
                <div className="flex items-center gap-2">
                  <Label htmlFor="scheduled-task-run-at">
                    <T>Run on</T>
                  </Label>
                  <Input
                    type="datetime-local"
                    id="scheduled-task-run-at"
                    nativeInput
                    className="w-56"
                    value={draft.runAt}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, runAt: event.target.value }))
                    }
                  />
                </div>
              ) : draft.scheduleMode === "fixed" ? (
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-2">
                    <Label htmlFor="scheduled-task-time">
                      <T>Run at</T>
                    </Label>
                    <Input
                      type="time"
                      id="scheduled-task-time"
                      aria-describedby={
                        runAtZone === undefined ? undefined : "scheduled-task-time-zone"
                      }
                      nativeInput
                      className="w-32"
                      value={draft.timeOfDay}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, timeOfDay: event.target.value }))
                      }
                    />
                    {runAtZone === undefined ? null : (
                      <span id="scheduled-task-time-zone" className="text-xs text-muted-foreground">
                        {runAtZone}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      <T context="between the run time and the weekday buttons, as in Run at 9:00 on Mon Wed">
                        on
                      </T>
                    </span>
                  </div>
                  <ToggleGroup
                    multiple
                    variant="outline"
                    size="sm"
                    aria-label={gt`Days to run`}
                    value={[...draft.weekdays].map(String)}
                    onValueChange={(values) => {
                      if (values.length === 0) return;
                      setDraft((current) => ({
                        ...current,
                        weekdays: new Set(values.map(Number)),
                      }));
                    }}
                  >
                    {WEEKDAY_ORDER.map((day) => (
                      <Toggle
                        key={day}
                        value={String(day)}
                        aria-label={weekdayShortLabel(day, locale)}
                      >
                        {messages(WEEKDAY_SHORT[day])}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <Label htmlFor="scheduled-task-interval">
                    <T>Run every</T>
                  </Label>
                  <Input
                    type="number"
                    id="scheduled-task-interval"
                    nativeInput
                    min={1}
                    step="any"
                    className="w-24"
                    value={draft.intervalMinutes}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, intervalMinutes: event.target.value }))
                    }
                  />
                  <span className="text-xs text-muted-foreground">
                    {gt`${plural(
                      { count: Number(draft.intervalMinutes) },
                      {
                        one: "minute",
                        other: "minutes",
                      },
                    )}`}
                  </span>
                </div>
              )}

              {draft.scheduleMode !== "webhook" ? (
                <div className="space-y-3 border-t border-border/50 pt-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label={gt`Power policy`} htmlFor="scheduled-task-power-policy">
                      <Select
                        value={draft.powerPolicy}
                        onValueChange={(value) => {
                          if (
                            value === "always" ||
                            value === "skip_on_battery" ||
                            value === "pause_on_low_battery"
                          ) {
                            setDraft((current) => ({ ...current, powerPolicy: value }));
                          }
                        }}
                      >
                        <SelectTrigger size="sm" id="scheduled-task-power-policy">
                          <SelectValue>
                            {messages(POWER_POLICY_LABELS[draft.powerPolicy])}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {(Object.keys(POWER_POLICY_LABELS) as AutomationPowerPolicy[]).map(
                            (policy) => (
                              <SelectItem key={policy} value={policy}>
                                {messages(POWER_POLICY_LABELS[policy])}
                              </SelectItem>
                            ),
                          )}
                        </SelectPopup>
                      </Select>
                    </Field>

                    <Field label={gt`Missed run policy`} htmlFor="scheduled-task-missed-run-policy">
                      <Select
                        value={draft.missedRunPolicy}
                        onValueChange={(value) => {
                          if (value === "skip" || value === "catch_up_once") {
                            setDraft((current) => ({ ...current, missedRunPolicy: value }));
                          }
                        }}
                      >
                        <SelectTrigger size="sm" id="scheduled-task-missed-run-policy">
                          <SelectValue>
                            {messages(MISSED_RUN_POLICY_LABELS[draft.missedRunPolicy])}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {(
                            Object.keys(MISSED_RUN_POLICY_LABELS) as AutomationMissedRunPolicy[]
                          ).map((policy) => (
                            <SelectItem key={policy} value={policy}>
                              {messages(MISSED_RUN_POLICY_LABELS[policy])}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </Field>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0 space-y-0.5">
                        <Label htmlFor="scheduled-task-quiet-hours">
                          <T>Quiet hours</T>
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          <T>Skip or defer runs during off-hours.</T>
                        </p>
                      </div>
                      <Switch
                        id="scheduled-task-quiet-hours"
                        checked={draft.quietHoursEnabled}
                        onCheckedChange={(quietHoursEnabled) =>
                          setDraft((current) => ({ ...current, quietHoursEnabled }))
                        }
                      />
                    </div>
                    {draft.quietHoursEnabled ? (
                      <div className="grid gap-3 sm:grid-cols-3">
                        <Field label={gt`Start`} htmlFor="scheduled-task-quiet-start">
                          <Input
                            id="scheduled-task-quiet-start"
                            type="time"
                            nativeInput
                            value={draft.quietHoursStart}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                quietHoursStart: event.target.value,
                              }))
                            }
                          />
                        </Field>
                        <Field label={gt`End`} htmlFor="scheduled-task-quiet-end">
                          <Input
                            id="scheduled-task-quiet-end"
                            type="time"
                            nativeInput
                            value={draft.quietHoursEnd}
                            onChange={(event) =>
                              setDraft((current) => ({
                                ...current,
                                quietHoursEnd: event.target.value,
                              }))
                            }
                          />
                        </Field>
                        <Field label={gt`Behavior`} htmlFor="scheduled-task-quiet-mode">
                          <Select
                            value={draft.quietHoursMode}
                            onValueChange={(value) =>
                              setDraft((current) => ({
                                ...current,
                                quietHoursMode: value === "defer" ? "defer" : "skip",
                              }))
                            }
                          >
                            <SelectTrigger size="sm" id="scheduled-task-quiet-mode">
                              <SelectValue>
                                {draft.quietHoursMode === "defer" ? gt`Defer` : gt`Skip`}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              <SelectItem value="skip">
                                <T>Skip</T>
                              </SelectItem>
                              <SelectItem value="defer">
                                <T>Defer</T>
                              </SelectItem>
                            </SelectPopup>
                          </Select>
                        </Field>
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </EditorBlock>

          <EditorBlock
            step="3"
            title={gt`Delivery & Cost Guardrails`}
            description={gt`Route outputs to messaging channels or Obsidian and skip zero-change runs before spending tokens.`}
          >
            <Field label={gt`Deliver result to`} htmlFor="scheduled-task-delivery-target">
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-48 flex-1">
                  <Select
                    value={draft.deliveryTarget}
                    onValueChange={(value) => {
                      if (value && value in DELIVERY_TARGET_LABELS) {
                        setDraft((current) => ({
                          ...current,
                          deliveryTarget: value as DeliveryTargetChoice,
                        }));
                      }
                    }}
                  >
                    <SelectTrigger size="sm" id="scheduled-task-delivery-target">
                      <SelectValue>
                        {messages(DELIVERY_TARGET_LABELS[draft.deliveryTarget])}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {(Object.keys(DELIVERY_TARGET_LABELS) as DeliveryTargetChoice[]).map(
                        (target) => (
                          <SelectItem key={target} value={target}>
                            {messages(DELIVERY_TARGET_LABELS[target])}
                          </SelectItem>
                        ),
                      )}
                    </SelectPopup>
                  </Select>
                </div>
                {selectedGatewayChannel !== null ? (
                  <div className="flex items-center gap-2">
                    <Badge variant={gatewayStatusBadgeVariant(selectedGatewayState)} size="sm">
                      {messages(GATEWAY_STATE_LABELS[selectedGatewayState])}
                    </Badge>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setQuickConnectOpen(true)}
                    >
                      <MessageSquareIcon className="size-3" aria-hidden />
                      <T>Pair channel</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            </Field>

            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2">
                <Label htmlFor="scheduled-task-notify-actionable">
                  <T>Only notify if actionable</T>
                </Label>
                <Switch
                  id="scheduled-task-notify-actionable"
                  checked={draft.deliveryNotifyOnlyOnAction}
                  onCheckedChange={(deliveryNotifyOnlyOnAction) =>
                    setDraft((current) => ({ ...current, deliveryNotifyOnlyOnAction }))
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2">
                <Label htmlFor="scheduled-task-suppress-duplicates">
                  <T>Suppress duplicate alerts</T>
                </Label>
                <Switch
                  id="scheduled-task-suppress-duplicates"
                  checked={draft.deliverySuppressIfUnchanged}
                  onCheckedChange={(deliverySuppressIfUnchanged) =>
                    setDraft((current) => ({ ...current, deliverySuppressIfUnchanged }))
                  }
                />
              </div>
            </div>

            <Field
              label={gt`Pre-check`}
              hint={gt`0 tokens if skipped`}
              htmlFor="scheduled-task-precheck"
            >
              <Select
                value={draft.preCheckKind}
                onValueChange={(value) => {
                  if (value && value in PRE_CHECK_LABELS) {
                    setDraft((current) => ({
                      ...current,
                      preCheckKind: value as PreCheckKindChoice,
                    }));
                  }
                }}
              >
                <SelectTrigger size="sm" id="scheduled-task-precheck">
                  <SelectValue>{messages(PRE_CHECK_LABELS[draft.preCheckKind])}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {(Object.keys(PRE_CHECK_LABELS) as PreCheckKindChoice[]).map((kind) => (
                    <SelectItem key={kind} value={kind}>
                      {messages(PRE_CHECK_LABELS[kind])}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </Field>

            {draft.preCheckKind === "command" ? (
              <Field label={gt`Pre-check command`} htmlFor="scheduled-task-precheck-command">
                <Input
                  id="scheduled-task-precheck-command"
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- literal shell command example
                  placeholder="git status --porcelain | grep -q ."
                  value={draft.preCheckCommand}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, preCheckCommand: event.target.value }))
                  }
                />
              </Field>
            ) : null}
          </EditorBlock>

          <div className="rounded-xl border border-border/70 bg-muted/10">
            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <span className="min-w-0 truncate">
                  <T>Advanced execution</T>
                  {!advancedOpen ? (
                    <span className="ml-2 font-normal text-muted-foreground">
                      {advancedSummary}
                    </span>
                  ) : null}
                </span>
                <ChevronDownIcon
                  className={cn(
                    "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                    advancedOpen && "rotate-180",
                  )}
                  aria-hidden
                />
              </CollapsibleTrigger>
              <CollapsiblePanel>
                <div className="space-y-4 border-t border-border/50 px-4 py-4">
                  <Field label={gt`Runs on`} htmlFor="scheduled-task-environment">
                    <Select
                      value={environmentId}
                      disabled={task !== null || saving}
                      onValueChange={(id) => {
                        const next = connectedEnvironments.find(
                          (entry) => entry.environmentId === id,
                        );
                        if (!next) return;
                        setEnvironmentId(next.environmentId);
                        setDraft((current) => ({
                          ...unbindDraftFromThread(current),
                          projectId: defaultScheduledTaskProjectId(
                            projectsOn(next.environmentId),
                            scope,
                          ),
                          modelSelection: null,
                          baseRef: "",
                          startFromOrigin: true,
                          existingWorktreePath: "",
                        }));
                      }}
                    >
                      <SelectTrigger id="scheduled-task-environment" size="sm">
                        <SelectValue>
                          <span className="flex items-center gap-2">
                            <EnvironmentMachineIcon
                              kind={resolveEnvironmentMachineKind(
                                environment?.serverConfig ?? null,
                              )}
                              className="size-4"
                            />
                            {environment?.label ?? gt`Unavailable environment`}
                          </span>
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {connectedEnvironments.map((entry) => {
                          const { secondary } = settingsScopeEnvironmentLabels(
                            entry,
                            connectedEnvironments,
                          );
                          return (
                            <SelectItem
                              key={entry.environmentId}
                              value={entry.environmentId}
                              label={entry.label}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <EnvironmentMachineIcon
                                  kind={resolveEnvironmentMachineKind(entry.serverConfig)}
                                  className="size-4"
                                />
                                <span className="min-w-0">
                                  <span className="block truncate">{entry.label}</span>
                                  {secondary ? (
                                    <span className="block max-w-72 truncate text-xs text-muted-foreground">
                                      {secondary}
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                            </SelectItem>
                          );
                        })}
                      </SelectPopup>
                    </Select>
                  </Field>

                  <ScheduledTaskDestination
                    environmentId={environmentId}
                    projectId={selectedProjectId}
                    threadId={draft.threadId ? (draft.threadId as ThreadId) : null}
                    threadMode={draft.threadMode}
                    disabled={saving || !connected}
                    onSelect={(thread) =>
                      setDraft((current) =>
                        thread === null
                          ? { ...unbindDraftFromThread(current), threadMode: "new_thread" }
                          : moveDraftToThread(current, thread),
                      )
                    }
                    onThreadModeChange={
                      offersThreadModes
                        ? (threadMode) =>
                            setDraft((current) => ({
                              ...(threadMode === "new_thread"
                                ? unbindDraftFromThread(current)
                                : current),
                              threadMode,
                            }))
                        : undefined
                    }
                  />

                  <Field label={gt`Workspace`} htmlFor="scheduled-task-workspace">
                    <Select
                      value={draft.workspaceMode}
                      onValueChange={(value) =>
                        setDraft((current) => ({
                          ...current,
                          workspaceMode: value as WorkspaceMode,
                        }))
                      }
                    >
                      <SelectTrigger size="sm" id="scheduled-task-workspace">
                        <SelectValue>
                          {messages(WORKSPACE_MODE_LABELS[draft.workspaceMode])}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="worktree">
                          <T>Create a new worktree</T>
                        </SelectItem>
                        <SelectItem value="root">
                          <T>Use the project checkout</T>
                        </SelectItem>
                        <SelectItem value="existing_worktree">
                          <T>Use a specific checkout</T>
                        </SelectItem>
                      </SelectPopup>
                    </Select>
                  </Field>

                  {draft.workspaceMode === "worktree" ? (
                    <Field label={gt`Base branch`} htmlFor="scheduled-task-base-ref">
                      <WorktreeBaseBranchPicker
                        key={`${environmentId}:${selectedProjectId}`}
                        id="scheduled-task-base-ref"
                        environmentId={environmentId}
                        cwd={selectedProject?.workspaceRoot ?? null}
                        value={automaticBaseRefLoading ? "" : worktreeBaseRef}
                        onValueChange={(baseRef) =>
                          setDraft((current) => ({ ...current, baseRef }))
                        }
                        startFromOrigin={draft.startFromOrigin}
                        onStartFromOriginChange={(startFromOrigin) =>
                          setDraft((current) => ({ ...current, startFromOrigin }))
                        }
                        disabled={saving || !connected}
                      />
                    </Field>
                  ) : null}
                  {draft.workspaceMode === "existing_worktree" ? (
                    <Field label={gt`Checkout path`} htmlFor="scheduled-task-checkout">
                      <Input
                        id="scheduled-task-checkout"
                        value={draft.existingWorktreePath}
                        placeholder="/path/to/checkout"
                        onChange={(event) =>
                          setDraft((current) => ({
                            ...current,
                            existingWorktreePath: resolvePastedPath(
                              current.existingWorktreePath,
                              event.target.value,
                            ),
                          }))
                        }
                      />
                    </Field>
                  ) : null}

                  <Field label={gt`Model`}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ProviderModelPicker
                        environmentId={environmentId}
                        // The saved selection only seeds new threads; bound runs ignore it.
                        disabled={saving || !connected || draft.threadId !== ""}
                        activeInstanceId={shownInstanceId}
                        model={shownModel}
                        lockedProvider={null}
                        instanceEntries={instanceEntries}
                        modelOptionsByInstance={modelOptionsByInstance}
                        isComposerOwned={false}
                        triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                        onInstanceModelChange={(instanceId, model) => {
                          if (
                            instanceId === activeSelection?.instanceId &&
                            model === activeSelection.model
                          )
                            return;
                          setDraft((current) => ({
                            ...current,
                            modelSelection: createModelSelection(instanceId, model),
                          }));
                        }}
                      />
                      {!draft.threadId && activeSelection && activeEntry ? (
                        <TraitsPicker
                          provider={activeEntry.driverKind}
                          models={activeEntry.models}
                          model={activeModel}
                          modelOptions={activeSelection.options ?? []}
                          allowPromptInjectedEffort={false}
                          includePlanAgent={selectsPlanAgent(activeSelection.options)}
                          disabled={saving || !connected}
                          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                          onModelOptionsChange={(options) =>
                            setDraft((current) => ({
                              ...current,
                              modelSelection: createModelSelection(
                                activeInstanceId,
                                activeModel,
                                options,
                              ),
                            }))
                          }
                        />
                      ) : null}
                    </div>
                  </Field>
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </div>

          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <Label htmlFor="scheduled-task-enabled">
                <T>Enabled</T>
              </Label>
              <p id="scheduled-task-enabled-description" className="text-sm text-muted-foreground">
                <T>Disabled tasks stay saved but do not run.</T>
              </p>
            </div>
            <Switch
              id="scheduled-task-enabled"
              aria-describedby="scheduled-task-enabled-description"
              checked={draft.enabled}
              onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
            />
          </div>
        </fieldset>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          size="sm"
          disabled={
            !canOperate ||
            saving ||
            editingTaskMissing ||
            !connected ||
            !tasksQuery.data ||
            automaticBaseRefLoading ||
            (draft.enabled && draft.scheduleMode === "webhook" && webhookDenial !== undefined)
          }
          onClick={() => void submit()}
        >
          {draft.editingId ? gt`Save task` : gt`Create task`}
        </Button>
      </DialogFooter>

      <Dialog open={quickConnectOpen} onOpenChange={setQuickConnectOpen}>
        <DialogPopup className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              <T>Connect messaging channel</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Connect or pair Telegram, Discord, Slack, or WhatsApp without losing your task
                draft.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <MessagingGatewaysSettings
              environmentId={environmentId}
              onStatusChange={setGatewaysStatus}
            />
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" size="sm" />}>
              <T>Done</T>
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
