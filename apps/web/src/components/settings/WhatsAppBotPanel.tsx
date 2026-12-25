import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  type TimestampFormat,
  type WhatsAppAutoReplyConfig,
  type WhatsAppAutoReplyMode,
  type WhatsAppContactRule,
  type WhatsAppContactState,
  type WhatsAppDraftReply,
  type WhatsAppDraftSource,
  type WhatsAppFaqMatchMode,
  type WhatsAppFaqRule,
  type WhatsAppInboxMessage,
  type WhatsAppPersonaPreset,
  type WhatsAppVoiceNoteReplyMode,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  BotIcon,
  CheckIcon,
  ClockIcon,
  InboxIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UserCheckIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { randomUUID } from "../../lib/utils";
import {
  whatsappBotSetGlobalPause,
  whatsappContactTakeover,
  whatsappDraftApprove,
  whatsappDraftDismiss,
  whatsappDraftsList,
  whatsappInboxList,
} from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

const MAX_DRAFT_LIST_LIMIT = 30;
const MAX_INBOX_LIST_LIMIT = 30;
const MAX_CONTACT_RULES = 200;
const MAX_FAQ_RULES = 100;
const MAX_ESCALATION_KEYWORDS = 100;
const MAX_ESCALATION_KEYWORD_LENGTH = 80;
const MAX_CONTACT_MATCH_LENGTH = 160;
const MAX_CONTACT_LABEL_LENGTH = 120;
const MAX_CONTACT_INSTRUCTIONS_LENGTH = 1000;
const MAX_FAQ_KEYWORDS = 24;
const MAX_FAQ_KEYWORD_LENGTH = 120;
const MAX_FAQ_REPLY_LENGTH = 2000;
const MAX_CUSTOM_PERSONA_LENGTH = 2000;
const MAX_DRAFT_REPLY_LENGTH = 4000;
const DEFAULT_TAKEOVER_MINUTES = 15;

const MODE_OPTIONS: ReadonlyArray<{
  readonly value: WhatsAppAutoReplyMode;
  readonly label: Msg | string;
}> = [
  { value: "draft-approval", label: msg("Draft Approval (Recommended)") },
  { value: "auto-reply", label: msg("Auto-Reply") },
  { value: "away-only", label: msg("Away Only") },
  { value: "off", label: msg("Off") },
];

const PERSONA_OPTIONS: ReadonlyArray<{
  readonly value: WhatsAppPersonaPreset;
  readonly label: Msg | string;
}> = [
  { value: "personal-assistant", label: msg("Personal Assistant") },
  { value: "customer-support", label: msg("Customer Support") },
  { value: "out-of-office", label: msg("Out of Office") },
  { value: "lead-capture", label: msg("Lead Capture") },
  { value: "custom", label: msg("Custom") },
];

const VOICE_NOTE_OPTIONS: ReadonlyArray<{
  readonly value: WhatsAppVoiceNoteReplyMode;
  readonly label: Msg | string;
}> = [
  { value: "mirror", label: msg("Mirror incoming voice notes") },
  { value: "text-only", label: msg("Text only") },
  { value: "always-voice", label: msg("Always voice note") },
];

const FAQ_MATCH_MODE_OPTIONS: ReadonlyArray<{
  readonly value: WhatsAppFaqMatchMode;
  readonly label: Msg | string;
}> = [
  { value: "contains", label: msg("Contains") },
  { value: "exact", label: msg("Exact") },
  { value: "regex", label: msg("Regex") },
];

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function isAutoReplyMode(value: unknown): value is WhatsAppAutoReplyMode {
  return (
    value === "off" || value === "draft-approval" || value === "auto-reply" || value === "away-only"
  );
}

function isVoiceNoteReplyMode(value: unknown): value is WhatsAppVoiceNoteReplyMode {
  return value === "mirror" || value === "text-only" || value === "always-voice";
}

function isFaqMatchMode(value: unknown): value is WhatsAppFaqMatchMode {
  return value === "contains" || value === "exact" || value === "regex";
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function formatHourOption(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

function parseCommaList(raw: string, maxItems: number, maxItemLength: number): string[] {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim().slice(0, maxItemLength);
    if (trimmed.length === 0) continue;
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push(trimmed);
    if (items.length >= maxItems) break;
  }
  return items;
}

function draftSourceLabel(source: WhatsAppDraftSource): Msg | string {
  switch (source) {
    case "faq":
      return msg("FAQ");
    case "ai":
      return msg("AI");
    case "escalation":
      return msg("Escalated");
    case "manual":
      return msg("Manual");
  }
}

function draftSourceBadgeVariant(
  source: WhatsAppDraftSource,
): "secondary" | "info" | "error" | "outline" {
  switch (source) {
    case "faq":
      return "secondary";
    case "ai":
      return "info";
    case "escalation":
      return "error";
    case "manual":
      return "outline";
  }
}

function isContactPaused(contact: WhatsAppContactState, referenceTimeMs: number): boolean {
  if (contact.manualPause) return true;
  if (!contact.pausedUntil) return false;
  const parsed = Date.parse(contact.pausedUntil);
  return Number.isFinite(parsed) && parsed > referenceTimeMs;
}

function buildRecentContacts(
  contacts: ReadonlyArray<WhatsAppContactState>,
  messages: ReadonlyArray<WhatsAppInboxMessage>,
): ReadonlyArray<WhatsAppContactState> {
  const byJid = new Map<string, WhatsAppContactState>();
  for (const contact of contacts) {
    byJid.set(contact.jid, contact);
  }
  for (const message of messages) {
    if (byJid.has(message.jid)) continue;
    byJid.set(message.jid, {
      jid: message.jid,
      contactName: message.contactName,
      pausedUntil: null,
      manualPause: false,
      repliesInWindow: 0,
      lastIncomingAt: message.direction === "in" ? message.createdAt : null,
      lastReplyAt: message.direction === "out" ? message.createdAt : null,
      updatedAt: message.createdAt,
    });
  }
  return Array.from(byJid.values()).slice(0, 12);
}

export interface WhatsAppDraftCounts {
  readonly pending: number;
  readonly escalated: number;
}

export interface WhatsAppBotPanelProps {
  readonly environmentId: EnvironmentId;
  readonly autoReply: WhatsAppAutoReplyConfig;
  readonly timestampFormat: TimestampFormat;
  readonly readOnly?: boolean;
  readonly onUpdateAutoReply: (patch: Partial<WhatsAppAutoReplyConfig>) => void;
  readonly onDraftCountsChange?: ((counts: WhatsAppDraftCounts) => void) | undefined;
}

export function WhatsAppBotPanel({
  environmentId,
  autoReply,
  timestampFormat,
  readOnly = false,
  onUpdateAutoReply,
  onDraftCountsChange,
}: WhatsAppBotPanelProps) {
  const gt = useGT();
  const m = useMessages();
  const sectionId = useId();

  const canReadInbox = useAtomValue(whatsappInboxList.permissionAtom(environmentId));
  const canReadDrafts = useAtomValue(whatsappDraftsList.permissionAtom(environmentId));
  const canApproveDraft = useAtomValue(whatsappDraftApprove.permissionAtom(environmentId));
  const canDismissDraft = useAtomValue(whatsappDraftDismiss.permissionAtom(environmentId));
  const canTakeoverContact = useAtomValue(whatsappContactTakeover.permissionAtom(environmentId));
  const canSetGlobalPause = useAtomValue(whatsappBotSetGlobalPause.permissionAtom(environmentId));

  const fetchInbox = useAtomCommand(whatsappInboxList, { reportFailure: false });
  const fetchDrafts = useAtomCommand(whatsappDraftsList, { reportFailure: false });
  const runApproveDraft = useAtomCommand(whatsappDraftApprove, {
    reportFailure: false,
  });
  const runDismissDraft = useAtomCommand(whatsappDraftDismiss, {
    reportFailure: false,
  });
  const runTakeoverContact = useAtomCommand(whatsappContactTakeover, {
    reportFailure: false,
  });
  const runSetGlobalPause = useAtomCommand(whatsappBotSetGlobalPause, {
    reportFailure: false,
  });

  const [drafts, setDrafts] = useState<ReadonlyArray<WhatsAppDraftReply>>([]);
  const [messages, setMessages] = useState<ReadonlyArray<WhatsAppInboxMessage>>([]);
  const [contacts, setContacts] = useState<ReadonlyArray<WhatsAppContactState>>([]);
  const [globalPaused, setGlobalPaused] = useState(false);
  const [referenceTimeMs, setReferenceTimeMs] = useState(0);
  const [loading, setLoading] = useState(false);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);
  const [busyContactJid, setBusyContactJid] = useState<string | null>(null);
  const [draftEdits, setDraftEdits] = useState<Readonly<Record<string, string>>>({});
  const [showResolvedDrafts, setShowResolvedDrafts] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const onDraftCountsChangeRef = useRef(onDraftCountsChange);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps latest optional counts listener available to async fetch handlers without re-running mount fetch.
  useEffect(() => {
    onDraftCountsChangeRef.current = onDraftCountsChange;
  }, [onDraftCountsChange]);

  const loadBotData = async () => {
    if (!canReadInbox && !canReadDrafts) return;
    setLoading(true);
    setStatusError(null);

    let nextPending: number | null = null;
    let nextEscalated: number | null = null;

    if (canReadDrafts) {
      const draftsResult = await fetchDrafts({
        environmentId,
        input: { status: "all", limit: MAX_DRAFT_LIST_LIMIT },
      });
      if (draftsResult._tag === "Success") {
        const nextDrafts = draftsResult.value.drafts;
        setDrafts(nextDrafts);
        setGlobalPaused(draftsResult.value.globalPaused);
        nextPending = nextDrafts.filter(
          (candidate) => candidate.status === "pending" || candidate.status === "escalated",
        ).length;
        nextEscalated = nextDrafts.filter((candidate) => candidate.status === "escalated").length;
      } else {
        const failure = squashAtomCommandFailure(draftsResult);
        setStatusError(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load WhatsApp drafts.`,
        );
      }
    }

    if (canReadInbox) {
      const inboxResult = await fetchInbox({
        environmentId,
        input: { limit: MAX_INBOX_LIST_LIMIT },
      });
      if (inboxResult._tag === "Success") {
        setMessages(inboxResult.value.messages);
        setContacts(inboxResult.value.contacts);
        setGlobalPaused(inboxResult.value.globalPaused);
        setReferenceTimeMs(Date.now());
        if (nextPending === null) {
          nextPending = inboxResult.value.pendingDraftCount;
          nextEscalated = inboxResult.value.escalatedDraftCount;
        }
      } else {
        const failure = squashAtomCommandFailure(inboxResult);
        setStatusError(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load WhatsApp inbox.`,
        );
      }
    }

    if (nextPending !== null && nextEscalated !== null) {
      onDraftCountsChangeRef.current?.({ pending: nextPending, escalated: nextEscalated });
    }
    setLoading(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads WhatsApp bot drafts and inbox snapshot from server when mounting or switching environment.
  useEffect(() => {
    if (!canReadInbox && !canReadDrafts) return;
    let cancelled = false;
    void (async () => {
      setLoading(true);
      let nextPending: number | null = null;
      let nextEscalated: number | null = null;

      if (canReadDrafts) {
        const draftsResult = await fetchDrafts({
          environmentId,
          input: { status: "all", limit: MAX_DRAFT_LIST_LIMIT },
        });
        if (cancelled) return;
        if (draftsResult._tag === "Success") {
          const nextDrafts = draftsResult.value.drafts;
          setDrafts(nextDrafts);
          setGlobalPaused(draftsResult.value.globalPaused);
          setStatusError(null);
          nextPending = nextDrafts.filter(
            (candidate) => candidate.status === "pending" || candidate.status === "escalated",
          ).length;
          nextEscalated = nextDrafts.filter((candidate) => candidate.status === "escalated").length;
        } else {
          const failure = squashAtomCommandFailure(draftsResult);
          setStatusError(
            (failure instanceof Error
              ? (thrownErrorMessage(failure, m) ?? failure.message)
              : null) ?? gt`Failed to load WhatsApp drafts.`,
          );
        }
      }

      if (canReadInbox) {
        const inboxResult = await fetchInbox({
          environmentId,
          input: { limit: MAX_INBOX_LIST_LIMIT },
        });
        if (cancelled) return;
        if (inboxResult._tag === "Success") {
          setMessages(inboxResult.value.messages);
          setContacts(inboxResult.value.contacts);
          setGlobalPaused(inboxResult.value.globalPaused);
          setReferenceTimeMs(Date.now());
          if (nextPending === null) {
            nextPending = inboxResult.value.pendingDraftCount;
            nextEscalated = inboxResult.value.escalatedDraftCount;
          }
        } else {
          const failure = squashAtomCommandFailure(inboxResult);
          setStatusError(
            (failure instanceof Error
              ? (thrownErrorMessage(failure, m) ?? failure.message)
              : null) ?? gt`Failed to load WhatsApp inbox.`,
          );
        }
      }

      if (!cancelled) {
        if (nextPending !== null && nextEscalated !== null) {
          onDraftCountsChangeRef.current?.({ pending: nextPending, escalated: nextEscalated });
        }
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canReadDrafts, canReadInbox, environmentId, fetchDrafts, fetchInbox, gt, m]);

  const handleToggleGlobalPause = async () => {
    if (readOnly || !canSetGlobalPause || pauseBusy) return;
    setPauseBusy(true);
    setStatusError(null);
    setActionNotice(null);
    const result = await runSetGlobalPause({
      environmentId,
      input: { paused: !globalPaused },
    });
    setPauseBusy(false);
    if (result._tag === "Success") {
      setGlobalPaused(result.value.globalPaused);
      setActionNotice(
        result.value.globalPaused
          ? gt`WhatsApp AI Bot paused across all contacts.`
          : gt`WhatsApp AI Bot resumed.`,
      );
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setStatusError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to update bot pause state.`,
    );
  };

  const handleApproveDraft = async (draft: WhatsAppDraftReply) => {
    if (!canApproveDraft || busyDraftId !== null) return;
    const editedValue = (draftEdits[draft.id] ?? draft.draftText).trim();
    if (editedValue.length === 0) return;

    setBusyDraftId(draft.id);
    setStatusError(null);
    setActionNotice(null);
    const result = await runApproveDraft({
      environmentId,
      input: {
        draftId: draft.id,
        ...(editedValue !== draft.draftText.trim() ? { editedText: editedValue } : {}),
        sendAsVoice: draft.replyAsVoice,
      },
    });
    setBusyDraftId(null);

    if (result._tag === "Success") {
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setActionNotice(
        result.value.sent
          ? gt`Approved and sent reply to ${{ contact: draft.contactName || draft.jid }}.`
          : gt`Draft approved, but WhatsApp is not currently connected to send.`,
      );
      await loadBotData();
      return;
    }

    const failure = squashAtomCommandFailure(result);
    setStatusError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to approve draft.`,
    );
  };

  const handleDismissDraft = async (draft: WhatsAppDraftReply) => {
    if (!canDismissDraft || busyDraftId !== null) return;
    setBusyDraftId(draft.id);
    setStatusError(null);
    setActionNotice(null);
    const result = await runDismissDraft({
      environmentId,
      input: { draftId: draft.id },
    });
    setBusyDraftId(null);

    if (result._tag === "Success") {
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      await loadBotData();
      return;
    }

    const failure = squashAtomCommandFailure(result);
    setStatusError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to dismiss draft.`,
    );
  };

  const handleContactTakeover = async (jid: string, paused: boolean, contactName?: string) => {
    if (!canTakeoverContact || busyContactJid !== null) return;
    setBusyContactJid(jid);
    setStatusError(null);
    setActionNotice(null);
    const result = await runTakeoverContact({
      environmentId,
      input: {
        jid,
        paused,
        ...(paused ? { durationMinutes: DEFAULT_TAKEOVER_MINUTES } : {}),
        ...(contactName && contactName.trim().length > 0
          ? { contactName: contactName.trim() }
          : {}),
      },
    });
    setBusyContactJid(null);

    if (result._tag === "Success") {
      const displayName = contactName && contactName.trim().length > 0 ? contactName : jid;
      setActionNotice(
        paused
          ? gt`Took over chat with ${{ contact: displayName }} (paused for 15m).`
          : gt`Resumed bot replies for ${{ contact: displayName }}.`,
      );
      await loadBotData();
      return;
    }

    const failure = squashAtomCommandFailure(result);
    setStatusError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to update contact takeover state.`,
    );
  };

  const activeDrafts = drafts.filter(
    (candidate) => candidate.status === "pending" || candidate.status === "escalated",
  );
  const resolvedDrafts = drafts.filter(
    (candidate) => candidate.status === "approved" || candidate.status === "dismissed",
  );
  const pendingCount = activeDrafts.length;
  const escalatedCount = activeDrafts.filter(
    (candidate) => candidate.status === "escalated",
  ).length;
  const recentContacts = buildRecentContacts(contacts, messages);

  const botStatus =
    !autoReply.enabled || autoReply.defaultMode === "off"
      ? "off"
      : globalPaused
        ? "paused"
        : "active";

  return (
    <div id="whatsapp-bot-panel" className="space-y-4 border-t border-border/60 pt-3">
      {/* Top Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/80 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <BotIcon className="size-4 text-muted-foreground" aria-hidden />
          <span className="text-sm font-medium text-foreground">
            <T>WhatsApp AI Bot</T>
          </span>
          {botStatus === "active" ? (
            <Badge variant="success" size="sm">
              <T>Active</T>
            </Badge>
          ) : botStatus === "paused" ? (
            <Badge variant="warning" size="sm">
              <T>Paused</T>
            </Badge>
          ) : (
            <Badge variant="outline" size="sm">
              <T>Off</T>
            </Badge>
          )}
          <Badge variant={pendingCount > 0 ? "info" : "outline"} size="sm">
            {gt`${plural(
              { count: pendingCount },
              {
                one: part`${{ count: pendingCount }} pending`,
                other: part`${{ count: pendingCount }} pending`,
              },
            )}`}
          </Badge>
          {escalatedCount > 0 ? (
            <Badge variant="error" size="sm">
              {gt`${plural(
                { count: escalatedCount },
                {
                  one: part`${{ count: escalatedCount }} escalated`,
                  other: part`${{ count: escalatedCount }} escalated`,
                },
              )}`}
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant={globalPaused ? "default" : "outline"}
            disabled={readOnly || !canSetGlobalPause || pauseBusy}
            onClick={() => void handleToggleGlobalPause()}
          >
            {globalPaused ? (
              <>
                <PlayIcon className="size-3" aria-hidden />
                <T>Resume Bot</T>
              </>
            ) : (
              <>
                <PauseIcon className="size-3" aria-hidden />
                <T>Pause Bot</T>
              </>
            )}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={loading || (!canReadInbox && !canReadDrafts)}
            onClick={() => void loadBotData()}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            {loading ? <T>Refreshing…</T> : <T>Refresh</T>}
          </Button>
        </div>
      </div>

      {statusError ? (
        <Alert variant="error" size="compact">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>
            <T>WhatsApp Bot error</T>
          </AlertTitle>
          <AlertDescription>{statusError}</AlertDescription>
        </Alert>
      ) : null}

      {actionNotice ? (
        <Alert variant="info" size="compact">
          <AlertDescription>{actionNotice}</AlertDescription>
          <AlertAction>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Dismiss notice`}
              onClick={() => setActionNotice(null)}
            >
              <XIcon aria-hidden />
            </Button>
          </AlertAction>
        </Alert>
      ) : null}

      {/* Pending Drafts & Live Inbox Card */}
      <div
        id="whatsapp-bot-drafts"
        className="space-y-3 rounded-lg border border-border/70 bg-background/70 p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <InboxIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <h4 className="text-xs font-semibold tracking-tight text-foreground">
              <T>Pending drafts & live inbox</T>
            </h4>
          </div>
          {resolvedDrafts.length > 0 ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => setShowResolvedDrafts((prev) => !prev)}
            >
              {showResolvedDrafts ? (
                <T>
                  Hide resolved (<Var>{resolvedDrafts.length}</Var>)
                </T>
              ) : (
                <T>
                  Show resolved (<Var>{resolvedDrafts.length}</Var>)
                </T>
              )}
            </Button>
          ) : null}
        </div>

        {!canReadDrafts && !canReadInbox ? (
          <p className="text-xs text-muted-foreground">
            <T>Read permission is required to view WhatsApp drafts and inbox messages.</T>
          </p>
        ) : (
          <div className="space-y-4">
            {/* Pending / Escalated Drafts */}
            {activeDrafts.length === 0 ? (
              <p className="rounded-md border border-dashed border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
                {loading ? (
                  <T>Loading WhatsApp drafts…</T>
                ) : (
                  <T>No pending drafts waiting for approval.</T>
                )}
              </p>
            ) : (
              <div className="space-y-2.5">
                {activeDrafts.map((draft) => {
                  const editedText = draftEdits[draft.id] ?? draft.draftText;
                  const isBusy = busyDraftId === draft.id || busyContactJid === draft.jid;
                  const contactLabel = draft.contactName || draft.jid;
                  return (
                    <div
                      key={draft.id}
                      className="space-y-2.5 rounded-lg border border-border/70 bg-muted/20 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground">
                            {contactLabel}
                          </span>
                          {draft.contactName && draft.contactName !== draft.jid ? (
                            <span className="truncate font-mono text-2xs text-muted-foreground">
                              {draft.jid}
                            </span>
                          ) : null}
                          <Badge variant={draftSourceBadgeVariant(draft.source)} size="sm">
                            {m(draftSourceLabel(draft.source))}
                          </Badge>
                          {draft.status === "escalated" && draft.source !== "escalation" ? (
                            <Badge variant="error" size="sm">
                              <T>Escalated</T>
                            </Badge>
                          ) : null}
                          {draft.replyAsVoice ? (
                            <Badge variant="outline" size="sm">
                              <Volume2Icon aria-hidden />
                              <T>Voice</T>
                            </Badge>
                          ) : null}
                        </div>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {formatDateTimeTimestamp(draft.createdAt, timestampFormat)}
                        </span>
                      </div>

                      {draft.escalationReason ? (
                        <Alert variant="warning" size="compact">
                          <AlertTriangleIcon aria-hidden />
                          <AlertDescription>{draft.escalationReason}</AlertDescription>
                        </Alert>
                      ) : null}

                      <div className="rounded-md border border-border/50 bg-background/70 px-2.5 py-1.5">
                        <p className="text-2xs font-medium text-muted-foreground">
                          <T>Incoming message</T>
                        </p>
                        <p className="mt-0.5 text-xs text-foreground">{draft.incomingSummary}</p>
                      </div>

                      <div className="space-y-1">
                        <Label htmlFor={`${sectionId}-draft-${draft.id}`}>
                          <T>Reply draft</T>
                        </Label>
                        <Textarea
                          id={`${sectionId}-draft-${draft.id}`}
                          size="sm"
                          rows={2}
                          maxLength={MAX_DRAFT_REPLY_LENGTH}
                          disabled={!canApproveDraft || isBusy}
                          value={editedText}
                          onChange={(event) =>
                            setDraftEdits((prev) => ({
                              ...prev,
                              [draft.id]: event.target.value,
                            }))
                          }
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="xs"
                          variant="default"
                          disabled={!canApproveDraft || isBusy || editedText.trim().length === 0}
                          onClick={() => void handleApproveDraft(draft)}
                        >
                          <CheckIcon className="size-3" aria-hidden />
                          <T>Approve & Send</T>
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={!canDismissDraft || isBusy}
                          onClick={() => void handleDismissDraft(draft)}
                        >
                          <XIcon className="size-3" aria-hidden />
                          <T>Dismiss</T>
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          disabled={!canTakeoverContact || isBusy}
                          onClick={() =>
                            void handleContactTakeover(draft.jid, true, draft.contactName)
                          }
                        >
                          <UserCheckIcon className="size-3" aria-hidden />
                          <T>Take Over (Pause 15m)</T>
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {showResolvedDrafts && resolvedDrafts.length > 0 ? (
              <div className="space-y-1.5 border-t border-border/50 pt-2.5">
                <p className="text-2xs font-medium text-muted-foreground">
                  <T>Recent resolved drafts</T>
                </p>
                <ul className="divide-y divide-border/50 rounded-md border border-border/60 bg-background/50">
                  {resolvedDrafts.slice(0, 10).map((draft) => (
                    <li key={draft.id} className="space-y-1 px-2.5 py-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-foreground">
                            {draft.contactName || draft.jid}
                          </span>
                          <Badge
                            variant={draft.status === "approved" ? "success" : "outline"}
                            size="sm"
                          >
                            {draft.status === "approved" ? <T>Approved</T> : <T>Dismissed</T>}
                          </Badge>
                        </div>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {formatDateTimeTimestamp(
                            draft.resolvedAt ?? draft.createdAt,
                            timestampFormat,
                          )}
                        </span>
                      </div>
                      <p className="truncate text-muted-foreground">{draft.draftText}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Recent Conversations & Contact Takeover */}
            <div className="space-y-2 border-t border-border/50 pt-3">
              <div className="flex items-center justify-between gap-2">
                <h5 className="text-xs font-medium text-foreground">
                  <T>Recent conversations</T>
                </h5>
                <span className="text-2xs text-muted-foreground">
                  {gt`${plural(
                    { count: messages.length },
                    {
                      one: part`${{ count: messages.length }} message`,
                      other: part`${{ count: messages.length }} messages`,
                    },
                  )}`}
                </span>
              </div>

              {recentContacts.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {recentContacts.map((contact) => {
                    const paused = isContactPaused(contact, referenceTimeMs);
                    const isContactBusy = busyContactJid === contact.jid;
                    const displayName = contact.contactName || contact.jid;
                    return (
                      <div
                        key={contact.jid}
                        className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 px-2 py-1 text-xs"
                      >
                        <span className="max-w-36 truncate font-medium text-foreground">
                          {displayName}
                        </span>
                        {paused ? (
                          <Badge variant="warning" size="sm">
                            <T>Paused</T>
                          </Badge>
                        ) : null}
                        <Button
                          size="micro"
                          variant="ghost"
                          disabled={!canTakeoverContact || isContactBusy}
                          onClick={() =>
                            void handleContactTakeover(contact.jid, !paused, contact.contactName)
                          }
                        >
                          {paused ? <T>Resume</T> : <T>Pause 15m</T>}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {messages.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  <T>No recent WhatsApp bot conversations recorded yet.</T>
                </p>
              ) : (
                <ul className="max-h-56 divide-y divide-border/50 overflow-y-auto rounded-md border border-border/60 bg-background/60">
                  {messages.slice(0, 15).map((message) => (
                    <li key={message.id} className="space-y-0.5 px-2.5 py-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Badge
                            variant={message.direction === "out" ? "secondary" : "outline"}
                            size="sm"
                          >
                            {message.direction === "out" ? <T>Out</T> : <T>In</T>}
                          </Badge>
                          <span className="truncate font-medium text-foreground">
                            {message.contactName || message.jid}
                          </span>
                          {message.isGroup ? (
                            <Badge variant="outline" size="sm">
                              <T>Group</T>
                            </Badge>
                          ) : null}
                          {message.messageType !== "text" ? (
                            <Badge variant="outline" size="sm">
                              {message.messageType}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="font-mono text-2xs text-muted-foreground">
                          {formatDateTimeTimestamp(message.createdAt, timestampFormat)}
                        </span>
                      </div>
                      <p className="text-muted-foreground">
                        {message.body || message.mediaSummary || ""}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bot Behavior & Safety Card */}
      <WhatsAppBotBehaviorCard
        sectionId={sectionId}
        autoReply={autoReply}
        readOnly={readOnly}
        onUpdateAutoReply={onUpdateAutoReply}
      />

      {/* Per-Contact / Group Rules Editor */}
      <WhatsAppContactRulesCard
        sectionId={sectionId}
        rules={autoReply.contactRules}
        readOnly={readOnly}
        onChange={(contactRules) => onUpdateAutoReply({ contactRules })}
      />

      {/* 0-LLM Instant FAQ Rules Editor */}
      <WhatsAppFaqRulesCard
        sectionId={sectionId}
        rules={autoReply.faqRules}
        readOnly={readOnly}
        onChange={(faqRules) => onUpdateAutoReply({ faqRules })}
      />
    </div>
  );
}

function WhatsAppBotBehaviorCard({
  sectionId,
  autoReply,
  readOnly,
  onUpdateAutoReply,
}: {
  readonly sectionId: string;
  readonly autoReply: WhatsAppAutoReplyConfig;
  readonly readOnly: boolean;
  readonly onUpdateAutoReply: (patch: Partial<WhatsAppAutoReplyConfig>) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const [promptExpanded, setPromptExpanded] = useState(false);
  const [customPromptDraft, setCustomPromptDraft] = useState<string | null>(null);
  const [debounceDraft, setDebounceDraft] = useState<string | null>(null);
  const [cooldownDraft, setCooldownDraft] = useState<string | null>(null);
  const [maxRepliesDraft, setMaxRepliesDraft] = useState<string | null>(null);
  const [keywordsDraft, setKeywordsDraft] = useState<string | null>(null);

  const selectedModeOption =
    MODE_OPTIONS.find((option) => option.value === autoReply.defaultMode) ?? MODE_OPTIONS[1]!;
  const selectedVoiceOption =
    VOICE_NOTE_OPTIONS.find((option) => option.value === autoReply.voiceNoteReplyMode) ??
    VOICE_NOTE_OPTIONS[0]!;

  const commitCustomPrompt = (raw: string) => {
    setCustomPromptDraft(null);
    if (readOnly) return;
    const next = raw.slice(0, MAX_CUSTOM_PERSONA_LENGTH);
    if (next !== autoReply.customPersonaPrompt) {
      onUpdateAutoReply({ customPersonaPrompt: next });
    }
  };

  const commitKeywords = (raw: string) => {
    setKeywordsDraft(null);
    if (readOnly) return;
    const next = parseCommaList(raw, MAX_ESCALATION_KEYWORDS, MAX_ESCALATION_KEYWORD_LENGTH);
    onUpdateAutoReply({ escalationKeywords: next });
  };

  return (
    <div className="space-y-3.5 rounded-lg border border-border/70 bg-background/70 p-3.5">
      <div className="flex items-center gap-2">
        <SlidersHorizontalIcon className="size-3.5 text-muted-foreground" aria-hidden />
        <h4 className="text-xs font-semibold tracking-tight text-foreground">
          <T>Bot behavior & safety</T>
        </h4>
      </div>

      {/* Primary Switches & Mode */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-4 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
          <div className="space-y-0.5">
            <Label htmlFor={`${sectionId}-auto-reply-enabled`}>
              <T>Enable auto-responder</T>
            </Label>
            <p className="text-xs text-muted-foreground">
              <T>Opt in to let Orbis draft or send WhatsApp replies for incoming chats.</T>
            </p>
          </div>
          <Switch
            id={`${sectionId}-auto-reply-enabled`}
            checked={autoReply.enabled}
            disabled={readOnly}
            aria-label={gt`Enable auto-responder`}
            onCheckedChange={(checked) => onUpdateAutoReply({ enabled: Boolean(checked) })}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`${sectionId}-default-mode`}>
              <T>Default mode</T>
            </Label>
            <Select
              value={autoReply.defaultMode}
              disabled={readOnly}
              onValueChange={(next) => {
                if (isAutoReplyMode(next)) {
                  onUpdateAutoReply({ defaultMode: next });
                }
              }}
            >
              <SelectTrigger
                id={`${sectionId}-default-mode`}
                size="sm"
                aria-label={gt`Default mode`}
                disabled={readOnly}
              >
                <SelectValue>{m(selectedModeOption.label)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {MODE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${sectionId}-voice-note-mode`}>
              <T>Voice note reply</T>
            </Label>
            <Select
              value={autoReply.voiceNoteReplyMode}
              disabled={readOnly}
              onValueChange={(next) => {
                if (isVoiceNoteReplyMode(next)) {
                  onUpdateAutoReply({ voiceNoteReplyMode: next });
                }
              }}
            >
              <SelectTrigger
                id={`${sectionId}-voice-note-mode`}
                size="sm"
                aria-label={gt`Voice note reply`}
                disabled={readOnly}
              >
                <SelectValue>{m(selectedVoiceOption.label)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {VOICE_NOTE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
            <div className="space-y-0.5">
              <Label htmlFor={`${sectionId}-allow-groups`}>
                <T>Allow group chats</T>
              </Label>
              <p className="text-2xs text-muted-foreground">
                <T>Respond in groups when explicitly mentioned or matched by rules.</T>
              </p>
            </div>
            <Switch
              id={`${sectionId}-allow-groups`}
              size="sm"
              checked={autoReply.allowGroups}
              disabled={readOnly}
              aria-label={gt`Allow group chats`}
              onCheckedChange={(checked) => onUpdateAutoReply({ allowGroups: Boolean(checked) })}
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
            <div className="space-y-0.5">
              <Label htmlFor={`${sectionId}-obsidian-knowledge`}>
                <T>Use Obsidian knowledge</T>
              </Label>
              <p className="text-2xs text-muted-foreground">
                <T>Include relevant vault notes when drafting replies.</T>
              </p>
            </div>
            <Switch
              id={`${sectionId}-obsidian-knowledge`}
              size="sm"
              checked={autoReply.useObsidianKnowledge}
              disabled={readOnly}
              aria-label={gt`Use Obsidian knowledge`}
              onCheckedChange={(checked) =>
                onUpdateAutoReply({ useObsidianKnowledge: Boolean(checked) })
              }
            />
          </div>
        </div>
      </div>

      {/* Persona Presets */}
      <div className="space-y-2 border-t border-border/50 pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label>
            <T>Persona preset</T>
          </Label>
          {autoReply.personaPreset !== "custom" ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => setPromptExpanded((prev) => !prev)}
            >
              {promptExpanded ? <T>Hide custom prompt</T> : <T>Edit custom prompt</T>}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PERSONA_OPTIONS.map((preset) => {
            const active = autoReply.personaPreset === preset.value;
            return (
              <Button
                key={preset.value}
                size="xs"
                variant={active ? "secondary" : "outline"}
                disabled={readOnly}
                aria-pressed={active}
                onClick={() => onUpdateAutoReply({ personaPreset: preset.value })}
              >
                {m(preset.label)}
              </Button>
            );
          })}
        </div>
        {autoReply.personaPreset === "custom" || promptExpanded ? (
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-custom-persona`}>
              <T>Custom persona prompt</T>
            </Label>
            <Textarea
              id={`${sectionId}-custom-persona`}
              size="sm"
              rows={2}
              maxLength={MAX_CUSTOM_PERSONA_LENGTH}
              disabled={readOnly}
              placeholder={gt`Describe tone, boundaries, language preference, and sign-off style…`}
              value={customPromptDraft ?? autoReply.customPersonaPrompt}
              onChange={(event) => setCustomPromptDraft(event.target.value)}
              onBlur={(event) => commitCustomPrompt(event.target.value)}
            />
          </div>
        ) : null}
      </div>

      {/* Away Schedule */}
      <div className="space-y-2.5 border-t border-border/50 pt-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <ClockIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <Label htmlFor={`${sectionId}-away-enabled`}>
              <T>Away schedule</T>
            </Label>
          </div>
          <Switch
            id={`${sectionId}-away-enabled`}
            size="sm"
            checked={autoReply.awaySchedule.enabled}
            disabled={readOnly}
            aria-label={gt`Enable away schedule`}
            onCheckedChange={(checked) =>
              onUpdateAutoReply({
                awaySchedule: { ...autoReply.awaySchedule, enabled: Boolean(checked) },
              })
            }
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-away-start`}>
              <T>Away start hour</T>
            </Label>
            <Select
              value={String(autoReply.awaySchedule.startHour)}
              disabled={readOnly}
              onValueChange={(next) => {
                if (typeof next !== "string") return;
                const parsed = clampInt(next, 0, 23, autoReply.awaySchedule.startHour);
                onUpdateAutoReply({
                  awaySchedule: { ...autoReply.awaySchedule, startHour: parsed },
                });
              }}
            >
              <SelectTrigger
                id={`${sectionId}-away-start`}
                size="sm"
                aria-label={gt`Away start hour`}
                disabled={readOnly}
              >
                <SelectValue>{formatHourOption(autoReply.awaySchedule.startHour)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {HOURS.map((hour) => (
                  <SelectItem key={hour} value={String(hour)}>
                    {formatHourOption(hour)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-away-end`}>
              <T>Away end hour</T>
            </Label>
            <Select
              value={String(autoReply.awaySchedule.endHour)}
              disabled={readOnly}
              onValueChange={(next) => {
                if (typeof next !== "string") return;
                const parsed = clampInt(next, 0, 23, autoReply.awaySchedule.endHour);
                onUpdateAutoReply({
                  awaySchedule: { ...autoReply.awaySchedule, endHour: parsed },
                });
              }}
            >
              <SelectTrigger
                id={`${sectionId}-away-end`}
                size="sm"
                aria-label={gt`Away end hour`}
                disabled={readOnly}
              >
                <SelectValue>{formatHourOption(autoReply.awaySchedule.endHour)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {HOURS.map((hour) => (
                  <SelectItem key={hour} value={String(hour)}>
                    {formatHourOption(hour)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-md border border-border/60 bg-muted/20 px-3 py-2">
          <Label htmlFor={`${sectionId}-calendar-busy`}>
            <T>Auto-activate during Calendar meetings</T>
          </Label>
          <Switch
            id={`${sectionId}-calendar-busy`}
            size="sm"
            checked={autoReply.awaySchedule.respectCalendarBusy}
            disabled={readOnly}
            aria-label={gt`Auto-activate during Calendar meetings`}
            onCheckedChange={(checked) =>
              onUpdateAutoReply({
                awaySchedule: {
                  ...autoReply.awaySchedule,
                  respectCalendarBusy: Boolean(checked),
                },
              })
            }
          />
        </div>
      </div>

      {/* Timing & Rate Limits */}
      <div className="grid gap-3 border-t border-border/50 pt-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor={`${sectionId}-debounce-ms`}>
            <T>Debounce (ms)</T>
          </Label>
          <Input
            id={`${sectionId}-debounce-ms`}
            size="sm"
            type="number"
            min={1000}
            max={15000}
            step={500}
            disabled={readOnly}
            value={debounceDraft ?? String(autoReply.debounceMs)}
            onChange={(event) => setDebounceDraft(event.target.value)}
            onBlur={(event) => {
              const next = clampInt(event.target.value, 1000, 15000, autoReply.debounceMs);
              setDebounceDraft(null);
              if (!readOnly && next !== autoReply.debounceMs) {
                onUpdateAutoReply({ debounceMs: next });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor={`${sectionId}-takeover-cooldown`}>
            <T>Takeover cooldown (min)</T>
          </Label>
          <Input
            id={`${sectionId}-takeover-cooldown`}
            size="sm"
            type="number"
            min={1}
            max={240}
            disabled={readOnly}
            value={cooldownDraft ?? String(autoReply.humanTakeoverCooldownMinutes)}
            onChange={(event) => setCooldownDraft(event.target.value)}
            onBlur={(event) => {
              const next = clampInt(
                event.target.value,
                1,
                240,
                autoReply.humanTakeoverCooldownMinutes,
              );
              setCooldownDraft(null);
              if (!readOnly && next !== autoReply.humanTakeoverCooldownMinutes) {
                onUpdateAutoReply({ humanTakeoverCooldownMinutes: next });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        </div>

        <div className="space-y-1">
          <Label htmlFor={`${sectionId}-max-replies`}>
            <T>Max replies / contact / hr</T>
          </Label>
          <Input
            id={`${sectionId}-max-replies`}
            size="sm"
            type="number"
            min={1}
            max={60}
            disabled={readOnly}
            value={maxRepliesDraft ?? String(autoReply.maxRepliesPerContactPerHour)}
            onChange={(event) => setMaxRepliesDraft(event.target.value)}
            onBlur={(event) => {
              const next = clampInt(
                event.target.value,
                1,
                60,
                autoReply.maxRepliesPerContactPerHour,
              );
              setMaxRepliesDraft(null);
              if (!readOnly && next !== autoReply.maxRepliesPerContactPerHour) {
                onUpdateAutoReply({ maxRepliesPerContactPerHour: next });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        </div>
      </div>

      {/* Escalation Keywords */}
      <div className="space-y-1.5 border-t border-border/50 pt-3">
        <Label htmlFor={`${sectionId}-escalation-keywords`}>
          <T>Escalation keywords (comma-separated)</T>
        </Label>
        <Input
          id={`${sectionId}-escalation-keywords`}
          size="sm"
          autoCapitalize="none"
          spellCheck={false}
          disabled={readOnly}
          placeholder={gt`otp, transfer, refund, urgent`}
          value={keywordsDraft ?? autoReply.escalationKeywords.join(", ")}
          onChange={(event) => setKeywordsDraft(event.target.value)}
          onBlur={(event) => commitKeywords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitKeywords(event.currentTarget.value);
            }
          }}
        />
        <p className="text-2xs text-muted-foreground">
          <T>Messages matching these words always escalate for human review before sending.</T>
        </p>
      </div>

      {/* Privacy Firewall Reminder */}
      <Alert variant="info" size="compact">
        <ShieldCheckIcon aria-hidden />
        <AlertTitle>
          <T>Privacy Firewall enforced</T>
        </AlertTitle>
        <AlertDescription>
          <T>
            Contacts in your Never-Read list (Partner/Family) are always hard-blocked before
            messages touch the database or AI.
          </T>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function WhatsAppContactRulesCard({
  sectionId,
  rules,
  readOnly,
  onChange,
}: {
  readonly sectionId: string;
  readonly rules: ReadonlyArray<WhatsAppContactRule>;
  readonly readOnly: boolean;
  readonly onChange: (next: ReadonlyArray<WhatsAppContactRule>) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const [contactMatchDraft, setContactMatchDraft] = useState("");
  const [labelDraft, setLabelDraft] = useState("");
  const [modeDraft, setModeDraft] = useState<WhatsAppAutoReplyMode>("draft-approval");
  const [instructionsDraft, setInstructionsDraft] = useState("");

  const atLimit = rules.length >= MAX_CONTACT_RULES;
  const trimmedMatch = contactMatchDraft.trim().slice(0, MAX_CONTACT_MATCH_LENGTH);
  const canAdd = !readOnly && !atLimit && trimmedMatch.length > 0;

  const selectedModeOption =
    MODE_OPTIONS.find((option) => option.value === modeDraft) ?? MODE_OPTIONS[0]!;

  const handleAddRule = () => {
    if (!canAdd) return;
    const trimmedLabel = labelDraft.trim().slice(0, MAX_CONTACT_LABEL_LENGTH);
    const trimmedInstructions = instructionsDraft.trim().slice(0, MAX_CONTACT_INSTRUCTIONS_LENGTH);
    const nextRule: WhatsAppContactRule = {
      id: `wa-contact-${randomUUID()}`.slice(0, 80),
      contactMatch: trimmedMatch,
      mode: modeDraft,
      ...(trimmedLabel.length > 0 ? { label: trimmedLabel } : {}),
      ...(trimmedInstructions.length > 0 ? { customInstructions: trimmedInstructions } : {}),
    };
    onChange([...rules, nextRule].slice(0, MAX_CONTACT_RULES));
    setContactMatchDraft("");
    setLabelDraft("");
    setInstructionsDraft("");
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-background/70 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="text-xs font-semibold tracking-tight text-foreground">
            <T>Per-contact & group rules</T>
          </h4>
          <p className="text-2xs text-muted-foreground">
            <T>Override reply mode or instructions for specific numbers, JIDs, or group names.</T>
          </p>
        </div>
        <Badge variant="outline" size="sm">
          <Var>{rules.length}</Var> / <Var>{MAX_CONTACT_RULES}</Var>
        </Badge>
      </div>

      {rules.length > 0 ? (
        <ul className="divide-y divide-border/50 rounded-md border border-border/60 bg-muted/20">
          {rules.map((rule) => {
            const ruleModeOption =
              MODE_OPTIONS.find((option) => option.value === rule.mode) ?? MODE_OPTIONS[0]!;
            return (
              <li
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {rule.label ? (
                      <span className="text-xs font-medium text-foreground">{rule.label}</span>
                    ) : null}
                    <span className="truncate font-mono text-xs text-muted-foreground">
                      {rule.contactMatch}
                    </span>
                  </div>
                  {rule.customInstructions ? (
                    <p className="truncate text-2xs text-muted-foreground">
                      {rule.customInstructions}
                    </p>
                  ) : null}
                </div>

                <div className="flex items-center gap-1.5">
                  <div className="w-44 shrink-0">
                    <Select
                      value={rule.mode}
                      disabled={readOnly}
                      onValueChange={(next) => {
                        if (!isAutoReplyMode(next)) return;
                        onChange(
                          rules.map((candidate) =>
                            candidate.id === rule.id ? { ...candidate, mode: next } : candidate,
                          ),
                        );
                      }}
                    >
                      <SelectTrigger
                        size="xs"
                        aria-label={gt`Reply mode for ${{ contact: rule.label ?? rule.contactMatch }}`}
                        disabled={readOnly}
                      >
                        <SelectValue>{m(ruleModeOption.label)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        {MODE_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {m(option.label)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={readOnly}
                    aria-label={gt`Remove rule for ${{ contact: rule.label ?? rule.contactMatch }}`}
                    onClick={() => onChange(rules.filter((candidate) => candidate.id !== rule.id))}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>No per-contact rules configured. All contacts follow the default mode above.</T>
        </p>
      )}

      <div className="space-y-2.5 rounded-md border border-border/60 bg-muted/20 p-3">
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-contact-match`}>
              <T>Contact or group match</T>
            </Label>
            <Input
              id={`${sectionId}-contact-match`}
              size="sm"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={MAX_CONTACT_MATCH_LENGTH}
              disabled={readOnly || atLimit}
              placeholder={gt`e.g. +62812... or VIP Group`}
              value={contactMatchDraft}
              onChange={(event) => setContactMatchDraft(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-contact-label`}>
              <T>Label (optional)</T>
            </Label>
            <Input
              id={`${sectionId}-contact-label`}
              size="sm"
              maxLength={MAX_CONTACT_LABEL_LENGTH}
              disabled={readOnly || atLimit}
              placeholder={gt`e.g. Client Support`}
              value={labelDraft}
              onChange={(event) => setLabelDraft(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-contact-mode`}>
              <T>Mode</T>
            </Label>
            <Select
              value={modeDraft}
              disabled={readOnly || atLimit}
              onValueChange={(next) => {
                if (isAutoReplyMode(next)) {
                  setModeDraft(next);
                }
              }}
            >
              <SelectTrigger
                id={`${sectionId}-contact-mode`}
                size="sm"
                aria-label={gt`New contact rule mode`}
                disabled={readOnly || atLimit}
              >
                <SelectValue>{m(selectedModeOption.label)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {MODE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor={`${sectionId}-contact-instructions`}>
              <T>Custom instructions (optional)</T>
            </Label>
            <Input
              id={`${sectionId}-contact-instructions`}
              size="sm"
              maxLength={MAX_CONTACT_INSTRUCTIONS_LENGTH}
              disabled={readOnly || atLimit}
              placeholder={gt`e.g. Reply in formal English and offer a callback slot`}
              value={instructionsDraft}
              onChange={(event) => setInstructionsDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleAddRule();
                }
              }}
            />
          </div>
          <Button size="sm" variant="outline" disabled={!canAdd} onClick={handleAddRule}>
            <PlusIcon className="size-3.5" aria-hidden />
            <T>Add rule</T>
          </Button>
        </div>
      </div>
    </div>
  );
}

function WhatsAppFaqRulesCard({
  sectionId,
  rules,
  readOnly,
  onChange,
}: {
  readonly sectionId: string;
  readonly rules: ReadonlyArray<WhatsAppFaqRule>;
  readonly readOnly: boolean;
  readonly onChange: (next: ReadonlyArray<WhatsAppFaqRule>) => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const [keywordsDraft, setKeywordsDraft] = useState("");
  const [matchModeDraft, setMatchModeDraft] = useState<WhatsAppFaqMatchMode>("contains");
  const [replyTextDraft, setReplyTextDraft] = useState("");

  const atLimit = rules.length >= MAX_FAQ_RULES;
  const parsedKeywords = parseCommaList(keywordsDraft, MAX_FAQ_KEYWORDS, MAX_FAQ_KEYWORD_LENGTH);
  const trimmedReply = replyTextDraft.trim().slice(0, MAX_FAQ_REPLY_LENGTH);
  const canAdd = !readOnly && !atLimit && parsedKeywords.length > 0 && trimmedReply.length > 0;

  const selectedMatchOption =
    FAQ_MATCH_MODE_OPTIONS.find((option) => option.value === matchModeDraft) ??
    FAQ_MATCH_MODE_OPTIONS[0]!;

  const handleAddFaq = () => {
    if (!canAdd) return;
    const nextRule: WhatsAppFaqRule = {
      id: `wa-faq-${randomUUID()}`.slice(0, 80),
      keywords: parsedKeywords,
      matchMode: matchModeDraft,
      replyText: trimmedReply,
      enabled: true,
    };
    onChange([...rules, nextRule].slice(0, MAX_FAQ_RULES));
    setKeywordsDraft("");
    setReplyTextDraft("");
  };

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-background/70 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="text-xs font-semibold tracking-tight text-foreground">
            <T>0-LLM instant FAQ rules</T>
          </h4>
          <p className="text-2xs text-muted-foreground">
            <T>Reply immediately to common keywords without calling an AI model.</T>
          </p>
        </div>
        <Badge variant="outline" size="sm">
          <Var>{rules.length}</Var> / <Var>{MAX_FAQ_RULES}</Var>
        </Badge>
      </div>

      {rules.length > 0 ? (
        <ul className="divide-y divide-border/50 rounded-md border border-border/60 bg-muted/20">
          {rules.map((rule) => {
            const matchOption =
              FAQ_MATCH_MODE_OPTIONS.find((option) => option.value === rule.matchMode) ??
              FAQ_MATCH_MODE_OPTIONS[0]!;
            return (
              <li key={rule.id} className="space-y-1.5 px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <Switch
                      size="sm"
                      checked={rule.enabled}
                      disabled={readOnly}
                      aria-label={gt`Enable FAQ rule for ${{ keywords: rule.keywords.join(", ") }}`}
                      onCheckedChange={(checked) =>
                        onChange(
                          rules.map((candidate) =>
                            candidate.id === rule.id
                              ? { ...candidate, enabled: Boolean(checked) }
                              : candidate,
                          ),
                        )
                      }
                    />
                    <Badge variant="secondary" size="sm">
                      {m(matchOption.label)}
                    </Badge>
                    {rule.keywords.map((keyword) => (
                      <Badge key={keyword} variant="outline" size="sm">
                        <span className="font-mono text-2xs">{keyword}</span>
                      </Badge>
                    ))}
                  </div>
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={readOnly}
                    aria-label={gt`Remove FAQ rule`}
                    onClick={() => onChange(rules.filter((candidate) => candidate.id !== rule.id))}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{rule.replyText}</p>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>No instant FAQ rules configured yet.</T>
        </p>
      )}

      <div className="space-y-2.5 rounded-md border border-border/60 bg-muted/20 p-3">
        <div className="grid gap-2.5 sm:grid-cols-3">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${sectionId}-faq-keywords`}>
              <T>Keywords (comma-separated)</T>
            </Label>
            <Input
              id={`${sectionId}-faq-keywords`}
              size="sm"
              autoCapitalize="none"
              spellCheck={false}
              disabled={readOnly || atLimit}
              placeholder={gt`e.g. price, pricing, pricelist`}
              value={keywordsDraft}
              onChange={(event) => setKeywordsDraft(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-faq-match-mode`}>
              <T>Match mode</T>
            </Label>
            <Select
              value={matchModeDraft}
              disabled={readOnly || atLimit}
              onValueChange={(next) => {
                if (isFaqMatchMode(next)) {
                  setMatchModeDraft(next);
                }
              }}
            >
              <SelectTrigger
                id={`${sectionId}-faq-match-mode`}
                size="sm"
                aria-label={gt`FAQ match mode`}
                disabled={readOnly || atLimit}
              >
                <SelectValue>{m(selectedMatchOption.label)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {FAQ_MATCH_MODE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {m(option.label)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor={`${sectionId}-faq-reply`}>
            <T>Instant reply text</T>
          </Label>
          <Textarea
            id={`${sectionId}-faq-reply`}
            size="sm"
            rows={2}
            maxLength={MAX_FAQ_REPLY_LENGTH}
            disabled={readOnly || atLimit}
            placeholder={gt`Exact reply sent immediately when a keyword matches…`}
            value={replyTextDraft}
            onChange={(event) => setReplyTextDraft(event.target.value)}
          />
        </div>

        <div className="flex justify-end">
          <Button size="sm" variant="outline" disabled={!canAdd} onClick={handleAddFaq}>
            <PlusIcon className="size-3.5" aria-hidden />
            <T>Add FAQ rule</T>
          </Button>
        </div>
      </div>
    </div>
  );
}
