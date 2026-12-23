import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type CalendarEventItem,
  type CalendarFeedConfig,
  type CalendarRefreshResult,
  type CalendarUpcomingResult,
  type EnvironmentId,
  type PrivacyAuditAction,
  type PrivacyAuditEntry,
  type PrivacyAuditListResult,
  type PrivacyAuditSource,
  type ProactivePredictionItem,
  type ProactivePredictionKind,
} from "@t3tools/contracts";
import {
  type CalendarConfig,
  DEFAULT_CALENDAR_CONFIG,
  DEFAULT_PRIVACY_FIREWALL,
  DEFAULT_PROACTIVE_PREDICTIONS,
  type PrivacyFirewallConfig,
  type ProactivePredictionsConfig,
} from "@t3tools/contracts/settings";
import { maskUrlQuerySecrets } from "@t3tools/shared/privacyFirewall";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  BellIcon,
  CalendarClockIcon,
  InfoIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import {
  useClientSettings,
  useEnvironmentSettings,
  useUpdateEnvironmentSettings,
} from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

const MAX_PRIVACY_ENTRIES = 200;
const MAX_CALENDAR_FEEDS = 12;
const MIN_BRIEF_MINUTES = 5;
const MAX_BRIEF_MINUTES = 60;
const MIN_NUDGES_PER_DAY = 1;
const MAX_NUDGES_PER_DAY = 20;
const QUIET_HOURS_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

const AUDIT_ACTION_LABELS: Readonly<Record<PrivacyAuditAction, Msg | string>> = {
  allowed: msg({ context: "privacy audit action" })`Allowed`,
  redacted: msg({ context: "privacy audit action" })`Redacted`,
  blocked_never_read: msg({ context: "privacy audit action" })`Blocked (Never-Read)`,
  blocked_unlisted: msg({ context: "privacy audit action" })`Blocked (Unlisted)`,
  paused: msg({ context: "privacy audit action" })`Paused`,
};

const AUDIT_SOURCE_LABELS: Readonly<Record<PrivacyAuditSource, Msg | string>> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  life_capture: msg({ context: "privacy audit source" })`Life Capture`,
  calendar: msg({ context: "privacy audit source" })`Calendar`,
  http_voice: msg({ context: "privacy audit source" })`Voice API`,
  http_text: msg({ context: "privacy audit source" })`Text API`,
  memory: msg({ context: "privacy audit source" })`Memory`,
};

const PREDICTION_KIND_LABELS: Readonly<Record<ProactivePredictionKind, Msg | string>> = {
  spending_spike: msg({ context: "proactive prediction kind" })`Spending spike`,
  recurring_bill: msg({ context: "proactive prediction kind" })`Recurring bill`,
  schedule_conflict: msg({ context: "proactive prediction kind" })`Schedule conflict`,
  pre_meeting_brief: msg({ context: "proactive prediction kind" })`Pre-meeting brief`,
  obsidian_followup: msg({ context: "proactive prediction kind" })`Obsidian follow-up`,
};

function clampInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseLineEntries(raw: string): string[] {
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    entries.push(trimmed);
    if (entries.length >= MAX_PRIVACY_ENTRIES) break;
  }
  return entries;
}

function stringArraysEqual(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function feedsEqual(
  left: ReadonlyArray<CalendarFeedConfig>,
  right: ReadonlyArray<CalendarFeedConfig>,
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.id === right[index]?.id &&
        item.name === right[index]?.name &&
        item.url === right[index]?.url &&
        item.enabled === right[index]?.enabled,
    )
  );
}

function isDefaultPrivacyFirewall(config: PrivacyFirewallConfig): boolean {
  return (
    config.enabled === DEFAULT_PRIVACY_FIREWALL.enabled &&
    config.paused === DEFAULT_PRIVACY_FIREWALL.paused &&
    config.pausedUntil === DEFAULT_PRIVACY_FIREWALL.pausedUntil &&
    config.strictPiiScrubbing === DEFAULT_PRIVACY_FIREWALL.strictPiiScrubbing &&
    config.captureWorkWhatsAppContext === DEFAULT_PRIVACY_FIREWALL.captureWorkWhatsAppContext &&
    stringArraysEqual(config.neverReadContacts, DEFAULT_PRIVACY_FIREWALL.neverReadContacts) &&
    stringArraysEqual(config.workAllowlist, DEFAULT_PRIVACY_FIREWALL.workAllowlist)
  );
}

function isDefaultCalendarAndPredictions(
  calendar: CalendarConfig,
  predictions: ProactivePredictionsConfig,
): boolean {
  return (
    calendar.enabled === DEFAULT_CALENDAR_CONFIG.enabled &&
    calendar.preMeetingBriefMinutes === DEFAULT_CALENDAR_CONFIG.preMeetingBriefMinutes &&
    calendar.syncIntervalMinutes === DEFAULT_CALENDAR_CONFIG.syncIntervalMinutes &&
    feedsEqual(calendar.feeds, DEFAULT_CALENDAR_CONFIG.feeds) &&
    predictions.enabled === DEFAULT_PROACTIVE_PREDICTIONS.enabled &&
    predictions.quietHoursStart === DEFAULT_PROACTIVE_PREDICTIONS.quietHoursStart &&
    predictions.quietHoursEnd === DEFAULT_PROACTIVE_PREDICTIONS.quietHoursEnd &&
    predictions.maxNudgesPerDay === DEFAULT_PROACTIVE_PREDICTIONS.maxNudgesPerDay &&
    predictions.spendingSpikeMultiplier === DEFAULT_PROACTIVE_PREDICTIONS.spendingSpikeMultiplier
  );
}

function isValidFeedUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "webcal:"
    );
  } catch {
    return false;
  }
}

function auditActionBadgeVariant(
  action: PrivacyAuditAction,
): "success" | "warning" | "error" | "outline" | "secondary" {
  switch (action) {
    case "allowed":
      return "success";
    case "redacted":
      return "warning";
    case "blocked_never_read":
      return "error";
    case "blocked_unlisted":
      return "outline";
    case "paused":
      return "secondary";
  }
}

function createFeedId(name: string, existingIds: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "feed";
  if (!existingIds.has(base)) return base;
  let suffix = 2;
  while (existingIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

export function PrivacyFirewallSettings({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return (
      <div className="space-y-8">
        <SettingsSection
          id="privacy-firewall"
          title={gt`Privacy Firewall & Zones`}
          icon={<ShieldCheckIcon className="size-4" aria-hidden />}
        >
          <SettingsRow
            title={gt`Privacy Firewall unavailable`}
            description={gt`Connect an environment to configure Never-Read zones, PII scrubbing, and Orbis audit logs.`}
          />
        </SettingsSection>
        <SettingsSection
          id="calendar-predictions"
          title={gt`Read-Only Calendar & Proactive Predictions`}
          icon={<CalendarClockIcon className="size-4" aria-hidden />}
        >
          <SettingsRow
            title={gt`Calendar & predictions unavailable`}
            description={gt`Connect an environment to configure read-only ICS/CalDAV feeds and proactive Orbis nudges.`}
          />
        </SettingsSection>
      </div>
    );
  }

  return <PrivacyFirewallSettingsContent environmentId={resolvedEnvironmentId} />;
}

function PrivacyFirewallSettingsContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const clientSettings = useClientSettings();
  const timestampFormat = clientSettings.timestampFormat;

  const neverReadInputId = useId();
  const workAllowlistInputId = useId();
  const feedNameInputId = useId();
  const feedUrlInputId = useId();
  const briefMinutesInputId = useId();
  const quietStartInputId = useId();
  const quietEndInputId = useId();
  const maxNudgesInputId = useId();

  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const canReadAudit = useAtomValue(
    serverEnvironment.privacyAuditList.permissionAtom(environmentId),
  );
  const canPurgePrivacy = useAtomValue(
    serverEnvironment.privacyPurge.permissionAtom(environmentId),
  );
  const canSetPaused = useAtomValue(
    serverEnvironment.privacySetPaused.permissionAtom(environmentId),
  );
  const canReadCalendar = useAtomValue(
    serverEnvironment.calendarUpcoming.permissionAtom(environmentId),
  );
  const canRefreshCalendar = useAtomValue(
    serverEnvironment.calendarRefresh.permissionAtom(environmentId),
  );
  const canListPredictions = useAtomValue(
    serverEnvironment.predictionsList.permissionAtom(environmentId),
  );
  const canDismissPrediction = useAtomValue(
    serverEnvironment.predictionsDismiss.permissionAtom(environmentId),
  );

  const runAuditList = useAtomCommand(serverEnvironment.privacyAuditList, {
    reportFailure: false,
  });
  const runPrivacyPurge = useAtomCommand(serverEnvironment.privacyPurge, {
    reportFailure: false,
  });
  const runPrivacySetPaused = useAtomCommand(serverEnvironment.privacySetPaused, {
    reportFailure: false,
  });
  const runCalendarUpcoming = useAtomCommand(serverEnvironment.calendarUpcoming, {
    reportFailure: false,
  });
  const runCalendarRefresh = useAtomCommand(serverEnvironment.calendarRefresh, {
    reportFailure: false,
  });
  const runPredictionsList = useAtomCommand(serverEnvironment.predictionsList, {
    reportFailure: false,
  });
  const runPredictionsDismiss = useAtomCommand(serverEnvironment.predictionsDismiss, {
    reportFailure: false,
  });

  const scopeContext = useOptionalSettingsScope();
  const isProjectScope =
    scopeContext !== null &&
    (scopeContext.scope.kind === "project" || scopeContext.scope.kind === "checkout");
  const isReadOnly = !canUpdateSettings || isProjectScope;

  const firewallConfig: PrivacyFirewallConfig =
    settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
  const calendarConfig: CalendarConfig = settings.calendar ?? DEFAULT_CALENDAR_CONFIG;
  const predictionsConfig: ProactivePredictionsConfig =
    settings.proactivePredictions ?? DEFAULT_PROACTIVE_PREDICTIONS;

  const [neverReadDraft, setNeverReadDraft] = useState<string | null>(null);
  const [workAllowlistDraft, setWorkAllowlistDraft] = useState<string | null>(null);
  const [confirmPurgeOpen, setConfirmPurgeOpen] = useState(false);

  const [auditState, setAuditState] = useState<PrivacyAuditListResult | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [privacyNotice, setPrivacyNotice] = useState<string | null>(null);

  const [newFeedName, setNewFeedName] = useState("");
  const [newFeedUrl, setNewFeedUrl] = useState("");
  const [feedFormError, setFeedFormError] = useState<string | null>(null);
  const [briefMinutesDraft, setBriefMinutesDraft] = useState<string | null>(null);

  const [calendarUpcoming, setCalendarUpcoming] = useState<CalendarUpcomingResult | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [calendarSyncing, setCalendarSyncing] = useState(false);
  const [calendarSyncResult, setCalendarSyncResult] = useState<CalendarRefreshResult | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);

  const [quietStartDraft, setQuietStartDraft] = useState<string | null>(null);
  const [quietEndDraft, setQuietEndDraft] = useState<string | null>(null);
  const [quietHoursError, setQuietHoursError] = useState(false);
  const [maxNudgesDraft, setMaxNudgesDraft] = useState<string | null>(null);

  const [predictions, setPredictions] = useState<ReadonlyArray<ProactivePredictionItem>>([]);
  const [predictionsLoading, setPredictionsLoading] = useState(false);
  const [predictionsError, setPredictionsError] = useState<string | null>(null);
  const [dismissingPredictionId, setDismissingPredictionId] = useState<string | null>(null);

  const loadAudit = async () => {
    if (!canReadAudit) return;
    setAuditLoading(true);
    setAuditError(null);
    const result = await runAuditList({ environmentId, input: { limit: 30 } });
    if (result._tag === "Success") {
      setAuditState(result.value);
    } else {
      const failure = squashAtomCommandFailure(result);
      setAuditError(
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Could not load privacy audit log.`,
      );
    }
    setAuditLoading(false);
  };

  const loadUpcomingCalendar = async () => {
    if (!canReadCalendar) return;
    setCalendarLoading(true);
    setCalendarError(null);
    const result = await runCalendarUpcoming({ environmentId, input: { hoursAhead: 48 } });
    if (result._tag === "Success") {
      setCalendarUpcoming(result.value);
    } else {
      const failure = squashAtomCommandFailure(result);
      setCalendarError(
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Could not load upcoming calendar events.`,
      );
    }
    setCalendarLoading(false);
  };

  const loadPredictions = async () => {
    if (!canListPredictions) return;
    setPredictionsLoading(true);
    setPredictionsError(null);
    const result = await runPredictionsList({
      environmentId,
      input: { includeDismissed: false, limit: 20 },
    });
    if (result._tag === "Success") {
      setPredictions(result.value.items);
    } else {
      const failure = squashAtomCommandFailure(result);
      setPredictionsError(
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Could not load proactive predictions.`,
      );
    }
    setPredictionsLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial privacy audit log, upcoming calendar events, and active predictions for the connected environment
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (canReadAudit) {
        setAuditLoading(true);
        const auditResult = await runAuditList({ environmentId, input: { limit: 30 } });
        if (!cancelled) {
          if (auditResult._tag === "Success") {
            setAuditState(auditResult.value);
            setAuditError(null);
          } else {
            const failure = squashAtomCommandFailure(auditResult);
            setAuditError(
              (failure instanceof Error
                ? (thrownErrorMessage(failure, m) ?? failure.message)
                : null) ?? gt`Could not load privacy audit log.`,
            );
          }
          setAuditLoading(false);
        }
      }
      if (canReadCalendar) {
        setCalendarLoading(true);
        const upcomingResult = await runCalendarUpcoming({
          environmentId,
          input: { hoursAhead: 48 },
        });
        if (!cancelled) {
          if (upcomingResult._tag === "Success") {
            setCalendarUpcoming(upcomingResult.value);
            setCalendarError(null);
          } else {
            const failure = squashAtomCommandFailure(upcomingResult);
            setCalendarError(
              (failure instanceof Error
                ? (thrownErrorMessage(failure, m) ?? failure.message)
                : null) ?? gt`Could not load upcoming calendar events.`,
            );
          }
          setCalendarLoading(false);
        }
      }
      if (canListPredictions) {
        setPredictionsLoading(true);
        const predictionsResult = await runPredictionsList({
          environmentId,
          input: { includeDismissed: false, limit: 20 },
        });
        if (!cancelled) {
          if (predictionsResult._tag === "Success") {
            setPredictions(predictionsResult.value.items);
            setPredictionsError(null);
          } else {
            const failure = squashAtomCommandFailure(predictionsResult);
            setPredictionsError(
              (failure instanceof Error
                ? (thrownErrorMessage(failure, m) ?? failure.message)
                : null) ?? gt`Could not load proactive predictions.`,
            );
          }
          setPredictionsLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    canListPredictions,
    canReadAudit,
    canReadCalendar,
    environmentId,
    gt,
    runAuditList,
    runCalendarUpcoming,
    runPredictionsList,
  ]);

  const patchPrivacyFirewall = (patch: Partial<PrivacyFirewallConfig>) => {
    if (isReadOnly) return;
    void updateSettings({
      privacyFirewall: {
        ...firewallConfig,
        ...patch,
      },
    });
  };

  const resetPrivacyFirewall = () => {
    if (isReadOnly) return;
    setNeverReadDraft(null);
    setWorkAllowlistDraft(null);
    void updateSettings({ privacyFirewall: DEFAULT_PRIVACY_FIREWALL });
  };

  const patchCalendar = (patch: Partial<CalendarConfig>) => {
    if (isReadOnly) return;
    void updateSettings({
      calendar: {
        ...calendarConfig,
        ...patch,
      },
    });
  };

  const patchPredictions = (patch: Partial<ProactivePredictionsConfig>) => {
    if (isReadOnly) return;
    void updateSettings({
      proactivePredictions: {
        ...predictionsConfig,
        ...patch,
      },
    });
  };

  const resetCalendarAndPredictions = () => {
    if (isReadOnly) return;
    setBriefMinutesDraft(null);
    setQuietStartDraft(null);
    setQuietEndDraft(null);
    setQuietHoursError(false);
    setMaxNudgesDraft(null);
    setFeedFormError(null);
    void updateSettings({
      calendar: DEFAULT_CALENDAR_CONFIG,
      proactivePredictions: DEFAULT_PROACTIVE_PREDICTIONS,
    });
  };

  const handleTogglePause = async () => {
    if (!canSetPaused || isProjectScope || pauseBusy) return;
    const nextPaused = !(auditState?.paused ?? firewallConfig.paused);
    setPauseBusy(true);
    setPrivacyNotice(null);
    setAuditError(null);
    const result = await runPrivacySetPaused({
      environmentId,
      input: nextPaused ? { paused: true, durationMinutes: 60 } : { paused: false },
    });
    if (result._tag === "Success") {
      setAuditState((prev) =>
        prev
          ? {
              ...prev,
              paused: result.value.paused,
              pausedUntil: result.value.pausedUntil,
            }
          : prev,
      );
      setPrivacyNotice(
        result.value.paused
          ? gt`Orbis external ingestion paused for 1 hour.`
          : gt`Orbis external ingestion resumed.`,
      );
    } else {
      const failure = squashAtomCommandFailure(result);
      setAuditError(
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Could not update privacy pause state.`,
      );
    }
    setPauseBusy(false);
  };

  const handleConfirmPurge = async () => {
    if (!canPurgePrivacy || isProjectScope || purgeBusy) return;
    setPurgeBusy(true);
    setPrivacyNotice(null);
    setAuditError(null);
    const result = await runPrivacyPurge({
      environmentId,
      input: { scope: "all_today" },
    });
    setConfirmPurgeOpen(false);
    if (result._tag === "Success") {
      setPrivacyNotice(
        gt`Purged ${{ auditRows: result.value.deletedAuditRows }} audit rows and ${{ contextRows: result.value.deletedContextRows }} context rows.`,
      );
      await loadAudit();
    } else {
      const failure = squashAtomCommandFailure(result);
      setAuditError(
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Could not purge today's privacy log.`,
      );
    }
    setPurgeBusy(false);
  };

  const handleAddFeed = () => {
    if (isReadOnly || calendarConfig.feeds.length >= MAX_CALENDAR_FEEDS) return;
    const trimmedName = newFeedName.trim();
    const trimmedUrl = newFeedUrl.trim();
    if (trimmedName.length === 0) {
      setFeedFormError(gt`Enter a feed name.`);
      return;
    }
    if (!isValidFeedUrl(trimmedUrl)) {
      setFeedFormError(gt`Enter a valid https://, http://, or webcal:// calendar feed URL.`);
      return;
    }
    const nextFeed: CalendarFeedConfig = {
      id: createFeedId(trimmedName, new Set(calendarConfig.feeds.map((candidate) => candidate.id))),
      name: trimmedName,
      url: trimmedUrl,
      enabled: true,
    };
    patchCalendar({ feeds: [...calendarConfig.feeds, nextFeed] });
    setNewFeedName("");
    setNewFeedUrl("");
    setFeedFormError(null);
  };

  const handleSyncCalendarNow = async () => {
    if (!canRefreshCalendar || isProjectScope || calendarSyncing) return;
    setCalendarSyncing(true);
    setCalendarError(null);
    setCalendarSyncResult(null);
    const result = await runCalendarRefresh({ environmentId, input: {} });
    if (result._tag === "Success") {
      setCalendarSyncResult(result.value);
      await loadUpcomingCalendar();
    } else {
      const failure = squashAtomCommandFailure(result);
      setCalendarError(
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Could not sync calendar feeds.`,
      );
    }
    setCalendarSyncing(false);
  };

  const handleDismissPrediction = async (predictionId: string) => {
    if (!canDismissPrediction || isProjectScope || dismissingPredictionId !== null) return;
    setDismissingPredictionId(predictionId);
    setPredictionsError(null);
    const result = await runPredictionsDismiss({
      environmentId,
      input: { id: predictionId },
    });
    if (result._tag === "Success") {
      if (result.value.dismissed) {
        setPredictions((prev) => prev.filter((item) => item.id !== predictionId));
      }
    } else {
      const failure = squashAtomCommandFailure(result);
      setPredictionsError(
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Could not dismiss prediction.`,
      );
    }
    setDismissingPredictionId(null);
  };

  const isPaused = auditState?.paused ?? firewallConfig.paused;
  const pausedUntil = auditState?.pausedUntil ?? firewallConfig.pausedUntil;
  const pausedUntilFormatted = pausedUntil
    ? formatDateTimeTimestamp(pausedUntil, timestampFormat)
    : "";

  const isPrivacyDirty = !isDefaultPrivacyFirewall(firewallConfig);
  const isCalendarDirty = !isDefaultCalendarAndPredictions(calendarConfig, predictionsConfig);

  const neverReadValue = neverReadDraft ?? firewallConfig.neverReadContacts.join("\n");
  const workAllowlistValue = workAllowlistDraft ?? firewallConfig.workAllowlist.join("\n");
  const neverReadCount = parseLineEntries(neverReadValue).length;
  const workAllowlistCount = parseLineEntries(workAllowlistValue).length;

  const briefMinutesValue = briefMinutesDraft ?? String(calendarConfig.preMeetingBriefMinutes);
  const quietStartValue = quietStartDraft ?? predictionsConfig.quietHoursStart;
  const quietEndValue = quietEndDraft ?? predictionsConfig.quietHoursEnd;
  const maxNudgesValue = maxNudgesDraft ?? String(predictionsConfig.maxNudgesPerDay);

  const auditEntries: ReadonlyArray<PrivacyAuditEntry> = auditState?.entries ?? [];
  const upcomingEvents: ReadonlyArray<CalendarEventItem> = calendarUpcoming?.events ?? [];

  return (
    <div className="space-y-8">
      <SettingsSection
        id="privacy-firewall"
        title={gt`Privacy Firewall & Zones`}
        icon={<ShieldCheckIcon className="size-4" aria-hidden />}
        headerAction={
          isPrivacyDirty && !isReadOnly ? (
            <Button type="button" size="xs" variant="ghost" onClick={resetPrivacyFirewall}>
              <T>Reset to default</T>
            </Button>
          ) : null
        }
      >
        <div className="p-3 sm:px-4">
          <Alert variant={isPaused ? "warning" : "info"}>
            <ShieldAlertIcon aria-hidden />
            <AlertTitle>
              <T>Deterministic PII & Secret Scrubbing is ON by default</T>
            </AlertTitle>
            <AlertDescription>
              <p>
                <T>
                  Orbis deterministically scrubs OTPs, PINs, passwords, card numbers, bank accounts,{" "}
                  <Var>{"KTP/NIK"}</Var>, <Var>{"NPWP"}</Var>, and API keys before context reaches
                  prompts or memory. Private Never-Read contacts stay completely isolated from
                  opt-in work context.
                </T>
              </p>
            </AlertDescription>
          </Alert>
        </div>

        <SettingsRow
          id="privacy-firewall-actions"
          title={gt`Ingestion controls & emergency purge`}
          description={gt`Pause all external message ingestion for 1 hour or purge today's Orbis audit and captured work context immediately.`}
          status={
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <Badge variant={isPaused ? "warning" : "success"} size="sm">
                {isPaused ? <T>Ingestion paused</T> : <T>Firewall active</T>}
              </Badge>
              {isPaused && pausedUntilFormatted ? (
                <Badge variant="outline" size="sm">
                  <T>
                    Until <Var>{pausedUntilFormatted}</Var>
                  </T>
                </Badge>
              ) : null}
              {auditState ? (
                <Badge variant="outline" size="sm">
                  <T>
                    <Var>{auditState.totalToday}</Var> logged today
                  </T>
                </Badge>
              ) : null}
              {privacyNotice ? (
                <span className="text-xs text-muted-foreground" role="status">
                  {privacyNotice}
                </span>
              ) : null}
            </div>
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={isPaused ? "default" : "outline"}
                disabled={!canSetPaused || isProjectScope || pauseBusy}
                onClick={() => void handleTogglePause()}
              >
                {isPaused ? (
                  <>
                    <PlayCircleIcon className="size-3.5" aria-hidden />
                    <T>Resume</T>
                  </>
                ) : (
                  <>
                    <PauseCircleIcon className="size-3.5" aria-hidden />
                    <T>Pause ingestion (1h)</T>
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={!canPurgePrivacy || isProjectScope || purgeBusy}
                onClick={() => setConfirmPurgeOpen(true)}
              >
                <Trash2Icon className="size-3.5" aria-hidden />
                <T>Purge today's log</T>
              </Button>
            </div>
          }
        />

        <SettingsRow
          id="privacy-firewall-enabled"
          title={gt`Enable Privacy Firewall`}
          description={gt`Enforce Never-Read contact isolation and allowlist filtering across connected chat channels.`}
          serverScoped
          settingKeys={["privacyFirewall"]}
          status={
            <Badge variant={firewallConfig.enabled ? "success" : "warning"} size="sm">
              {firewallConfig.enabled ? <T>Enabled</T> : <T>Disabled</T>}
            </Badge>
          }
          control={
            <Switch
              checked={firewallConfig.enabled}
              disabled={isReadOnly}
              aria-label={gt`Enable Privacy Firewall`}
              onCheckedChange={(enabled) => patchPrivacyFirewall({ enabled })}
            />
          }
        />

        <SettingsRow
          id="privacy-firewall-strict-scrubbing"
          title={gt`Strict PII & secret scrubbing`}
          description={gt`Scrub standalone national IDs and medical details in addition to OTPs, PINs, passwords, cards, bank accounts, and API tokens.`}
          serverScoped
          settingKeys={["privacyFirewall"]}
          control={
            <Switch
              checked={firewallConfig.strictPiiScrubbing}
              disabled={isReadOnly}
              aria-label={gt`Strict PII & secret scrubbing`}
              onCheckedChange={(strictPiiScrubbing) => patchPrivacyFirewall({ strictPiiScrubbing })}
            />
          }
        />

        <SettingsRow
          id="privacy-firewall-work-whatsapp"
          title={gt`Allow opt-in Work WhatsApp context capture`}
          description={gt`Off by default. When enabled, Orbis only reads WhatsApp senders or groups explicitly listed in the Opt-In Work Allowlist below.`}
          serverScoped
          settingKeys={["privacyFirewall"]}
          status={
            <Badge
              variant={firewallConfig.captureWorkWhatsAppContext ? "warning" : "outline"}
              size="sm"
            >
              {firewallConfig.captureWorkWhatsAppContext ? <T>Opted in</T> : <T>Off by default</T>}
            </Badge>
          }
          control={
            <Switch
              checked={firewallConfig.captureWorkWhatsAppContext}
              disabled={isReadOnly}
              aria-label={gt`Allow opt-in Work WhatsApp context capture`}
              onCheckedChange={(captureWorkWhatsAppContext) =>
                patchPrivacyFirewall({ captureWorkWhatsAppContext })
              }
            />
          }
        />

        <SettingsRow
          id="privacy-firewall-never-read"
          title={gt`Never-Read Zone (Partner / Family: highest priority)`}
          description={gt`One contact, phone number, JID, or display name per line. Entries here ALWAYS override the Work Allowlist, even if listed in both.`}
          serverScoped
          settingKeys={["privacyFirewall"]}
          resetAction={
            firewallConfig.neverReadContacts.length > 0 ? (
              <SettingResetButton
                ariaLabel={gt`Clear Never-Read Zone entries`}
                disabled={isReadOnly}
                onClick={() => {
                  setNeverReadDraft(null);
                  patchPrivacyFirewall({ neverReadContacts: [] });
                }}
              />
            ) : null
          }
        >
          <div className="mt-2 space-y-1.5 pb-3">
            <div className="max-w-xl">
              <Textarea
                id={neverReadInputId}
                size="sm"
                rows={4}
                value={neverReadValue}
                disabled={isReadOnly}
                placeholder={gt`6281234567890\nMom\nfamily-group@g.us`}
                aria-label={gt`Never-Read Zone contacts`}
                onChange={(event) => setNeverReadDraft(event.target.value)}
                onBlur={(event) => {
                  const next = parseLineEntries(event.target.value);
                  setNeverReadDraft(null);
                  if (!stringArraysEqual(next, firewallConfig.neverReadContacts)) {
                    patchPrivacyFirewall({ neverReadContacts: next });
                  }
                }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`One entry per line (${{ count: neverReadCount }} / ${{ max: MAX_PRIVACY_ENTRIES }} entries).`}
            </p>
          </div>
        </SettingsRow>

        <SettingsRow
          id="privacy-firewall-work-allowlist"
          title={gt`Opt-In Work Allowlist (Work contacts / @g.us groups)`}
          description={gt`One contact, phone number, or WhatsApp group JID (@g.us) per line. Ignored if a contact also matches the Never-Read Zone.`}
          serverScoped
          settingKeys={["privacyFirewall"]}
          resetAction={
            firewallConfig.workAllowlist.length > 0 ? (
              <SettingResetButton
                ariaLabel={gt`Clear Work Allowlist entries`}
                disabled={isReadOnly}
                onClick={() => {
                  setWorkAllowlistDraft(null);
                  patchPrivacyFirewall({ workAllowlist: [] });
                }}
              />
            ) : null
          }
        >
          <div className="mt-2 space-y-1.5 pb-3">
            <div className="max-w-xl">
              <Textarea
                id={workAllowlistInputId}
                size="sm"
                rows={4}
                value={workAllowlistValue}
                disabled={isReadOnly}
                placeholder={gt`120363000000000000@g.us\nEngineering Standup`}
                aria-label={gt`Opt-In Work Allowlist contacts`}
                onChange={(event) => setWorkAllowlistDraft(event.target.value)}
                onBlur={(event) => {
                  const next = parseLineEntries(event.target.value);
                  setWorkAllowlistDraft(null);
                  if (!stringArraysEqual(next, firewallConfig.workAllowlist)) {
                    patchPrivacyFirewall({ workAllowlist: next });
                  }
                }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {gt`One entry per line (${{ count: workAllowlistCount }} / ${{ max: MAX_PRIVACY_ENTRIES }} entries).`}
            </p>
          </div>
        </SettingsRow>

        <SettingsRow
          id="privacy-firewall-audit"
          title={gt`What did Orbis read today?`}
          description={gt`Inspect recent decisions, blocked senders, and scrubbed secret categories without exposing raw sensitive text.`}
          control={
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canReadAudit || auditLoading}
              onClick={() => void loadAudit()}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden />
              <T>Refresh</T>
            </Button>
          }
        >
          <div className="mt-2 space-y-2 pb-3">
            {auditError ? (
              <p className="text-xs text-destructive" role="status">
                {auditError}
              </p>
            ) : null}
            {auditLoading && auditEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Loading privacy audit log…</T>
              </p>
            ) : auditEntries.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No privacy firewall events recorded today.</T>
              </p>
            ) : (
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {auditEntries.map((entry) => {
                  const formattedTime =
                    formatDateTimeTimestamp(entry.createdAt, timestampFormat) || entry.createdAt;
                  return (
                    <div
                      key={entry.id}
                      className="rounded-lg border border-border/70 bg-muted/20 p-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" size="sm">
                            {resolve(AUDIT_SOURCE_LABELS[entry.source])}
                          </Badge>
                          <Badge variant={auditActionBadgeVariant(entry.action)} size="sm">
                            {resolve(AUDIT_ACTION_LABELS[entry.action])}
                          </Badge>
                          {entry.senderLabel ? (
                            <span className="font-medium text-foreground">{entry.senderLabel}</span>
                          ) : null}
                        </div>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {formattedTime}
                        </span>
                      </div>
                      {entry.summary ? (
                        <p className="mt-1.5 text-xs text-muted-foreground">{entry.summary}</p>
                      ) : null}
                      {entry.redactedCategories.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {entry.redactedCategories.map((category) => (
                            <Badge key={category} variant="secondary" size="sm">
                              {category}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id="calendar-predictions"
        title={gt`Read-Only Calendar & Proactive Predictions`}
        icon={<CalendarClockIcon className="size-4" aria-hidden />}
        headerAction={
          isCalendarDirty && !isReadOnly ? (
            <Button type="button" size="xs" variant="ghost" onClick={resetCalendarAndPredictions}>
              <T>Reset to default</T>
            </Button>
          ) : null
        }
      >
        <SettingsRow
          id="calendar-sync-enabled"
          title={gt`Enable read-only calendar sync`}
          description={gt`Fetch upcoming events from your subscribed ICS/CalDAV feeds for schedule awareness and pre-meeting briefs. Never writes or modifies events.`}
          serverScoped
          settingKeys={["calendar"]}
          status={
            <Badge variant={calendarConfig.enabled ? "info" : "outline"} size="sm">
              {calendarConfig.enabled ? <T>Enabled</T> : <T>Disabled</T>}
            </Badge>
          }
          control={
            <Switch
              checked={calendarConfig.enabled}
              disabled={isReadOnly}
              aria-label={gt`Enable read-only calendar sync`}
              onCheckedChange={(enabled) => patchCalendar({ enabled })}
            />
          }
        />

        <SettingsRow
          id="calendar-feeds"
          title={gt`Subscribed ICS / CalDAV feeds`}
          description={gt`Feed URLs are masked in the UI to protect private query tokens. Up to 12 feeds.`}
          serverScoped
          settingKeys={["calendar"]}
        >
          <div className="mt-2 space-y-3 pb-3">
            {calendarConfig.feeds.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No calendar feeds configured yet.</T>
              </p>
            ) : (
              <div className="space-y-2">
                {calendarConfig.feeds.map((feed) => (
                  <div
                    key={feed.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="truncate text-xs font-medium text-foreground">{feed.name}</p>
                      <p className="truncate font-mono text-2xs text-muted-foreground">
                        {maskUrlQuerySecrets(feed.url)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={feed.enabled}
                        disabled={isReadOnly}
                        aria-label={gt`Enable calendar feed ${{ name: feed.name }}`}
                        onCheckedChange={(enabled) =>
                          patchCalendar({
                            feeds: calendarConfig.feeds.map((candidate) =>
                              candidate.id === feed.id ? { ...candidate, enabled } : candidate,
                            ),
                          })
                        }
                      />
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost-muted"
                        disabled={isReadOnly}
                        aria-label={gt`Remove calendar feed ${{ name: feed.name }}`}
                        onClick={() =>
                          patchCalendar({
                            feeds: calendarConfig.feeds.filter(
                              (candidate) => candidate.id !== feed.id,
                            ),
                          })
                        }
                      >
                        <XIcon className="size-3.5" aria-hidden />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-end">
              <div className="space-y-1">
                <Label htmlFor={feedNameInputId}>
                  <T>Feed name</T>
                </Label>
                <Input
                  id={feedNameInputId}
                  size="sm"
                  value={newFeedName}
                  disabled={isReadOnly || calendarConfig.feeds.length >= MAX_CALENDAR_FEEDS}
                  placeholder={gt`Work Calendar`}
                  onChange={(event) => {
                    setNewFeedName(event.target.value);
                    setFeedFormError(null);
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={feedUrlInputId}>
                  <T>ICS feed URL</T>
                </Label>
                <Input
                  id={feedUrlInputId}
                  size="sm"
                  font="mono"
                  type="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={newFeedUrl}
                  disabled={isReadOnly || calendarConfig.feeds.length >= MAX_CALENDAR_FEEDS}
                  placeholder="https://calendar.example.com/private/basic.ics"
                  onChange={(event) => {
                    setNewFeedUrl(event.target.value);
                    setFeedFormError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleAddFeed();
                    }
                  }}
                />
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isReadOnly || calendarConfig.feeds.length >= MAX_CALENDAR_FEEDS}
                onClick={handleAddFeed}
              >
                <PlusIcon className="size-3.5" aria-hidden />
                <T>Add feed</T>
              </Button>
            </div>
            {feedFormError ? (
              <p className="text-xs text-destructive" role="status">
                {feedFormError}
              </p>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          id="calendar-pre-meeting-brief"
          title={gt`Pre-meeting brief (minutes)`}
          description={gt`How many minutes before a meeting Orbis prepares a brief from matching projects and notes (5–60, default 10).`}
          serverScoped
          settingKeys={["calendar"]}
          resetAction={
            calendarConfig.preMeetingBriefMinutes !==
            DEFAULT_CALENDAR_CONFIG.preMeetingBriefMinutes ? (
              <SettingResetButton
                ariaLabel={gt`Reset pre-meeting brief minutes to default`}
                disabled={isReadOnly}
                onClick={() => {
                  setBriefMinutesDraft(null);
                  patchCalendar({
                    preMeetingBriefMinutes: DEFAULT_CALENDAR_CONFIG.preMeetingBriefMinutes,
                  });
                }}
              />
            ) : null
          }
          control={
            <div className="w-24">
              <Input
                id={briefMinutesInputId}
                size="sm"
                font="mono"
                type="number"
                min={MIN_BRIEF_MINUTES}
                max={MAX_BRIEF_MINUTES}
                value={briefMinutesValue}
                disabled={isReadOnly}
                aria-label={gt`Pre-meeting brief (minutes)`}
                onChange={(event) => setBriefMinutesDraft(event.target.value)}
                onBlur={(event) => {
                  const next = clampInt(
                    event.target.value,
                    calendarConfig.preMeetingBriefMinutes,
                    MIN_BRIEF_MINUTES,
                    MAX_BRIEF_MINUTES,
                  );
                  setBriefMinutesDraft(null);
                  if (next !== calendarConfig.preMeetingBriefMinutes) {
                    patchCalendar({ preMeetingBriefMinutes: next });
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
            </div>
          }
        />

        <SettingsRow
          id="calendar-upcoming"
          title={gt`Upcoming events preview`}
          description={gt`Sync subscribed feeds now or inspect upcoming events matched to your workspace.`}
          status={
            calendarUpcoming?.lastSyncedAt ? (
              <span className="text-xs text-muted-foreground">
                <T>
                  Last synced{" "}
                  <Var>
                    {formatDateTimeTimestamp(calendarUpcoming.lastSyncedAt, timestampFormat) ||
                      calendarUpcoming.lastSyncedAt}
                  </Var>
                </T>
              </span>
            ) : null
          }
          control={
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canRefreshCalendar || isProjectScope || calendarSyncing}
              onClick={() => void handleSyncCalendarNow()}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden />
              <T>Sync now</T>
            </Button>
          }
        >
          <div className="mt-2 space-y-2 pb-3">
            {calendarSyncResult ? (
              <div className="space-y-1 text-xs text-muted-foreground" role="status">
                <p>
                  <T>
                    Synced <Var>{calendarSyncResult.syncedFeeds}</Var> feeds (
                    <Var>{calendarSyncResult.eventCount}</Var> events).
                  </T>
                </p>
                {calendarSyncResult.errors.map((err) => (
                  <p key={err} className="text-destructive">
                    {err}
                  </p>
                ))}
              </div>
            ) : null}
            {calendarError ? (
              <p className="text-xs text-destructive" role="status">
                {calendarError}
              </p>
            ) : null}
            {calendarUpcoming?.briefSummary ? (
              <p className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                {calendarUpcoming.briefSummary}
              </p>
            ) : null}
            {calendarLoading && upcomingEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Loading upcoming events…</T>
              </p>
            ) : upcomingEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No upcoming events in the next 48 hours.</T>
              </p>
            ) : (
              <div className="space-y-1.5">
                {upcomingEvents.slice(0, 6).map((eventItem) => {
                  const startFormatted =
                    formatDateTimeTimestamp(eventItem.startAt, timestampFormat) ||
                    eventItem.startAt;
                  return (
                    <div
                      key={eventItem.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-foreground">{eventItem.title}</span>
                          {eventItem.feedName ? (
                            <Badge variant="outline" size="sm">
                              {eventItem.feedName}
                            </Badge>
                          ) : null}
                          {eventItem.matchedProject ? (
                            <Badge variant="info" size="sm">
                              {eventItem.matchedProject}
                            </Badge>
                          ) : null}
                        </div>
                        {eventItem.location ? (
                          <p className="truncate text-2xs text-muted-foreground">
                            {eventItem.location}
                          </p>
                        ) : null}
                      </div>
                      <span className="font-mono text-2xs text-muted-foreground">
                        {eventItem.allDay ? <T>All day</T> : startFormatted}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </SettingsRow>

        <SettingsRow
          id="predictions-enabled"
          title={gt`Enable proactive predictions`}
          description={gt`Allow Orbis to surface timely nudges for spending spikes, recurring bills, schedule conflicts, pre-meeting briefs, and Obsidian follow-ups.`}
          serverScoped
          settingKeys={["proactivePredictions"]}
          control={
            <Switch
              checked={predictionsConfig.enabled}
              disabled={isReadOnly}
              aria-label={gt`Enable proactive predictions`}
              onCheckedChange={(enabled) => patchPredictions({ enabled })}
            />
          }
        />

        <SettingsRow
          id="predictions-quiet-hours"
          title={gt`Quiet hours`}
          description={gt`Suppress non-urgent Orbis nudges between these 24-hour local times (HH:MM).`}
          serverScoped
          settingKeys={["proactivePredictions"]}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <Label htmlFor={quietStartInputId}>
                  <T>Start</T>
                </Label>
                <div className="w-20">
                  <Input
                    id={quietStartInputId}
                    size="sm"
                    font="mono"
                    type="text"
                    maxLength={5}
                    placeholder="22:00"
                    value={quietStartValue}
                    disabled={isReadOnly}
                    aria-label={gt`Quiet hours start`}
                    aria-invalid={quietHoursError}
                    onChange={(event) => {
                      setQuietStartDraft(event.target.value);
                      setQuietHoursError(false);
                    }}
                    onBlur={(event) => {
                      const next = event.target.value.trim();
                      if (!QUIET_HOURS_PATTERN.test(next)) {
                        setQuietHoursError(true);
                        return;
                      }
                      setQuietHoursError(false);
                      setQuietStartDraft(null);
                      if (next !== predictionsConfig.quietHoursStart) {
                        patchPredictions({ quietHoursStart: next });
                      }
                    }}
                  />
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Label htmlFor={quietEndInputId}>
                  <T>End</T>
                </Label>
                <div className="w-20">
                  <Input
                    id={quietEndInputId}
                    size="sm"
                    font="mono"
                    type="text"
                    maxLength={5}
                    placeholder="07:00"
                    value={quietEndValue}
                    disabled={isReadOnly}
                    aria-label={gt`Quiet hours end`}
                    aria-invalid={quietHoursError}
                    onChange={(event) => {
                      setQuietEndDraft(event.target.value);
                      setQuietHoursError(false);
                    }}
                    onBlur={(event) => {
                      const next = event.target.value.trim();
                      if (!QUIET_HOURS_PATTERN.test(next)) {
                        setQuietHoursError(true);
                        return;
                      }
                      setQuietHoursError(false);
                      setQuietEndDraft(null);
                      if (next !== predictionsConfig.quietHoursEnd) {
                        patchPredictions({ quietHoursEnd: next });
                      }
                    }}
                  />
                </div>
              </div>
            </div>
          }
        >
          {quietHoursError ? (
            <p className="pb-2 text-xs text-destructive" role="status">
              <T>Enter quiet hours in 24-hour HH:MM format (e.g. 22:00 and 07:00).</T>
            </p>
          ) : null}
        </SettingsRow>

        <SettingsRow
          id="predictions-max-nudges"
          title={gt`Max nudges per day`}
          description={gt`Cap daily proactive Orbis notifications (1–20, default 5).`}
          serverScoped
          settingKeys={["proactivePredictions"]}
          resetAction={
            predictionsConfig.maxNudgesPerDay !== DEFAULT_PROACTIVE_PREDICTIONS.maxNudgesPerDay ? (
              <SettingResetButton
                ariaLabel={gt`Reset max nudges per day to default`}
                disabled={isReadOnly}
                onClick={() => {
                  setMaxNudgesDraft(null);
                  patchPredictions({
                    maxNudgesPerDay: DEFAULT_PROACTIVE_PREDICTIONS.maxNudgesPerDay,
                  });
                }}
              />
            ) : null
          }
          control={
            <div className="w-24">
              <Input
                id={maxNudgesInputId}
                size="sm"
                font="mono"
                type="number"
                min={MIN_NUDGES_PER_DAY}
                max={MAX_NUDGES_PER_DAY}
                value={maxNudgesValue}
                disabled={isReadOnly}
                aria-label={gt`Max nudges per day`}
                onChange={(event) => setMaxNudgesDraft(event.target.value)}
                onBlur={(event) => {
                  const next = clampInt(
                    event.target.value,
                    predictionsConfig.maxNudgesPerDay,
                    MIN_NUDGES_PER_DAY,
                    MAX_NUDGES_PER_DAY,
                  );
                  setMaxNudgesDraft(null);
                  if (next !== predictionsConfig.maxNudgesPerDay) {
                    patchPredictions({ maxNudgesPerDay: next });
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.currentTarget.blur();
                  }
                }}
              />
            </div>
          }
        />

        <SettingsRow
          id="predictions-list"
          title={gt`Active Orbis predictions`}
          description={gt`Live proactive nudges generated from your spending trends, calendar, and Obsidian notes.`}
          control={
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canListPredictions || predictionsLoading}
              onClick={() => void loadPredictions()}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden />
              <T>Refresh</T>
            </Button>
          }
        >
          <div className="mt-2 space-y-2 pb-3">
            {predictionsError ? (
              <p className="text-xs text-destructive" role="status">
                {predictionsError}
              </p>
            ) : null}
            {predictionsLoading && predictions.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>Loading active predictions…</T>
              </p>
            ) : predictions.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No active predictions right now.</T>
              </p>
            ) : (
              <div className="space-y-2">
                {predictions.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={item.severity === "warn" ? "warning" : "info"} size="sm">
                          {item.severity === "warn" ? (
                            <BellIcon className="size-3" aria-hidden />
                          ) : (
                            <InfoIcon className="size-3" aria-hidden />
                          )}
                          {item.severity === "warn" ? <T>Warning</T> : <T>Info</T>}
                        </Badge>
                        <Badge variant="outline" size="sm">
                          {resolve(PREDICTION_KIND_LABELS[item.kind])}
                        </Badge>
                        <span className="font-medium text-foreground">{item.title}</span>
                      </div>
                      <p className="text-xs text-muted-foreground">{item.detail}</p>
                      {item.suggestedAction ? (
                        <p className="text-2xs text-foreground/90">
                          <T>
                            Suggested: <Var>{item.suggestedAction}</Var>
                          </T>
                        </p>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={
                        !canDismissPrediction ||
                        isProjectScope ||
                        dismissingPredictionId === item.id
                      }
                      onClick={() => void handleDismissPrediction(item.id)}
                    >
                      <T>Dismiss</T>
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </SettingsRow>
      </SettingsSection>

      <AlertDialog
        open={confirmPurgeOpen}
        onOpenChange={(open) => {
          if (!open) setConfirmPurgeOpen(false);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Purge today's Orbis privacy log?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This permanently deletes today's privacy audit rows and any captured work context
                rows on this environment. This action cannot be undone.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" disabled={purgeBusy} />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              disabled={purgeBusy}
              onClick={() => void handleConfirmPurge()}
            >
              <T>Purge today's log</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
