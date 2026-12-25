import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isSecretReference,
  type EmailDigestItem,
  type EmailDraftReply,
  type EmailDraftStatus,
  type EmailGatewayConfig,
  type EnvironmentId,
  type TimestampFormat,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  InboxIcon,
  MailIcon,
  RefreshCwIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { m as standaloneMessages } from "../../i18n/messages";
import {
  emailGatewayDigest,
  emailGatewayDraftApproveSend,
  emailGatewayDraftCreate,
  emailGatewayDraftDismiss,
  emailGatewayDraftsList,
} from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const SECRET_MASK = "••••••";
const MAX_HOST_LENGTH = 255;
const MAX_USERNAME_LENGTH = 320;
const MAX_MAILBOX_LENGTH = 120;
const MAX_DRAFT_LIST_LIMIT = 50;
const MAX_DRAFT_SUBJECT_LENGTH = 500;
const MAX_DRAFT_BODY_LENGTH = 20_000;

type HostPresetId = "gmail" | "icloud" | "fastmail" | "custom";

interface HostPreset {
  readonly id: Exclude<HostPresetId, "custom">;
  readonly label: Msg | string;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly smtpHost: string;
  readonly smtpPort: number;
}

const HOST_PRESETS: ReadonlyArray<HostPreset> = [
  {
    id: "gmail",
    label: msg("Gmail"),
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
  },
  {
    id: "icloud",
    label: msg("iCloud"),
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
  },
  {
    id: "fastmail",
    label: msg("Fastmail"),
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    smtpHost: "smtp.fastmail.com",
    smtpPort: 465,
  },
];

const DRAFT_STATUS_LABELS: Readonly<Record<EmailDraftStatus, Msg | string>> = {
  pending: msg("Pending"),
  approved: msg("Approved"),
  sent: msg("Sent"),
  dismissed: msg("Dismissed"),
};

function draftStatusBadgeVariant(
  status: EmailDraftStatus,
): "info" | "success" | "secondary" | "outline" {
  switch (status) {
    case "pending":
      return "info";
    case "approved":
      return "secondary";
    case "sent":
      return "success";
    case "dismissed":
      return "outline";
  }
}

function detectHostPreset(config: EmailGatewayConfig): HostPresetId {
  const imapHost = config.imapHost.trim().toLowerCase();
  const smtpHost = config.smtpHost.trim().toLowerCase();
  for (const preset of HOST_PRESETS) {
    if (
      imapHost === preset.imapHost &&
      config.imapPort === preset.imapPort &&
      smtpHost === preset.smtpHost &&
      config.smtpPort === preset.smtpPort
    ) {
      return preset.id;
    }
  }
  return "custom";
}

function isPasswordConfigured(value: EmailGatewayConfig["password"]): boolean {
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  return true;
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function extractCommandError(failure: unknown, fallback: string): string {
  if (failure instanceof Error) {
    return thrownErrorMessage(failure, standaloneMessages) ?? failure.message;
  }
  return fallback;
}

export interface EmailGatewayPanelProps {
  readonly environmentId: EnvironmentId;
  readonly emailGateway: EmailGatewayConfig;
  readonly timestampFormat: TimestampFormat;
  readonly readOnly?: boolean;
  readonly onUpdateEmailGateway: (patch: Partial<EmailGatewayConfig>) => void;
}

export function EmailGatewayPanel({
  environmentId,
  emailGateway,
  timestampFormat,
  readOnly = false,
  onUpdateEmailGateway,
}: EmailGatewayPanelProps) {
  const gt = useGT();
  const m = useMessages();
  const sectionId = useId();

  const canDigest = useAtomValue(emailGatewayDigest.permissionAtom(environmentId));
  const canListDrafts = useAtomValue(emailGatewayDraftsList.permissionAtom(environmentId));
  const canCreateDraft = useAtomValue(emailGatewayDraftCreate.permissionAtom(environmentId));
  const canApproveSend = useAtomValue(emailGatewayDraftApproveSend.permissionAtom(environmentId));
  const canDismissDraft = useAtomValue(emailGatewayDraftDismiss.permissionAtom(environmentId));

  const runDigest = useAtomCommand(emailGatewayDigest, { reportFailure: false });
  const fetchDrafts = useAtomCommand(emailGatewayDraftsList, { reportFailure: false });
  const runCreateDraft = useAtomCommand(emailGatewayDraftCreate, { reportFailure: false });
  const runApproveSend = useAtomCommand(emailGatewayDraftApproveSend, { reportFailure: false });
  const runDismissDraft = useAtomCommand(emailGatewayDraftDismiss, { reportFailure: false });

  const [imapHostDraft, setImapHostDraft] = useState<string | null>(null);
  const [imapPortDraft, setImapPortDraft] = useState<string | null>(null);
  const [smtpHostDraft, setSmtpHostDraft] = useState<string | null>(null);
  const [smtpPortDraft, setSmtpPortDraft] = useState<string | null>(null);
  const [usernameDraft, setUsernameDraft] = useState<string | null>(null);
  const [passwordDraft, setPasswordDraft] = useState("");
  const [mailboxDraft, setMailboxDraft] = useState<string | null>(null);
  const [maxDigestDraft, setMaxDigestDraft] = useState<string | null>(null);

  const [digestItems, setDigestItems] = useState<ReadonlyArray<EmailDigestItem>>([]);
  const [digestFetchedAt, setDigestFetchedAt] = useState<string | null>(null);
  const [digestLoading, setDigestLoading] = useState(false);

  const [drafts, setDrafts] = useState<ReadonlyArray<EmailDraftReply>>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [showResolvedDrafts, setShowResolvedDrafts] = useState(false);

  const [composingUid, setComposingUid] = useState<string | null>(null);
  const [composeBody, setComposeBody] = useState("");
  const [creatingUid, setCreatingUid] = useState<string | null>(null);

  const [draftSubjectEdits, setDraftSubjectEdits] = useState<Readonly<Record<string, string>>>({});
  const [draftBodyEdits, setDraftBodyEdits] = useState<Readonly<Record<string, string>>>({});
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);

  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelNotice, setPanelNotice] = useState<string | null>(null);

  const loadDrafts = async () => {
    if (!emailGateway.enabled || !canListDrafts) return;
    setDraftsLoading(true);
    const result = await fetchDrafts({
      environmentId,
      input: { status: "all", limit: MAX_DRAFT_LIST_LIMIT },
    });
    setDraftsLoading(false);
    if (result._tag === "Success") {
      setDrafts(result.value.drafts);
      return;
    }
    setPanelError(
      extractCommandError(
        squashAtomCommandFailure(result),
        gt`Failed to load email draft replies.`,
      ),
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads queued email reply drafts only when Email Gateway is explicitly enabled.
  useEffect(() => {
    if (!emailGateway.enabled || !canListDrafts) return;
    let cancelled = false;
    void (async () => {
      setDraftsLoading(true);
      const result = await fetchDrafts({
        environmentId,
        input: { status: "all", limit: MAX_DRAFT_LIST_LIMIT },
      });
      if (cancelled) return;
      if (result._tag === "Success") {
        setDrafts(result.value.drafts);
      } else {
        setPanelError(
          extractCommandError(
            squashAtomCommandFailure(result),
            gt`Failed to load email draft replies.`,
          ),
        );
      }
      setDraftsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [canListDrafts, emailGateway.enabled, environmentId, fetchDrafts, gt]);

  const activePreset = detectHostPreset(emailGateway);
  const passwordConfigured = isPasswordConfigured(emailGateway.password);
  const passwordPlaceholder =
    emailGateway.password === SECRET_MASK
      ? gt`Saved in secret store. Paste to replace`
      : isSecretReference(emailGateway.password)
        ? gt`Managed by secret provider. Paste to replace`
        : gt`App password or IMAP/SMTP password`;

  const applyPreset = (preset: HostPreset) => {
    if (readOnly) return;
    setImapHostDraft(null);
    setImapPortDraft(null);
    setSmtpHostDraft(null);
    setSmtpPortDraft(null);
    onUpdateEmailGateway({
      imapHost: preset.imapHost,
      imapPort: preset.imapPort,
      smtpHost: preset.smtpHost,
      smtpPort: preset.smtpPort,
    });
  };

  const selectCustomPreset = () => {
    if (readOnly) return;
    setImapHostDraft(null);
    setImapPortDraft(null);
    setSmtpHostDraft(null);
    setSmtpPortDraft(null);
    if (activePreset !== "custom") {
      onUpdateEmailGateway({
        imapHost: "",
        imapPort: 993,
        smtpHost: "",
        smtpPort: 465,
      });
    }
    document.getElementById(`${sectionId}-imap-host`)?.focus();
  };

  const commitPassword = () => {
    if (readOnly) return;
    const trimmed = passwordDraft.trim();
    if (trimmed.length === 0) return;
    setPasswordDraft("");
    onUpdateEmailGateway({ password: trimmed });
    setPanelNotice(gt`Email password updated.`);
  };

  const handleFetchDigest = async () => {
    if (!emailGateway.enabled || !canDigest || digestLoading) return;
    setDigestLoading(true);
    setPanelError(null);
    setPanelNotice(null);

    const result = await runDigest({
      environmentId,
      input: {
        limit: emailGateway.maxDigestEmails,
        mailbox: emailGateway.mailbox,
        unreadOnly: true,
      },
    });
    setDigestLoading(false);

    if (result._tag === "Success") {
      setDigestItems(result.value.items);
      setDigestFetchedAt(result.value.fetchedAt);
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to fetch email digest.`),
    );
  };

  const startComposeReply = (item: EmailDigestItem) => {
    setComposingUid(item.uid);
    const subjectLine = item.subject.trim();
    setComposeBody(
      subjectLine.length > 0
        ? gt`Thanks for your message regarding "${{ subject: subjectLine }}".\n\n`
        : gt`Thanks for your message.\n\n`,
    );
  };

  const handleCreateDraft = async (item: EmailDigestItem) => {
    if (!canCreateDraft || readOnly || creatingUid !== null) return;
    const trimmedBody = composeBody.trim().slice(0, MAX_DRAFT_BODY_LENGTH);
    if (trimmedBody.length === 0) return;

    setCreatingUid(item.uid);
    setPanelError(null);
    setPanelNotice(null);

    const replySubject = item.subject.trim().toLowerCase().startsWith("re:")
      ? item.subject.trim()
      : `Re: ${item.subject.trim() || "(no subject)"}`;

    const result = await runCreateDraft({
      environmentId,
      input: {
        uid: item.uid,
        fromAddress: item.from.trim() || "unknown@localhost",
        subject: replySubject.slice(0, MAX_DRAFT_SUBJECT_LENGTH),
        originalSnippet: item.snippet.slice(0, 2000),
        draftBody: trimmedBody,
      },
    });
    setCreatingUid(null);

    if (result._tag === "Success") {
      setComposingUid(null);
      setComposeBody("");
      setPanelNotice(gt`Draft reply queued for approval.`);
      await loadDrafts();
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to create email draft.`),
    );
  };

  const handleApproveSend = async (draft: EmailDraftReply) => {
    if (!canApproveSend || readOnly || busyDraftId !== null) return;
    const editedBody = (draftBodyEdits[draft.id] ?? draft.draftBody).trim();
    if (editedBody.length === 0) return;
    const editedSubject = (draftSubjectEdits[draft.id] ?? draft.subject).trim();

    setBusyDraftId(draft.id);
    setPanelError(null);
    setPanelNotice(null);

    const result = await runApproveSend({
      environmentId,
      input: {
        draftId: draft.id,
        ...(editedSubject.length > 0 && editedSubject !== draft.subject.trim()
          ? { editedSubject: editedSubject.slice(0, MAX_DRAFT_SUBJECT_LENGTH) }
          : {}),
        ...(editedBody !== draft.draftBody.trim()
          ? { editedBody: editedBody.slice(0, MAX_DRAFT_BODY_LENGTH) }
          : {}),
      },
    });
    setBusyDraftId(null);

    if (result._tag === "Success") {
      setDraftBodyEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setDraftSubjectEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setPanelNotice(
        result.value.sent
          ? gt`Approved and sent reply to ${{ recipient: draft.fromAddress }}.`
          : gt`Draft approved.`,
      );
      await loadDrafts();
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to approve and send draft.`),
    );
  };

  const handleDismissDraft = async (draft: EmailDraftReply) => {
    if (!canDismissDraft || readOnly || busyDraftId !== null) return;
    setBusyDraftId(draft.id);
    setPanelError(null);
    setPanelNotice(null);

    const result = await runDismissDraft({
      environmentId,
      input: { draftId: draft.id },
    });
    setBusyDraftId(null);

    if (result._tag === "Success") {
      setDraftBodyEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setDraftSubjectEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      await loadDrafts();
      return;
    }

    setPanelError(
      extractCommandError(squashAtomCommandFailure(result), gt`Failed to dismiss draft.`),
    );
  };

  const pendingDrafts = drafts.filter((candidate) => candidate.status === "pending");
  const resolvedDrafts = drafts.filter((candidate) => candidate.status !== "pending");

  return (
    <SettingsSection
      id="email-gateway"
      title={gt`Email gateway`}
      icon={<MailIcon className="size-4 text-muted-foreground" aria-hidden />}
    >
      <SettingsRow
        id="email-gateway-config"
        serverScoped
        settingKeys={["emailGateway"]}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>
              <T>Lazy IMAP & SMTP gateway</T>
            </span>
            <Badge variant={emailGateway.enabled ? "success" : "outline"} size="sm">
              {emailGateway.enabled ? <T>Enabled</T> : <T>Off (0 MiB)</T>}
            </Badge>
          </span>
        }
        description={gt`When disabled, Email Gateway holds 0 MiB and makes zero network connections. All outbound replies always require explicit human approval.`}
        control={
          <Switch
            id={`${sectionId}-enabled`}
            checked={emailGateway.enabled}
            disabled={readOnly}
            aria-label={gt`Enable email gateway`}
            onCheckedChange={(checked) => onUpdateEmailGateway({ enabled: Boolean(checked) })}
          />
        }
      >
        <div className="mt-2.5 space-y-4 rounded-lg border border-border/70 bg-muted/20 p-3">
          {/* Quick Host Presets */}
          <div className="space-y-1.5">
            <Label>
              <T>Mail provider presets</T>
            </Label>
            <div className="flex flex-wrap items-center gap-1.5">
              {HOST_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  size="xs"
                  variant={activePreset === preset.id ? "default" : "outline"}
                  disabled={readOnly}
                  onClick={() => applyPreset(preset)}
                >
                  {m(preset.label)}
                </Button>
              ))}
              <Button
                type="button"
                size="xs"
                variant={activePreset === "custom" ? "default" : "outline"}
                disabled={readOnly}
                onClick={selectCustomPreset}
              >
                <T>Custom</T>
              </Button>
            </div>
          </div>

          {/* Connection Settings */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
              <Label htmlFor={`${sectionId}-imap-host`}>
                <T>IMAP host</T>
              </Label>
              <Input
                id={`${sectionId}-imap-host`}
                size="sm"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={MAX_HOST_LENGTH}
                disabled={readOnly}
                placeholder={gt`imap.example.com`}
                value={imapHostDraft ?? emailGateway.imapHost}
                onChange={(event) => setImapHostDraft(event.target.value)}
                onBlur={(event) => {
                  const next = event.target.value.trim().slice(0, MAX_HOST_LENGTH);
                  setImapHostDraft(null);
                  if (!readOnly && next !== emailGateway.imapHost) {
                    onUpdateEmailGateway({ imapHost: next });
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

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-imap-port`}>
                <T>IMAP port</T>
              </Label>
              <Input
                id={`${sectionId}-imap-port`}
                size="sm"
                type="number"
                min={1}
                max={65535}
                disabled={readOnly}
                value={imapPortDraft ?? String(emailGateway.imapPort)}
                onChange={(event) => setImapPortDraft(event.target.value)}
                onBlur={(event) => {
                  const next = clampInt(event.target.value, 1, 65535, emailGateway.imapPort);
                  setImapPortDraft(null);
                  if (!readOnly && next !== emailGateway.imapPort) {
                    onUpdateEmailGateway({ imapPort: next });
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

            <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
              <Label htmlFor={`${sectionId}-smtp-host`}>
                <T>SMTP host</T>
              </Label>
              <Input
                id={`${sectionId}-smtp-host`}
                size="sm"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={MAX_HOST_LENGTH}
                disabled={readOnly}
                placeholder={gt`smtp.example.com`}
                value={smtpHostDraft ?? emailGateway.smtpHost}
                onChange={(event) => setSmtpHostDraft(event.target.value)}
                onBlur={(event) => {
                  const next = event.target.value.trim().slice(0, MAX_HOST_LENGTH);
                  setSmtpHostDraft(null);
                  if (!readOnly && next !== emailGateway.smtpHost) {
                    onUpdateEmailGateway({ smtpHost: next });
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

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-smtp-port`}>
                <T>SMTP port</T>
              </Label>
              <Input
                id={`${sectionId}-smtp-port`}
                size="sm"
                type="number"
                min={1}
                max={65535}
                disabled={readOnly}
                value={smtpPortDraft ?? String(emailGateway.smtpPort)}
                onChange={(event) => setSmtpPortDraft(event.target.value)}
                onBlur={(event) => {
                  const next = clampInt(event.target.value, 1, 65535, emailGateway.smtpPort);
                  setSmtpPortDraft(null);
                  if (!readOnly && next !== emailGateway.smtpPort) {
                    onUpdateEmailGateway({ smtpPort: next });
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

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-username`}>
                <T>Email username</T>
              </Label>
              <Input
                id={`${sectionId}-username`}
                size="sm"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={MAX_USERNAME_LENGTH}
                disabled={readOnly}
                placeholder={gt`you@example.com`}
                value={usernameDraft ?? emailGateway.username}
                onChange={(event) => setUsernameDraft(event.target.value)}
                onBlur={(event) => {
                  const next = event.target.value.trim().slice(0, MAX_USERNAME_LENGTH);
                  setUsernameDraft(null);
                  if (!readOnly && next !== emailGateway.username) {
                    onUpdateEmailGateway({ username: next });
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

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-password`}>
                <T>App password</T>
              </Label>
              <div className="flex items-center gap-1.5">
                <Input
                  id={`${sectionId}-password`}
                  size="sm"
                  type="password"
                  autoComplete="new-password"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={readOnly}
                  placeholder={passwordPlaceholder}
                  value={passwordDraft}
                  onChange={(event) => setPasswordDraft(event.target.value)}
                  onBlur={commitPassword}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitPassword();
                    }
                  }}
                />
                {passwordDraft.trim().length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={readOnly}
                    onClick={commitPassword}
                  >
                    <T>Save</T>
                  </Button>
                ) : passwordConfigured ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={readOnly}
                    onClick={() => {
                      setPasswordDraft("");
                      onUpdateEmailGateway({ password: "" });
                    }}
                  >
                    <T>Clear</T>
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-mailbox`}>
                <T>Mailbox</T>
              </Label>
              <Input
                id={`${sectionId}-mailbox`}
                size="sm"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={MAX_MAILBOX_LENGTH}
                disabled={readOnly}
                placeholder={gt`INBOX`}
                value={mailboxDraft ?? emailGateway.mailbox}
                onChange={(event) => setMailboxDraft(event.target.value)}
                onBlur={(event) => {
                  const next = event.target.value.trim().slice(0, MAX_MAILBOX_LENGTH);
                  setMailboxDraft(null);
                  if (!readOnly && next.length > 0 && next !== emailGateway.mailbox) {
                    onUpdateEmailGateway({ mailbox: next });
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

            <div className="space-y-1.5">
              <Label htmlFor={`${sectionId}-max-digest`}>
                <T>Max digest emails</T>
              </Label>
              <Input
                id={`${sectionId}-max-digest`}
                size="sm"
                type="number"
                min={1}
                max={50}
                disabled={readOnly}
                value={maxDigestDraft ?? String(emailGateway.maxDigestEmails)}
                onChange={(event) => setMaxDigestDraft(event.target.value)}
                onBlur={(event) => {
                  const next = clampInt(event.target.value, 1, 50, emailGateway.maxDigestEmails);
                  setMaxDigestDraft(null);
                  if (!readOnly && next !== emailGateway.maxDigestEmails) {
                    onUpdateEmailGateway({ maxDigestEmails: next });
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

          {panelError ? (
            <Alert variant="error" size="compact">
              <AlertTriangleIcon aria-hidden />
              <AlertTitle>
                <T>Email gateway error</T>
              </AlertTitle>
              <AlertDescription>{panelError}</AlertDescription>
            </Alert>
          ) : null}

          {panelNotice ? (
            <Alert variant="info" size="compact">
              <AlertDescription>{panelNotice}</AlertDescription>
              <AlertAction>
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Dismiss notice`}
                  onClick={() => setPanelNotice(null)}
                >
                  <XIcon aria-hidden />
                </Button>
              </AlertAction>
            </Alert>
          ) : null}

          {emailGateway.enabled ? (
            <div className="space-y-4 border-t border-border/60 pt-3">
              {/* Unread Digest Card */}
              <div className="space-y-3 rounded-lg border border-border/70 bg-background/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <InboxIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    <h4 className="text-xs font-semibold tracking-tight text-foreground">
                      <T>Unread Inbox Digest (Read-only BODY.PEEK)</T>
                    </h4>
                    {digestFetchedAt ? (
                      <span className="font-mono text-2xs text-muted-foreground">
                        {formatDateTimeTimestamp(digestFetchedAt, timestampFormat)}
                      </span>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={readOnly || !canDigest || digestLoading}
                    onClick={() => void handleFetchDigest()}
                  >
                    <RefreshCwIcon className="size-3" aria-hidden />
                    {digestLoading ? <T>Fetching…</T> : <T>Fetch Digest</T>}
                  </Button>
                </div>

                {!canDigest ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Read permission is required to fetch the unread email digest.</T>
                  </p>
                ) : digestItems.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
                    {digestFetchedAt ? (
                      <T>No unread messages found in this mailbox.</T>
                    ) : (
                      <T>
                        Click Fetch Digest to peek unread messages on demand without marking them
                        read.
                      </T>
                    )}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {digestItems.map((item) => {
                      const isComposing = composingUid === item.uid;
                      const isCreating = creatingUid === item.uid;
                      return (
                        <li
                          key={item.uid}
                          className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 space-y-0.5">
                              <p className="truncate text-xs font-semibold text-foreground">
                                {item.subject || gt`(no subject)`}
                              </p>
                              <p className="truncate font-mono text-2xs text-muted-foreground">
                                {item.from}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-2xs text-muted-foreground">
                                {item.date}
                              </span>
                              <Button
                                type="button"
                                size="xs"
                                variant="outline"
                                disabled={readOnly || !canCreateDraft || isCreating}
                                onClick={() =>
                                  isComposing ? setComposingUid(null) : startComposeReply(item)
                                }
                              >
                                <SendIcon className="size-3" aria-hidden />
                                {isComposing ? <T>Close</T> : <T>Draft Reply</T>}
                              </Button>
                            </div>
                          </div>

                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {item.snippet}
                          </p>

                          {isComposing ? (
                            <div className="space-y-2 border-t border-border/50 pt-2">
                              <Label htmlFor={`${sectionId}-compose-${item.uid}`}>
                                <T>Draft reply body</T>
                              </Label>
                              <Textarea
                                id={`${sectionId}-compose-${item.uid}`}
                                rows={3}
                                maxLength={MAX_DRAFT_BODY_LENGTH}
                                disabled={readOnly || !canCreateDraft || isCreating}
                                value={composeBody}
                                onChange={(event) => setComposeBody(event.target.value)}
                              />
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost-muted"
                                  disabled={isCreating}
                                  onClick={() => setComposingUid(null)}
                                >
                                  <T>Cancel</T>
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  disabled={
                                    readOnly ||
                                    !canCreateDraft ||
                                    isCreating ||
                                    composeBody.trim().length === 0
                                  }
                                  onClick={() => void handleCreateDraft(item)}
                                >
                                  <CheckIcon className="size-3" aria-hidden />
                                  {isCreating ? <T>Queueing…</T> : <T>Queue Draft</T>}
                                </Button>
                              </div>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {/* Draft Replies Queue */}
              <div className="space-y-3 rounded-lg border border-border/70 bg-background/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <MailIcon className="size-3.5 text-muted-foreground" aria-hidden />
                    <h4 className="text-xs font-semibold tracking-tight text-foreground">
                      <T>Draft Replies Queue</T>
                    </h4>
                    <Badge variant={pendingDrafts.length > 0 ? "info" : "outline"} size="sm">
                      {gt`${plural(
                        { count: pendingDrafts.length },
                        {
                          one: part`${{ count: pendingDrafts.length }} pending`,
                          other: part`${{ count: pendingDrafts.length }} pending`,
                        },
                      )}`}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {resolvedDrafts.length > 0 ? (
                      <Button
                        type="button"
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
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={!canListDrafts || draftsLoading}
                      onClick={() => void loadDrafts()}
                    >
                      <RefreshCwIcon className="size-3" aria-hidden />
                      {draftsLoading ? <T>Refreshing…</T> : <T>Refresh</T>}
                    </Button>
                  </div>
                </div>

                {!canListDrafts ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Read permission is required to view queued email reply drafts.</T>
                  </p>
                ) : pendingDrafts.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border/60 px-3 py-2.5 text-xs text-muted-foreground">
                    {draftsLoading ? (
                      <T>Loading email reply drafts…</T>
                    ) : (
                      <T>No pending email reply drafts waiting for approval.</T>
                    )}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {pendingDrafts.map((draft) => {
                      const editedSubject = draftSubjectEdits[draft.id] ?? draft.subject;
                      const editedBody = draftBodyEdits[draft.id] ?? draft.draftBody;
                      const isBusy = busyDraftId === draft.id;
                      return (
                        <div
                          key={draft.id}
                          className="space-y-2.5 rounded-lg border border-border/70 bg-muted/20 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span className="truncate font-mono text-xs font-medium text-foreground">
                                {draft.fromAddress}
                              </span>
                              <Badge variant={draftStatusBadgeVariant(draft.status)} size="sm">
                                {m(DRAFT_STATUS_LABELS[draft.status])}
                              </Badge>
                            </div>
                            <span className="font-mono text-2xs text-muted-foreground">
                              {formatDateTimeTimestamp(draft.createdAt, timestampFormat)}
                            </span>
                          </div>

                          {draft.originalSnippet ? (
                            <div className="rounded-md border border-border/50 bg-background/70 px-2.5 py-1.5">
                              <p className="text-2xs font-medium text-muted-foreground">
                                <T>Original snippet</T>
                              </p>
                              <p className="mt-0.5 line-clamp-2 text-xs text-foreground">
                                {draft.originalSnippet}
                              </p>
                            </div>
                          ) : null}

                          <div className="space-y-1">
                            <Label htmlFor={`${sectionId}-draft-subject-${draft.id}`}>
                              <T>Subject</T>
                            </Label>
                            <Input
                              id={`${sectionId}-draft-subject-${draft.id}`}
                              size="sm"
                              maxLength={MAX_DRAFT_SUBJECT_LENGTH}
                              disabled={readOnly || !canApproveSend || isBusy}
                              value={editedSubject}
                              onChange={(event) =>
                                setDraftSubjectEdits((prev) => ({
                                  ...prev,
                                  [draft.id]: event.target.value,
                                }))
                              }
                            />
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor={`${sectionId}-draft-body-${draft.id}`}>
                              <T>Reply body</T>
                            </Label>
                            <Textarea
                              id={`${sectionId}-draft-body-${draft.id}`}
                              rows={3}
                              maxLength={MAX_DRAFT_BODY_LENGTH}
                              disabled={readOnly || !canApproveSend || isBusy}
                              value={editedBody}
                              onChange={(event) =>
                                setDraftBodyEdits((prev) => ({
                                  ...prev,
                                  [draft.id]: event.target.value,
                                }))
                              }
                            />
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="default"
                              disabled={
                                readOnly ||
                                !canApproveSend ||
                                isBusy ||
                                editedBody.trim().length === 0
                              }
                              onClick={() => void handleApproveSend(draft)}
                            >
                              <CheckIcon className="size-3" aria-hidden />
                              <T>Approve & Send</T>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              disabled={readOnly || !canDismissDraft || isBusy}
                              onClick={() => void handleDismissDraft(draft)}
                            >
                              <XIcon className="size-3" aria-hidden />
                              <T>Dismiss</T>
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
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span className="truncate font-mono font-medium text-foreground">
                                {draft.fromAddress}
                              </span>
                              <Badge variant={draftStatusBadgeVariant(draft.status)} size="sm">
                                {m(DRAFT_STATUS_LABELS[draft.status])}
                              </Badge>
                            </div>
                            <span className="font-mono text-2xs text-muted-foreground">
                              {formatDateTimeTimestamp(
                                draft.sentAt ?? draft.createdAt,
                                timestampFormat,
                              )}
                            </span>
                          </div>
                          <p className="truncate text-muted-foreground">{draft.draftBody}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
