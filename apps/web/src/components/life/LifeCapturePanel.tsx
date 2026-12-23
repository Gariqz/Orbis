import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type ClipboardHandoffItem,
  type DailyBriefResult,
  type EnvironmentId,
  type LifeCaptureAddResult,
  type LifeCaptureCategoryTotal,
  type LifeCaptureEntry,
  type LifeCaptureKind,
  type LifeCapturePeriod,
  type LifeCaptureRecapResult,
  type ProactivePredictionItem,
  type TimeTravelRecallResult,
  type TimeTravelRecallSource,
  type TimestampFormat,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useLocale, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  AudioLinesIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClipboardIcon,
  CopyIcon,
  FolderIcon,
  HistoryIcon,
  NotebookPenIcon,
  ReceiptIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  ShieldAlertIcon,
  SunIcon,
  TagIcon,
  Undo2Icon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { openOrbisVoiceOrb } from "../voice/OrbisVoiceOrbOverlay";

const PERIOD_OPTIONS: ReadonlyArray<{
  readonly value: LifeCapturePeriod;
  readonly label: string | Msg;
}> = [
  { value: "today", label: msg("Today") },
  { value: "week", label: msg("This Week") },
  { value: "month", label: msg("This Month") },
  { value: "all", label: msg({ context: "time period filter, all time" })`All` },
];

const KIND_OPTIONS: ReadonlyArray<{
  readonly value: LifeCaptureKind;
  readonly label: string | Msg;
}> = [
  { value: "expense", label: msg("Expense") },
  { value: "income", label: msg("Income") },
  { value: "schedule", label: msg("Schedule") },
  { value: "job_update", label: msg("Job update") },
  { value: "idea", label: msg("Idea") },
  { value: "decision", label: msg("Decision") },
  { value: "journal", label: msg("Journal") },
  { value: "unsorted", label: msg("Unsorted") },
];

const KIND_LABEL_BY_VALUE: Readonly<Record<LifeCaptureKind, string | Msg>> = {
  expense: msg("Expense"),
  income: msg("Income"),
  schedule: msg("Schedule"),
  job_update: msg("Job update"),
  idea: msg("Idea"),
  decision: msg("Decision"),
  journal: msg("Journal"),
  unsorted: msg("Unsorted"),
};

const RECALL_SOURCE_LABEL_BY_VALUE: Readonly<Record<TimeTravelRecallSource, string | Msg>> = {
  obsidian_memory: msg("Obsidian"),
  life_capture: msg({ context: "recall source badge for personal life notes" })`Life`,
  work_context: msg({ context: "recall source badge for work context" })`Work`,
  calendar: msg("Calendar"),
  thread: msg("Thread"),
};

function recallSourceBadgeVariant(
  source: TimeTravelRecallSource,
): "default" | "secondary" | "outline" | "info" | "success" | "warning" | "error" {
  switch (source) {
    case "obsidian_memory":
      return "secondary";
    case "life_capture":
      return "success";
    case "work_context":
      return "info";
    case "calendar":
      return "warning";
    case "thread":
      return "outline";
  }
}

function extractCommandErrorMessage(failure: unknown, fallback: string): string {
  if (failure instanceof Error) {
    return thrownErrorMessage(failure, m) ?? failure.message;
  }
  return fallback;
}

const ZERO_DECIMAL_CURRENCIES = new Set(["IDR", "JPY", "KRW", "VND"]);

function formatLifeAmount(amount: number, currency: string | null, locale: string): string {
  const intlLocale = locale === "en" ? undefined : locale;
  const code = currency?.trim().toUpperCase();
  if (code && /^[A-Z]{3}$/.test(code)) {
    const maximumFractionDigits = ZERO_DECIMAL_CURRENCIES.has(code) ? 0 : 2;
    try {
      return new Intl.NumberFormat(intlLocale, {
        style: "currency",
        currency: code,
        maximumFractionDigits,
      }).format(amount);
    } catch {
      // Fallback for non-ISO codes below.
    }
  }
  const formatted = new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 2 }).format(amount);
  return code ? `${code} ${formatted}` : formatted;
}

function kindBadgeVariant(
  kind: LifeCaptureKind,
): "default" | "secondary" | "outline" | "info" | "success" | "warning" | "error" {
  switch (kind) {
    case "expense":
      return "error";
    case "income":
      return "success";
    case "schedule":
      return "info";
    case "job_update":
      return "secondary";
    case "idea":
      return "warning";
    case "decision":
      return "default";
    case "journal":
    case "unsorted":
      return "outline";
  }
}

function normalizeConfidencePercent(confidence: number): number {
  const ratio = confidence > 1 ? confidence / 100 : confidence;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

function maxCategoryTotalByCurrency(
  categories: ReadonlyArray<LifeCaptureCategoryTotal>,
): ReadonlyMap<string, number> {
  const maxima = new Map<string, number>();
  for (const item of categories) {
    const current = maxima.get(item.currency) ?? 0;
    if (item.total > current) {
      maxima.set(item.currency, item.total);
    }
  }
  return maxima;
}

function clientTimeZone(): string | undefined {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone && zone.trim().length > 0 ? zone : undefined;
}

export function LifeCapturePanel({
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
        id="life-vault"
        title={gt`Life & Vault`}
        icon={<NotebookPenIcon className="size-4" aria-hidden />}
      >
        <SettingsRow
          title={gt`Life capture unavailable`}
          description={gt`Connect an environment to capture expenses, income, schedules, and notes into your Obsidian vault.`}
        />
      </SettingsSection>
    );
  }

  return <LifeCapturePanelContent environmentId={resolvedEnvironmentId} />;
}

function LifeCapturePanelContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const clientSettings = useClientSettings();
  const timestampFormat = clientSettings.timestampFormat;
  const sectionId = useId();
  const periodTabListRef = useRef<HTMLDivElement | null>(null);

  const canReadRecap = useAtomValue(
    serverEnvironment.lifeCaptureRecap.permissionAtom(environmentId),
  );
  const canListEntries = useAtomValue(
    serverEnvironment.lifeCaptureList.permissionAtom(environmentId),
  );
  const canAddCapture = useAtomValue(
    serverEnvironment.lifeCaptureAdd.permissionAtom(environmentId),
  );
  const canUndoCapture = useAtomValue(
    serverEnvironment.lifeCaptureUndo.permissionAtom(environmentId),
  );
  const canMoveCapture = useAtomValue(
    serverEnvironment.lifeCaptureMove.permissionAtom(environmentId),
  );

  const runAdd = useAtomCommand(serverEnvironment.lifeCaptureAdd, { reportFailure: false });
  const runRecap = useAtomCommand(serverEnvironment.lifeCaptureRecap, { reportFailure: false });
  const runList = useAtomCommand(serverEnvironment.lifeCaptureList, { reportFailure: false });
  const runUndo = useAtomCommand(serverEnvironment.lifeCaptureUndo, { reportFailure: false });
  const runMove = useAtomCommand(serverEnvironment.lifeCaptureMove, { reportFailure: false });

  const [captureText, setCaptureText] = useState("");
  const [period, setPeriod] = useState<LifeCapturePeriod>("today");
  const [kindFilter, setKindFilter] = useState<LifeCaptureKind | "all">("all");
  const [recap, setRecap] = useState<LifeCaptureRecapResult | null>(null);
  const [filteredEntries, setFilteredEntries] = useState<ReadonlyArray<LifeCaptureEntry> | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [categoryDraft, setCategoryDraft] = useState("");
  const [lastAdded, setLastAdded] = useState<LifeCaptureAddResult | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadData = async (nextPeriod: LifeCapturePeriod, nextKind: LifeCaptureKind | "all") => {
    if (!canReadRecap && !canListEntries) return;
    setLoading(true);
    setErrorMessage(null);

    if (canReadRecap) {
      const recapResult = await runRecap({
        environmentId,
        input: { period: nextPeriod },
      });
      if (recapResult._tag === "Success") {
        setRecap(recapResult.value);
      } else {
        const failure = squashAtomCommandFailure(recapResult);
        setErrorMessage(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load life recap.`,
        );
      }
    }

    if (canListEntries && (nextKind !== "all" || !canReadRecap)) {
      const listResult = await runList({
        environmentId,
        input: {
          limit: 40,
          ...(nextKind !== "all" ? { kind: nextKind } : {}),
        },
      });
      if (listResult._tag === "Success") {
        setFilteredEntries(listResult.value.entries);
      } else {
        const failure = squashAtomCommandFailure(listResult);
        setErrorMessage(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load life entries.`,
        );
      }
    } else if (nextKind === "all") {
      setFilteredEntries(null);
    }

    setLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads recap and filtered entries when environment, period, or kind filter changes
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!canReadRecap && !canListEntries) return;
      setLoading(true);
      if (canReadRecap) {
        const recapResult = await runRecap({
          environmentId,
          input: { period },
        });
        if (cancelled) return;
        if (recapResult._tag === "Success") {
          setRecap(recapResult.value);
          setErrorMessage(null);
        } else {
          const failure = squashAtomCommandFailure(recapResult);
          setErrorMessage(
            (failure instanceof Error
              ? (thrownErrorMessage(failure, m) ?? failure.message)
              : null) ?? gt`Failed to load life recap.`,
          );
        }
      }
      if (canListEntries && (kindFilter !== "all" || !canReadRecap)) {
        const listResult = await runList({
          environmentId,
          input: {
            limit: 40,
            ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
          },
        });
        if (cancelled) return;
        if (listResult._tag === "Success") {
          setFilteredEntries(listResult.value.entries);
        }
      } else if (kindFilter === "all") {
        setFilteredEntries(null);
      }
      if (!cancelled) {
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canListEntries, canReadRecap, environmentId, gt, kindFilter, period, runList, runRecap]);

  const handleCaptureSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = captureText.trim();
    if (!canAddCapture || submitting || trimmed.length === 0) return;

    setSubmitting(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    const result = await runAdd({
      environmentId,
      input: {
        text: trimmed,
        source: "web",
        timeZone: clientTimeZone(),
      },
    });
    setSubmitting(false);

    if (result._tag === "Success") {
      setCaptureText("");
      setLastAdded(result.value);
      await loadData(period, kindFilter);
      return;
    }

    const failure = squashAtomCommandFailure(result);
    setErrorMessage(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to capture entry.`,
    );
  };

  const handleUndo = async (entryId: string) => {
    if (!canUndoCapture || undoingId !== null) return;
    setUndoingId(entryId);
    setErrorMessage(null);
    setNoticeMessage(null);

    const result = await runUndo({
      environmentId,
      input: { id: entryId },
    });
    setUndoingId(null);

    if (result._tag === "Success") {
      if (lastAdded?.entry.id === entryId) {
        setLastAdded(null);
      }
      setNoticeMessage(result.value.message || gt`Capture undone.`);
      await loadData(period, kindFilter);
      return;
    }

    const failure = squashAtomCommandFailure(result);
    setErrorMessage(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to undo capture.`,
    );
  };

  const handleMove = async (
    entry: LifeCaptureEntry,
    patch: {
      readonly targetKind?: LifeCaptureKind;
      readonly targetCategory?: string | null;
    },
  ) => {
    if (!canMoveCapture || movingId !== null) return;
    setMovingId(entry.id);
    setErrorMessage(null);
    setNoticeMessage(null);

    const result = await runMove({
      environmentId,
      input: {
        id: entry.id,
        ...(patch.targetKind !== undefined ? { targetKind: patch.targetKind } : {}),
        ...(patch.targetCategory !== undefined ? { targetCategory: patch.targetCategory } : {}),
      },
    });
    setMovingId(null);

    if (result._tag === "Success") {
      setEditingCategoryId(null);
      setCategoryDraft("");
      if (lastAdded?.entry.id === entry.id) {
        setLastAdded({
          ...lastAdded,
          entry: result.value.entry,
        });
      }
      setNoticeMessage(gt`Updated entry in ${{ path: result.value.entry.obsidianPath }}.`);
      await loadData(period, kindFilter);
      return;
    }

    const failure = squashAtomCommandFailure(result);
    setErrorMessage(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to move entry.`,
    );
  };

  const focusPeriodByIndex = (nextIndex: number) => {
    const nextOption = PERIOD_OPTIONS[nextIndex];
    if (!nextOption) return;
    setPeriod(nextOption.value);
    const buttons = periodTabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons?.[nextIndex]?.focus();
  };

  const displayedEntries: ReadonlyArray<LifeCaptureEntry> =
    kindFilter === "all" && canReadRecap
      ? (recap?.recentEntries ?? [])
      : (filteredEntries ?? recap?.recentEntries ?? []);

  const topCategories = recap?.topExpenseCategories ?? [];
  const categoryMaxima = maxCategoryTotalByCurrency(topCategories);
  const upcomingSchedules = recap?.upcomingSchedules ?? [];
  const totalsByCurrency = recap?.totalsByCurrency ?? [];

  return (
    <div className="space-y-8">
      <SettingsSection
        id="life-quick-capture"
        title={gt`Quick capture`}
        icon={<NotebookPenIcon className="size-4" aria-hidden />}
        headerAction={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={loading || (!canReadRecap && !canListEntries)}
            onClick={() => void loadData(period, kindFilter)}
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            <T>Refresh</T>
          </Button>
        }
      >
        <SettingsRow
          id="life-capture-composer"
          title={gt`Capture to Obsidian Vault`}
          description={gt`Log expenses, income, schedules, ideas, or notes in natural language.`}
          serverScoped
        >
          <div className="space-y-3 pb-3">
            <form onSubmit={(event) => void handleCaptureSubmit(event)} className="flex gap-2">
              <div className="min-w-0 flex-1">
                <Input
                  id={`${sectionId}-capture-input`}
                  aria-label={gt`Quick life capture`}
                  value={captureText}
                  disabled={!canAddCapture || submitting}
                  placeholder={gt`beli kopi 35rb, besok jam 10 meeting, gajian 5jt...`}
                  onChange={(event) => setCaptureText(event.target.value)}
                />
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={!canAddCapture || submitting || captureText.trim().length === 0}
              >
                <SendIcon className="size-3.5" aria-hidden />
                {submitting ? <T>Capturing…</T> : <T>Capture</T>}
              </Button>
            </form>

            {!canAddCapture ? (
              <p className="text-xs text-muted-foreground">
                <T>Operate permission is required to add, undo, or reclassify vault entries.</T>
              </p>
            ) : null}

            {errorMessage ? (
              <Alert variant="error" size="compact">
                <AlertTriangleIcon aria-hidden />
                <AlertTitle>
                  <T>Capture error</T>
                </AlertTitle>
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            ) : null}

            {lastAdded ? (
              <Alert
                variant={lastAdded.needsConfirmation ? "warning" : "success"}
                size="compact"
                controlAlignment="first-line"
              >
                <CheckCircle2Icon aria-hidden />
                <AlertTitle>{lastAdded.summary}</AlertTitle>
                <AlertDescription>
                  <span className="font-mono text-2xs">{lastAdded.entry.obsidianPath}</span>
                  {lastAdded.createdReminderId ? (
                    <span className="ml-2 text-2xs">
                      <T>Reminder scheduled</T>
                    </span>
                  ) : null}
                </AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!canUndoCapture || undoingId === lastAdded.entry.id}
                    onClick={() => void handleUndo(lastAdded.entry.id)}
                  >
                    <Undo2Icon className="size-3" aria-hidden />
                    <T>Undo</T>
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Dismiss capture confirmation`}
                    onClick={() => setLastAdded(null)}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}

            {noticeMessage ? (
              <Alert variant="info" size="compact">
                <AlertDescription>{noticeMessage}</AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Dismiss notice`}
                    onClick={() => setNoticeMessage(null)}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}
          </div>
        </SettingsRow>
      </SettingsSection>

      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            ref={periodTabListRef}
            role="tablist"
            aria-label={gt`Recap period`}
            className="inline-flex flex-wrap gap-1 rounded-xl border border-border bg-muted/40 p-1"
          >
            {PERIOD_OPTIONS.map((option, index) => {
              const isSelected = period === option.value;
              return (
                <button
                  key={option.value}
                  id={`${sectionId}-period-${option.value}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  onClick={() => setPeriod(option.value)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowRight") {
                      event.preventDefault();
                      focusPeriodByIndex((index + 1) % PERIOD_OPTIONS.length);
                    } else if (event.key === "ArrowLeft") {
                      event.preventDefault();
                      focusPeriodByIndex(
                        (index - 1 + PERIOD_OPTIONS.length) % PERIOD_OPTIONS.length,
                      );
                    } else if (event.key === "Home") {
                      event.preventDefault();
                      focusPeriodByIndex(0);
                    } else if (event.key === "End") {
                      event.preventDefault();
                      focusPeriodByIndex(PERIOD_OPTIONS.length - 1);
                    }
                  }}
                  className={cn(
                    "inline-flex cursor-pointer items-center rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    isSelected
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
                  )}
                >
                  {resolve(option.label)}
                </button>
              );
            })}
          </div>

          {recap ? (
            <span className="font-mono text-2xs text-muted-foreground">
              {recap.dateFrom} – {recap.dateTo}
            </span>
          ) : null}
        </div>

        <SettingsSection
          id="life-totals"
          title={gt`Totals by currency`}
          icon={<WalletIcon className="size-4" aria-hidden />}
        >
          <div className="p-3 sm:p-4">
            {!canReadRecap ? (
              <p className="text-xs text-muted-foreground">
                <T>Read permission is required to view life recap totals.</T>
              </p>
            ) : totalsByCurrency.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {loading ? (
                  <T>Loading period totals…</T>
                ) : (
                  <T>No financial entries recorded in this period.</T>
                )}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {totalsByCurrency.map((item) => (
                  <div
                    key={item.currency}
                    className="space-y-3 rounded-xl border border-border/70 bg-card/60 p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-foreground">
                        {item.currency}
                      </span>
                      <Badge variant="secondary" size="sm">
                        {gt`${plural(
                          { count: item.count },
                          {
                            one: part`${{ count: item.count }} entry`,
                            other: part`${{ count: item.count }} entries`,
                          },
                        )}`}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-2xs text-muted-foreground">
                          <T>Income</T>
                        </p>
                        <p className="truncate font-mono text-xs font-medium tabular-nums text-success-foreground">
                          {formatLifeAmount(item.income, item.currency, locale)}
                        </p>
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-2xs text-muted-foreground">
                          <T>Expense</T>
                        </p>
                        <p className="truncate font-mono text-xs font-medium tabular-nums text-destructive-foreground">
                          {formatLifeAmount(item.expense, item.currency, locale)}
                        </p>
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-2xs text-muted-foreground">
                          <T>Net</T>
                        </p>
                        <p
                          className={cn(
                            "truncate font-mono text-xs font-semibold tabular-nums",
                            item.net >= 0
                              ? "text-success-foreground"
                              : "text-destructive-foreground",
                          )}
                        >
                          {formatLifeAmount(item.net, item.currency, locale)}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </SettingsSection>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <SettingsSection
            id="life-top-categories"
            title={gt`Top expense categories`}
            icon={<TagIcon className="size-4" aria-hidden />}
          >
            <div className="space-y-3 p-3 sm:p-4">
              {topCategories.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No expense categories in this period.</T>
                </p>
              ) : (
                topCategories.map((cat) => {
                  const maxTotal = categoryMaxima.get(cat.currency) ?? cat.total;
                  const sharePct =
                    maxTotal > 0 ? Math.max(4, Math.round((cat.total / maxTotal) * 100)) : 0;
                  return (
                    <div key={`${cat.currency}:${cat.category}`} className="space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">
                            {cat.category}
                          </span>
                          <span className="text-2xs text-muted-foreground tabular-nums">
                            ({cat.count})
                          </span>
                        </div>
                        <span className="shrink-0 font-mono font-medium tabular-nums text-foreground">
                          {formatLifeAmount(cat.total, cat.currency, locale)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary/80"
                          style={{ width: `${sharePct}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </SettingsSection>

          <SettingsSection
            id="life-upcoming-schedules"
            title={gt`Upcoming schedules`}
            icon={<CalendarClockIcon className="size-4" aria-hidden />}
          >
            <div className="divide-y divide-border/50">
              {upcomingSchedules.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground sm:p-4">
                  <T>No upcoming schedules in this period.</T>
                </p>
              ) : (
                upcomingSchedules.map((schedule) => (
                  <div key={schedule.id} className="space-y-1 p-3 sm:p-4">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium text-foreground">{schedule.title}</p>
                      {schedule.dueAt ? (
                        <Badge variant="info" size="sm">
                          {formatDateTimeTimestamp(schedule.dueAt, timestampFormat)}
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                      {schedule.projectName ? (
                        <span className="inline-flex items-center gap-1">
                          <FolderIcon className="size-3" aria-hidden />
                          {schedule.projectName}
                        </span>
                      ) : null}
                      <span className="truncate font-mono">{schedule.obsidianPath}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </SettingsSection>
        </div>

        <SettingsSection
          id="life-recent-entries"
          title={gt`Recent entries`}
          icon={<NotebookPenIcon className="size-4" aria-hidden />}
          headerAction={
            <div className="w-36">
              <Select
                value={kindFilter}
                onValueChange={(nextValue) => {
                  if (nextValue) {
                    setKindFilter(nextValue as LifeCaptureKind | "all");
                  }
                }}
              >
                <SelectTrigger size="compact" aria-label={gt`Filter entries by kind`}>
                  <SelectValue>
                    {kindFilter === "all"
                      ? gt`All kinds`
                      : resolve(KIND_LABEL_BY_VALUE[kindFilter])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="all">
                    <T>All kinds</T>
                  </SelectItem>
                  {KIND_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {resolve(opt.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          }
        >
          <div className="divide-y divide-border/50">
            {displayedEntries.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground sm:p-4">
                {loading ? (
                  <T>Loading recent entries…</T>
                ) : (
                  <T>No life entries recorded yet. Try capturing one above.</T>
                )}
              </p>
            ) : (
              displayedEntries.map((entry) => {
                const confidencePct = normalizeConfidencePercent(entry.confidence);
                const isLowConfidence = confidencePct < 75;
                const isUndone = entry.undoneAt !== null;
                const isEditingCategory = editingCategoryId === entry.id;

                return (
                  <div key={entry.id} className="space-y-2.5 p-3 sm:p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant={kindBadgeVariant(entry.kind)} size="sm">
                            {resolve(KIND_LABEL_BY_VALUE[entry.kind])}
                          </Badge>
                          {entry.projectName ? (
                            <Badge variant="outline" size="sm">
                              <FolderIcon className="size-2.5" aria-hidden />
                              {entry.projectName}
                            </Badge>
                          ) : null}
                          {entry.category ? (
                            <Badge variant="secondary" size="sm">
                              {entry.category}
                            </Badge>
                          ) : null}
                          {isLowConfidence ? (
                            <Badge variant="warning" size="sm">
                              <T>
                                Low confidence (<Var>{confidencePct}</Var>%)
                              </T>
                            </Badge>
                          ) : null}
                          {isUndone ? (
                            <Badge variant="outline" size="sm">
                              <T>Undone</T>
                            </Badge>
                          ) : null}
                        </div>

                        <p className="text-sm font-medium text-foreground">{entry.title}</p>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
                          <span className="truncate font-mono">{entry.obsidianPath}</span>
                          <span>{formatDateTimeTimestamp(entry.createdAt, timestampFormat)}</span>
                        </div>
                      </div>

                      {entry.amount !== null ? (
                        <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-foreground">
                          {formatLifeAmount(entry.amount, entry.currency, locale)}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="w-36">
                        <Select
                          value={entry.kind}
                          disabled={!canMoveCapture || isUndone || movingId === entry.id}
                          onValueChange={(nextKind) => {
                            if (nextKind && nextKind !== entry.kind) {
                              void handleMove(entry, {
                                targetKind: nextKind as LifeCaptureKind,
                              });
                            }
                          }}
                        >
                          <SelectTrigger
                            size="compact"
                            aria-label={gt`Move entry kind for ${{ title: entry.title }}`}
                          >
                            <SelectValue>
                              {gt`Move: ${{ kind: resolve(KIND_LABEL_BY_VALUE[entry.kind]) }}`}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {KIND_OPTIONS.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {resolve(opt.label)}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>

                      <Button
                        type="button"
                        size="compact"
                        variant="ghost"
                        disabled={!canMoveCapture || isUndone || movingId === entry.id}
                        onClick={() => {
                          if (isEditingCategory) {
                            setEditingCategoryId(null);
                            setCategoryDraft("");
                          } else {
                            setEditingCategoryId(entry.id);
                            setCategoryDraft(entry.category ?? "");
                          }
                        }}
                      >
                        <TagIcon className="size-3" aria-hidden />
                        <T>Category</T>
                      </Button>

                      <Button
                        type="button"
                        size="compact"
                        variant="outline"
                        disabled={!canUndoCapture || isUndone || undoingId === entry.id}
                        aria-label={gt`Undo capture: ${{ title: entry.title }}`}
                        onClick={() => void handleUndo(entry.id)}
                      >
                        <Undo2Icon className="size-3" aria-hidden />
                        {undoingId === entry.id ? <T>Undoing…</T> : <T>Undo</T>}
                      </Button>
                    </div>

                    {isEditingCategory ? (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          const trimmed = categoryDraft.trim();
                          void handleMove(entry, {
                            targetCategory: trimmed.length > 0 ? trimmed : null,
                          });
                        }}
                        className="flex flex-wrap items-center gap-2 pt-1"
                      >
                        <div className="min-w-44 flex-1 sm:max-w-64">
                          <Input
                            size="compact"
                            aria-label={gt`Category for ${{ title: entry.title }}`}
                            value={categoryDraft}
                            placeholder={gt`e.g. food, transport, work`}
                            onChange={(event) => setCategoryDraft(event.target.value)}
                          />
                        </div>
                        <Button
                          type="submit"
                          size="compact"
                          disabled={!canMoveCapture || movingId === entry.id}
                        >
                          <T>Save</T>
                        </Button>
                        <Button
                          type="button"
                          size="compact"
                          variant="ghost"
                          onClick={() => {
                            setEditingCategoryId(null);
                            setCategoryDraft("");
                          }}
                        >
                          <T>Cancel</T>
                        </Button>
                      </form>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </SettingsSection>
      </div>

      <TimeTravelRecallSection environmentId={environmentId} timestampFormat={timestampFormat} />

      <DailyBriefSection
        environmentId={environmentId}
        timestampFormat={timestampFormat}
        onBillPaidCaptureCreated={() => void loadData(period, kindFilter)}
      />

      <ClipboardHandoffSection environmentId={environmentId} timestampFormat={timestampFormat} />
    </div>
  );
}

function TimeTravelRecallSection({
  environmentId,
  timestampFormat,
}: {
  readonly environmentId: EnvironmentId;
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const inputId = useId();
  const canRecall = useAtomValue(serverEnvironment.lifeRecall.permissionAtom(environmentId));
  const runRecall = useAtomCommand(serverEnvironment.lifeRecall, { reportFailure: false });

  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<TimeTravelRecallResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSearch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!canRecall || loading || trimmed.length === 0) return;

    setLoading(true);
    setErrorMessage(null);
    const response = await runRecall({
      environmentId,
      input: { query: trimmed, limit: 15 },
    });
    setLoading(false);

    if (response._tag === "Success") {
      setResult(response.value);
      return;
    }

    setErrorMessage(
      extractCommandErrorMessage(
        squashAtomCommandFailure(response),
        gt`Failed to search time-travel recall.`,
      ),
    );
  };

  return (
    <SettingsSection
      id="life-recall"
      title={gt`Time-travel recall`}
      icon={<HistoryIcon className="size-4" aria-hidden />}
      headerAction={
        result ? (
          <Badge variant="secondary" size="sm">
            <T>
              <Var>{result.elapsedMs}</Var> ms
            </T>
          </Badge>
        ) : undefined
      }
    >
      <div className="space-y-3 p-3 sm:p-4">
        <form
          onSubmit={(event) => void handleSearch(event)}
          className="flex flex-wrap gap-2 sm:flex-nowrap"
        >
          <div className="min-w-0 flex-1">
            <Input
              id={inputId}
              type="search"
              aria-label={gt`Search across Obsidian, life captures, work, calendar, and threads`}
              value={query}
              disabled={!canRecall || loading}
              placeholder={gt`Search past notes, expenses, work context, calendar, threads…`}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={!canRecall || loading || query.trim().length === 0}
          >
            <SearchIcon className="size-3.5" aria-hidden />
            {loading ? <T>Searching…</T> : <T>Search</T>}
          </Button>
        </form>

        {!canRecall ? (
          <p className="text-xs text-muted-foreground">
            <T>Read permission is required to search time-travel recall.</T>
          </p>
        ) : null}

        {errorMessage ? (
          <Alert variant="error" size="compact">
            <AlertTriangleIcon aria-hidden />
            <AlertTitle>
              <T>Recall error</T>
            </AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}
      </div>

      {result ? (
        <div className="divide-y divide-border/50 border-t border-border/50">
          {result.hits.length === 0 ? (
            <p className="p-3 text-xs text-muted-foreground sm:p-4">
              <T>
                No matching records found for “<Var>{result.query}</Var>”.
              </T>
            </p>
          ) : (
            result.hits.map((hit) => (
              <div key={`${hit.source}:${hit.id}`} className="space-y-1.5 p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Badge variant={recallSourceBadgeVariant(hit.source)} size="sm">
                      {resolve(RECALL_SOURCE_LABEL_BY_VALUE[hit.source])}
                    </Badge>
                    {hit.reference ? (
                      <span className="truncate font-mono text-2xs text-muted-foreground">
                        {hit.reference}
                      </span>
                    ) : null}
                  </div>
                  {hit.timestamp ? (
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {formatDateTimeTimestamp(hit.timestamp, timestampFormat)}
                    </span>
                  ) : null}
                </div>
                <p className="text-sm font-medium text-foreground">{hit.title}</p>
                {hit.snippet ? (
                  <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                    {hit.snippet}
                  </p>
                ) : null}
              </div>
            ))
          )}
        </div>
      ) : null}
    </SettingsSection>
  );
}

function DailyBriefSection({
  environmentId,
  timestampFormat,
  onBillPaidCaptureCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly timestampFormat: TimestampFormat;
  readonly onBillPaidCaptureCreated: () => void;
}) {
  const gt = useGT();
  const canDailyBrief = useAtomValue(serverEnvironment.dailyBrief.permissionAtom(environmentId));
  const canListPredictions = useAtomValue(
    serverEnvironment.predictionsList.permissionAtom(environmentId),
  );
  const canMarkPaid = useAtomValue(
    serverEnvironment.predictionsMarkPaid.permissionAtom(environmentId),
  );
  const canDismiss = useAtomValue(
    serverEnvironment.predictionsDismiss.permissionAtom(environmentId),
  );

  const runDailyBrief = useAtomCommand(serverEnvironment.dailyBrief, { reportFailure: false });
  const runPredictionsList = useAtomCommand(serverEnvironment.predictionsList, {
    reportFailure: false,
  });
  const runMarkPaid = useAtomCommand(serverEnvironment.predictionsMarkPaid, {
    reportFailure: false,
  });
  const runDismiss = useAtomCommand(serverEnvironment.predictionsDismiss, {
    reportFailure: false,
  });

  const [briefLoading, setBriefLoading] = useState(false);
  const [brief, setBrief] = useState<DailyBriefResult | null>(null);
  const [briefError, setBriefError] = useState<string | null>(null);

  const [billsLoading, setBillsLoading] = useState(false);
  const [bills, setBills] = useState<ReadonlyArray<ProactivePredictionItem>>([]);
  const [billsError, setBillsError] = useState<string | null>(null);
  const [billsNotice, setBillsNotice] = useState<string | null>(null);
  const [actingBillId, setActingBillId] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads active recurring bill predictions when environment or read permission changes
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!canListPredictions) {
        setBills([]);
        return;
      }
      setBillsLoading(true);
      const response = await runPredictionsList({
        environmentId,
        input: { limit: 15 },
      });
      if (cancelled) return;
      setBillsLoading(false);
      if (response._tag === "Success") {
        setBills(
          response.value.items.filter(
            (item) => item.kind === "recurring_bill" && item.dismissedAt === null,
          ),
        );
        setBillsError(null);
      } else {
        setBillsError(
          extractCommandErrorMessage(
            squashAtomCommandFailure(response),
            gt`Failed to load recurring bills.`,
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canListPredictions, environmentId, gt, runPredictionsList]);

  const handleGenerateBrief = async () => {
    if (!canDailyBrief || briefLoading) return;
    setBriefLoading(true);
    setBriefError(null);
    const response = await runDailyBrief({
      environmentId,
      input: { hoursAhead: 24 },
    });
    setBriefLoading(false);
    if (response._tag === "Success") {
      setBrief(response.value);
      return;
    }
    setBriefError(
      extractCommandErrorMessage(
        squashAtomCommandFailure(response),
        gt`Failed to generate daily brief.`,
      ),
    );
  };

  const handleRefreshBills = async () => {
    if (!canListPredictions || billsLoading) return;
    setBillsLoading(true);
    setBillsError(null);
    const response = await runPredictionsList({
      environmentId,
      input: { limit: 15 },
    });
    setBillsLoading(false);
    if (response._tag === "Success") {
      setBills(
        response.value.items.filter(
          (item) => item.kind === "recurring_bill" && item.dismissedAt === null,
        ),
      );
      return;
    }
    setBillsError(
      extractCommandErrorMessage(
        squashAtomCommandFailure(response),
        gt`Failed to load recurring bills.`,
      ),
    );
  };

  const handleMarkPaid = async (bill: ProactivePredictionItem) => {
    if (!canMarkPaid || actingBillId !== null) return;
    setActingBillId(bill.id);
    setBillsError(null);
    setBillsNotice(null);
    const response = await runMarkPaid({
      environmentId,
      input: { predictionId: bill.id, title: bill.title },
    });
    setActingBillId(null);

    if (response._tag === "Success") {
      setBills((prev) => prev.filter((item) => item.id !== bill.id));
      setBillsNotice(response.value.message || gt`Marked bill as paid.`);
      if (response.value.captureId !== null) {
        onBillPaidCaptureCreated();
      }
      return;
    }

    setBillsError(
      extractCommandErrorMessage(
        squashAtomCommandFailure(response),
        gt`Failed to mark bill as paid.`,
      ),
    );
  };

  const handleDismissBill = async (bill: ProactivePredictionItem) => {
    if (!canDismiss || actingBillId !== null) return;
    setActingBillId(bill.id);
    setBillsError(null);
    setBillsNotice(null);
    const response = await runDismiss({
      environmentId,
      input: { id: bill.id },
    });
    setActingBillId(null);

    if (response._tag === "Success") {
      setBills((prev) => prev.filter((item) => item.id !== bill.id));
      setBillsNotice(gt`Dismissed recurring bill reminder.`);
      return;
    }

    setBillsError(
      extractCommandErrorMessage(
        squashAtomCommandFailure(response),
        gt`Failed to dismiss recurring bill.`,
      ),
    );
  };

  return (
    <SettingsSection
      id="daily-brief"
      title={gt`30s daily brief & recurring bills`}
      icon={<SunIcon className="size-4" aria-hidden />}
    >
      <div className="space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            <T>
              Generate a concise 24-hour spoken brief or launch Orbis Live for hands-free voice
              mode.
            </T>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={!canDailyBrief || briefLoading}
              onClick={() => void handleGenerateBrief()}
            >
              <SunIcon className="size-3.5" aria-hidden />
              {briefLoading ? <T>Generating…</T> : <T>Generate brief</T>}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => openOrbisVoiceOrb()}>
              <AudioLinesIcon className="size-3.5" aria-hidden />
              <T>Open Orbis Live</T>
            </Button>
          </div>
        </div>

        {!canDailyBrief ? (
          <p className="text-xs text-muted-foreground">
            <T>Read permission is required to generate the daily brief.</T>
          </p>
        ) : null}

        {briefError ? (
          <Alert variant="error" size="compact">
            <AlertTriangleIcon aria-hidden />
            <AlertTitle>
              <T>Brief error</T>
            </AlertTitle>
            <AlertDescription>{briefError}</AlertDescription>
          </Alert>
        ) : null}

        {brief ? (
          <div className="space-y-2.5 rounded-xl border border-border/70 bg-card/60 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="info" size="sm">
                  {gt`${plural(
                    { count: brief.upcomingEventCount },
                    {
                      one: part`${{ count: brief.upcomingEventCount }} upcoming event`,
                      other: part`${{ count: brief.upcomingEventCount }} upcoming events`,
                    },
                  )}`}
                </Badge>
                <Badge variant={brief.activeAlertCount > 0 ? "warning" : "secondary"} size="sm">
                  {gt`${plural(
                    { count: brief.activeAlertCount },
                    {
                      one: part`${{ count: brief.activeAlertCount }} active alert`,
                      other: part`${{ count: brief.activeAlertCount }} active alerts`,
                    },
                  )}`}
                </Badge>
              </div>
              <span className="text-2xs text-muted-foreground">
                {formatDateTimeTimestamp(brief.generatedAt, timestampFormat)}
              </span>
            </div>
            <p className="whitespace-pre-wrap text-xs leading-relaxed text-foreground">
              {brief.spokenText}
            </p>
          </div>
        ) : null}
      </div>

      <div className="border-t border-border/50">
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
          <div className="flex items-center gap-2">
            <ReceiptIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <h3 className="text-xs font-semibold text-foreground">
              <T>Recurring bills</T>
            </h3>
            <Badge variant="secondary" size="sm">
              {bills.length}
            </Badge>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!canListPredictions || billsLoading}
            onClick={() => void handleRefreshBills()}
          >
            <RefreshCwIcon className="size-3.5" aria-hidden />
            <T>Refresh</T>
          </Button>
        </div>

        {billsError ? (
          <div className="px-3 pb-2.5 sm:px-4">
            <Alert variant="error" size="compact">
              <AlertTriangleIcon aria-hidden />
              <AlertDescription>{billsError}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        {billsNotice ? (
          <div className="px-3 pb-2.5 sm:px-4">
            <Alert variant="info" size="compact">
              <AlertDescription>{billsNotice}</AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Dismiss bill notice`}
                  onClick={() => setBillsNotice(null)}
                >
                  <XIcon aria-hidden />
                </Button>
              </AlertAction>
            </Alert>
          </div>
        ) : null}

        <div className="divide-y divide-border/50">
          {!canListPredictions ? (
            <p className="px-3 pb-3 text-xs text-muted-foreground sm:px-4">
              <T>Read permission is required to view recurring bills.</T>
            </p>
          ) : bills.length === 0 ? (
            <p className="px-3 pb-3 text-xs text-muted-foreground sm:px-4">
              {billsLoading ? (
                <T>Loading recurring bills…</T>
              ) : (
                <T>No recurring bill reminders right now.</T>
              )}
            </p>
          ) : (
            bills.map((bill) => (
              <div
                key={bill.id}
                className="flex flex-wrap items-start justify-between gap-3 p-3 sm:p-4"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-sm font-medium text-foreground">{bill.title}</p>
                    {bill.severity === "warn" ? (
                      <Badge variant="warning" size="sm">
                        <T>Due soon</T>
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">{bill.detail}</p>
                  <p className="text-2xs text-muted-foreground">
                    {formatDateTimeTimestamp(bill.createdAt, timestampFormat)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="compact"
                    disabled={!canMarkPaid || actingBillId === bill.id}
                    onClick={() => void handleMarkPaid(bill)}
                  >
                    <CheckIcon className="size-3" aria-hidden />
                    {actingBillId === bill.id ? <T>Saving…</T> : <T>Mark paid</T>}
                  </Button>
                  <Button
                    type="button"
                    size="compact"
                    variant="ghost"
                    disabled={!canDismiss || actingBillId === bill.id}
                    aria-label={gt`Dismiss recurring bill: ${{ title: bill.title }}`}
                    onClick={() => void handleDismissBill(bill)}
                  >
                    <XIcon className="size-3" aria-hidden />
                    <T>Dismiss</T>
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </SettingsSection>
  );
}

function ClipboardHandoffSection({
  environmentId,
  timestampFormat,
}: {
  readonly environmentId: EnvironmentId;
  readonly timestampFormat: TimestampFormat;
}) {
  const gt = useGT();
  const inputId = useId();
  const copyTimerRef = useRef<number | null>(null);

  const canPush = useAtomValue(serverEnvironment.clipboardPush.permissionAtom(environmentId));
  const canReadLatest = useAtomValue(
    serverEnvironment.clipboardLatest.permissionAtom(environmentId),
  );

  const runPush = useAtomCommand(serverEnvironment.clipboardPush, { reportFailure: false });
  const runLatest = useAtomCommand(serverEnvironment.clipboardLatest, { reportFailure: false });

  const [draft, setDraft] = useState("");
  const [pushing, setPushing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<ReadonlyArray<ClipboardHandoffItem>>([]);
  const [lastRedactedCategories, setLastRedactedCategories] = useState<ReadonlyArray<string>>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the copied-indicator timeout on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads active ephemeral clipboard items when environment or read permission changes
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!canReadLatest) {
        setItems([]);
        return;
      }
      setLoading(true);
      const response = await runLatest({
        environmentId,
        input: { limit: 10 },
      });
      if (cancelled) return;
      setLoading(false);
      if (response._tag === "Success") {
        setItems(response.value.items);
        setErrorMessage(null);
      } else {
        setErrorMessage(
          extractCommandErrorMessage(
            squashAtomCommandFailure(response),
            gt`Failed to load clipboard items.`,
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canReadLatest, environmentId, gt, runLatest]);

  const handleRefresh = async () => {
    if (!canReadLatest || loading) return;
    setLoading(true);
    setErrorMessage(null);
    const response = await runLatest({
      environmentId,
      input: { limit: 10 },
    });
    setLoading(false);
    if (response._tag === "Success") {
      setItems(response.value.items);
      return;
    }
    setErrorMessage(
      extractCommandErrorMessage(
        squashAtomCommandFailure(response),
        gt`Failed to load clipboard items.`,
      ),
    );
  };

  const handlePush = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!canPush || pushing || trimmed.length === 0) return;

    setPushing(true);
    setErrorMessage(null);
    const response = await runPush({
      environmentId,
      input: { text: trimmed },
    });
    setPushing(false);

    if (response._tag === "Success") {
      const pushedItem = response.value.item;
      setDraft("");
      setLastRedactedCategories(pushedItem.redactedCategories);
      setItems((prev) =>
        [pushedItem, ...prev.filter((item) => item.id !== pushedItem.id)].slice(0, 10),
      );
      if (canReadLatest) {
        void handleRefresh();
      }
      return;
    }

    setErrorMessage(
      extractCommandErrorMessage(
        squashAtomCommandFailure(response),
        gt`Failed to push clipboard item.`,
      ),
    );
  };

  const handleCopy = (item: ClipboardHandoffItem) => {
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setErrorMessage(gt`Clipboard access is unavailable in this browser.`);
      return;
    }

    void navigator.clipboard.writeText(item.text).then(
      () => {
        setErrorMessage(null);
        setCopiedId(item.id);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedId((current) => (current === item.id ? null : current));
        }, 2000);
      },
      () => {
        setErrorMessage(gt`Failed to copy to clipboard.`);
      },
    );
  };

  return (
    <SettingsSection
      id="clipboard-handoff"
      title={gt`Cross-device clipboard handoff`}
      icon={<ClipboardIcon className="size-4" aria-hidden />}
      headerAction={
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={!canReadLatest || loading}
          onClick={() => void handleRefresh()}
        >
          <RefreshCwIcon className="size-3.5" aria-hidden />
          <T>Refresh</T>
        </Button>
      }
    >
      <div className="space-y-3 p-3 sm:p-4">
        <p className="text-xs text-muted-foreground">
          <T>RAM-only 15-minute TTL. Auto-scrubs OTPs, passwords, and API keys before handoff.</T>
        </p>

        <form
          onSubmit={(event) => void handlePush(event)}
          className="flex flex-wrap gap-2 sm:flex-nowrap"
        >
          <div className="min-w-0 flex-1">
            <Input
              id={inputId}
              aria-label={gt`Clipboard text to hand off`}
              value={draft}
              disabled={!canPush || pushing}
              placeholder={gt`Paste text, links, or commands to share across devices…`}
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={!canPush || pushing || draft.trim().length === 0}
          >
            <SendIcon className="size-3.5" aria-hidden />
            {pushing ? <T>Pushing…</T> : <T>Push</T>}
          </Button>
        </form>

        {!canPush ? (
          <p className="text-xs text-muted-foreground">
            <T>Operate permission is required to push clipboard items.</T>
          </p>
        ) : null}

        {lastRedactedCategories.length > 0 ? (
          <Alert variant="warning" size="compact">
            <ShieldAlertIcon aria-hidden />
            <AlertTitle>
              <T>Sensitive data scrubbed before handoff</T>
            </AlertTitle>
            <AlertDescription>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {lastRedactedCategories.map((category) => (
                  <Badge key={category} variant="warning" size="sm">
                    {category}
                  </Badge>
                ))}
              </div>
            </AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Dismiss scrub notice`}
                onClick={() => setLastRedactedCategories([])}
              >
                <XIcon aria-hidden />
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {errorMessage ? (
          <Alert variant="error" size="compact">
            <AlertTriangleIcon aria-hidden />
            <AlertTitle>
              <T>Clipboard error</T>
            </AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}
      </div>

      <div className="divide-y divide-border/50 border-t border-border/50">
        {!canReadLatest ? (
          <p className="p-3 text-xs text-muted-foreground sm:p-4">
            <T>Read permission is required to view shared clipboard items.</T>
          </p>
        ) : items.length === 0 ? (
          <p className="p-3 text-xs text-muted-foreground sm:p-4">
            {loading ? (
              <T>Loading clipboard items…</T>
            ) : (
              <T>No active clipboard items right now.</T>
            )}
          </p>
        ) : (
          items.map((item) => (
            <div key={item.id} className="space-y-2 p-3 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" size="sm">
                    {item.sourceDevice}
                  </Badge>
                  {item.redactedCategories.map((category) => (
                    <Badge key={category} variant="warning" size="sm">
                      <ShieldAlertIcon className="size-2.5" aria-hidden />
                      <T>
                        Scrubbed: <Var>{category}</Var>
                      </T>
                    </Badge>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-2xs text-muted-foreground">
                    <T>
                      Expires <Var>{formatDateTimeTimestamp(item.expiresAt, timestampFormat)}</Var>
                    </T>
                  </span>
                  <Button
                    type="button"
                    size="compact"
                    variant="outline"
                    aria-label={gt`Copy clipboard item from ${{ device: item.sourceDevice }}`}
                    onClick={() => handleCopy(item)}
                  >
                    {copiedId === item.id ? (
                      <>
                        <CheckIcon className="size-3" aria-hidden />
                        <T>Copied</T>
                      </>
                    ) : (
                      <>
                        <CopyIcon className="size-3" aria-hidden />
                        <T>Copy</T>
                      </>
                    )}
                  </Button>
                </div>
              </div>
              <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-muted/30 p-2.5 font-mono text-xs text-foreground">
                {item.text}
              </pre>
            </div>
          ))
        )}
      </div>
    </SettingsSection>
  );
}
