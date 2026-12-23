import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  ClipboardHandoffItem,
  DailyBriefResult,
  EnvironmentId,
  LifeCaptureAddResult,
  LifeCaptureEntry,
  LifeCaptureKind,
  LifeCapturePeriod,
  LifeCaptureRecapResult,
  TimeTravelRecallResult,
  TimeTravelRecallSource,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppTextInput, AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

type LifeCaptureRouteParams = { readonly environmentId: EnvironmentId };

const ZERO_DECIMAL_CURRENCIES = new Set(["IDR", "JPY", "KRW", "VND"]);

const KIND_LABELS: Readonly<Record<LifeCaptureKind, string | Msg>> = {
  expense: msg("Expense"),
  income: msg("Income"),
  schedule: msg("Schedule"),
  job_update: msg("Job update"),
  idea: msg("Idea"),
  decision: msg("Decision"),
  journal: msg("Journal"),
  unsorted: msg("Unsorted"),
};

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
      // Fallback for non-ISO currency codes below.
    }
  }
  const formatted = new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 2 }).format(amount);
  return code ? `${code} ${formatted}` : formatted;
}

function normalizeConfidencePercent(confidence: number): number {
  const ratio = confidence > 1 ? confidence / 100 : confidence;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

function clientTimeZone(): string | undefined {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone && zone.trim().length > 0 ? zone : undefined;
}

function entryKindTone(kind: LifeCaptureKind, resolve: ReturnType<typeof useMessages>): StatusTone {
  const label = resolve(KIND_LABELS[kind]);
  switch (kind) {
    case "expense":
      return {
        label,
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "income":
      return {
        label,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "schedule":
      return {
        label,
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "idea":
      return {
        label,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "decision":
      return {
        label,
        pillClassName: "bg-primary",
        textClassName: "text-primary-foreground",
      };
    case "job_update":
    case "journal":
    case "unsorted":
      return {
        label,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
  }
}

const RECALL_SOURCE_LABELS: Readonly<Record<TimeTravelRecallSource, string | Msg>> = {
  obsidian_memory: msg("Memory"),
  life_capture: msg("Life"),
  work_context: msg("Work"),
  calendar: msg("Calendar"),
  thread: msg("Thread"),
};

function formatCommandError(
  failure: unknown,
  resolve: ReturnType<typeof useMessages>,
  fallback: string,
): string {
  return (
    (failure instanceof Error
      ? (errorDisplayMessage(failure, resolve) ?? failure.message)
      : null) ?? fallback
  );
}

function recallSourceTone(
  source: TimeTravelRecallSource,
  resolve: ReturnType<typeof useMessages>,
): StatusTone {
  const label = resolve(RECALL_SOURCE_LABELS[source]);
  switch (source) {
    case "obsidian_memory":
      return {
        label,
        pillClassName: "bg-primary",
        textClassName: "text-primary-foreground",
      };
    case "life_capture":
      return {
        label,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "work_context":
      return {
        label,
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "calendar":
      return {
        label,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "thread":
      return {
        label,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
  }
}

export function LifeCaptureSheet({ route }: StaticScreenProps<LifeCaptureRouteParams>) {
  const { environmentId } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();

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
  const canLifeRecall = useAtomValue(serverEnvironment.lifeRecall.permissionAtom(environmentId));
  const canDailyBrief = useAtomValue(serverEnvironment.dailyBrief.permissionAtom(environmentId));
  const canClipboardPush = useAtomValue(
    serverEnvironment.clipboardPush.permissionAtom(environmentId),
  );
  const canClipboardLatest = useAtomValue(
    serverEnvironment.clipboardLatest.permissionAtom(environmentId),
  );

  const runAdd = useAtomCommand(serverEnvironment.lifeCaptureAdd, { reportFailure: false });
  const runRecap = useAtomCommand(serverEnvironment.lifeCaptureRecap, { reportFailure: false });
  const runList = useAtomCommand(serverEnvironment.lifeCaptureList, { reportFailure: false });
  const runUndo = useAtomCommand(serverEnvironment.lifeCaptureUndo, { reportFailure: false });
  const runLifeRecall = useAtomCommand(serverEnvironment.lifeRecall, { reportFailure: false });
  const runDailyBrief = useAtomCommand(serverEnvironment.dailyBrief, { reportFailure: false });
  const runClipboardPush = useAtomCommand(serverEnvironment.clipboardPush, {
    reportFailure: false,
  });
  const runClipboardLatest = useAtomCommand(serverEnvironment.clipboardLatest, {
    reportFailure: false,
  });

  const [captureText, setCaptureText] = useState("");
  const [period, setPeriod] = useState<LifeCapturePeriod>("today");
  const [recap, setRecap] = useState<LifeCaptureRecapResult | null>(null);
  const [fallbackEntries, setFallbackEntries] = useState<ReadonlyArray<LifeCaptureEntry>>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [undoingId, setUndoingId] = useState<string | null>(null);
  const [lastAdded, setLastAdded] = useState<LifeCaptureAddResult | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [recallQuery, setRecallQuery] = useState("");
  const [recallLoading, setRecallLoading] = useState(false);
  const [recallResult, setRecallResult] = useState<TimeTravelRecallResult | null>(null);
  const [recallError, setRecallError] = useState<string | null>(null);

  const [briefLoading, setBriefLoading] = useState(false);
  const [dailyBrief, setDailyBrief] = useState<DailyBriefResult | null>(null);
  const [briefError, setBriefError] = useState<string | null>(null);

  const [clipboardText, setClipboardText] = useState("");
  const [clipboardPushing, setClipboardPushing] = useState(false);
  const [clipboardRefreshing, setClipboardRefreshing] = useState(false);
  const [clipboardLoaded, setClipboardLoaded] = useState(false);
  const [clipboardItems, setClipboardItems] = useState<ReadonlyArray<ClipboardHandoffItem>>([]);
  const [clipboardNotice, setClipboardNotice] = useState<string | null>(null);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [copiedClipboardId, setCopiedClipboardId] = useState<string | null>(null);

  const loadRecap = async (nextPeriod: LifeCapturePeriod) => {
    if ((!canReadRecap && !canListEntries) || loading) return;
    setLoading(true);
    setError(null);

    if (canReadRecap) {
      const result = await runRecap({
        environmentId,
        input: { period: nextPeriod },
      });
      setLoading(false);
      setLoaded(true);
      if (result._tag === "Success") {
        setRecap(result.value);
        return;
      }
      const failure = squashAtomCommandFailure(result);
      setError(
        (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
          gt`Failed to load life recap.`,
      );
      return;
    }

    const listResult = await runList({
      environmentId,
      input: { limit: 25 },
    });
    setLoading(false);
    setLoaded(true);
    if (listResult._tag === "Success") {
      setFallbackEntries(listResult.value.entries);
      return;
    }
    const failure = squashAtomCommandFailure(listResult);
    setError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to load life entries.`,
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads recap and recent entries when sheet opens or period changes
  useEffect(() => {
    if (!canReadRecap && !canListEntries) return;
    let cancelled = false;
    void (async () => {
      if (canReadRecap) {
        const result = await runRecap({
          environmentId,
          input: { period },
        });
        if (cancelled) return;
        setLoaded(true);
        if (result._tag === "Success") {
          setRecap(result.value);
          setError(null);
        } else {
          const failure = squashAtomCommandFailure(result);
          setError(
            (failure instanceof Error
              ? (errorDisplayMessage(failure, m) ?? failure.message)
              : null) ?? gt`Failed to load life recap.`,
          );
        }
        return;
      }

      const listResult = await runList({
        environmentId,
        input: { limit: 25 },
      });
      if (cancelled) return;
      setLoaded(true);
      if (listResult._tag === "Success") {
        setFallbackEntries(listResult.value.entries);
        setError(null);
      } else {
        const failure = squashAtomCommandFailure(listResult);
        setError(
          (failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : null) ?? gt`Failed to load life entries.`,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canListEntries, canReadRecap, environmentId, gt, m, period, runList, runRecap]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads recent cross-device clipboard items when the sheet opens
  useEffect(() => {
    if (!canClipboardLatest) return;
    let cancelled = false;
    void (async () => {
      const result = await runClipboardLatest({
        environmentId,
        input: { limit: 8 },
      });
      if (cancelled) return;
      setClipboardLoaded(true);
      if (result._tag === "Success") {
        setClipboardItems(result.value.items);
        setClipboardError(null);
      } else {
        setClipboardError(
          formatCommandError(
            squashAtomCommandFailure(result),
            m,
            gt`Failed to load clipboard items.`,
          ),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canClipboardLatest, environmentId, gt, m, runClipboardLatest]);

  const handleAddCapture = async () => {
    const trimmed = captureText.trim();
    if (!canAddCapture || submitting || trimmed.length === 0) return;

    setSubmitting(true);
    setError(null);
    setFeedback(null);
    const result = await runAdd({
      environmentId,
      input: {
        text: trimmed,
        source: "mobile",
        timeZone: clientTimeZone(),
      },
    });
    setSubmitting(false);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setCaptureText("");
      setLastAdded(result.value);
      await loadRecap(period);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to capture entry.`,
    );
  };

  const handleUndo = async (entryId: string) => {
    if (!canUndoCapture || undoingId !== null) return;
    setUndoingId(entryId);
    setError(null);
    setFeedback(null);

    const result = await runUndo({
      environmentId,
      input: { id: entryId },
    });
    setUndoingId(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (lastAdded?.entry.id === entryId) {
        setLastAdded(null);
      }
      setFeedback(result.value.message || gt`Capture undone.`);
      await loadRecap(period);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to undo capture.`,
    );
  };

  const handleRecallSearch = async () => {
    const trimmed = recallQuery.trim();
    if (!canLifeRecall || recallLoading || trimmed.length === 0) return;
    setRecallLoading(true);
    setRecallError(null);
    const result = await runLifeRecall({
      environmentId,
      input: { query: trimmed, limit: 10 },
    });
    setRecallLoading(false);
    if (result._tag === "Success") {
      setRecallResult(result.value);
      return;
    }
    setRecallError(
      formatCommandError(squashAtomCommandFailure(result), m, gt`Failed to search Orbis recall.`),
    );
  };

  const handleLoadDailyBrief = async () => {
    if (!canDailyBrief || briefLoading) return;
    setBriefLoading(true);
    setBriefError(null);
    const result = await runDailyBrief({
      environmentId,
      input: { hoursAhead: 24 },
    });
    setBriefLoading(false);
    if (result._tag === "Success") {
      setDailyBrief(result.value);
      return;
    }
    setBriefError(
      formatCommandError(squashAtomCommandFailure(result), m, gt`Failed to generate daily brief.`),
    );
  };

  const handleRefreshClipboard = async () => {
    if (!canClipboardLatest || clipboardRefreshing) return;
    setClipboardRefreshing(true);
    setClipboardError(null);
    setClipboardNotice(null);
    const result = await runClipboardLatest({
      environmentId,
      input: { limit: 8 },
    });
    setClipboardRefreshing(false);
    setClipboardLoaded(true);
    if (result._tag === "Success") {
      setClipboardItems(result.value.items);
      setCopiedClipboardId(null);
      return;
    }
    setClipboardError(
      formatCommandError(squashAtomCommandFailure(result), m, gt`Failed to load clipboard items.`),
    );
  };

  const handlePushClipboard = async () => {
    const trimmed = clipboardText.trim();
    if (!canClipboardPush || clipboardPushing || trimmed.length === 0) return;
    setClipboardPushing(true);
    setClipboardError(null);
    setClipboardNotice(null);
    const result = await runClipboardPush({
      environmentId,
      input: { text: trimmed, sourceDevice: "Mobile" },
    });
    setClipboardPushing(false);
    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const pushedItem = result.value.item;
      setClipboardText("");
      setCopiedClipboardId(null);
      setClipboardLoaded(true);
      setClipboardItems((prev) =>
        [pushedItem, ...prev.filter((item) => item.id !== pushedItem.id)].slice(0, 8),
      );
      setClipboardNotice(
        pushedItem.redactedCategories.length > 0
          ? gt`Pushed to cross-device clipboard with secret redaction.`
          : gt`Pushed to cross-device clipboard.`,
      );
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setClipboardError(
      formatCommandError(squashAtomCommandFailure(result), m, gt`Failed to push clipboard item.`),
    );
  };

  const handleCopyClipboardItem = async (item: ClipboardHandoffItem) => {
    setClipboardError(null);
    const copied = await tryCopyTextWithHaptic(item.text, {
      target: "cross-device clipboard item",
      feedback: "selection",
    });
    if (copied) {
      setCopiedClipboardId(item.id);
      return;
    }
    setClipboardError(gt`Failed to copy clipboard item.`);
  };

  const entries = canReadRecap ? (recap?.recentEntries ?? []) : fallbackEntries;
  const totalsByCurrency = recap?.totalsByCurrency ?? [];

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt`Life & Vault`}
        onClose={() => navigation.goBack()}
        actions={[
          {
            icon: "arrow.clockwise",
            accessibilityLabel: gt`Refresh life recap`,
            disabled: (!canReadRecap && !canListEntries) || loading,
            loading,
            onPress: () => void loadRecap(period),
          },
        ]}
      />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          showsVerticalScrollIndicator={false}
        >
          {error ? <ErrorBanner message={error} /> : null}
          {feedback ? (
            <Notice
              icon="checkmark.circle"
              message={feedback}
              onDismiss={() => setFeedback(null)}
            />
          ) : null}

          <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
            <View className="gap-1">
              <Text textRole="headline" className="font-t3-bold text-foreground">
                <T>Quick capture</T>
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                <T>Log expenses, income, schedules, or notes directly to your Obsidian vault.</T>
              </Text>
            </View>

            <AppTextInput
              value={captureText}
              onChangeText={setCaptureText}
              editable={canAddCapture && !submitting}
              placeholder={gt`beli kopi 35rb, besok jam 10 meeting...`}
              accessibilityLabel={gt`Quick life capture`}
              returnKeyType="send"
              onSubmitEditing={() => void handleAddCapture()}
            />

            <Button
              tone="primary"
              fullWidth
              icon="plus"
              label={submitting ? gt`Capturing…` : gt`Capture`}
              loading={submitting}
              disabled={!canAddCapture || submitting || captureText.trim().length === 0}
              onPress={() => void handleAddCapture()}
            />

            {!canAddCapture ? (
              <Text textRole="footnote" className="text-foreground-muted">
                <T>
                  Operate permission is required to capture or undo entries on this environment.
                </T>
              </Text>
            ) : null}
          </View>

          {lastAdded ? (
            <View className="gap-2.5 rounded-2xl border border-border bg-card p-4">
              <View className="gap-1">
                <Text className="text-sm font-t3-bold text-foreground">{lastAdded.summary}</Text>
                <Text
                  selectable
                  numberOfLines={1}
                  ellipsizeMode="middle"
                  className="font-mono text-xs text-foreground-muted"
                >
                  {lastAdded.entry.obsidianPath}
                </Text>
              </View>
              <View className="flex-row flex-wrap items-center gap-2">
                <Button
                  size="compact"
                  tone="secondary"
                  icon="arrow.uturn.backward"
                  label={gt`Undo`}
                  loading={undoingId === lastAdded.entry.id}
                  disabled={!canUndoCapture || undoingId !== null}
                  onPress={() => void handleUndo(lastAdded.entry.id)}
                />
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Dismiss`}
                  onPress={() => setLastAdded(null)}
                />
              </View>
            </View>
          ) : null}

          <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
            <View className="gap-1">
              <Text textRole="headline" className="font-t3-bold text-foreground">
                <T>Time-Travel Recall</T>
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                <T>Search across Orbis memories, vault entries, calendar events, and threads.</T>
              </Text>
            </View>

            {recallError ? <ErrorBanner message={recallError} /> : null}

            <AppTextInput
              value={recallQuery}
              onChangeText={setRecallQuery}
              editable={canLifeRecall && !recallLoading}
              placeholder={gt`Search past notes, events, or decisions…`}
              accessibilityLabel={gt`Time-Travel Recall query`}
              returnKeyType="search"
              maxLength={200}
              onSubmitEditing={() => void handleRecallSearch()}
            />

            <Button
              size="compact"
              tone="secondary"
              fullWidth
              icon="magnifyingglass"
              label={recallLoading ? gt`Searching…` : gt`Search`}
              loading={recallLoading}
              disabled={!canLifeRecall || recallLoading || recallQuery.trim().length === 0}
              onPress={() => void handleRecallSearch()}
            />

            {!canLifeRecall ? (
              <Text textRole="footnote" className="text-foreground-muted">
                <T>Read permission is required to search Orbis recall.</T>
              </Text>
            ) : null}

            {recallResult ? (
              <View className="gap-2 pt-1">
                <Text textRole="caption" className="text-foreground-muted">
                  {gt`${plural(
                    { count: recallResult.hits.length },
                    {
                      one: part`${{ count: recallResult.hits.length }} match`,
                      other: part`${{ count: recallResult.hits.length }} matches`,
                    },
                  )} · ${{ elapsedMs: recallResult.elapsedMs }} ms`}
                </Text>

                {recallResult.hits.length === 0 ? (
                  <View className="rounded-xl border border-border bg-card p-3">
                    <Text textRole="footnote" className="text-foreground-muted">
                      <T>
                        No matching records found for “<Var>{recallResult.query}</Var>”.
                      </T>
                    </Text>
                  </View>
                ) : (
                  recallResult.hits.map((hit) => {
                    const sourceTone = recallSourceTone(hit.source, m);
                    return (
                      <View
                        key={hit.id}
                        className="gap-1.5 rounded-xl border border-border bg-card p-3"
                      >
                        <View className="flex-row items-start justify-between gap-2">
                          <Text
                            numberOfLines={2}
                            className="min-w-0 flex-1 text-sm font-t3-bold text-foreground"
                          >
                            {hit.title}
                          </Text>
                          <StatusPill {...sourceTone} size="compact" />
                        </View>
                        {hit.snippet.trim().length > 0 ? (
                          <Text
                            numberOfLines={3}
                            textRole="footnote"
                            className="text-foreground-secondary"
                          >
                            {hit.snippet}
                          </Text>
                        ) : null}
                        {hit.reference ? (
                          <Text
                            selectable
                            numberOfLines={1}
                            ellipsizeMode="middle"
                            className="font-mono text-2xs text-foreground-muted"
                          >
                            {hit.reference}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })
                )}
              </View>
            ) : null}
          </View>

          <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
            <View className="gap-1">
              <Text textRole="headline" className="font-t3-bold text-foreground">
                <T>30s Daily Brief</T>
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                <T>Generate a quick Orbis spoken briefing for the next 24 hours.</T>
              </Text>
            </View>

            {briefError ? <ErrorBanner message={briefError} /> : null}

            <Button
              size="compact"
              tone="secondary"
              fullWidth
              icon="sun.max"
              label={briefLoading ? gt`Preparing brief…` : gt`Daily brief`}
              loading={briefLoading}
              disabled={!canDailyBrief || briefLoading}
              onPress={() => void handleLoadDailyBrief()}
            />

            {!canDailyBrief ? (
              <Text textRole="footnote" className="text-foreground-muted">
                <T>Read permission is required to generate a daily brief.</T>
              </Text>
            ) : null}

            {dailyBrief ? (
              <View className="gap-2.5 rounded-xl border border-border bg-card p-3">
                <View className="flex-row flex-wrap items-center gap-2">
                  <StatusPill
                    size="compact"
                    pillClassName="bg-update"
                    textClassName="text-update-foreground"
                    label={gt`${plural(
                      { count: dailyBrief.upcomingEventCount },
                      {
                        one: part`${{ count: dailyBrief.upcomingEventCount }} event`,
                        other: part`${{ count: dailyBrief.upcomingEventCount }} events`,
                      },
                    )}`}
                  />
                  <StatusPill
                    size="compact"
                    pillClassName={dailyBrief.activeAlertCount > 0 ? "bg-warning" : "bg-subtle"}
                    textClassName={
                      dailyBrief.activeAlertCount > 0
                        ? "text-warning-foreground"
                        : "text-foreground-secondary"
                    }
                    label={gt`${plural(
                      { count: dailyBrief.activeAlertCount },
                      {
                        one: part`${{ count: dailyBrief.activeAlertCount }} alert`,
                        other: part`${{ count: dailyBrief.activeAlertCount }} alerts`,
                      },
                    )}`}
                  />
                </View>
                <Text selectable textRole="footnote" className="text-foreground">
                  {dailyBrief.spokenText}
                </Text>
              </View>
            ) : null}
          </View>

          <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
            <View className="gap-1">
              <Text textRole="headline" className="font-t3-bold text-foreground">
                <T>Cross-Device Clipboard</T>
              </Text>
              <Text textRole="footnote" className="text-foreground-muted">
                <T>Hand off snippets between Orbis devices. Secrets are scrubbed automatically.</T>
              </Text>
            </View>

            {clipboardError ? <ErrorBanner message={clipboardError} /> : null}
            {clipboardNotice ? (
              <Notice
                icon="checkmark.circle"
                message={clipboardNotice}
                onDismiss={() => setClipboardNotice(null)}
              />
            ) : null}

            <AppTextInput
              value={clipboardText}
              onChangeText={setClipboardText}
              editable={canClipboardPush && !clipboardPushing}
              placeholder={gt`Paste or type text to send to another device…`}
              accessibilityLabel={gt`Cross-device clipboard text`}
              returnKeyType="send"
              maxLength={32_000}
              onSubmitEditing={() => void handlePushClipboard()}
            />

            <View className="flex-row flex-wrap items-center gap-2">
              <Button
                size="compact"
                tone="secondary"
                icon="tray.and.arrow.up"
                label={clipboardPushing ? gt`Pushing…` : gt`Push`}
                loading={clipboardPushing}
                disabled={
                  !canClipboardPush || clipboardPushing || clipboardText.trim().length === 0
                }
                onPress={() => void handlePushClipboard()}
              />
              <Button
                size="compact"
                tone="secondary"
                icon="arrow.clockwise"
                label={clipboardRefreshing ? gt`Refreshing…` : gt`Refresh`}
                loading={clipboardRefreshing}
                disabled={!canClipboardLatest || clipboardRefreshing}
                onPress={() => void handleRefreshClipboard()}
              />
            </View>

            {!canClipboardPush ? (
              <Text textRole="footnote" className="text-foreground-muted">
                <T>Operate permission is required to push clipboard items.</T>
              </Text>
            ) : null}

            {canClipboardLatest ? (
              !clipboardLoaded ? (
                <View className="py-4">
                  <AppActivityIndicator />
                </View>
              ) : clipboardItems.length === 0 ? (
                <View className="rounded-xl border border-border bg-card p-3">
                  <Text textRole="footnote" className="text-foreground-muted">
                    <T>No cross-device clipboard items yet.</T>
                  </Text>
                </View>
              ) : (
                <View className="gap-2">
                  {clipboardItems.map((item) => {
                    const isCopied = copiedClipboardId === item.id;
                    return (
                      <RowPressable
                        key={item.id}
                        accessibilityRole="button"
                        accessibilityLabel={gt`Copy clipboard item from ${{ device: item.sourceDevice }}`}
                        accessibilityHint={gt`Copies this snippet to your device clipboard`}
                        onPress={() => void handleCopyClipboardItem(item)}
                        className="gap-2 rounded-xl border border-border bg-card p-3"
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <Text
                            textRole="caption"
                            className="font-t3-bold text-foreground-secondary"
                          >
                            {item.sourceDevice}
                          </Text>
                          {isCopied ? (
                            <StatusPill
                              size="compact"
                              pillClassName="bg-adaptive-emerald-500-a12-a16"
                              textClassName="text-adaptive-emerald-700-300"
                              label={gt`Copied`}
                            />
                          ) : (
                            <View className="flex-row items-center gap-1">
                              <SymbolView
                                name="doc.on.doc"
                                size={13}
                                tintColorClassName="accent-icon-muted"
                              />
                              <Text textRole="caption" className="text-foreground-muted">
                                <T>Tap to copy</T>
                              </Text>
                            </View>
                          )}
                        </View>
                        <Text
                          numberOfLines={3}
                          textRole="footnote"
                          className="font-mono text-foreground"
                        >
                          {item.text}
                        </Text>
                        {item.redactedCategories.length > 0 ? (
                          <View className="flex-row flex-wrap items-center gap-1.5">
                            <Text textRole="caption" className="text-warning-foreground">
                              <T>Redacted:</T>
                            </Text>
                            {item.redactedCategories.map((category) => (
                              <StatusPill
                                key={category}
                                size="compact"
                                pillClassName="bg-warning"
                                textClassName="text-warning-foreground"
                                label={category}
                              />
                            ))}
                          </View>
                        ) : null}
                      </RowPressable>
                    );
                  })}
                </View>
              )
            ) : null}
          </View>

          {!canReadRecap && !canListEntries ? (
            <EmptyState
              variant="plain"
              title={gt`Permission required`}
              detail={gt`This connection cannot read life capture entries on this environment.`}
            />
          ) : (
            <>
              <SegmentedControl
                variant="card"
                size="compact"
                selected={period}
                onSelect={(next) => setPeriod(next)}
                options={[
                  { value: "today", label: gt`Today` },
                  { value: "week", label: gt`Week` },
                  { value: "month", label: gt`Month` },
                  {
                    value: "all",
                    label: gt({ context: "time period filter, all time" })`All`,
                  },
                ]}
              />

              {!loaded && totalsByCurrency.length === 0 && entries.length === 0 ? (
                <View className="py-10">
                  <AppActivityIndicator />
                </View>
              ) : (
                <>
                  {canReadRecap ? (
                    <View className="gap-2.5">
                      <Text textRole="footnote" className="px-1 font-t3-bold text-foreground-muted">
                        <T>Totals by currency</T>
                      </Text>
                      {totalsByCurrency.length === 0 ? (
                        <View className="rounded-2xl border border-border bg-grouped-card p-4">
                          <Text textRole="footnote" className="text-foreground-muted">
                            <T>No financial entries recorded in this period.</T>
                          </Text>
                        </View>
                      ) : (
                        totalsByCurrency.map((item) => (
                          <View
                            key={item.currency}
                            className="gap-3 rounded-2xl border border-border bg-grouped-card p-4"
                          >
                            <View className="flex-row items-center justify-between gap-2">
                              <Text className="font-mono text-base font-t3-bold text-foreground">
                                {item.currency}
                              </Text>
                              <Text textRole="footnote" className="text-foreground-muted">
                                {gt`${plural(
                                  { count: item.count },
                                  {
                                    one: part`${{ count: item.count }} entry`,
                                    other: part`${{ count: item.count }} entries`,
                                  },
                                )}`}
                              </Text>
                            </View>
                            <View className="flex-row gap-3">
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text textRole="caption" className="text-foreground-muted">
                                  <T>Income</T>
                                </Text>
                                <Text
                                  numberOfLines={1}
                                  className="font-mono text-xs font-t3-bold text-adaptive-emerald-700-300"
                                >
                                  {formatLifeAmount(item.income, item.currency, locale)}
                                </Text>
                              </View>
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text textRole="caption" className="text-foreground-muted">
                                  <T>Expense</T>
                                </Text>
                                <Text
                                  numberOfLines={1}
                                  className="font-mono text-xs font-t3-bold text-danger-foreground"
                                >
                                  {formatLifeAmount(item.expense, item.currency, locale)}
                                </Text>
                              </View>
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text textRole="caption" className="text-foreground-muted">
                                  <T>Net</T>
                                </Text>
                                <Text
                                  numberOfLines={1}
                                  className={
                                    item.net >= 0
                                      ? "font-mono text-xs font-t3-bold text-adaptive-emerald-700-300"
                                      : "font-mono text-xs font-t3-bold text-danger-foreground"
                                  }
                                >
                                  {formatLifeAmount(item.net, item.currency, locale)}
                                </Text>
                              </View>
                            </View>
                          </View>
                        ))
                      )}
                    </View>
                  ) : null}

                  <View className="gap-2.5">
                    <Text textRole="footnote" className="px-1 font-t3-bold text-foreground-muted">
                      <T>Recent entries</T>
                    </Text>
                    {entries.length === 0 ? (
                      <EmptyState
                        variant="plain"
                        title={gt`No recent entries`}
                        detail={gt`Captured expenses, schedules, and notes will appear here with 1-tap undo.`}
                      />
                    ) : (
                      entries.map((entry) => {
                        const kindTone = entryKindTone(entry.kind, m);
                        const confidencePct = normalizeConfidencePercent(entry.confidence);
                        const isLowConfidence = confidencePct < 75;
                        const isUndone = entry.undoneAt !== null;

                        return (
                          <View
                            key={entry.id}
                            className="gap-2.5 rounded-2xl border border-border bg-grouped-card p-4"
                          >
                            <View className="flex-row items-start justify-between gap-2">
                              <View className="min-w-0 flex-1 gap-1">
                                <Text className="text-base font-t3-bold text-foreground">
                                  {entry.title}
                                </Text>
                                {entry.amount !== null ? (
                                  <Text className="font-mono text-sm font-t3-bold text-foreground">
                                    {formatLifeAmount(entry.amount, entry.currency, locale)}
                                  </Text>
                                ) : null}
                              </View>
                              <StatusPill {...kindTone} size="compact" />
                            </View>

                            {entry.category || entry.projectName || isLowConfidence || isUndone ? (
                              <View className="flex-row flex-wrap items-center gap-2">
                                {entry.projectName ? (
                                  <Text textRole="caption" className="text-foreground-secondary">
                                    {entry.projectName}
                                  </Text>
                                ) : null}
                                {entry.category ? (
                                  <Text textRole="caption" className="text-foreground-muted">
                                    {entry.category}
                                  </Text>
                                ) : null}
                                {isLowConfidence ? (
                                  <Text textRole="caption" className="text-warning-foreground">
                                    <T>
                                      Low confidence (<Var>{confidencePct}</Var>%)
                                    </T>
                                  </Text>
                                ) : null}
                                {isUndone ? (
                                  <Text textRole="caption" className="text-foreground-muted">
                                    <T>Undone</T>
                                  </Text>
                                ) : null}
                              </View>
                            ) : null}

                            <Text
                              selectable
                              numberOfLines={1}
                              ellipsizeMode="middle"
                              className="font-mono text-xs text-foreground-muted"
                            >
                              {entry.obsidianPath}
                            </Text>

                            <View className="flex-row items-center pt-1">
                              <Button
                                size="compact"
                                tone="secondary"
                                icon="arrow.uturn.backward"
                                label={gt`Undo`}
                                accessibilityLabel={gt`Undo capture: ${{ title: entry.title }}`}
                                loading={undoingId === entry.id}
                                disabled={!canUndoCapture || isUndone || undoingId !== null}
                                onPress={() => void handleUndo(entry.id)}
                              />
                            </View>
                          </View>
                        );
                      })
                    )}
                  </View>
                </>
              )}
            </>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
