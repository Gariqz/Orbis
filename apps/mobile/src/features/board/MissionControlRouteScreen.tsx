import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  deriveMissionControlBoard,
  MISSION_CONTROL_LANES,
  type MissionControlCard,
  type MissionControlLane,
  type MissionControlStatusReason,
  type MissionControlVerificationStatus,
} from "@t3tools/client-runtime/state/mission-control";
import { formatWorkingDurationLabel } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  resolveEnvironmentMachineKind,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { RelativeTime } from "../../components/RelativeTime";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { useDelegatedUnderParent, useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

const EMPTY_PENDING_REQUESTS_ATOM = Atom.make<PendingThreadRequests | null>(null).pipe(
  Atom.withLabel("mobile-mission-control:empty-pending-requests"),
);

const LANE_DOT_CLASS: Readonly<Record<MissionControlLane, string>> = {
  input_needed: "bg-warning-foreground",
  running: "bg-update-foreground",
  verifying: "bg-primary",
  needs_review: "bg-warning-foreground",
  ready_to_merge: "bg-adaptive-emerald-700-300",
};

function laneTitle(lane: MissionControlLane, gt: ReturnType<typeof useGT>): string {
  switch (lane) {
    case "input_needed":
      return gt`Input Needed`;
    case "running":
      return gt`Running`;
    case "verifying":
      return gt`Verifying`;
    case "needs_review":
      return gt`Needs Review`;
    case "ready_to_merge":
      return gt`Ready`;
  }
}

function laneEmptyDetail(lane: MissionControlLane, gt: ReturnType<typeof useGT>): string {
  switch (lane) {
    case "input_needed":
      return gt`No threads are waiting for approvals, answers, or failed run recovery.`;
    case "running":
      return gt`No active agent runs are executing right now.`;
    case "verifying":
      return gt`No threads are currently running verification checks.`;
    case "needs_review":
      return gt`No completed threads or diffs are awaiting review.`;
    case "ready_to_merge":
      return gt`Threads with passing checks and settled work appear here.`;
  }
}

function statusReasonLabel(
  reason: MissionControlStatusReason,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "approval_needed":
      return gt`Approval needed`;
    case "user_input_needed":
      return gt`Awaiting input`;
    case "subagent_approval":
      return gt`Child approval`;
    case "subagent_input":
      return gt`Child input`;
    case "guest_request":
      return gt`Guest request`;
    case "plan_ready":
      return gt`Plan ready`;
    case "blocked_wait":
      return gt`Blocked`;
    case "limit_reached":
      return gt`Limit reached`;
    case "run_failed":
      return gt`Run failed`;
    case "offline":
      return gt`Offline`;
    case "verifying_running":
      return gt`Checks running`;
    case "verifying_retryable_failed":
      return gt`Check failed (retry)`;
    case "verifying_failed":
      return gt`Check failed`;
    case "agent_running":
      return gt`Working`;
    case "changes_requested":
      return gt`Changes requested`;
    case "review_required":
      return gt`Review requested`;
    case "conflicting":
      return gt`Merge conflict`;
    case "needs_review":
      return gt`Needs review`;
    case "checks_passed":
      return gt`Checks passed`;
    case "ready_to_merge":
      return gt`Ready`;
  }
}

function laneStatusTone(
  lane: MissionControlLane,
  reason: MissionControlStatusReason,
  gt: ReturnType<typeof useGT>,
): StatusTone {
  const label = statusReasonLabel(reason, gt);
  switch (lane) {
    case "input_needed":
      return {
        label,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "running":
      return {
        label,
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "verifying":
      return {
        label,
        pillClassName: reason === "verifying_running" ? "bg-update" : "bg-warning",
        textClassName:
          reason === "verifying_running" ? "text-update-foreground" : "text-warning-foreground",
      };
    case "needs_review":
      return {
        label,
        pillClassName: reason === "conflicting" ? "bg-danger" : "bg-subtle",
        textClassName:
          reason === "conflicting" ? "text-danger-foreground" : "text-foreground-secondary",
      };
    case "ready_to_merge":
      return {
        label,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
  }
}

function verificationTone(
  status: MissionControlVerificationStatus,
  checksCount: number | null,
  gt: ReturnType<typeof useGT>,
): StatusTone | null {
  switch (status) {
    case "running":
      return {
        label:
          checksCount !== null && checksCount > 0
            ? gt`Checks (${{ count: checksCount }})`
            : gt`Verifying`,
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "retryable_failed":
      return {
        label: gt`Retry check`,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "failed":
      return {
        label: gt`Checks failed`,
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "passed":
      return {
        label:
          checksCount !== null && checksCount > 0
            ? gt`Passed (${{ count: checksCount }})`
            : gt`Checks passed`,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "none":
      return null;
  }
}

function MissionControlCardRow({
  card,
  onOpenThread,
  onApproved,
  onApprovalError,
}: {
  readonly card: MissionControlCard;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
  readonly onApproved: (title: string) => void;
  readonly onApprovalError: (message: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(card.environmentId, AuthOrchestrationOperateScope);
  const respondToApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const [respondingRequestId, setRespondingRequestId] = useState<RuntimeRequestId | null>(null);

  const shouldReadDetailRequests = card.pendingApproval === null && card.thread.hasPendingApprovals;
  const detailRequests = useAtomValue(
    shouldReadDetailRequests
      ? environmentThreadDetails.pendingRequestsAtom(card.threadRef)
      : EMPTY_PENDING_REQUESTS_ATOM,
  );

  const liveApproval = detailRequests?.approvals[0] ?? null;
  const approvalRequestId = card.pendingApproval?.requestId ?? liveApproval?.requestId ?? null;
  const canApproveLive = liveApproval !== null ? liveApproval.responseCapability === "live" : true;
  const isApproving = approvalRequestId !== null && respondingRequestId === approvalRequestId;

  const statusTone = laneStatusTone(card.lane, card.statusReason, gt);
  const verifyTone = verificationTone(card.verification.status, card.verification.checksCount, gt);

  const handleApprove = async () => {
    if (approvalRequestId === null || !canOperate || !canApproveLive || isApproving) {
      return;
    }
    setRespondingRequestId(approvalRequestId);
    const result = await respondToApproval({
      environmentId: card.environmentId,
      input: {
        threadId: card.threadRef.threadId,
        requestId: approvalRequestId,
        decision: "accept",
      },
    });
    setRespondingRequestId(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onApproved(card.title);
      return;
    }

    if (!isAtomCommandInterrupted(result)) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const failure = squashAtomCommandFailure(result);
      onApprovalError(
        (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
          gt`Failed to approve request.`,
      );
    }
  };

  return (
    <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={card.title}
        onPress={() => onOpenThread(card.threadRef)}
        className="gap-2 active:opacity-80"
      >
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <EnvironmentMachineSymbol
              kind={card.machineKind}
              size={12}
              tintColorClassName="accent-foreground-muted"
            />
            <Text numberOfLines={1} textRole="caption" className="shrink text-foreground-muted">
              {card.projectName ? `${card.projectName} · ${card.machineLabel}` : card.machineLabel}
            </Text>
          </View>
          <Text textRole="caption" className="shrink-0 tabular-nums text-foreground-tertiary">
            {card.elapsedMs !== null ? (
              formatWorkingDurationLabel(card.elapsedMs, m)
            ) : (
              <RelativeTime timestamp={card.updatedAt} />
            )}
          </Text>
        </View>

        <Text numberOfLines={2} className="text-base font-t3-bold leading-snug text-foreground">
          {card.title}
        </Text>

        {card.branch ? (
          <View className="flex-row items-center gap-1.5">
            <SymbolView
              name="arrow.triangle.branch"
              size={11}
              tintColorClassName="accent-icon-subtle"
              type="monochrome"
            />
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              className="min-w-0 flex-1 font-mono text-2xs text-foreground-tertiary"
            >
              {card.branch}
            </Text>
          </View>
        ) : null}

        <View className="flex-row flex-wrap items-center gap-1.5 pt-0.5">
          <StatusPill {...statusTone} size="compact" />
          {verifyTone ? <StatusPill {...verifyTone} size="compact" /> : null}
          {card.diff ? (
            <StatusPill
              size="compact"
              pillClassName="bg-subtle"
              textClassName="text-foreground-secondary"
              label={`+${card.diff.additions} -${card.diff.deletions}`}
            />
          ) : null}
          {card.pullRequestNumber !== null ? (
            <StatusPill
              size="compact"
              pillClassName="bg-subtle"
              textClassName="text-foreground-secondary"
              label={`#${card.pullRequestNumber}`}
            />
          ) : null}
        </View>
      </Pressable>

      <View className="flex-row flex-wrap items-center gap-2">
        {approvalRequestId !== null ? (
          <Button
            size="compact"
            tone="primary"
            icon="checkmark.circle"
            label={gt`Approve`}
            loading={isApproving}
            disabled={!canOperate || !canApproveLive || isApproving}
            onPress={() => void handleApprove()}
          />
        ) : null}
        <Button
          size="compact"
          tone={approvalRequestId !== null ? "secondary" : "primary"}
          icon="arrow.right.circle"
          label={gt`Open Thread`}
          onPress={() => onOpenThread(card.threadRef)}
        />
      </View>
    </View>
  );
}

export function MissionControlRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const selectDetail = useSelectWorkspaceDetail();
  const nowMs = useNowMinuteMs();

  const [selectedLane, setSelectedLane] = useState<MissionControlLane>("input_needed");
  const [searchQuery, setSearchQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const delegatedUnderParent = useDelegatedUnderParent();
  const { environments } = useEnvironments();

  const environmentInfos = environments.map((env) => ({
    environmentId: env.environmentId,
    label: env.label,
    machineKind: resolveEnvironmentMachineKind(env.serverConfig ?? null),
    connectionPhase: env.connection.phase ?? undefined,
  }));

  const board = deriveMissionControlBoard({
    threads,
    projects,
    environments: environmentInfos,
    delegatedUnderParent,
    grouping: "lane",
    searchQuery,
    nowMs,
  });

  const selectedColumn =
    board.columns.find((column) => column.lane === selectedLane) ?? board.columns[0];
  const cards = selectedColumn?.cards ?? [];

  const handleOpenThread = (threadRef: ScopedThreadRef) => {
    selectDetail({
      name: "Thread",
      params: {
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
      },
    });
  };

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
      return;
    }
    navigation.navigate("Home");
  };

  return (
    <View collapsable={false} className="flex-1 bg-screen">
      <AppBar
        title={gt`Mission Control`}
        onBack={handleBack}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt`Filter threads, projects, machines...`,
          compactPlaceholder: gt`Filter`,
          mode: "inline",
          compactToolbar: width < 700,
        }}
      />
      <ScreenContent surface="screen">
        <View className="border-b border-border/60">
          <View className="flex-row flex-wrap items-center gap-2 px-4 pt-3 pb-1">
            <StatusPill
              size="compact"
              pillClassName="bg-grouped-card"
              textClassName="text-foreground-secondary"
              label={gt`${plural(
                { count: board.counts.total },
                {
                  one: part`${{ count: board.counts.total }} thread`,
                  other: part`${{ count: board.counts.total }} threads`,
                },
              )}`}
            />
            {board.counts.byLane.input_needed > 0 ? (
              <StatusPill
                size="compact"
                pillClassName="bg-warning"
                textClassName="text-warning-foreground"
                label={gt`${{ count: board.counts.byLane.input_needed }} awaiting input`}
              />
            ) : null}
            {board.counts.activeCount > 0 ? (
              <StatusPill
                size="compact"
                pillClassName="bg-update"
                textClassName="text-update-foreground"
                label={gt`${{ count: board.counts.activeCount }} active`}
              />
            ) : null}
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerClassName="gap-2 px-4 py-2.5"
          >
            {MISSION_CONTROL_LANES.map((lane) => {
              const selected = lane === selectedLane;
              const count = board.counts.byLane[lane];
              const label = laneTitle(lane, gt);
              return (
                <Pressable
                  key={lane}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${label} (${count})`}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setSelectedLane(lane);
                  }}
                  className={cn(
                    "min-h-10 flex-row items-center gap-2 rounded-full border px-3.5 py-2 active:opacity-80",
                    selected ? "border-primary bg-primary" : "border-border bg-grouped-card",
                  )}
                >
                  <View
                    className={cn(
                      "h-2 w-2 rounded-full",
                      selected ? "bg-primary-foreground" : LANE_DOT_CLASS[lane],
                    )}
                  />
                  <Text
                    textRole="footnote"
                    className={cn(
                      "font-t3-bold",
                      selected ? "text-primary-foreground" : "text-foreground",
                    )}
                  >
                    {label}
                  </Text>
                  <View
                    className={cn(
                      "rounded-full px-1.5 py-0.5",
                      selected ? "bg-primary-foreground/20" : "bg-subtle",
                    )}
                  >
                    <Text
                      textRole="caption"
                      className={cn(
                        "font-t3-bold tabular-nums",
                        selected ? "text-primary-foreground" : "text-foreground-secondary",
                      )}
                    >
                      {count}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-4 pt-3"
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

          {cards.length === 0 ? (
            <EmptyState
              variant="plain"
              title={
                searchQuery.trim().length > 0
                  ? gt`No matching threads`
                  : laneTitle(selectedLane, gt)
              }
              detail={
                searchQuery.trim().length > 0
                  ? gt`Try clearing your filter or switching to another lane.`
                  : laneEmptyDetail(selectedLane, gt)
              }
              action={
                searchQuery.trim().length > 0 ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={gt`Clear filter`}
                    onPress={() => setSearchQuery("")}
                  />
                ) : undefined
              }
            />
          ) : (
            cards.map((card) => (
              <MissionControlCardRow
                key={card.key}
                card={card}
                onOpenThread={handleOpenThread}
                onApproved={(title) => {
                  setError(null);
                  setFeedback(gt`Approved request for ${{ thread: title }}.`);
                }}
                onApprovalError={(message) => {
                  setFeedback(null);
                  setError(message);
                }}
              />
            ))
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
