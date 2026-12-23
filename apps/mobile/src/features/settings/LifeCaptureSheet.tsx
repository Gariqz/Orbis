import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  LifeCaptureAddResult,
  LifeCaptureEntry,
  LifeCaptureKind,
  LifeCapturePeriod,
  LifeCaptureRecapResult,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppTextInput, AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useFormattingLocale } from "../../i18n/formattingLocale";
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

  const runAdd = useAtomCommand(serverEnvironment.lifeCaptureAdd, { reportFailure: false });
  const runRecap = useAtomCommand(serverEnvironment.lifeCaptureRecap, { reportFailure: false });
  const runList = useAtomCommand(serverEnvironment.lifeCaptureList, { reportFailure: false });
  const runUndo = useAtomCommand(serverEnvironment.lifeCaptureUndo, { reportFailure: false });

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
