import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type WhatsAppAutoReplyConfig,
  type WhatsAppContactState,
  type WhatsAppDraftReply,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { part, plural, T, useGT, useMessages } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";

import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppTextInput, AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAtomCommand } from "../../state/use-atom-command";

const whatsappInboxList = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:whatsapp-inbox-list",
  tag: WS_METHODS.serverWhatsappInboxList,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.jid ?? ""}:${input.limit ?? ""}`,
  },
});

const whatsappDraftsList = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:whatsapp-drafts-list",
  tag: WS_METHODS.serverWhatsappDraftsList,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) =>
      `${environmentId}:${input.status ?? "all"}:${input.limit ?? ""}`,
  },
});

const whatsappDraftApprove = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:whatsapp-draft-approve",
  tag: WS_METHODS.serverWhatsappDraftApprove,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.draftId}`,
  },
});

const whatsappDraftDismiss = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:whatsapp-draft-dismiss",
  tag: WS_METHODS.serverWhatsappDraftDismiss,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.draftId}`,
  },
});

const whatsappContactTakeover = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:whatsapp-contact-takeover",
  tag: WS_METHODS.serverWhatsappContactTakeover,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.jid}`,
  },
});

const whatsappBotSetGlobalPause = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:whatsapp-bot-set-global-pause",
  tag: WS_METHODS.serverWhatsappBotSetGlobalPause,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId }) => environmentId,
  },
});

const MAX_RECENT_CONTACTS = 8;
const TAKEOVER_DURATION_MINUTES = 15;

export interface WhatsAppBotSheetSectionProps {
  readonly environmentId: EnvironmentId;
  readonly gatewayEnabled: boolean;
  readonly autoReply: WhatsAppAutoReplyConfig;
  readonly refreshNonce?: number;
}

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

function compareDrafts(left: WhatsAppDraftReply, right: WhatsAppDraftReply): number {
  if (left.status !== right.status) {
    return left.status === "escalated" ? -1 : 1;
  }
  return (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0);
}

function mergePendingAndEscalatedDrafts(
  pending: ReadonlyArray<WhatsAppDraftReply>,
  escalated: ReadonlyArray<WhatsAppDraftReply>,
): ReadonlyArray<WhatsAppDraftReply> {
  const byId = new Map<string, WhatsAppDraftReply>();
  for (const draft of [...escalated, ...pending]) {
    if (draft.status === "pending" || draft.status === "escalated") {
      byId.set(draft.id, draft);
    }
  }
  return [...byId.values()].sort(compareDrafts);
}

function sortRecentContacts(
  contacts: ReadonlyArray<WhatsAppContactState>,
): ReadonlyArray<WhatsAppContactState> {
  return [...contacts]
    .sort(
      (left, right) =>
        (Date.parse(right.lastIncomingAt ?? right.updatedAt) || 0) -
        (Date.parse(left.lastIncomingAt ?? left.updatedAt) || 0),
    )
    .slice(0, MAX_RECENT_CONTACTS);
}

function isContactPaused(contact: WhatsAppContactState, nowMs: number): boolean {
  if (contact.manualPause) return true;
  if (!contact.pausedUntil) return false;
  const pausedUntilMs = Date.parse(contact.pausedUntil);
  return !Number.isNaN(pausedUntilMs) && pausedUntilMs > nowMs;
}

function botStatusTone(
  isBotEnabled: boolean,
  globalPaused: boolean,
  gt: ReturnType<typeof useGT>,
): StatusTone {
  if (!isBotEnabled) {
    return {
      label: gt`Off`,
      pillClassName: "bg-subtle",
      textClassName: "text-foreground-secondary",
    };
  }
  if (globalPaused) {
    return {
      label: gt`Paused`,
      pillClassName: "bg-warning",
      textClassName: "text-warning-foreground",
    };
  }
  return {
    label: gt`Active`,
    pillClassName: "bg-adaptive-emerald-500-a12-a16",
    textClassName: "text-adaptive-emerald-700-300",
  };
}

export function WhatsAppBotSheetSection({
  environmentId,
  gatewayEnabled,
  autoReply,
  refreshNonce = 0,
}: WhatsAppBotSheetSectionProps) {
  const gt = useGT();
  const m = useMessages();

  const canReadInbox = useAtomValue(whatsappInboxList.permissionAtom(environmentId));
  const canReadDrafts = useAtomValue(whatsappDraftsList.permissionAtom(environmentId));
  const canApproveDraft = useAtomValue(whatsappDraftApprove.permissionAtom(environmentId));
  const canDismissDraft = useAtomValue(whatsappDraftDismiss.permissionAtom(environmentId));
  const canTakeoverContact = useAtomValue(whatsappContactTakeover.permissionAtom(environmentId));
  const canSetGlobalPause = useAtomValue(whatsappBotSetGlobalPause.permissionAtom(environmentId));

  const runInboxList = useAtomCommand(whatsappInboxList, { reportFailure: false });
  const runDraftsList = useAtomCommand(whatsappDraftsList, { reportFailure: false });
  const runDraftApprove = useAtomCommand(whatsappDraftApprove, { reportFailure: false });
  const runDraftDismiss = useAtomCommand(whatsappDraftDismiss, { reportFailure: false });
  const runContactTakeover = useAtomCommand(whatsappContactTakeover, { reportFailure: false });
  const runSetGlobalPause = useAtomCommand(whatsappBotSetGlobalPause, { reportFailure: false });

  const [drafts, setDrafts] = useState<ReadonlyArray<WhatsAppDraftReply>>([]);
  const [contacts, setContacts] = useState<ReadonlyArray<WhatsAppContactState>>([]);
  const [globalPaused, setGlobalPaused] = useState(false);
  const [inboxPendingCount, setInboxPendingCount] = useState(0);
  const [inboxEscalatedCount, setInboxEscalatedCount] = useState(0);
  const [draftsLoaded, setDraftsLoaded] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedAtMs, setLoadedAtMs] = useState(() => Date.now());
  const [draftEdits, setDraftEdits] = useState<Readonly<Record<string, string>>>({});
  const [togglingPause, setTogglingPause] = useState(false);
  const [busyDraftAction, setBusyDraftAction] = useState<{
    readonly draftId: string;
    readonly action: "approve" | "dismiss" | "takeover";
  } | null>(null);
  const [busyContactJid, setBusyContactJid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadBotState = useCallback(async () => {
    if (!canReadInbox && !canReadDrafts) return;
    setLoading(true);
    setError(null);

    const [inboxResult, pendingDraftsResult, escalatedDraftsResult] = await Promise.all([
      canReadInbox ? runInboxList({ environmentId, input: { limit: 25 } }) : Promise.resolve(null),
      canReadDrafts
        ? runDraftsList({ environmentId, input: { status: "pending", limit: 50 } })
        : Promise.resolve(null),
      canReadDrafts
        ? runDraftsList({ environmentId, input: { status: "escalated", limit: 50 } })
        : Promise.resolve(null),
    ]);

    setLoading(false);
    setLoaded(true);
    setLoadedAtMs(Date.now());

    let nextGlobalPaused: boolean | null = null;
    let nextError: string | null = null;

    if (inboxResult) {
      if (inboxResult._tag === "Success") {
        setContacts(sortRecentContacts(inboxResult.value.contacts));
        setInboxPendingCount(inboxResult.value.pendingDraftCount);
        setInboxEscalatedCount(inboxResult.value.escalatedDraftCount);
        nextGlobalPaused = inboxResult.value.globalPaused;
      } else {
        nextError = formatCommandError(
          squashAtomCommandFailure(inboxResult),
          m,
          gt`Failed to load WhatsApp contacts.`,
        );
      }
    }

    if (canReadDrafts && pendingDraftsResult && escalatedDraftsResult) {
      if (pendingDraftsResult._tag === "Success" && escalatedDraftsResult._tag === "Success") {
        const merged = mergePendingAndEscalatedDrafts(
          pendingDraftsResult.value.drafts,
          escalatedDraftsResult.value.drafts,
        );
        setDrafts(merged);
        setDraftsLoaded(true);
        setDraftEdits((prev) => {
          const next: Record<string, string> = {};
          for (const draft of merged) {
            if (Object.hasOwn(prev, draft.id)) {
              next[draft.id] = prev[draft.id]!;
            }
          }
          return next;
        });
        nextGlobalPaused = escalatedDraftsResult.value.globalPaused;
      } else {
        const failedResult =
          pendingDraftsResult._tag === "Failure"
            ? pendingDraftsResult
            : escalatedDraftsResult._tag === "Failure"
              ? escalatedDraftsResult
              : null;
        if (failedResult) {
          if (nextError === null) {
            nextError = formatCommandError(
              squashAtomCommandFailure(failedResult),
              m,
              gt`Failed to load pending WhatsApp drafts.`,
            );
          }
        }
      }
    }

    if (nextGlobalPaused !== null) {
      setGlobalPaused(nextGlobalPaused);
    }
    if (nextError) {
      setError(nextError);
    }
  }, [canReadDrafts, canReadInbox, environmentId, gt, m, runDraftsList, runInboxList]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads WhatsApp bot status, pending drafts, and recent contacts when mounted or refreshed
  useEffect(() => {
    if (refreshNonce < 0 || (!canReadInbox && !canReadDrafts)) return;
    let cancelled = false;
    void (async () => {
      const [inboxResult, pendingDraftsResult, escalatedDraftsResult] = await Promise.all([
        canReadInbox
          ? runInboxList({ environmentId, input: { limit: 25 } })
          : Promise.resolve(null),
        canReadDrafts
          ? runDraftsList({ environmentId, input: { status: "pending", limit: 50 } })
          : Promise.resolve(null),
        canReadDrafts
          ? runDraftsList({ environmentId, input: { status: "escalated", limit: 50 } })
          : Promise.resolve(null),
      ]);
      if (cancelled) return;

      setLoaded(true);
      setLoadedAtMs(Date.now());

      let nextGlobalPaused: boolean | null = null;
      let nextError: string | null = null;

      if (inboxResult) {
        if (inboxResult._tag === "Success") {
          setContacts(sortRecentContacts(inboxResult.value.contacts));
          setInboxPendingCount(inboxResult.value.pendingDraftCount);
          setInboxEscalatedCount(inboxResult.value.escalatedDraftCount);
          nextGlobalPaused = inboxResult.value.globalPaused;
        } else {
          nextError = formatCommandError(
            squashAtomCommandFailure(inboxResult),
            m,
            gt`Failed to load WhatsApp contacts.`,
          );
        }
      }

      if (canReadDrafts && pendingDraftsResult && escalatedDraftsResult) {
        if (pendingDraftsResult._tag === "Success" && escalatedDraftsResult._tag === "Success") {
          const merged = mergePendingAndEscalatedDrafts(
            pendingDraftsResult.value.drafts,
            escalatedDraftsResult.value.drafts,
          );
          setDrafts(merged);
          setDraftsLoaded(true);
          nextGlobalPaused = escalatedDraftsResult.value.globalPaused;
        } else {
          const failedResult =
            pendingDraftsResult._tag === "Failure"
              ? pendingDraftsResult
              : escalatedDraftsResult._tag === "Failure"
                ? escalatedDraftsResult
                : null;
          if (failedResult) {
            if (nextError === null) {
              nextError = formatCommandError(
                squashAtomCommandFailure(failedResult),
                m,
                gt`Failed to load pending WhatsApp drafts.`,
              );
            }
          }
        }
      }

      if (nextGlobalPaused !== null) {
        setGlobalPaused(nextGlobalPaused);
      }
      setError(nextError);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    canReadDrafts,
    canReadInbox,
    environmentId,
    gt,
    m,
    refreshNonce,
    runDraftsList,
    runInboxList,
  ]);

  const handleToggleGlobalPause = async () => {
    if (!canSetGlobalPause || togglingPause) return;
    setTogglingPause(true);
    setError(null);
    setFeedback(null);

    const result = await runSetGlobalPause({
      environmentId,
      input: { paused: !globalPaused },
    });
    setTogglingPause(false);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setGlobalPaused(result.value.globalPaused);
      setFeedback(
        result.value.globalPaused ? gt`WhatsApp AI Bot paused.` : gt`WhatsApp AI Bot resumed.`,
      );
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to update WhatsApp AI Bot pause state.`,
      ),
    );
  };

  const handleApproveDraft = async (draft: WhatsAppDraftReply) => {
    if (!canApproveDraft || busyDraftAction !== null || busyContactJid !== null) return;
    const edited = (draftEdits[draft.id] ?? draft.draftText).trim();
    if (edited.length === 0) return;

    setBusyDraftAction({ draftId: draft.id, action: "approve" });
    setError(null);
    setFeedback(null);

    const result = await runDraftApprove({
      environmentId,
      input: {
        draftId: draft.id,
        ...(edited !== draft.draftText.trim() ? { editedText: edited } : {}),
        ...(draft.replyAsVoice ? { sendAsVoice: true } : {}),
      },
    });
    setBusyDraftAction(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDrafts((prev) => prev.filter((candidate) => candidate.id !== draft.id));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setFeedback(result.value.sent ? gt`Draft approved and sent.` : gt`Draft approved.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to approve WhatsApp draft.`,
      ),
    );
  };

  const handleDismissDraft = async (draft: WhatsAppDraftReply) => {
    if (!canDismissDraft || busyDraftAction !== null) return;
    setBusyDraftAction({ draftId: draft.id, action: "dismiss" });
    setError(null);
    setFeedback(null);

    const result = await runDraftDismiss({
      environmentId,
      input: { draftId: draft.id },
    });
    setBusyDraftAction(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDrafts((prev) => prev.filter((candidate) => candidate.id !== draft.id));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setFeedback(gt`Draft dismissed.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to dismiss WhatsApp draft.`,
      ),
    );
  };

  const upsertContactState = (updated: WhatsAppContactState) => {
    setLoadedAtMs(Date.now());
    setContacts((prev) => {
      const exists = prev.some((candidate) => candidate.jid === updated.jid);
      const next = exists
        ? prev.map((candidate) => (candidate.jid === updated.jid ? updated : candidate))
        : [updated, ...prev];
      return sortRecentContacts(next);
    });
  };

  const handleTakeoverFromDraft = async (draft: WhatsAppDraftReply) => {
    if (!canTakeoverContact || busyDraftAction !== null || busyContactJid !== null) return;
    setBusyDraftAction({ draftId: draft.id, action: "takeover" });
    setError(null);
    setFeedback(null);

    const result = await runContactTakeover({
      environmentId,
      input: {
        jid: draft.jid,
        paused: true,
        durationMinutes: TAKEOVER_DURATION_MINUTES,
        ...(draft.contactName.trim().length > 0 ? { contactName: draft.contactName.trim() } : {}),
      },
    });
    setBusyDraftAction(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      upsertContactState(result.value.contact);
      const contactLabel = draft.contactName.trim() || draft.jid;
      setFeedback(gt`Paused AI replies for ${{ contact: contactLabel }} for 15 minutes.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to take over WhatsApp contact.`,
      ),
    );
  };

  const handleContactPauseToggle = async (contact: WhatsAppContactState, nextPaused: boolean) => {
    if (!canTakeoverContact || busyContactJid !== null || busyDraftAction !== null) return;
    setBusyContactJid(contact.jid);
    setError(null);
    setFeedback(null);

    const result = await runContactTakeover({
      environmentId,
      input: {
        jid: contact.jid,
        paused: nextPaused,
        ...(nextPaused ? {} : { durationMinutes: null }),
        ...(contact.contactName.trim().length > 0
          ? { contactName: contact.contactName.trim() }
          : {}),
      },
    });
    setBusyContactJid(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      upsertContactState(result.value.contact);
      const contactLabel = contact.contactName.trim() || contact.jid;
      setFeedback(
        nextPaused
          ? gt`Paused AI replies for ${{ contact: contactLabel }}.`
          : gt`Resumed AI replies for ${{ contact: contactLabel }}.`,
      );
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to update contact pause state.`,
      ),
    );
  };

  const isBotEnabled = gatewayEnabled && autoReply.enabled && autoReply.defaultMode !== "off";
  const statusTone = botStatusTone(isBotEnabled, globalPaused, gt);
  const pendingCount = draftsLoaded
    ? drafts.filter((draft) => draft.status === "pending").length
    : inboxPendingCount;
  const escalatedCount = draftsLoaded
    ? drafts.filter((draft) => draft.status === "escalated").length
    : inboxEscalatedCount;

  return (
    <View className="gap-3 border-t border-border pt-3">
      <View className="gap-2.5">
        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text textRole="footnote" className="font-t3-bold text-foreground">
              <T>WhatsApp AI Bot</T>
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              <T>Draft approval, escalation alerts, and quick human takeover.</T>
            </Text>
          </View>
          <StatusPill {...statusTone} size="compact" />
        </View>

        <View className="flex-row flex-wrap items-center gap-2">
          <StatusPill
            size="compact"
            pillClassName={pendingCount > 0 ? "bg-update" : "bg-subtle"}
            textClassName={
              pendingCount > 0 ? "text-update-foreground" : "text-foreground-secondary"
            }
            label={gt`${plural(
              { count: pendingCount },
              {
                one: part`${{ count: pendingCount }} pending`,
                other: part`${{ count: pendingCount }} pending`,
              },
            )}`}
          />
          <StatusPill
            size="compact"
            pillClassName={escalatedCount > 0 ? "bg-danger" : "bg-subtle"}
            textClassName={
              escalatedCount > 0 ? "text-danger-foreground" : "text-foreground-secondary"
            }
            label={gt`${plural(
              { count: escalatedCount },
              {
                one: part`${{ count: escalatedCount }} escalated`,
                other: part`${{ count: escalatedCount }} escalated`,
              },
            )}`}
          />
        </View>

        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            size="compact"
            tone={globalPaused ? "primary" : "secondary"}
            icon={globalPaused ? "play" : "pause"}
            label={globalPaused ? gt`Resume Bot` : gt`Pause Bot`}
            loading={togglingPause}
            disabled={!canSetGlobalPause || togglingPause}
            onPress={() => void handleToggleGlobalPause()}
          />
          <Button
            size="compact"
            tone="secondary"
            icon="arrow.clockwise"
            label={gt`Refresh`}
            loading={loading}
            disabled={(!canReadInbox && !canReadDrafts) || loading}
            onPress={() => void loadBotState()}
          />
        </View>
      </View>

      {error ? <ErrorBanner message={error} /> : null}
      {feedback ? (
        <Notice icon="checkmark.circle" message={feedback} onDismiss={() => setFeedback(null)} />
      ) : null}

      <View className="gap-2">
        <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
          <T>Pending drafts</T>
        </Text>

        {!canReadDrafts ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Read permission is required to view pending WhatsApp drafts.</T>
          </Text>
        ) : !loaded && loading ? (
          <View className="py-4">
            <AppActivityIndicator />
          </View>
        ) : drafts.length === 0 ? (
          <View className="rounded-xl border border-border bg-subtle px-3.5 py-2.5">
            <Text textRole="caption" className="text-foreground-muted">
              <T>No pending or escalated drafts.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-2.5">
            {drafts.map((draft) => {
              const contactLabel = draft.contactName.trim() || draft.jid;
              const isEscalated = draft.status === "escalated";
              const editedText = draftEdits[draft.id] ?? draft.draftText;
              const isThisDraftBusy = busyDraftAction?.draftId === draft.id;
              const isAnyBusy = busyDraftAction !== null || busyContactJid !== null;

              return (
                <View
                  key={draft.id}
                  className="gap-2.5 rounded-xl border border-border bg-subtle p-3"
                >
                  <View className="flex-row items-start justify-between gap-2">
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-sm font-t3-bold text-foreground"
                    >
                      {contactLabel}
                    </Text>
                    <View className="flex-row items-center gap-1.5">
                      {draft.replyAsVoice ? (
                        <StatusPill
                          size="compact"
                          pillClassName="bg-card"
                          textClassName="text-foreground-secondary"
                          label={gt`Voice`}
                        />
                      ) : null}
                      <StatusPill
                        size="compact"
                        pillClassName={isEscalated ? "bg-danger" : "bg-update"}
                        textClassName={
                          isEscalated ? "text-danger-foreground" : "text-update-foreground"
                        }
                        label={isEscalated ? gt`Escalated` : gt`Pending`}
                      />
                    </View>
                  </View>

                  {isEscalated &&
                  draft.escalationReason &&
                  draft.escalationReason.trim().length > 0 ? (
                    <Text textRole="caption" className="font-t3-medium text-danger-foreground">
                      {draft.escalationReason.trim()}
                    </Text>
                  ) : null}

                  {draft.incomingSummary.trim().length > 0 ? (
                    <Text
                      numberOfLines={3}
                      textRole="caption"
                      className="text-foreground-secondary"
                    >
                      {draft.incomingSummary.trim()}
                    </Text>
                  ) : null}

                  <AppTextInput
                    multiline
                    value={editedText}
                    onChangeText={(next) =>
                      setDraftEdits((prev) => ({
                        ...prev,
                        [draft.id]: next,
                      }))
                    }
                    editable={canApproveDraft && !isAnyBusy}
                    placeholder={gt`Edit reply before sending…`}
                    accessibilityLabel={gt`Reply draft for ${{ contact: contactLabel }}`}
                    className="min-h-20 rounded-xl bg-card px-3 py-2 text-sm"
                  />

                  <View className="flex-row flex-wrap items-center gap-2">
                    <Button
                      size="compact"
                      tone="primary"
                      icon="checkmark"
                      label={gt`Approve & Send`}
                      loading={isThisDraftBusy && busyDraftAction?.action === "approve"}
                      disabled={!canApproveDraft || isAnyBusy || editedText.trim().length === 0}
                      onPress={() => void handleApproveDraft(draft)}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      icon="xmark"
                      label={gt`Dismiss`}
                      loading={isThisDraftBusy && busyDraftAction?.action === "dismiss"}
                      disabled={!canDismissDraft || isAnyBusy}
                      onPress={() => void handleDismissDraft(draft)}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      icon="pause"
                      label={gt`Take Over (15m)`}
                      loading={isThisDraftBusy && busyDraftAction?.action === "takeover"}
                      disabled={!canTakeoverContact || isAnyBusy}
                      onPress={() => void handleTakeoverFromDraft(draft)}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      <View className="gap-2">
        <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
          <T>Recent contacts</T>
        </Text>

        {!canReadInbox ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Read permission is required to view recent WhatsApp contacts.</T>
          </Text>
        ) : contacts.length === 0 ? (
          <View className="rounded-xl border border-border bg-subtle px-3.5 py-2.5">
            <Text textRole="caption" className="text-foreground-muted">
              <T>No recent WhatsApp bot contacts yet.</T>
            </Text>
          </View>
        ) : (
          <View className="overflow-hidden rounded-xl border border-border bg-subtle">
            {contacts.map((contact, index) => {
              const contactLabel = contact.contactName.trim() || contact.jid;
              const paused = isContactPaused(contact, loadedAtMs);
              const isBusy = busyContactJid === contact.jid;
              const isAnyBusy = busyContactJid !== null || busyDraftAction !== null;

              return (
                <View
                  key={contact.jid}
                  className={
                    index > 0
                      ? "flex-row items-center justify-between gap-2 border-t border-border px-3 py-2.5"
                      : "flex-row items-center justify-between gap-2 px-3 py-2.5"
                  }
                >
                  <View className="min-w-0 flex-1 flex-row items-center gap-2">
                    <Text
                      numberOfLines={1}
                      textRole="footnote"
                      className="min-w-0 shrink font-t3-medium text-foreground"
                    >
                      {contactLabel}
                    </Text>
                    <StatusPill
                      size="compact"
                      pillClassName={paused ? "bg-warning" : "bg-card"}
                      textClassName={
                        paused ? "text-warning-foreground" : "text-foreground-secondary"
                      }
                      label={paused ? gt`Paused` : gt`Active`}
                    />
                  </View>
                  <Button
                    size="compact"
                    tone={paused ? "primary" : "secondary"}
                    icon={paused ? "play" : "pause"}
                    label={paused ? gt`Resume` : gt`Pause`}
                    accessibilityLabel={
                      paused
                        ? gt`Resume AI bot for ${{ contact: contactLabel }}`
                        : gt`Pause AI bot for ${{ contact: contactLabel }}`
                    }
                    loading={isBusy}
                    disabled={!canTakeoverContact || isAnyBusy}
                    onPress={() => void handleContactPauseToggle(contact, !paused)}
                  />
                </View>
              );
            })}
          </View>
        )}
      </View>

      <View className="flex-row items-center gap-1.5 px-0.5">
        <SymbolView
          name="exclamationmark.shield"
          size={13}
          tintColorClassName="accent-icon-muted"
        />
        <Text textRole="caption" className="min-w-0 flex-1 text-foreground-muted">
          <T>
            Never-Read contacts (Partner/Family) are always hard-blocked by the Privacy Firewall.
          </T>
        </Text>
      </View>
    </View>
  );
}
