import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  DEFAULT_WHATSAPP_AUTO_REPLY,
  isSecretReference,
  type EnvironmentId,
  type MessagingGatewayActionKind,
  type MessagingGatewayChannel,
  type MessagingGatewayChannelStatus,
  type MessagingGatewayConnectionState,
  type MessagingGatewaysStatusResult,
  type SettingsSecretValue,
  type WhatsAppAutoReplyConfig,
} from "@t3tools/contracts";
import {
  DEFAULT_EMAIL_GATEWAY,
  DEFAULT_MESSAGING_GATEWAYS,
  MAX_GATEWAY_ALLOWLIST_ENTRIES,
  MAX_GATEWAY_IDENTIFIER_LENGTH,
  type EmailGatewayConfig,
  type ImageGenProvider,
  type MessagingGatewaysConfig,
  type MessagingGatewayProgressMode,
  type MessagingGatewayTtsEngine,
  type MessagingGatewayTtsLanguage,
  type MessagingGatewayVoiceReplyMode,
  type TimestampFormat,
} from "@t3tools/contracts/settings";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ImageIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldAlertIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { use, useEffect, useRef, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp, formatFullTimestamp } from "../../timestampFormat";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { ChannelBindingsSection } from "./ChannelBindingsSection";
import { EmailGatewayPanel } from "./EmailGatewayPanel";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { WhatsAppBotPanel, type WhatsAppDraftCounts } from "./WhatsAppBotPanel";

const SECRET_MASK = "••••••";
const AUTO_FIRST_PROJECT_VALUE = "__first__";
const FAST_CONNECT_POLL_DELAY_MS = 600;
const ACTIVE_STATUS_POLL_INTERVAL_MS = 2_500;
const MAX_TTS_VOICE_ID_LENGTH = 120;
const MAX_CLOUDFLARE_ACCOUNT_ID_LENGTH = 128;
const MAX_LOCAL_IMAGE_ENDPOINT_LENGTH = 512;

const PROGRESS_MODE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayProgressMode;
  readonly label: Msg | string;
}> = [
  { value: "silent", label: msg("Silent (native typing only)") },
  { value: "compact", label: msg("Compact") },
];

const VOICE_REPLY_MODE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayVoiceReplyMode;
  readonly label: Msg | string;
}> = [
  { value: "mirror", label: msg("Mirror voice notes") },
  { value: "always-voice", label: msg("Always voice note") },
  { value: "text-only", label: msg("Text only") },
];

const TTS_ENGINE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayTtsEngine;
  readonly label: Msg | string;
}> = [
  { value: "auto", label: msg("Auto (Edge → Local → OpenAI → OS)") },
  { value: "edge", label: msg("Edge TTS (Free)") },
  { value: "local-onnx", label: msg("Local ONNX (Piper)") },
  { value: "openai", label: msg("OpenAI BYOK") },
  { value: "os", label: msg("OS Speech") },
];

const TTS_LANGUAGE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayTtsLanguage;
  readonly label: Msg | string;
}> = [
  { value: "auto", label: msg("Auto (ID / EN)") },
  { value: "id", label: msg("Indonesian") },
  { value: "en", label: msg("English") },
];

const IMAGE_PROVIDER_OPTIONS: ReadonlyArray<{
  readonly value: ImageGenProvider;
  readonly label: Msg | string;
}> = [
  { value: "auto", label: msg("Auto") },
  { value: "gemini", label: msg("Gemini") },
  { value: "cloudflare", label: msg("Cloudflare Workers AI") },
  { value: "openai", label: msg("OpenAI") },
  { value: "local", label: msg("Local (HTTP/CLI)") },
  { value: "pollinations", label: msg("Pollinations (Keyless)") },
];

function isProgressMode(value: unknown): value is MessagingGatewayProgressMode {
  return value === "silent" || value === "compact";
}

function isVoiceReplyMode(value: unknown): value is MessagingGatewayVoiceReplyMode {
  return value === "text-only" || value === "mirror" || value === "always-voice";
}

function isTtsEngine(value: unknown): value is MessagingGatewayTtsEngine {
  return (
    value === "auto" ||
    value === "edge" ||
    value === "local-onnx" ||
    value === "openai" ||
    value === "os"
  );
}

function isTtsLanguage(value: unknown): value is MessagingGatewayTtsLanguage {
  return value === "auto" || value === "id" || value === "en";
}

function isImageGenProvider(value: unknown): value is ImageGenProvider {
  return (
    value === "auto" ||
    value === "cloudflare" ||
    value === "gemini" ||
    value === "pollinations" ||
    value === "openai" ||
    value === "local"
  );
}

type TokenDraftKey =
  | "telegramBotToken"
  | "discordBotToken"
  | "slackBotToken"
  | "slackAppToken"
  | "cloudflareApiToken"
  | "geminiApiKey"
  | "openaiApiKey";

type TokenDraftsState = Readonly<Record<TokenDraftKey, string | null>>;

const EMPTY_TOKEN_DRAFTS: TokenDraftsState = {
  telegramBotToken: null,
  discordBotToken: null,
  slackBotToken: null,
  slackAppToken: null,
  cloudflareApiToken: null,
  geminiApiKey: null,
  openaiApiKey: null,
};

type TextDraftKey = "ttsVoiceId" | "cloudflareAccountId" | "localEndpointOrBin";

type TextDraftsState = Readonly<Record<TextDraftKey, string | null>>;

const EMPTY_TEXT_DRAFTS: TextDraftsState = {
  ttsVoiceId: null,
  cloudflareAccountId: null,
  localEndpointOrBin: null,
};

function isTokenConfigured(value: SettingsSecretValue | undefined): boolean {
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  return value !== undefined;
}

function statusBadgeVariant(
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

function GatewayTokenField({
  id,
  label,
  savedValue,
  placeholder,
  draft,
  disabled = false,
  onDraftChange,
  onCommit,
  onClear,
}: {
  readonly id: string;
  readonly label: string;
  readonly savedValue: SettingsSecretValue;
  readonly placeholder: string;
  readonly draft: string | null;
  readonly disabled?: boolean;
  readonly onDraftChange: (nextDraft: string) => void;
  readonly onCommit: () => void;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const configured = isTokenConfigured(savedValue);
  const resolvedPlaceholder =
    savedValue === SECRET_MASK
      ? gt`Saved in secret store. Paste to replace`
      : isSecretReference(savedValue)
        ? gt`Managed by secret provider. Paste to replace`
        : placeholder;

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex max-w-md items-center gap-2">
        <Input
          id={id}
          size="sm"
          type="password"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled}
          placeholder={resolvedPlaceholder}
          value={draft ?? ""}
          onChange={(event) => onDraftChange(event.target.value)}
          onBlur={() => {
            if (!disabled) {
              onCommit();
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !disabled) {
              event.preventDefault();
              onCommit();
            }
          }}
        />
        {configured ? (
          <Button size="xs" variant="ghost" disabled={disabled} onClick={onClear}>
            <T>Clear</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function AllowlistEditor({
  id,
  label,
  placeholder,
  entries,
  disabled = false,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly entries: ReadonlyArray<string>;
  readonly disabled?: boolean;
  readonly onChange: (next: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim().slice(0, MAX_GATEWAY_IDENTIFIER_LENGTH);
  const canAdd =
    !disabled &&
    trimmed.length > 0 &&
    !entries.includes(trimmed) &&
    entries.length < MAX_GATEWAY_ALLOWLIST_ENTRIES;

  const handleAdd = () => {
    if (!canAdd) return;
    onChange([...entries, trimmed]);
    setDraft("");
  };

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {entries.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {entries.map((entry) => (
            <Badge key={entry} variant="outline" size="control">
              <span className="font-mono text-xs">{entry}</span>
              <Button
                size="icon-tiny"
                variant="ghost-muted"
                disabled={disabled}
                aria-label={gt`Remove ${{ entry }}`}
                onClick={() => onChange(entries.filter((candidate) => candidate !== entry))}
              >
                <XIcon className="size-3" aria-hidden />
              </Button>
            </Badge>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>Empty allowlist. Use a pairing code or add an ID below.</T>
        </p>
      )}
      <div className="flex max-w-md items-center gap-2">
        <Input
          id={id}
          size="sm"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={MAX_GATEWAY_IDENTIFIER_LENGTH}
          placeholder={placeholder}
          value={draft}
          disabled={disabled || entries.length >= MAX_GATEWAY_ALLOWLIST_ENTRIES}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              handleAdd();
            }
          }}
        />
        <Button size="sm" variant="outline" disabled={!canAdd} onClick={handleAdd}>
          <PlusIcon className="size-3.5" aria-hidden />
          <T>Add</T>
        </Button>
      </div>
    </div>
  );
}

function PairingCodeBanner({ pairingCode }: { readonly pairingCode: string | null }) {
  if (!pairingCode) return null;
  const pairCommand = `/pair ${pairingCode}`;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-background/80 px-2.5 py-1.5 text-xs">
      <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden />
      <span className="text-muted-foreground">
        <T>Pairing code:</T>
      </span>
      <Badge variant="info" size="sm">
        <span className="font-mono">{pairingCode}</span>
      </Badge>
      <span className="text-muted-foreground">
        <T>
          Send <Var>{pairCommand}</Var> in chat to authorize yourself.
        </T>
      </span>
    </div>
  );
}

function ChannelActivityBadges({
  status,
  timestampFormat,
}: {
  readonly status: MessagingGatewayChannelStatus | undefined;
  readonly timestampFormat: TimestampFormat;
}) {
  if (!status) return null;
  const hasAny =
    status.lastPairedAt !== null || status.lastInboundAt !== null || status.lastVerifiedAt !== null;
  if (!hasAny) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {status.lastPairedAt ? (
        <SharedTooltipTrigger
          render={<Badge variant="outline" size="sm" />}
          label={formatFullTimestamp(status.lastPairedAt, timestampFormat)}
        >
          <T>
            Paired <Var>{formatDateTimeTimestamp(status.lastPairedAt, timestampFormat)}</Var>
          </T>
        </SharedTooltipTrigger>
      ) : null}
      {status.lastInboundAt ? (
        <SharedTooltipTrigger
          render={<Badge variant="outline" size="sm" />}
          label={formatFullTimestamp(status.lastInboundAt, timestampFormat)}
        >
          <T>
            Last message <Var>{formatDateTimeTimestamp(status.lastInboundAt, timestampFormat)}</Var>
          </T>
        </SharedTooltipTrigger>
      ) : null}
      {status.lastVerifiedAt ? (
        <SharedTooltipTrigger
          render={<Badge variant="success" size="sm" />}
          label={formatFullTimestamp(status.lastVerifiedAt, timestampFormat)}
        >
          <T>
            Verified <Var>{formatDateTimeTimestamp(status.lastVerifiedAt, timestampFormat)}</Var>
          </T>
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
}

function ChannelSetupChecklist({
  channel,
  state,
  status,
  hasAllowlistEntry,
}: {
  readonly channel: MessagingGatewayChannel;
  readonly state: MessagingGatewayConnectionState;
  readonly status: MessagingGatewayChannelStatus | undefined;
  readonly hasAllowlistEntry: boolean;
}) {
  const gt = useGT();
  const isWhatsApp = channel === "whatsapp";
  const step1Done = state === "connected" || (isWhatsApp && state === "qr_ready");
  const step2Done = isWhatsApp
    ? state === "connected" || status?.lastPairedAt != null
    : status?.lastPairedAt != null || (status?.activeMappings ?? 0) > 0 || hasAllowlistEntry;
  const step3Done = status?.lastVerifiedAt != null;

  const steps = [
    { number: "1", label: gt`Connect`, done: step1Done },
    { number: "2", label: isWhatsApp ? gt`Scan QR` : gt`/pair`, done: step2Done },
    { number: "3", label: gt`Send test`, done: step3Done },
  ] as const;

  return (
    <ol
      aria-label={gt`Channel setup steps`}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
    >
      {steps.map((step, index) => (
        <li key={step.number} className="inline-flex items-center gap-1.5">
          {index > 0 ? (
            <span aria-hidden className="text-muted-foreground/50">
              →
            </span>
          ) : null}
          <span
            className={
              step.done
                ? "inline-flex items-center gap-1 font-medium text-success-foreground"
                : "inline-flex items-center gap-1"
            }
          >
            {step.done ? (
              <CheckCircle2Icon className="size-3 shrink-0" aria-hidden />
            ) : (
              <span className="font-mono text-2xs">{step.number}.</span>
            )}
            <span>{step.label}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function MessagingGatewaysSettings({
  environmentId,
  readOnly = false,
  onStatusChange,
  onWhatsAppDraftCountsChange,
}: {
  readonly environmentId?: EnvironmentId | null;
  readonly readOnly?: boolean;
  readonly onStatusChange?: (status: MessagingGatewaysStatusResult | null) => void;
  readonly onWhatsAppDraftCountsChange?: (counts: WhatsAppDraftCounts) => void;
} = {}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (targetEnvironmentId === null) {
    return (
      <SettingsSection
        id="messaging-gateways"
        title={gt`Messaging gateways`}
        icon={<MessageSquareIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <SettingsRow
          title={gt`Messaging gateways unavailable`}
          description={gt`Connect an environment to configure Telegram, Discord, Slack, and WhatsApp remote agent control.`}
        />
      </SettingsSection>
    );
  }

  return (
    <MessagingGatewaysSettingsContent
      environmentId={targetEnvironmentId}
      readOnly={readOnly}
      onStatusChange={onStatusChange}
      onWhatsAppDraftCountsChange={onWhatsAppDraftCountsChange}
    />
  );
}

function MessagingGatewaysSettingsContent({
  environmentId,
  readOnly,
  onStatusChange,
  onWhatsAppDraftCountsChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
  readonly onStatusChange?: ((status: MessagingGatewaysStatusResult | null) => void) | undefined;
  readonly onWhatsAppDraftCountsChange?: ((counts: WhatsAppDraftCounts) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = use(RegistryContext);
  const settingsScope = useOptionalSettingsScope();
  const isProjectScope =
    settingsScope !== null &&
    (settingsScope.scope.kind === "project" || settingsScope.scope.kind === "checkout");
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const effectiveReadOnly = readOnly || isProjectScope || !canWriteSettings;

  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const allProjects = useProjects();
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === environmentId,
  );

  const canReadStatus = useAtomValue(
    serverEnvironment.gatewaysStatus.permissionAtom(environmentId),
  );
  const canRunAction = useAtomValue(serverEnvironment.gatewaysAction.permissionAtom(environmentId));
  const canSendTest = useAtomValue(
    serverEnvironment.gatewaysSendTest.permissionAtom(environmentId),
  );

  const fetchGatewaysStatus = useAtomCommand(serverEnvironment.gatewaysStatus, {
    reportFailure: false,
  });
  const runGatewayAction = useAtomCommand(serverEnvironment.gatewaysAction, {
    reportFailure: false,
  });
  const sendGatewayTest = useAtomCommand(serverEnvironment.gatewaysSendTest, {
    reportFailure: false,
  });

  const config = settings.messagingGateways ?? DEFAULT_MESSAGING_GATEWAYS;
  const emailGatewayConfig = settings.emailGateway ?? DEFAULT_EMAIL_GATEWAY;

  const [statusResult, setStatusResult] = useState<MessagingGatewaysStatusResult | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busyChannel, setBusyChannel] = useState<MessagingGatewayChannel | null>(null);
  const [channelFeedback, setChannelFeedback] = useState<
    Partial<Record<MessagingGatewayChannel, { readonly ok: boolean; readonly message: string }>>
  >({});
  const [tokenDrafts, setTokenDrafts] = useState<TokenDraftsState>(EMPTY_TOKEN_DRAFTS);
  const [textDrafts, setTextDrafts] = useState<TextDraftsState>(EMPTY_TEXT_DRAFTS);
  const [imageGenOpen, setImageGenOpen] = useState(false);

  const tokenDraftsRef = useRef<Record<TokenDraftKey, string | null>>({ ...EMPTY_TOKEN_DRAFTS });
  const saveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const lastSavedConfigRef = useRef<MessagingGatewaysConfig | null>(null);
  const pendingWriteCountRef = useRef(0);
  const emailSaveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const lastSavedEmailConfigRef = useRef<EmailGatewayConfig | null>(null);
  const pendingEmailWriteCountRef = useRef(0);
  const fastFetchTimerRef = useRef<number | null>(null);
  const onStatusChangeRef = useRef(onStatusChange);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps latest optional status listener accessible from async callbacks without retriggering initial fetch.
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const publishStatusResult = (next: MessagingGatewaysStatusResult | null) => {
    setStatusResult(next);
    onStatusChangeRef.current?.(next);
  };

  const statusByChannel: Partial<Record<MessagingGatewayChannel, MessagingGatewayChannelStatus>> =
    {};
  for (const channelStatus of statusResult?.channels ?? []) {
    statusByChannel[channelStatus.channel] = channelStatus;
  }

  const stateLabels: Readonly<Record<MessagingGatewayConnectionState, string>> = {
    connected: gt`Connected`,
    qr_ready: gt`Scan QR`,
    connecting: gt`Connecting…`,
    error: gt`Error`,
    disconnected: gt`Disconnected`,
  };

  const channelStateLabel = (
    channel: MessagingGatewayChannel,
    state: MessagingGatewayConnectionState,
  ) =>
    channel === "whatsapp" && state === "connecting"
      ? gt`Starting WhatsApp session…`
      : stateLabels[state];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads live messaging gateway connection states from the server when opening settings.
  useEffect(() => {
    if (!canReadStatus) return;
    let cancelled = false;
    void (async () => {
      const result = await fetchGatewaysStatus({ environmentId, input: {} });
      if (cancelled) return;
      if (result._tag === "Success") {
        setStatusResult(result.value);
        onStatusChangeRef.current?.(result.value);
        setStatusError(null);
      } else {
        const failure = squashAtomCommandFailure(result);
        setStatusError(
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load messaging gateway status.`,
        );
      }
    })();
    return () => {
      cancelled = true;
      if (fastFetchTimerRef.current !== null) {
        window.clearTimeout(fastFetchTimerRef.current);
        fastFetchTimerRef.current = null;
      }
    };
  }, [canReadStatus, environmentId, fetchGatewaysStatus, gt, m]);

  const shouldPollStatus =
    canReadStatus &&
    (statusResult?.channels.some(
      (channel) => channel.state === "connecting" || channel.state === "qr_ready",
    ) ??
      false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls gateway connection and WhatsApp QR state at 2.5s only while connecting/qr_ready and visible.
  useEffect(() => {
    if (!shouldPollStatus) return;
    let cancelled = false;
    let trayHidden = false;
    let timer: number | null = null;

    const isHidden = () => trayHidden || document.visibilityState !== "visible";

    const pollOnce = () => {
      if (cancelled || isHidden()) return;
      void (async () => {
        const result = await fetchGatewaysStatus({ environmentId, input: {} });
        if (cancelled) return;
        if (result._tag === "Success") {
          setStatusResult(result.value);
          onStatusChangeRef.current?.(result.value);
          setStatusError(null);
        }
      })();
    };

    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const startPolling = () => {
      if (isHidden() || timer !== null) return;
      timer = window.setInterval(pollOnce, ACTIVE_STATUS_POLL_INTERVAL_MS);
    };

    const onVisibilityChange = () => {
      if (isHidden()) {
        stopPolling();
      } else {
        pollOnce();
        startPolling();
      }
    };

    const onWindowHidden = () => {
      trayHidden = true;
      stopPolling();
    };

    const onWindowShown = () => {
      trayHidden = false;
      if (!isHidden()) {
        pollOnce();
        startPolling();
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("orbis:window-hidden", onWindowHidden);
    window.addEventListener("orbis:window-shown", onWindowShown);

    return () => {
      cancelled = true;
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("orbis:window-hidden", onWindowHidden);
      window.removeEventListener("orbis:window-shown", onWindowShown);
    };
  }, [environmentId, fetchGatewaysStatus, shouldPollStatus]);

  // Serializes writes against the latest atom/in-flight config so rapid onBlur + Connect clicks never race or clobber tokens.
  const queueGatewaysUpdate = (
    buildPatch: (base: MessagingGatewaysConfig) => Partial<MessagingGatewaysConfig>,
  ): Promise<boolean> => {
    pendingWriteCountRef.current += 1;
    const runStep = async (): Promise<boolean> => {
      const latestBase =
        lastSavedConfigRef.current ??
        registry.get(serverEnvironment.settingsValueAtom(environmentId))?.messagingGateways ??
        config;
      const nextConfig: MessagingGatewaysConfig = {
        ...latestBase,
        ...buildPatch(latestBase),
      };
      lastSavedConfigRef.current = nextConfig;
      const saved = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          resolve(ok);
        };
        updateSettings(
          { messagingGateways: nextConfig },
          {
            onSaved: () => finish(true),
            onFailed: () => finish(false),
          },
        );
      });
      pendingWriteCountRef.current -= 1;
      if (pendingWriteCountRef.current === 0) {
        lastSavedConfigRef.current = null;
      }
      return saved;
    };
    const chained = saveQueueRef.current.then(runStep, runStep);
    saveQueueRef.current = chained;
    return chained;
  };

  const updateGateways = (patch: Partial<MessagingGatewaysConfig>) => {
    if (effectiveReadOnly) return;
    void queueGatewaysUpdate(() => patch);
  };

  const updateEmailGateway = (patch: Partial<EmailGatewayConfig>) => {
    if (effectiveReadOnly) return;
    pendingEmailWriteCountRef.current += 1;
    const runStep = async (): Promise<boolean> => {
      const latestBase =
        lastSavedEmailConfigRef.current ??
        registry.get(serverEnvironment.settingsValueAtom(environmentId))?.emailGateway ??
        emailGatewayConfig;
      const nextConfig: EmailGatewayConfig = {
        ...latestBase,
        ...patch,
      };
      lastSavedEmailConfigRef.current = nextConfig;
      const saved = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          resolve(ok);
        };
        updateSettings(
          { emailGateway: nextConfig },
          {
            onSaved: () => finish(true),
            onFailed: () => finish(false),
          },
        );
      });
      pendingEmailWriteCountRef.current -= 1;
      if (pendingEmailWriteCountRef.current === 0) {
        lastSavedEmailConfigRef.current = null;
      }
      return saved;
    };
    const chained = emailSaveQueueRef.current.then(runStep, runStep);
    emailSaveQueueRef.current = chained;
  };

  const updateWhatsAppAutoReply = (patch: Partial<WhatsAppAutoReplyConfig>) => {
    if (effectiveReadOnly) return;
    void queueGatewaysUpdate((base) => ({
      whatsapp: {
        ...base.whatsapp,
        autoReply: {
          ...(base.whatsapp.autoReply ?? DEFAULT_WHATSAPP_AUTO_REPLY),
          ...patch,
        },
      },
    }));
  };

  const setTokenDraftValue = (key: TokenDraftKey, value: string | null) => {
    tokenDraftsRef.current[key] = value;
    setTokenDrafts((prev) => ({ ...prev, [key]: value }));
  };

  const takePendingTrimmedToken = (key: TokenDraftKey): string | null => {
    const raw = tokenDraftsRef.current[key];
    if (raw === null) return null;
    tokenDraftsRef.current[key] = null;
    setTokenDrafts((prev) => (prev[key] === null ? prev : { ...prev, [key]: null }));
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const commitTokenField = (key: TokenDraftKey) => {
    if (effectiveReadOnly) return;
    const trimmed = takePendingTrimmedToken(key);
    if (trimmed === null) return;
    void queueGatewaysUpdate((base) => {
      switch (key) {
        case "telegramBotToken":
          return { telegram: { ...base.telegram, botToken: trimmed } };
        case "discordBotToken":
          return { discord: { ...base.discord, botToken: trimmed } };
        case "slackBotToken":
          return { slack: { ...base.slack, botToken: trimmed } };
        case "slackAppToken":
          return { slack: { ...base.slack, appToken: trimmed } };
        case "cloudflareApiToken":
          return { imageGeneration: { ...base.imageGeneration, cloudflareApiToken: trimmed } };
        case "geminiApiKey":
          return { imageGeneration: { ...base.imageGeneration, geminiApiKey: trimmed } };
        case "openaiApiKey":
          return { imageGeneration: { ...base.imageGeneration, openaiApiKey: trimmed } };
      }
    });
  };

  const clearTokenField = (key: TokenDraftKey) => {
    if (effectiveReadOnly) return;
    setTokenDraftValue(key, null);
    void queueGatewaysUpdate((base) => {
      switch (key) {
        case "telegramBotToken":
          return { telegram: { ...base.telegram, botToken: "" } };
        case "discordBotToken":
          return { discord: { ...base.discord, botToken: "" } };
        case "slackBotToken":
          return { slack: { ...base.slack, botToken: "" } };
        case "slackAppToken":
          return { slack: { ...base.slack, appToken: "" } };
        case "cloudflareApiToken":
          return { imageGeneration: { ...base.imageGeneration, cloudflareApiToken: "" } };
        case "geminiApiKey":
          return { imageGeneration: { ...base.imageGeneration, geminiApiKey: "" } };
        case "openaiApiKey":
          return { imageGeneration: { ...base.imageGeneration, openaiApiKey: "" } };
      }
    });
  };

  const setTextDraftValue = (key: TextDraftKey, value: string | null) => {
    setTextDrafts((prev) => ({ ...prev, [key]: value }));
  };

  const commitTextField = (key: TextDraftKey, rawValue: string) => {
    setTextDraftValue(key, null);
    if (effectiveReadOnly) return;
    void queueGatewaysUpdate((base) => {
      switch (key) {
        case "ttsVoiceId": {
          const next = rawValue.trim().slice(0, MAX_TTS_VOICE_ID_LENGTH);
          if (next === base.tts.voiceId) return {};
          return { tts: { ...base.tts, voiceId: next } };
        }
        case "cloudflareAccountId": {
          const next = rawValue.trim().slice(0, MAX_CLOUDFLARE_ACCOUNT_ID_LENGTH);
          if (next === base.imageGeneration.cloudflareAccountId) return {};
          return { imageGeneration: { ...base.imageGeneration, cloudflareAccountId: next } };
        }
        case "localEndpointOrBin": {
          const next = rawValue.trim().slice(0, MAX_LOCAL_IMAGE_ENDPOINT_LENGTH);
          if (next === base.imageGeneration.localEndpointOrBin) return {};
          return { imageGeneration: { ...base.imageGeneration, localEndpointOrBin: next } };
        }
      }
    });
  };

  const upsertChannelStatus = (updatedStatus: MessagingGatewayChannelStatus) => {
    setStatusResult((prev) => {
      const currentChannels = prev?.channels ?? [];
      const exists = currentChannels.some(
        (candidate) => candidate.channel === updatedStatus.channel,
      );
      const nextChannels = exists
        ? currentChannels.map((candidate) =>
            candidate.channel === updatedStatus.channel ? updatedStatus : candidate,
          )
        : [...currentChannels, updatedStatus];
      const nextResult: MessagingGatewaysStatusResult = {
        channels: nextChannels,
        whatsappDriverInstalled: prev?.whatsappDriverInstalled ?? false,
      };
      onStatusChangeRef.current?.(nextResult);
      return nextResult;
    });
  };

  const scheduleFastConnectStatusFetch = () => {
    if (!canReadStatus) return;
    if (fastFetchTimerRef.current !== null) {
      window.clearTimeout(fastFetchTimerRef.current);
    }
    fastFetchTimerRef.current = window.setTimeout(() => {
      fastFetchTimerRef.current = null;
      void (async () => {
        const result = await fetchGatewaysStatus({ environmentId, input: {} });
        if (result._tag === "Success") {
          publishStatusResult(result.value);
          setStatusError(null);
        }
      })();
    }, FAST_CONNECT_POLL_DELAY_MS);
  };

  const handleRefreshStatus = async () => {
    if (!canReadStatus || statusLoading) return;
    setStatusLoading(true);
    setStatusError(null);
    const result = await fetchGatewaysStatus({ environmentId, input: {} });
    setStatusLoading(false);
    if (result._tag === "Success") {
      publishStatusResult(result.value);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setStatusError(
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to refresh messaging gateway status.`,
    );
  };

  const handleChannelAction = async (
    channel: MessagingGatewayChannel,
    action: MessagingGatewayActionKind,
  ) => {
    if (effectiveReadOnly || !canRunAction || busyChannel !== null) return;
    setBusyChannel(channel);
    setChannelFeedback((prev) => ({ ...prev, [channel]: undefined }));

    if (action === "connect") {
      const pendingTgToken =
        channel === "telegram" ? takePendingTrimmedToken("telegramBotToken") : null;
      const pendingDcToken =
        channel === "discord" ? takePendingTrimmedToken("discordBotToken") : null;
      const pendingSlBotToken =
        channel === "slack" ? takePendingTrimmedToken("slackBotToken") : null;
      const pendingSlAppToken =
        channel === "slack" ? takePendingTrimmedToken("slackAppToken") : null;

      const saved = await queueGatewaysUpdate((base) => {
        switch (channel) {
          case "telegram":
            return {
              enabled: true,
              telegram: {
                ...base.telegram,
                enabled: true,
                ...(pendingTgToken !== null ? { botToken: pendingTgToken } : {}),
              },
            };
          case "discord":
            return {
              enabled: true,
              discord: {
                ...base.discord,
                enabled: true,
                ...(pendingDcToken !== null ? { botToken: pendingDcToken } : {}),
              },
            };
          case "slack":
            return {
              enabled: true,
              slack: {
                ...base.slack,
                enabled: true,
                ...(pendingSlBotToken !== null ? { botToken: pendingSlBotToken } : {}),
                ...(pendingSlAppToken !== null ? { appToken: pendingSlAppToken } : {}),
              },
            };
          case "whatsapp":
            return {
              enabled: true,
              whatsapp: {
                ...base.whatsapp,
                enabled: true,
              },
            };
        }
      });

      if (!saved) {
        setBusyChannel(null);
        setChannelFeedback((prev) => ({
          ...prev,
          [channel]: {
            ok: false,
            message: gt`Could not save gateway settings before connecting.`,
          },
        }));
        return;
      }
    }

    const result = await runGatewayAction({
      environmentId,
      input: { channel, action },
    });
    setBusyChannel(null);
    if (result._tag === "Success") {
      upsertChannelStatus(result.value.status);
      setChannelFeedback((prev) => ({
        ...prev,
        [channel]: { ok: result.value.ok, message: result.value.message },
      }));
      if (
        action === "connect" &&
        (result.value.status.state === "connecting" || result.value.status.state === "qr_ready")
      ) {
        scheduleFastConnectStatusFetch();
      }
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setChannelFeedback((prev) => ({
      ...prev,
      [channel]: {
        ok: false,
        message:
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Gateway action failed.`,
      },
    }));
  };

  const handleSendTest = async (channel: MessagingGatewayChannel) => {
    if (effectiveReadOnly || !canSendTest || busyChannel !== null) return;
    setBusyChannel(channel);
    setChannelFeedback((prev) => ({ ...prev, [channel]: undefined }));
    const result = await sendGatewayTest({
      environmentId,
      input: { channel },
    });
    setBusyChannel(null);
    if (result._tag === "Success") {
      upsertChannelStatus(result.value.status);
      setChannelFeedback((prev) => ({
        ...prev,
        [channel]: { ok: result.value.ok, message: result.value.message },
      }));
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setChannelFeedback((prev) => ({
      ...prev,
      [channel]: {
        ok: false,
        message:
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
          gt`Failed to send test message.`,
      },
    }));
  };

  const selectedProjectValue = config.defaultProjectId ?? AUTO_FIRST_PROJECT_VALUE;
  const selectedProjectTitle =
    config.defaultProjectId === null
      ? gt`Auto (first active project)`
      : (environmentProjects.find((project) => project.id === config.defaultProjectId)?.title ??
        gt`Auto (first active project)`);

  const tgStatus = statusByChannel.telegram;
  const dcStatus = statusByChannel.discord;
  const slStatus = statusByChannel.slack;
  const waStatus = statusByChannel.whatsapp;

  const tgState: MessagingGatewayConnectionState = tgStatus?.state ?? "disconnected";
  const dcState: MessagingGatewayConnectionState = dcStatus?.state ?? "disconnected";
  const slState: MessagingGatewayConnectionState = slStatus?.state ?? "disconnected";
  const waState: MessagingGatewayConnectionState = waStatus?.state ?? "disconnected";

  const tgFeedback = channelFeedback.telegram;
  const dcFeedback = channelFeedback.discord;
  const slFeedback = channelFeedback.slack;
  const waFeedback = channelFeedback.whatsapp;

  const hasPendingTgToken = (tokenDrafts.telegramBotToken?.trim().length ?? 0) > 0;
  const hasPendingDcToken = (tokenDrafts.discordBotToken?.trim().length ?? 0) > 0;
  const hasPendingSlToken =
    (tokenDrafts.slackBotToken?.trim().length ?? 0) > 0 ||
    (tokenDrafts.slackAppToken?.trim().length ?? 0) > 0;

  const actionDisabled = effectiveReadOnly || !canRunAction || busyChannel !== null;

  const progressMode = config.progressMode ?? DEFAULT_MESSAGING_GATEWAYS.progressMode;
  const voiceReplyMode = config.voiceReplyMode ?? DEFAULT_MESSAGING_GATEWAYS.voiceReplyMode;
  const tts = config.tts ?? DEFAULT_MESSAGING_GATEWAYS.tts;
  const imageGeneration = config.imageGeneration ?? DEFAULT_MESSAGING_GATEWAYS.imageGeneration;

  const selectedProgressModeOption =
    PROGRESS_MODE_OPTIONS.find((option) => option.value === progressMode) ??
    PROGRESS_MODE_OPTIONS[0]!;
  const selectedVoiceReplyOption =
    VOICE_REPLY_MODE_OPTIONS.find((option) => option.value === voiceReplyMode) ??
    VOICE_REPLY_MODE_OPTIONS[0]!;
  const selectedTtsEngineOption =
    TTS_ENGINE_OPTIONS.find((option) => option.value === tts.engine) ?? TTS_ENGINE_OPTIONS[0]!;
  const selectedTtsLanguageOption =
    TTS_LANGUAGE_OPTIONS.find((option) => option.value === tts.language) ??
    TTS_LANGUAGE_OPTIONS[0]!;
  const selectedImageProviderOption =
    IMAGE_PROVIDER_OPTIONS.find((option) => option.value === imageGeneration.provider) ??
    IMAGE_PROVIDER_OPTIONS[0]!;

  const imageGenConfiguredCount = [
    isTokenConfigured(imageGeneration.cloudflareApiToken) &&
      imageGeneration.cloudflareAccountId.trim().length > 0,
    isTokenConfigured(imageGeneration.geminiApiKey),
    isTokenConfigured(imageGeneration.openaiApiKey),
    imageGeneration.localEndpointOrBin.trim().length > 0,
  ].filter(Boolean).length;

  return (
    <>
      <SettingsSection
        id="messaging-gateways"
        title={gt`Messaging gateways`}
        icon={<MessageSquareIcon className="size-4 text-muted-foreground" aria-hidden />}
        headerAction={
          <Button
            size="xs"
            variant="outline"
            disabled={!canReadStatus || statusLoading}
            onClick={() => void handleRefreshStatus()}
          >
            <RefreshCwIcon className="size-3" aria-hidden />
            {statusLoading ? <T>Refreshing…</T> : <T>Refresh status</T>}
          </Button>
        }
      >
        {statusError ? (
          <div className="px-3 pt-2 sm:px-4">
            <p role="status" className="text-xs text-destructive">
              {statusError}
            </p>
          </div>
        ) : null}

        {readOnly && !isProjectScope ? (
          <div className="px-3 pt-2 sm:px-4">
            <p role="status" className="text-xs text-muted-foreground">
              <T>
                Read-only access on this environment. Connect with write permissions to edit
                gateways.
              </T>
            </p>
          </div>
        ) : null}

        <SettingsRow
          serverScoped
          settingKeys={["messagingGateways"]}
          title={gt`Enable messaging gateways`}
          description={gt`Allow remote control of projects and threads from connected chat platforms.`}
          control={
            <Switch
              checked={config.enabled}
              disabled={effectiveReadOnly}
              onCheckedChange={(checked) => updateGateways({ enabled: Boolean(checked) })}
              aria-label={gt`Enable messaging gateways`}
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["messagingGateways"]}
          title={gt`Default project`}
          description={gt`Project used when starting new threads from an unmapped chat channel.`}
          control={
            <div className="w-56 shrink-0">
              <Select
                value={selectedProjectValue}
                disabled={effectiveReadOnly}
                onValueChange={(next) => {
                  if (next === AUTO_FIRST_PROJECT_VALUE) {
                    updateGateways({ defaultProjectId: null });
                    return;
                  }
                  const matched = environmentProjects.find((project) => project.id === next);
                  if (matched) {
                    updateGateways({ defaultProjectId: matched.id });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={gt`Default project`}
                  disabled={effectiveReadOnly}
                >
                  <SelectValue>{selectedProjectTitle}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value={AUTO_FIRST_PROJECT_VALUE}>
                    {gt`Auto (first active project)`}
                  </SelectItem>
                  {environmentProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["messagingGateways"]}
          title={gt`Require approval for remote tools`}
          description={gt`Pause destructive or high-risk tool executions triggered from messaging chats for approval.`}
          control={
            <Switch
              checked={config.requireApprovalForRemoteTools}
              disabled={effectiveReadOnly}
              onCheckedChange={(checked) =>
                updateGateways({ requireApprovalForRemoteTools: Boolean(checked) })
              }
              aria-label={gt`Require approval for remote tools`}
            />
          }
        />

        <SettingsRow
          id="gateway-telegram"
          serverScoped
          settingKeys={["messagingGateways"]}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>
                <T>Telegram</T>
              </span>
              <Badge variant={statusBadgeVariant(tgState)} size="sm">
                {channelStateLabel("telegram", tgState)}
              </Badge>
              {tgStatus?.accountLabel ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {tgStatus.accountLabel}
                </span>
              ) : null}
            </span>
          }
          description={gt`Connect a Telegram bot via @BotFather token and authorize chats via pairing code or allowlist.`}
          control={
            <Switch
              checked={config.telegram.enabled}
              disabled={effectiveReadOnly}
              onCheckedChange={(checked) =>
                updateGateways({
                  telegram: { ...config.telegram, enabled: Boolean(checked) },
                })
              }
              aria-label={gt`Enable Telegram gateway`}
            />
          }
        >
          <div className="mt-2.5 space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ChannelSetupChecklist
                channel="telegram"
                state={tgState}
                status={tgStatus}
                hasAllowlistEntry={config.telegram.allowedChatIds.length > 0}
              />
              <ChannelActivityBadges status={tgStatus} timestampFormat={settings.timestampFormat} />
            </div>

            <GatewayTokenField
              id="gateway-telegram-token"
              label={gt`Bot token`}
              savedValue={config.telegram.botToken}
              placeholder={gt`123456789:ABCdef...`}
              draft={tokenDrafts.telegramBotToken}
              disabled={effectiveReadOnly}
              onDraftChange={(next) => setTokenDraftValue("telegramBotToken", next)}
              onCommit={() => commitTokenField("telegramBotToken")}
              onClear={() => clearTokenField("telegramBotToken")}
            />

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                onClick={() =>
                  void handleChannelAction(
                    "telegram",
                    tgState === "connected" || tgState === "connecting" ? "disconnect" : "connect",
                  )
                }
              >
                {tgState === "connected" || tgState === "connecting" ? (
                  <T>Disconnect</T>
                ) : hasPendingTgToken ? (
                  <T>Save & Connect</T>
                ) : (
                  <T>Connect</T>
                )}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                onClick={() => void handleChannelAction("telegram", "generate_pairing_code")}
              >
                <KeyRoundIcon className="size-3" aria-hidden />
                <T>Generate pairing code</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={
                  effectiveReadOnly ||
                  !canSendTest ||
                  busyChannel !== null ||
                  tgState !== "connected"
                }
                onClick={() => void handleSendTest("telegram")}
              >
                <SendIcon className="size-3" aria-hidden />
                <T>Send test</T>
              </Button>
            </div>

            <PairingCodeBanner pairingCode={tgStatus?.pairingCode ?? null} />

            <AllowlistEditor
              id="gateway-telegram-chats"
              label={gt`Allowed chat IDs`}
              placeholder={gt`e.g. 123456789`}
              entries={config.telegram.allowedChatIds}
              disabled={effectiveReadOnly}
              onChange={(allowedChatIds) =>
                updateGateways({
                  telegram: { ...config.telegram, allowedChatIds: [...allowedChatIds] },
                })
              }
            />

            {tgStatus?.lastError ? (
              <p role="status" className="text-xs text-destructive">
                {tgStatus.lastError}
              </p>
            ) : null}
            {tgFeedback ? (
              <p
                role="status"
                className={
                  tgFeedback.ok ? "text-xs text-success-foreground" : "text-xs text-destructive"
                }
              >
                {tgFeedback.message}
              </p>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          id="gateway-discord"
          serverScoped
          settingKeys={["messagingGateways"]}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>
                <T>Discord</T>
              </span>
              <Badge variant={statusBadgeVariant(dcState)} size="sm">
                {channelStateLabel("discord", dcState)}
              </Badge>
              {dcStatus?.accountLabel ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {dcStatus.accountLabel}
                </span>
              ) : null}
            </span>
          }
          description={gt`Connect a Discord bot using Gateway WebSockets with message content intent enabled.`}
          control={
            <Switch
              checked={config.discord.enabled}
              disabled={effectiveReadOnly}
              onCheckedChange={(checked) =>
                updateGateways({
                  discord: { ...config.discord, enabled: Boolean(checked) },
                })
              }
              aria-label={gt`Enable Discord gateway`}
            />
          }
        >
          <div className="mt-2.5 space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ChannelSetupChecklist
                channel="discord"
                state={dcState}
                status={dcStatus}
                hasAllowlistEntry={
                  config.discord.allowedUserIds.length > 0 ||
                  config.discord.allowedChannelIds.length > 0
                }
              />
              <ChannelActivityBadges status={dcStatus} timestampFormat={settings.timestampFormat} />
            </div>

            <GatewayTokenField
              id="gateway-discord-token"
              label={gt`Bot token`}
              savedValue={config.discord.botToken}
              placeholder={gt`Discord bot token`}
              draft={tokenDrafts.discordBotToken}
              disabled={effectiveReadOnly}
              onDraftChange={(next) => setTokenDraftValue("discordBotToken", next)}
              onCommit={() => commitTokenField("discordBotToken")}
              onClear={() => clearTokenField("discordBotToken")}
            />

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                onClick={() =>
                  void handleChannelAction(
                    "discord",
                    dcState === "connected" || dcState === "connecting" ? "disconnect" : "connect",
                  )
                }
              >
                {dcState === "connected" || dcState === "connecting" ? (
                  <T>Disconnect</T>
                ) : hasPendingDcToken ? (
                  <T>Save & Connect</T>
                ) : (
                  <T>Connect</T>
                )}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                onClick={() => void handleChannelAction("discord", "generate_pairing_code")}
              >
                <KeyRoundIcon className="size-3" aria-hidden />
                <T>Generate pairing code</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={
                  effectiveReadOnly ||
                  !canSendTest ||
                  busyChannel !== null ||
                  dcState !== "connected"
                }
                onClick={() => void handleSendTest("discord")}
              >
                <SendIcon className="size-3" aria-hidden />
                <T>Send test</T>
              </Button>
            </div>

            <PairingCodeBanner pairingCode={dcStatus?.pairingCode ?? null} />

            <div className="grid gap-3 sm:grid-cols-2">
              <AllowlistEditor
                id="gateway-discord-users"
                label={gt`Allowed user IDs`}
                placeholder={gt`e.g. 987654321012345678`}
                entries={config.discord.allowedUserIds}
                disabled={effectiveReadOnly}
                onChange={(allowedUserIds) =>
                  updateGateways({
                    discord: { ...config.discord, allowedUserIds: [...allowedUserIds] },
                  })
                }
              />
              <AllowlistEditor
                id="gateway-discord-channels"
                label={gt`Allowed channel IDs`}
                placeholder={gt`e.g. 123456789012345678`}
                entries={config.discord.allowedChannelIds}
                disabled={effectiveReadOnly}
                onChange={(allowedChannelIds) =>
                  updateGateways({
                    discord: { ...config.discord, allowedChannelIds: [...allowedChannelIds] },
                  })
                }
              />
            </div>

            {dcStatus?.lastError ? (
              <p role="status" className="text-xs text-destructive">
                {dcStatus.lastError}
              </p>
            ) : null}
            {dcFeedback ? (
              <p
                role="status"
                className={
                  dcFeedback.ok ? "text-xs text-success-foreground" : "text-xs text-destructive"
                }
              >
                {dcFeedback.message}
              </p>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          id="gateway-slack"
          serverScoped
          settingKeys={["messagingGateways"]}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>
                <T>Slack (Socket Mode)</T>
              </span>
              <Badge variant={statusBadgeVariant(slState)} size="sm">
                {channelStateLabel("slack", slState)}
              </Badge>
              {slStatus?.accountLabel ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {slStatus.accountLabel}
                </span>
              ) : null}
            </span>
          }
          description={gt`Connect a Slack app using Socket Mode with both Bot and App-Level tokens (no public webhook needed).`}
          control={
            <Switch
              checked={config.slack.enabled}
              disabled={effectiveReadOnly}
              onCheckedChange={(checked) =>
                updateGateways({
                  slack: { ...config.slack, enabled: Boolean(checked) },
                })
              }
              aria-label={gt`Enable Slack gateway`}
            />
          }
        >
          <div className="mt-2.5 space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ChannelSetupChecklist
                channel="slack"
                state={slState}
                status={slStatus}
                hasAllowlistEntry={
                  config.slack.allowedUserIds.length > 0 ||
                  config.slack.allowedChannelIds.length > 0
                }
              />
              <ChannelActivityBadges status={slStatus} timestampFormat={settings.timestampFormat} />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <GatewayTokenField
                id="gateway-slack-bot-token"
                label={gt`Bot token`}
                savedValue={config.slack.botToken}
                placeholder={gt`xoxb-...`}
                draft={tokenDrafts.slackBotToken}
                disabled={effectiveReadOnly}
                onDraftChange={(next) => setTokenDraftValue("slackBotToken", next)}
                onCommit={() => commitTokenField("slackBotToken")}
                onClear={() => clearTokenField("slackBotToken")}
              />
              <GatewayTokenField
                id="gateway-slack-app-token"
                label={gt`App token`}
                savedValue={config.slack.appToken}
                placeholder={gt`xapp-...`}
                draft={tokenDrafts.slackAppToken}
                disabled={effectiveReadOnly}
                onDraftChange={(next) => setTokenDraftValue("slackAppToken", next)}
                onCommit={() => commitTokenField("slackAppToken")}
                onClear={() => clearTokenField("slackAppToken")}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                onClick={() =>
                  void handleChannelAction(
                    "slack",
                    slState === "connected" || slState === "connecting" ? "disconnect" : "connect",
                  )
                }
              >
                {slState === "connected" || slState === "connecting" ? (
                  <T>Disconnect</T>
                ) : hasPendingSlToken ? (
                  <T>Save & Connect</T>
                ) : (
                  <T>Connect</T>
                )}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                onClick={() => void handleChannelAction("slack", "generate_pairing_code")}
              >
                <KeyRoundIcon className="size-3" aria-hidden />
                <T>Generate pairing code</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={
                  effectiveReadOnly ||
                  !canSendTest ||
                  busyChannel !== null ||
                  slState !== "connected"
                }
                onClick={() => void handleSendTest("slack")}
              >
                <SendIcon className="size-3" aria-hidden />
                <T>Send test</T>
              </Button>
            </div>

            <PairingCodeBanner pairingCode={slStatus?.pairingCode ?? null} />

            <div className="grid gap-3 sm:grid-cols-2">
              <AllowlistEditor
                id="gateway-slack-users"
                label={gt`Allowed user IDs`}
                placeholder={gt`e.g. U012ABCDEF`}
                entries={config.slack.allowedUserIds}
                disabled={effectiveReadOnly}
                onChange={(allowedUserIds) =>
                  updateGateways({
                    slack: { ...config.slack, allowedUserIds: [...allowedUserIds] },
                  })
                }
              />
              <AllowlistEditor
                id="gateway-slack-channels"
                label={gt`Allowed channel IDs`}
                placeholder={gt`e.g. C012ABCDEF`}
                entries={config.slack.allowedChannelIds}
                disabled={effectiveReadOnly}
                onChange={(allowedChannelIds) =>
                  updateGateways({
                    slack: { ...config.slack, allowedChannelIds: [...allowedChannelIds] },
                  })
                }
              />
            </div>

            {slStatus?.lastError ? (
              <p role="status" className="text-xs text-destructive">
                {slStatus.lastError}
              </p>
            ) : null}
            {slFeedback ? (
              <p
                role="status"
                className={
                  slFeedback.ok ? "text-xs text-success-foreground" : "text-xs text-destructive"
                }
              >
                {slFeedback.message}
              </p>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          id="gateway-whatsapp"
          serverScoped
          settingKeys={["messagingGateways"]}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>
                <T>WhatsApp (QR link)</T>
              </span>
              <Badge variant={statusBadgeVariant(waState)} size="sm">
                {channelStateLabel("whatsapp", waState)}
              </Badge>
              {waStatus?.accountLabel ? (
                <span className="font-mono text-xs text-muted-foreground">
                  {waStatus.accountLabel}
                </span>
              ) : null}
            </span>
          }
          description={gt`Link a WhatsApp session locally by scanning a QR code with Linked Devices.`}
          control={
            <Switch
              checked={config.whatsapp.enabled}
              disabled={effectiveReadOnly}
              onCheckedChange={(checked) =>
                updateGateways({
                  whatsapp: { ...config.whatsapp, enabled: Boolean(checked) },
                })
              }
              aria-label={gt`Enable WhatsApp gateway`}
            />
          }
        >
          <div className="mt-2.5 space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <ChannelSetupChecklist
                channel="whatsapp"
                state={waState}
                status={waStatus}
                hasAllowlistEntry={
                  config.whatsapp.selfChatOnly || config.whatsapp.allowedPhoneNumbers.length > 0
                }
              />
              <ChannelActivityBadges status={waStatus} timestampFormat={settings.timestampFormat} />
            </div>

            <Alert variant="warning" size="compact">
              <ShieldAlertIcon aria-hidden />
              <AlertTitle>
                <T>Unofficial WhatsApp Web link</T>
              </AlertTitle>
              <AlertDescription>
                <T>
                  QR pairing uses an unofficial WhatsApp Web session. Keep Self-chat only enabled or
                  use a dedicated secondary phone number to avoid exposing group or personal chats.
                </T>
              </AlertDescription>
            </Alert>

            {statusResult && !statusResult.whatsappDriverInstalled ? (
              <Alert variant="warning" size="compact">
                <AlertTriangleIcon aria-hidden />
                <AlertTitle>
                  <T>WhatsApp driver not installed</T>
                </AlertTitle>
                <AlertDescription>
                  <T>
                    Install the Baileys WhatsApp Web driver on this environment host to enable live
                    QR pairing, then re-check status.
                  </T>
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canReadStatus || statusLoading}
                    onClick={() => void handleRefreshStatus()}
                  >
                    <RefreshCwIcon className="size-3" aria-hidden />
                    <T>Re-check</T>
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}

            <div className="flex items-center justify-between gap-4 rounded-md border border-border/60 bg-background/60 px-3 py-2">
              <div className="space-y-0.5">
                <Label htmlFor="gateway-whatsapp-self-chat">
                  <T>Self-chat only</T>
                </Label>
                <p className="text-xs text-muted-foreground">
                  <T>Only accept commands sent from your own Message Yourself chat.</T>
                </p>
              </div>
              <Switch
                id="gateway-whatsapp-self-chat"
                checked={config.whatsapp.selfChatOnly}
                disabled={effectiveReadOnly}
                onCheckedChange={(checked) =>
                  updateGateways({
                    whatsapp: { ...config.whatsapp, selfChatOnly: Boolean(checked) },
                  })
                }
                aria-label={gt`Self-chat only`}
              />
            </div>

            {!config.whatsapp.selfChatOnly ? (
              <AllowlistEditor
                id="gateway-whatsapp-phones"
                label={gt`Allowed phone numbers`}
                placeholder={gt`e.g. +15551234567`}
                entries={config.whatsapp.allowedPhoneNumbers}
                disabled={effectiveReadOnly}
                onChange={(allowedPhoneNumbers) =>
                  updateGateways({
                    whatsapp: { ...config.whatsapp, allowedPhoneNumbers: [...allowedPhoneNumbers] },
                  })
                }
              />
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={actionDisabled}
                onClick={() =>
                  void handleChannelAction(
                    "whatsapp",
                    waState === "connected" || waState === "connecting" || waState === "qr_ready"
                      ? "disconnect"
                      : "connect",
                  )
                }
              >
                <QrCodeIcon className="size-3" aria-hidden />
                {waState === "connected" || waState === "connecting" || waState === "qr_ready" ? (
                  <T>Disconnect</T>
                ) : (
                  <T>Connect & Show QR</T>
                )}
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={actionDisabled}
                onClick={() => void handleChannelAction("whatsapp", "logout")}
              >
                <T>Log out</T>
              </Button>
              {waState === "connected" ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={effectiveReadOnly || !canSendTest || busyChannel !== null}
                  onClick={() => void handleSendTest("whatsapp")}
                >
                  <SendIcon className="size-3" aria-hidden />
                  <T>Send test</T>
                </Button>
              ) : null}
            </div>

            {waStatus?.qrCode ? (
              <div className="space-y-1.5">
                <div className="inline-block rounded-lg bg-white p-3">
                  <QRCodeSvg
                    value={waStatus.qrCode}
                    size={200}
                    title={gt`WhatsApp QR pairing code`}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>Open WhatsApp on your phone → Linked Devices → Link a Device and scan.</T>
                </p>
              </div>
            ) : waState === "connecting" ? (
              <div className="space-y-1.5">
                <div className="relative inline-flex size-[224px] items-center justify-center rounded-lg border border-border/70 bg-background/80 p-3">
                  <Skeleton shape="card" className="size-[200px]" />
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center">
                    <QrCodeIcon className="size-6 text-muted-foreground/70" aria-hidden />
                    <span className="text-xs font-medium text-muted-foreground">
                      <T>Generating QR code…</T>
                    </span>
                  </div>
                </div>
                <p role="status" className="text-xs text-muted-foreground">
                  <T>Starting WhatsApp session…</T>
                </p>
              </div>
            ) : null}

            {waStatus?.lastError ? (
              <p role="status" className="text-xs text-destructive">
                {waStatus.lastError}
              </p>
            ) : null}
            {waFeedback ? (
              <p
                role="status"
                className={
                  waFeedback.ok ? "text-xs text-success-foreground" : "text-xs text-destructive"
                }
              >
                {waFeedback.message}
              </p>
            ) : null}

            <WhatsAppBotPanel
              environmentId={environmentId}
              autoReply={config.whatsapp.autoReply ?? DEFAULT_WHATSAPP_AUTO_REPLY}
              timestampFormat={settings.timestampFormat}
              readOnly={effectiveReadOnly}
              onUpdateAutoReply={updateWhatsAppAutoReply}
              onDraftCountsChange={onWhatsAppDraftCountsChange}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          id="gateway-progress-mode"
          serverScoped
          settingKeys={["messagingGateways"]}
          title={gt`Progress indicator`}
          description={gt`Choose how agent progress appears in chat. Native typing and recording indicators run automatically regardless; WhatsApp always stays silent.`}
          control={
            <div className="w-60 shrink-0">
              <Select
                value={progressMode}
                disabled={effectiveReadOnly}
                onValueChange={(next) => {
                  if (isProgressMode(next)) {
                    updateGateways({ progressMode: next });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={gt`Progress indicator`}
                  disabled={effectiveReadOnly}
                >
                  <SelectValue>{m(selectedProgressModeOption.label)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {PROGRESS_MODE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {m(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          }
        />

        <SettingsRow
          id="gateway-voice-reply"
          serverScoped
          settingKeys={["messagingGateways"]}
          title={
            <span className="inline-flex items-center gap-2">
              <Volume2Icon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>
                <T>Voice replies & speech</T>
              </span>
            </span>
          }
          description={gt`Choose when the gateway replies with voice notes and configure text-to-speech synthesis.`}
          control={
            <div className="w-60 shrink-0">
              <Select
                value={voiceReplyMode}
                disabled={effectiveReadOnly}
                onValueChange={(next) => {
                  if (isVoiceReplyMode(next)) {
                    updateGateways({ voiceReplyMode: next });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={gt`Voice reply mode`}
                  disabled={effectiveReadOnly}
                >
                  <SelectValue>{m(selectedVoiceReplyOption.label)}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {VOICE_REPLY_MODE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {m(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          }
        >
          <div className="mt-2.5 space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="gateway-tts-engine">
                  <T>TTS engine</T>
                </Label>
                <Select
                  value={tts.engine}
                  disabled={effectiveReadOnly}
                  onValueChange={(next) => {
                    if (isTtsEngine(next)) {
                      updateGateways({ tts: { ...tts, engine: next } });
                    }
                  }}
                >
                  <SelectTrigger
                    id="gateway-tts-engine"
                    size="sm"
                    aria-label={gt`TTS engine`}
                    disabled={effectiveReadOnly}
                  >
                    <SelectValue>{m(selectedTtsEngineOption.label)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    {TTS_ENGINE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {m(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-tts-language">
                  <T>TTS language</T>
                </Label>
                <Select
                  value={tts.language}
                  disabled={effectiveReadOnly}
                  onValueChange={(next) => {
                    if (isTtsLanguage(next)) {
                      updateGateways({ tts: { ...tts, language: next } });
                    }
                  }}
                >
                  <SelectTrigger
                    id="gateway-tts-language"
                    size="sm"
                    aria-label={gt`TTS language`}
                    disabled={effectiveReadOnly}
                  >
                    <SelectValue>{m(selectedTtsLanguageOption.label)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    {TTS_LANGUAGE_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {m(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-tts-voice-id">
                  <T>Voice ID (optional)</T>
                </Label>
                <Input
                  id="gateway-tts-voice-id"
                  size="sm"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={MAX_TTS_VOICE_ID_LENGTH}
                  disabled={effectiveReadOnly}
                  placeholder={gt`e.g. id-ID-GadisNeural`}
                  value={textDrafts.ttsVoiceId ?? tts.voiceId}
                  onChange={(event) => setTextDraftValue("ttsVoiceId", event.target.value)}
                  onBlur={(event) => commitTextField("ttsVoiceId", event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                />
              </div>
            </div>

            {voiceReplyMode === "text-only" ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  Voice replies are currently disabled; TTS engine settings apply when switching to
                  Mirror or Always voice note.
                </T>
              </p>
            ) : tts.engine === "openai" || tts.engine === "auto" ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  OpenAI BYOK reuses the OpenAI API key configured under Image generation below.
                </T>
              </p>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          id="gateway-image-generation"
          serverScoped
          settingKeys={["messagingGateways"]}
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              <ImageIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>
                <T>Image generation</T>
              </span>
              {imageGenConfiguredCount > 0 ? (
                <Badge variant="outline" size="sm">
                  <T>
                    <Var>{imageGenConfiguredCount}</Var> configured
                  </T>
                </Badge>
              ) : null}
            </span>
          }
          description={gt`Generate images from messaging chats using Gemini, Cloudflare Workers AI, OpenAI, a local binary, or Pollinations.`}
          control={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <div className="w-48 shrink-0">
                <Select
                  value={imageGeneration.provider}
                  disabled={effectiveReadOnly}
                  onValueChange={(next) => {
                    if (isImageGenProvider(next)) {
                      updateGateways({ imageGeneration: { ...imageGeneration, provider: next } });
                      if (next !== "auto" && next !== "pollinations") {
                        setImageGenOpen(true);
                      }
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={gt`Image provider`}
                    disabled={effectiveReadOnly}
                  >
                    <SelectValue>{m(selectedImageProviderOption.label)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {IMAGE_PROVIDER_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {m(option.label)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Button
                size="sm"
                variant="outline"
                aria-expanded={imageGenOpen}
                aria-controls="gateway-image-generation-panel"
                onClick={() => setImageGenOpen((prev) => !prev)}
              >
                <span>{imageGenOpen ? <T>Hide options</T> : <T>Configure</T>}</span>
                <ChevronDownIcon
                  className={
                    imageGenOpen
                      ? "size-3.5 rotate-180 transition-transform motion-reduce:transition-none"
                      : "size-3.5 transition-transform motion-reduce:transition-none"
                  }
                  aria-hidden
                />
              </Button>
            </div>
          }
        >
          {imageGenOpen ? (
            <div
              id="gateway-image-generation-panel"
              className="mt-2.5 space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="gateway-image-cf-account">
                    <T>Cloudflare Account ID</T>
                  </Label>
                  <Input
                    id="gateway-image-cf-account"
                    size="sm"
                    autoCapitalize="none"
                    spellCheck={false}
                    maxLength={MAX_CLOUDFLARE_ACCOUNT_ID_LENGTH}
                    disabled={effectiveReadOnly}
                    placeholder={gt`e.g. a1b2c3d4e5f6...`}
                    value={textDrafts.cloudflareAccountId ?? imageGeneration.cloudflareAccountId}
                    onChange={(event) =>
                      setTextDraftValue("cloudflareAccountId", event.target.value)
                    }
                    onBlur={(event) => commitTextField("cloudflareAccountId", event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                    }}
                  />
                </div>

                <GatewayTokenField
                  id="gateway-image-cf-token"
                  label={gt`Cloudflare API Token`}
                  savedValue={imageGeneration.cloudflareApiToken}
                  placeholder={gt`Workers AI API token`}
                  draft={tokenDrafts.cloudflareApiToken}
                  disabled={effectiveReadOnly}
                  onDraftChange={(next) => setTokenDraftValue("cloudflareApiToken", next)}
                  onCommit={() => commitTokenField("cloudflareApiToken")}
                  onClear={() => clearTokenField("cloudflareApiToken")}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <GatewayTokenField
                  id="gateway-image-gemini-key"
                  label={gt`Gemini API Key`}
                  savedValue={imageGeneration.geminiApiKey}
                  placeholder={gt`AIza...`}
                  draft={tokenDrafts.geminiApiKey}
                  disabled={effectiveReadOnly}
                  onDraftChange={(next) => setTokenDraftValue("geminiApiKey", next)}
                  onCommit={() => commitTokenField("geminiApiKey")}
                  onClear={() => clearTokenField("geminiApiKey")}
                />

                <div className="space-y-1.5">
                  <GatewayTokenField
                    id="gateway-image-openai-key"
                    label={gt`OpenAI API Key`}
                    savedValue={imageGeneration.openaiApiKey}
                    placeholder={gt`sk-...`}
                    draft={tokenDrafts.openaiApiKey}
                    disabled={effectiveReadOnly}
                    onDraftChange={(next) => setTokenDraftValue("openaiApiKey", next)}
                    onCommit={() => commitTokenField("openaiApiKey")}
                    onClear={() => clearTokenField("openaiApiKey")}
                  />
                  <p className="text-xs text-muted-foreground">
                    <T>Reused for OpenAI TTS fallback & GPT Image.</T>
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-image-local-endpoint">
                  <T>Local endpoint or binary</T>
                </Label>
                <Input
                  id="gateway-image-local-endpoint"
                  size="sm"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={MAX_LOCAL_IMAGE_ENDPOINT_LENGTH}
                  disabled={effectiveReadOnly}
                  placeholder={gt`http://127.0.0.1:7860 or mflux-generate / sd`}
                  value={textDrafts.localEndpointOrBin ?? imageGeneration.localEndpointOrBin}
                  onChange={(event) => setTextDraftValue("localEndpointOrBin", event.target.value)}
                  onBlur={(event) => commitTextField("localEndpointOrBin", event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                />
              </div>

              <div className="flex items-center justify-between gap-4 rounded-md border border-border/60 bg-background/60 px-3 py-2">
                <div className="space-y-0.5">
                  <Label htmlFor="gateway-image-pollinations">
                    <T>Allow keyless Pollinations fallback</T>
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Privacy note: when enabled, image prompts are sent to a public third-party
                      endpoint without an API key.
                    </T>
                  </p>
                </div>
                <Switch
                  id="gateway-image-pollinations"
                  checked={imageGeneration.allowKeylessPollinations}
                  disabled={effectiveReadOnly}
                  onCheckedChange={(checked) =>
                    updateGateways({
                      imageGeneration: {
                        ...imageGeneration,
                        allowKeylessPollinations: Boolean(checked),
                      },
                    })
                  }
                  aria-label={gt`Allow keyless Pollinations fallback`}
                />
              </div>
            </div>
          ) : null}
        </SettingsRow>

        <ChannelBindingsSection
          gateways={config}
          projects={environmentProjects.map((project) => ({
            id: project.id,
            title: project.title,
          }))}
          roles={settings.agentRoles ?? []}
          onUpdateGateways={updateGateways}
          readOnly={effectiveReadOnly}
        />
      </SettingsSection>
      <EmailGatewayPanel
        environmentId={environmentId}
        emailGateway={emailGatewayConfig}
        timestampFormat={settings.timestampFormat}
        readOnly={effectiveReadOnly}
        onUpdateEmailGateway={updateEmailGateway}
      />
    </>
  );
}
