import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_EMAIL_GATEWAY,
  DEFAULT_MESSAGING_GATEWAYS,
  DEFAULT_WHATSAPP_AUTO_REPLY,
  MAX_GATEWAY_ALLOWLIST_ENTRIES,
  MAX_GATEWAY_IDENTIFIER_LENGTH,
  WS_METHODS,
  isSecretReference,
  type EmailDigestItem,
  type EmailDraftReply,
  type EmailGatewayConfig,
  type EnvironmentId,
  type ImageGenProvider,
  type MessagingGatewayActionKind,
  type MessagingGatewayChannel,
  type MessagingGatewayChannelStatus,
  type MessagingGatewayConnectionState,
  type MessagingGatewaysConfig,
  type MessagingGatewayProgressMode,
  type MessagingGatewaysStatusResult,
  type MessagingGatewayTtsEngine,
  type MessagingGatewayTtsLanguage,
  type MessagingGatewayVoiceReplyMode,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppTextInput, AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { QRCodeSvg } from "../../components/ui/QRCodeSvg";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useAppActive } from "../../lib/appState";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { WhatsAppBotSheetSection } from "./WhatsAppBotSheetSection";

type MessagingGatewaysRouteParams = { readonly environmentId: EnvironmentId };

type TokenFieldKey =
  | "telegram.botToken"
  | "discord.botToken"
  | "slack.botToken"
  | "slack.appToken"
  | "imageGeneration.cloudflareApiToken"
  | "imageGeneration.geminiApiKey"
  | "imageGeneration.openaiApiKey";

type TextFieldKey =
  | "tts.voiceId"
  | "imageGeneration.cloudflareAccountId"
  | "imageGeneration.localEndpointOrBin";

const SECRET_MASK = "••••••";
const AUTO_FIRST_PROJECT_VALUE = "__first__";
const MAX_TTS_VOICE_ID_LENGTH = 120;
const MAX_CLOUDFLARE_ACCOUNT_ID_LENGTH = 128;
const MAX_LOCAL_IMAGE_ENDPOINT_LENGTH = 512;

const PROGRESS_MODE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayProgressMode;
  readonly label: string | Msg;
}> = [
  { value: "silent", label: msg("Silent (native typing only)") },
  { value: "compact", label: msg("Compact") },
];

const VOICE_REPLY_MODE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayVoiceReplyMode;
  readonly label: string | Msg;
}> = [
  { value: "mirror", label: msg("Mirror voice notes") },
  { value: "always-voice", label: msg("Always voice note") },
  { value: "text-only", label: msg("Text only") },
];

const TTS_ENGINE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayTtsEngine;
  readonly label: string | Msg;
}> = [
  { value: "auto", label: msg("Auto (Edge → Local → OpenAI → OS)") },
  { value: "edge", label: msg("Edge TTS (Free)") },
  { value: "local-onnx", label: msg("Local ONNX (Piper)") },
  { value: "openai", label: msg("OpenAI BYOK") },
  { value: "os", label: msg("OS Speech") },
];

const TTS_LANGUAGE_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayTtsLanguage;
  readonly label: string | Msg;
}> = [
  { value: "auto", label: msg("Auto (ID / EN)") },
  { value: "id", label: msg("Indonesian") },
  { value: "en", label: msg("English") },
];

const IMAGE_PROVIDER_OPTIONS: ReadonlyArray<{
  readonly value: ImageGenProvider;
  readonly label: string | Msg;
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

const CHANNELS: ReadonlyArray<{
  readonly id: MessagingGatewayChannel;
  readonly label: string | Msg;
}> = [
  { id: "telegram", label: msg("Telegram") },
  { id: "discord", label: msg("Discord") },
  { id: "slack", label: msg("Slack") },
  { id: "whatsapp", label: msg("WhatsApp") },
];

function isTokenConfigured(value: SettingsSecretValue | undefined): boolean {
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  return value !== undefined;
}

function gatewayStateTone(
  state: MessagingGatewayConnectionState,
  gt: ReturnType<typeof useGT>,
): StatusTone {
  switch (state) {
    case "connected":
      return {
        label: gt`Connected`,
        pillClassName: "bg-adaptive-emerald-500-a12-a16",
        textClassName: "text-adaptive-emerald-700-300",
      };
    case "qr_ready":
      return {
        label: gt`Scan QR`,
        pillClassName: "bg-warning",
        textClassName: "text-warning-foreground",
      };
    case "connecting":
      return {
        label: gt`Connecting…`,
        pillClassName: "bg-update",
        textClassName: "text-update-foreground",
      };
    case "error":
      return {
        label: gt`Error`,
        pillClassName: "bg-danger",
        textClassName: "text-danger-foreground",
      };
    case "disconnected":
      return {
        label: gt`Disconnected`,
        pillClassName: "bg-subtle",
        textClassName: "text-foreground-secondary",
      };
  }
}

function GatewayTokenField({
  label,
  savedValue,
  placeholder,
  draft,
  editable,
  onChangeDraft,
  onCommit,
}: {
  readonly label: string;
  readonly savedValue: SettingsSecretValue;
  readonly placeholder: string;
  readonly draft: string | undefined;
  readonly editable: boolean;
  readonly onChangeDraft: (next: string) => void;
  readonly onCommit: (nextValue: string) => Promise<void>;
}) {
  const gt = useGT();
  const configured = isTokenConfigured(savedValue);
  const currentDraft = draft ?? "";
  const trimmedDraft = currentDraft.trim();
  const resolvedPlaceholder =
    savedValue === SECRET_MASK
      ? gt`Saved in secret store · Enter to replace`
      : isSecretReference(savedValue)
        ? gt`Managed by secret provider · Enter to replace`
        : placeholder;

  return (
    <View className="gap-1.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
          {label}
        </Text>
        {trimmedDraft.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Save ${{ label }}`}
            disabled={!editable}
            hitSlop={6}
            onPress={() => void onCommit(trimmedDraft)}
            className="active:opacity-70"
          >
            <Text textRole="caption" className="font-t3-medium text-primary-text">
              {gt`Save`}
            </Text>
          </Pressable>
        ) : configured ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Clear ${{ label }}`}
            disabled={!editable}
            hitSlop={6}
            onPress={() => void onCommit("")}
            className="active:opacity-70"
          >
            <Text textRole="caption" className="font-t3-medium text-danger-foreground">
              {gt`Clear`}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <SecretTextInput
        accessibilityLabel={label}
        placeholder={resolvedPlaceholder}
        value={currentDraft}
        onChangeText={onChangeDraft}
        editable={editable}
        onSubmitEditing={(submitted) => {
          const trimmed = submitted.trim();
          if (trimmed.length > 0) {
            void onCommit(trimmed);
          }
        }}
      />
    </View>
  );
}

function GatewayTextField({
  label,
  savedValue,
  placeholder,
  maxLength,
  draft,
  editable,
  onChangeDraft,
  onCommit,
}: {
  readonly label: string;
  readonly savedValue: string;
  readonly placeholder: string;
  readonly maxLength: number;
  readonly draft: string | undefined;
  readonly editable: boolean;
  readonly onChangeDraft: (next: string) => void;
  readonly onCommit: (nextValue: string) => Promise<void>;
}) {
  const gt = useGT();
  const displayValue = draft ?? savedValue;
  const trimmed = displayValue.trim().slice(0, maxLength);
  const isDirty = draft !== undefined && trimmed !== savedValue;

  return (
    <View className="gap-1.5">
      <View className="flex-row items-center justify-between gap-2">
        <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
          {label}
        </Text>
        {isDirty ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Save ${{ label }}`}
            disabled={!editable}
            hitSlop={6}
            onPress={() => void onCommit(trimmed)}
            className="active:opacity-70"
          >
            <Text textRole="caption" className="font-t3-medium text-primary-text">
              {gt`Save`}
            </Text>
          </Pressable>
        ) : savedValue.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Clear ${{ label }}`}
            disabled={!editable}
            hitSlop={6}
            onPress={() => void onCommit("")}
            className="active:opacity-70"
          >
            <Text textRole="caption" className="font-t3-medium text-danger-foreground">
              {gt`Clear`}
            </Text>
          </Pressable>
        ) : null}
      </View>
      <AppTextInput
        className="min-h-11 rounded-xl px-3 py-2 text-sm"
        accessibilityLabel={label}
        placeholder={placeholder}
        value={displayValue}
        onChangeText={onChangeDraft}
        editable={editable}
        maxLength={maxLength}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        returnKeyType="done"
        onSubmitEditing={() => {
          if (isDirty) {
            void onCommit(trimmed);
          }
        }}
      />
    </View>
  );
}

function AllowlistEditor({
  label,
  placeholder,
  entries,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly entries: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (next: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim().slice(0, MAX_GATEWAY_IDENTIFIER_LENGTH);
  const atLimit = entries.length >= MAX_GATEWAY_ALLOWLIST_ENTRIES;
  const canAdd = !disabled && trimmed.length > 0 && !entries.includes(trimmed) && !atLimit;

  const handleAdd = () => {
    if (!canAdd) return;
    onChange([...entries, trimmed]);
    setDraft("");
  };

  return (
    <View className="gap-2">
      <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
        {label}
      </Text>
      {entries.length > 0 ? (
        <View className="flex-row flex-wrap gap-1.5">
          {entries.map((entry) => (
            <Chip
              key={entry}
              size="small"
              label={entry}
              trailingIcon="xmark"
              disabled={disabled}
              accessibilityLabel={gt`Remove ${{ entry }}`}
              onPress={() => onChange(entries.filter((candidate) => candidate !== entry))}
            />
          ))}
        </View>
      ) : (
        <Text textRole="caption" className="text-foreground-muted">
          {gt`Empty allowlist. Use a pairing code or add an ID below.`}
        </Text>
      )}
      <View className="flex-row items-center gap-2">
        <AppTextInput
          className="min-h-11 flex-1 rounded-xl px-3 py-2 text-sm"
          accessibilityLabel={label}
          placeholder={placeholder}
          value={draft}
          editable={!disabled && !atLimit}
          maxLength={MAX_GATEWAY_IDENTIFIER_LENGTH}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          returnKeyType="done"
          onChangeText={setDraft}
          onSubmitEditing={handleAdd}
        />
        <Button
          size="compact"
          tone="secondary"
          label={gt`Add`}
          disabled={!canAdd}
          onPress={handleAdd}
        />
      </View>
    </View>
  );
}

function ChannelStatusTimestamps({
  channelStatus,
}: {
  readonly channelStatus: MessagingGatewayChannelStatus | undefined;
}) {
  const gt = useGT();
  const lastPairedAt = channelStatus?.lastPairedAt ?? null;
  const lastInboundAt = channelStatus?.lastInboundAt ?? null;
  const lastVerifiedAt = channelStatus?.lastVerifiedAt ?? null;

  if (!lastPairedAt && !lastInboundAt && !lastVerifiedAt) {
    return null;
  }

  return (
    <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
      {lastPairedAt ? (
        <Text textRole="caption" className="text-foreground-muted tabular-nums">
          <T>
            Paired{" "}
            <Var>
              <RelativeTime timestamp={lastPairedAt} />
            </Var>
          </T>
        </Text>
      ) : null}
      {lastInboundAt ? (
        <Text textRole="caption" className="text-foreground-muted tabular-nums">
          <T>
            Last message{" "}
            <Var>
              <RelativeTime timestamp={lastInboundAt} />
            </Var>
          </T>
        </Text>
      ) : null}
      {lastVerifiedAt ? (
        <Text textRole="caption" className="text-foreground-muted tabular-nums">
          <T>
            Verified{" "}
            <Var>
              <RelativeTime timestamp={lastVerifiedAt} />
            </Var>
          </T>
        </Text>
      ) : null}
      {channelStatus && channelStatus.activeMappings > 0 ? (
        <Text textRole="caption" className="text-foreground-muted tabular-nums">
          {gt`${{ count: channelStatus.activeMappings }} mapped`}
        </Text>
      ) : null}
    </View>
  );
}

function channelConfigSummary(
  channel: MessagingGatewayChannel,
  config: MessagingGatewaysConfig,
  gt: ReturnType<typeof useGT>,
): string {
  switch (channel) {
    case "telegram": {
      const tokenPart = isTokenConfigured(config.telegram.botToken)
        ? gt`Token saved`
        : gt`Needs token`;
      const count = config.telegram.allowedChatIds.length;
      return count > 0 ? `${tokenPart} · ${gt`${{ count }} allowed`}` : tokenPart;
    }
    case "discord": {
      const tokenPart = isTokenConfigured(config.discord.botToken)
        ? gt`Token saved`
        : gt`Needs token`;
      const count = config.discord.allowedUserIds.length;
      return count > 0 ? `${tokenPart} · ${gt`${{ count }} allowed`}` : tokenPart;
    }
    case "slack": {
      const tokenPart =
        isTokenConfigured(config.slack.botToken) && isTokenConfigured(config.slack.appToken)
          ? gt`Tokens saved`
          : gt`Needs tokens`;
      const count = config.slack.allowedUserIds.length;
      return count > 0 ? `${tokenPart} · ${gt`${{ count }} allowed`}` : tokenPart;
    }
    case "whatsapp": {
      if (config.whatsapp.selfChatOnly) return gt`Self-chat only`;
      const count = config.whatsapp.allowedPhoneNumbers.length;
      return gt`${{ count }} allowed`;
    }
  }
}

const emailGatewayDigestCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:email-gateway-digest",
  tag: WS_METHODS.serverEmailGatewayDigest,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) =>
      `${environmentId}:${input.mailbox ?? ""}:${input.limit ?? ""}:${input.unreadOnly ? "unread" : "all"}`,
  },
});

const emailGatewayDraftsListCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:email-gateway-drafts-list",
  tag: WS_METHODS.serverEmailGatewayDraftsList,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) =>
      `${environmentId}:${input.status ?? "all"}:${input.limit ?? ""}`,
  },
});

const emailGatewayDraftApproveSendCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:email-gateway-draft-approve-send",
  tag: WS_METHODS.serverEmailGatewayDraftApproveSend,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.draftId}`,
  },
});

const emailGatewayDraftDismissCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:server:email-gateway-draft-dismiss",
  tag: WS_METHODS.serverEmailGatewayDraftDismiss,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => `${environmentId}:${input.draftId}`,
  },
});

function formatEmailCommandError(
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

function EmailGatewayActiveDigestCard({
  environmentId,
  emailGateway,
  refreshNonce,
}: {
  readonly environmentId: EnvironmentId;
  readonly emailGateway: EmailGatewayConfig;
  readonly refreshNonce: number;
}) {
  const gt = useGT();
  const m = useMessages();

  const canReadDigest = useAtomValue(emailGatewayDigestCommand.permissionAtom(environmentId));
  const canReadDrafts = useAtomValue(emailGatewayDraftsListCommand.permissionAtom(environmentId));
  const canApproveSend = useAtomValue(
    emailGatewayDraftApproveSendCommand.permissionAtom(environmentId),
  );
  const canDismissDraft = useAtomValue(
    emailGatewayDraftDismissCommand.permissionAtom(environmentId),
  );

  const runDigest = useAtomCommand(emailGatewayDigestCommand, { reportFailure: false });
  const runDraftsList = useAtomCommand(emailGatewayDraftsListCommand, { reportFailure: false });
  const runApproveSend = useAtomCommand(emailGatewayDraftApproveSendCommand, {
    reportFailure: false,
  });
  const runDismiss = useAtomCommand(emailGatewayDraftDismissCommand, { reportFailure: false });

  const [digestItems, setDigestItems] = useState<ReadonlyArray<EmailDigestItem>>([]);
  const [drafts, setDrafts] = useState<ReadonlyArray<EmailDraftReply>>([]);
  const [draftEdits, setDraftEdits] = useState<Readonly<Record<string, string>>>({});
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<{
    readonly draftId: string;
    readonly action: "approve" | "dismiss";
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const digestLimit = Math.min(emailGateway.maxDigestEmails, 10);

  const loadEmailState = useCallback(async () => {
    if (!emailGateway.enabled || (!canReadDigest && !canReadDrafts)) return;
    setLoading(true);
    setError(null);

    const [digestResult, draftsResult] = await Promise.all([
      canReadDigest
        ? runDigest({
            environmentId,
            input: {
              unreadOnly: true,
              limit: digestLimit,
              mailbox: emailGateway.mailbox,
            },
          })
        : Promise.resolve(null),
      canReadDrafts
        ? runDraftsList({
            environmentId,
            input: { status: "pending", limit: 25 },
          })
        : Promise.resolve(null),
    ]);

    setLoading(false);
    setLoaded(true);

    let nextError: string | null = null;

    if (digestResult) {
      if (digestResult._tag === "Success") {
        setDigestItems(digestResult.value.items);
      } else {
        nextError = formatEmailCommandError(
          squashAtomCommandFailure(digestResult),
          m,
          gt`Failed to load unread email digest.`,
        );
      }
    }

    if (draftsResult) {
      if (draftsResult._tag === "Success") {
        const pendingDrafts = draftsResult.value.drafts.filter(
          (draft) => draft.status === "pending",
        );
        setDrafts(pendingDrafts);
        setDraftEdits((prev) => {
          const next: Record<string, string> = {};
          for (const draft of pendingDrafts) {
            if (Object.hasOwn(prev, draft.id)) {
              next[draft.id] = prev[draft.id]!;
            }
          }
          return next;
        });
      } else {
        if (nextError === null) {
          nextError = formatEmailCommandError(
            squashAtomCommandFailure(draftsResult),
            m,
            gt`Failed to load pending email drafts.`,
          );
        }
      }
    }

    if (nextError) {
      setError(nextError);
    }
  }, [
    canReadDigest,
    canReadDrafts,
    digestLimit,
    emailGateway.enabled,
    emailGateway.mailbox,
    environmentId,
    gt,
    m,
    runDigest,
    runDraftsList,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads unread email digest and pending drafts only while emailGateway.enabled is true
  useEffect(() => {
    if (!emailGateway.enabled || refreshNonce < 0 || (!canReadDigest && !canReadDrafts)) return;
    let cancelled = false;
    void (async () => {
      const [digestResult, draftsResult] = await Promise.all([
        canReadDigest
          ? runDigest({
              environmentId,
              input: {
                unreadOnly: true,
                limit: digestLimit,
                mailbox: emailGateway.mailbox,
              },
            })
          : Promise.resolve(null),
        canReadDrafts
          ? runDraftsList({
              environmentId,
              input: { status: "pending", limit: 25 },
            })
          : Promise.resolve(null),
      ]);
      if (cancelled) return;

      setLoaded(true);
      let nextError: string | null = null;

      if (digestResult) {
        if (digestResult._tag === "Success") {
          setDigestItems(digestResult.value.items);
        } else {
          nextError = formatEmailCommandError(
            squashAtomCommandFailure(digestResult),
            m,
            gt`Failed to load unread email digest.`,
          );
        }
      }

      if (draftsResult) {
        if (draftsResult._tag === "Success") {
          setDrafts(draftsResult.value.drafts.filter((draft) => draft.status === "pending"));
        } else {
          if (nextError === null) {
            nextError = formatEmailCommandError(
              squashAtomCommandFailure(draftsResult),
              m,
              gt`Failed to load pending email drafts.`,
            );
          }
        }
      }

      setError(nextError);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    canReadDigest,
    canReadDrafts,
    digestLimit,
    emailGateway.enabled,
    emailGateway.mailbox,
    environmentId,
    gt,
    m,
    refreshNonce,
    runDigest,
    runDraftsList,
  ]);

  const handleApproveSend = async (draft: EmailDraftReply) => {
    if (!canApproveSend || busyAction !== null) return;
    const editedBody = (draftEdits[draft.id] ?? draft.draftBody).trim();
    if (editedBody.length === 0) return;

    setBusyAction({ draftId: draft.id, action: "approve" });
    setError(null);
    setFeedback(null);

    const result = await runApproveSend({
      environmentId,
      input: {
        draftId: draft.id,
        ...(editedBody !== draft.draftBody.trim() ? { editedBody } : {}),
      },
    });
    setBusyAction(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDrafts((prev) => prev.filter((candidate) => candidate.id !== draft.id));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setFeedback(
        result.value.sent ? gt`Email draft approved and sent.` : gt`Email draft approved.`,
      );
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatEmailCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to approve and send email draft.`,
      ),
    );
  };

  const handleDismissDraft = async (draft: EmailDraftReply) => {
    if (!canDismissDraft || busyAction !== null) return;
    setBusyAction({ draftId: draft.id, action: "dismiss" });
    setError(null);
    setFeedback(null);

    const result = await runDismiss({
      environmentId,
      input: { draftId: draft.id },
    });
    setBusyAction(null);

    if (result._tag === "Success") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDrafts((prev) => prev.filter((candidate) => candidate.id !== draft.id));
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setFeedback(gt`Email draft dismissed.`);
      return;
    }

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    setError(
      formatEmailCommandError(
        squashAtomCommandFailure(result),
        m,
        gt`Failed to dismiss email draft.`,
      ),
    );
  };

  return (
    <View className="gap-3 rounded-2xl border border-border bg-grouped-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-t3-bold text-foreground">
            <T>Email digest & drafts</T>
          </Text>
          <Text textRole="caption" className="text-foreground-muted">
            <T>Unread inbox preview and approval-gated email reply drafts.</T>
          </Text>
        </View>
        <StatusPill
          size="compact"
          pillClassName="bg-adaptive-emerald-500-a12-a16"
          textClassName="text-adaptive-emerald-700-300"
          label={gt`Active`}
        />
      </View>

      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="flex-row flex-wrap items-center gap-2">
          <StatusPill
            size="compact"
            pillClassName={digestItems.length > 0 ? "bg-update" : "bg-subtle"}
            textClassName={
              digestItems.length > 0 ? "text-update-foreground" : "text-foreground-secondary"
            }
            label={gt`${plural(
              { count: digestItems.length },
              {
                one: part`${{ count: digestItems.length }} unread`,
                other: part`${{ count: digestItems.length }} unread`,
              },
            )}`}
          />
          <StatusPill
            size="compact"
            pillClassName={drafts.length > 0 ? "bg-warning" : "bg-subtle"}
            textClassName={
              drafts.length > 0 ? "text-warning-foreground" : "text-foreground-secondary"
            }
            label={gt`${plural(
              { count: drafts.length },
              {
                one: part`${{ count: drafts.length }} draft`,
                other: part`${{ count: drafts.length }} drafts`,
              },
            )}`}
          />
        </View>
        <Button
          size="compact"
          tone="secondary"
          icon="arrow.clockwise"
          label={gt`Refresh`}
          loading={loading}
          disabled={(!canReadDigest && !canReadDrafts) || loading}
          onPress={() => void loadEmailState()}
        />
      </View>

      {error ? <ErrorBanner message={error} /> : null}
      {feedback ? (
        <Notice icon="checkmark.circle" message={feedback} onDismiss={() => setFeedback(null)} />
      ) : null}

      <View className="gap-2">
        <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
          <T>Unread digest</T>
        </Text>
        {!canReadDigest ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Read permission is required to view unread email digest.</T>
          </Text>
        ) : !loaded && loading ? (
          <View className="py-4">
            <AppActivityIndicator />
          </View>
        ) : digestItems.length === 0 ? (
          <View className="rounded-xl border border-border bg-subtle px-3.5 py-2.5">
            <Text textRole="caption" className="text-foreground-muted">
              <T>No unread emails in digest.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-2">
            {digestItems.map((item) => {
              const subjectLabel = item.subject.trim() || gt`(No subject)`;
              const snippet = item.snippet.trim();
              return (
                <View
                  key={item.uid}
                  className="gap-1 rounded-xl border border-border bg-subtle p-3"
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <Text
                      numberOfLines={1}
                      textRole="caption"
                      className="min-w-0 flex-1 font-t3-bold text-foreground"
                    >
                      {item.from.trim() || gt`Unknown sender`}
                    </Text>
                    <Text numberOfLines={1} textRole="caption" className="text-foreground-muted">
                      {item.date}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={1}
                    textRole="footnote"
                    className="font-t3-medium text-foreground"
                  >
                    {subjectLabel}
                  </Text>
                  {snippet.length > 0 ? (
                    <Text
                      numberOfLines={2}
                      textRole="caption"
                      className="text-foreground-secondary"
                    >
                      {snippet}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </View>

      <View className="gap-2">
        <Text textRole="caption" className="font-t3-medium text-foreground-secondary">
          <T>Pending email drafts</T>
        </Text>
        {!canReadDrafts ? (
          <Text textRole="caption" className="text-foreground-muted">
            <T>Read permission is required to view pending email drafts.</T>
          </Text>
        ) : !loaded && loading ? (
          <View className="py-4">
            <AppActivityIndicator />
          </View>
        ) : drafts.length === 0 ? (
          <View className="rounded-xl border border-border bg-subtle px-3.5 py-2.5">
            <Text textRole="caption" className="text-foreground-muted">
              <T>No pending email drafts.</T>
            </Text>
          </View>
        ) : (
          <View className="gap-2.5">
            {drafts.map((draft) => {
              const editedBody = draftEdits[draft.id] ?? draft.draftBody;
              const isThisDraftBusy = busyAction?.draftId === draft.id;
              const isAnyBusy = busyAction !== null;
              const subjectLabel = draft.subject.trim() || gt`(No subject)`;

              return (
                <View
                  key={draft.id}
                  className="gap-2 rounded-xl border border-border bg-subtle p-3"
                >
                  <View className="flex-row items-start justify-between gap-2">
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-sm font-t3-bold text-foreground"
                    >
                      {draft.fromAddress}
                    </Text>
                    <StatusPill
                      size="compact"
                      pillClassName="bg-update"
                      textClassName="text-update-foreground"
                      label={gt`Pending`}
                    />
                  </View>

                  <Text
                    numberOfLines={1}
                    textRole="caption"
                    className="font-t3-medium text-foreground"
                  >
                    {subjectLabel}
                  </Text>

                  {draft.originalSnippet.trim().length > 0 ? (
                    <Text numberOfLines={2} textRole="caption" className="text-foreground-muted">
                      {draft.originalSnippet.trim()}
                    </Text>
                  ) : null}

                  <AppTextInput
                    multiline
                    value={editedBody}
                    onChangeText={(next) =>
                      setDraftEdits((prev) => ({
                        ...prev,
                        [draft.id]: next,
                      }))
                    }
                    editable={canApproveSend && !isAnyBusy}
                    placeholder={gt`Edit email reply before sending…`}
                    accessibilityLabel={gt`Email reply draft for ${{ recipient: draft.fromAddress }}`}
                    className="min-h-20 rounded-xl bg-card px-3 py-2 text-sm"
                  />

                  <View className="flex-row flex-wrap items-center gap-2">
                    <Button
                      size="compact"
                      tone="primary"
                      icon="checkmark"
                      label={gt`Approve & Send`}
                      loading={isThisDraftBusy && busyAction?.action === "approve"}
                      disabled={!canApproveSend || isAnyBusy || editedBody.trim().length === 0}
                      onPress={() => void handleApproveSend(draft)}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      icon="xmark"
                      label={gt`Dismiss`}
                      loading={isThisDraftBusy && busyAction?.action === "dismiss"}
                      disabled={!canDismissDraft || isAnyBusy}
                      onPress={() => void handleDismissDraft(draft)}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      <Text textRole="caption" className="text-foreground-muted">
        <T>Email drafts always require manual approval before sending.</T>
      </Text>
    </View>
  );
}

function EmailGatewayDigestCard({
  environmentId,
  emailGateway,
  refreshNonce,
}: {
  readonly environmentId: EnvironmentId;
  readonly emailGateway: EmailGatewayConfig;
  readonly refreshNonce: number;
}) {
  const gt = useGT();
  if (!emailGateway.enabled) {
    return (
      <View className="flex-row items-center justify-between gap-2 rounded-2xl border border-border bg-grouped-card px-4 py-3">
        <Text textRole="footnote" className="min-w-0 flex-1 text-foreground-muted">
          <T>Email Gateway is off.</T>
        </Text>
        <StatusPill
          size="compact"
          pillClassName="bg-subtle"
          textClassName="text-foreground-secondary"
          label={gt`Off`}
        />
      </View>
    );
  }

  return (
    <EmailGatewayActiveDigestCard
      environmentId={environmentId}
      emailGateway={emailGateway}
      refreshNonce={refreshNonce}
    />
  );
}

export function MessagingGatewaysSheet({ route }: StaticScreenProps<MessagingGatewaysRouteParams>) {
  const { environmentId } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const isFocused = useIsFocused();
  const appActive = useAppActive();

  const serverConfig = useEnvironmentServerConfig(environmentId);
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
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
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
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "messaging gateway settings update",
    reportFailure: false,
  });

  const [statusResult, setStatusResult] = useState<MessagingGatewaysStatusResult | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [busyChannel, setBusyChannel] = useState<MessagingGatewayChannel | null>(null);
  const [copiedChannel, setCopiedChannel] = useState<MessagingGatewayChannel | null>(null);
  const [expandedChannels, setExpandedChannels] = useState<
    Partial<Record<MessagingGatewayChannel, boolean>>
  >({});
  const [voiceIdExpanded, setVoiceIdExpanded] = useState(false);
  const [imageGenExpanded, setImageGenExpanded] = useState(false);
  const [tokenDrafts, setTokenDrafts] = useState<Partial<Record<TokenFieldKey, string>>>({});
  const [textDrafts, setTextDrafts] = useState<Partial<Record<TextFieldKey, string>>>({});
  const [channelFeedback, setChannelFeedback] = useState<
    Partial<Record<MessagingGatewayChannel, { readonly ok: boolean; readonly message: string }>>
  >({});
  const [botRefreshNonce, setBotRefreshNonce] = useState(0);

  const config = serverConfig?.settings.messagingGateways ?? DEFAULT_MESSAGING_GATEWAYS;
  const emailGateway = serverConfig?.settings.emailGateway ?? DEFAULT_EMAIL_GATEWAY;
  const progressMode = config.progressMode ?? DEFAULT_MESSAGING_GATEWAYS.progressMode;
  const voiceReplyMode = config.voiceReplyMode ?? DEFAULT_MESSAGING_GATEWAYS.voiceReplyMode;
  const tts = config.tts ?? DEFAULT_MESSAGING_GATEWAYS.tts;
  const imageGeneration = config.imageGeneration ?? DEFAULT_MESSAGING_GATEWAYS.imageGeneration;
  const channelEnabledMap: Readonly<Record<MessagingGatewayChannel, boolean>> = {
    telegram: config.telegram.enabled,
    discord: config.discord.enabled,
    slack: config.slack.enabled,
    whatsapp: config.whatsapp.enabled,
  };

  const statusByChannel = new Map<MessagingGatewayChannel, MessagingGatewayChannelStatus>();
  for (const channelStatus of statusResult?.channels ?? []) {
    statusByChannel.set(channelStatus.channel, channelStatus);
  }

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
      return {
        channels: nextChannels,
        whatsappDriverInstalled: prev?.whatsappDriverInstalled ?? false,
      };
    });
  };

  const handleRefreshStatus = async () => {
    if (!canReadStatus || statusLoading) return;
    setStatusLoading(true);
    setStatusError(null);
    setBotRefreshNonce((prev) => prev + 1);
    const result = await fetchGatewaysStatus({ environmentId, input: {} });
    setStatusLoading(false);
    if (result._tag === "Success") {
      setStatusResult(result.value);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setStatusError(
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to refresh messaging gateway status.`,
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live messaging gateway states when the sheet mounts
  useEffect(() => {
    if (!canReadStatus) return;
    let cancelled = false;
    void (async () => {
      const result = await fetchGatewaysStatus({ environmentId, input: {} });
      if (cancelled) return;
      if (result._tag === "Success") {
        setStatusResult(result.value);
        setStatusError(null);
      } else {
        const failure = squashAtomCommandFailure(result);
        setStatusError(
          (failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : null) ?? gt`Failed to load messaging gateway status.`,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canReadStatus, environmentId, fetchGatewaysStatus, gt, m]);

  const hasPendingChannel =
    statusResult?.channels.some(
      (channel) => channel.state === "connecting" || channel.state === "qr_ready",
    ) ?? false;
  const shouldPollStatus = canReadStatus && appActive && isFocused && hasPendingChannel;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls gateway status only while a channel is connecting or awaiting QR and the screen/app is active
  useEffect(() => {
    if (!shouldPollStatus) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void (async () => {
        const result = await fetchGatewaysStatus({ environmentId, input: {} });
        if (cancelled) return;
        if (result._tag === "Success") {
          setStatusResult(result.value);
          setStatusError(null);
        }
      })();
    }, 3_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [environmentId, fetchGatewaysStatus, shouldPollStatus]);

  const saveGatewaysPatch = async (
    patch: Partial<MessagingGatewaysConfig>,
    feedbackChannel?: MessagingGatewayChannel,
  ): Promise<boolean> => {
    if (!canUpdateSettings) {
      const message = gt`Permission required to update gateway settings.`;
      if (feedbackChannel) {
        setChannelFeedback((prev) => ({ ...prev, [feedbackChannel]: { ok: false, message } }));
      } else {
        setSettingsError(message);
      }
      return false;
    }
    setSavingSettings(true);
    setSettingsError(null);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          messagingGateways: {
            ...config,
            ...patch,
          },
        },
      },
    });
    setSavingSettings(false);
    if (result._tag === "Success") {
      return true;
    }
    if (isAtomCommandInterrupted(result)) {
      return false;
    }
    const failure = squashAtomCommandFailure(result);
    const message =
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
      gt`Failed to save messaging gateway settings.`;
    if (feedbackChannel) {
      setChannelFeedback((prev) => ({ ...prev, [feedbackChannel]: { ok: false, message } }));
    } else {
      setSettingsError(message);
    }
    return false;
  };

  const commitTokenField = async (
    key: TokenFieldKey,
    channel: MessagingGatewayChannel | undefined,
    nextValue: string,
  ) => {
    let patch: Partial<MessagingGatewaysConfig>;
    switch (key) {
      case "telegram.botToken":
        patch = { telegram: { ...config.telegram, botToken: nextValue } };
        break;
      case "discord.botToken":
        patch = { discord: { ...config.discord, botToken: nextValue } };
        break;
      case "slack.botToken":
        patch = { slack: { ...config.slack, botToken: nextValue } };
        break;
      case "slack.appToken":
        patch = { slack: { ...config.slack, appToken: nextValue } };
        break;
      case "imageGeneration.cloudflareApiToken":
        patch = {
          imageGeneration: { ...imageGeneration, cloudflareApiToken: nextValue },
        };
        break;
      case "imageGeneration.geminiApiKey":
        patch = {
          imageGeneration: { ...imageGeneration, geminiApiKey: nextValue },
        };
        break;
      case "imageGeneration.openaiApiKey":
        patch = {
          imageGeneration: { ...imageGeneration, openaiApiKey: nextValue },
        };
        break;
    }
    const saved = await saveGatewaysPatch(patch, channel);
    if (saved) {
      setTokenDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const commitTextField = async (key: TextFieldKey, nextValue: string) => {
    let patch: Partial<MessagingGatewaysConfig>;
    switch (key) {
      case "tts.voiceId":
        patch = {
          tts: {
            ...tts,
            voiceId: nextValue.trim().slice(0, MAX_TTS_VOICE_ID_LENGTH),
          },
        };
        break;
      case "imageGeneration.cloudflareAccountId":
        patch = {
          imageGeneration: {
            ...imageGeneration,
            cloudflareAccountId: nextValue.trim().slice(0, MAX_CLOUDFLARE_ACCOUNT_ID_LENGTH),
          },
        };
        break;
      case "imageGeneration.localEndpointOrBin":
        patch = {
          imageGeneration: {
            ...imageGeneration,
            localEndpointOrBin: nextValue.trim().slice(0, MAX_LOCAL_IMAGE_ENDPOINT_LENGTH),
          },
        };
        break;
    }
    const saved = await saveGatewaysPatch(patch);
    if (saved) {
      setTextDrafts((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const buildPreConnectPatch = (channel: MessagingGatewayChannel) => {
    const flushedKeys: Array<TokenFieldKey> = [];
    const needsEnable = !config.enabled || !config[channel].enabled;

    switch (channel) {
      case "telegram": {
        const botDraft = tokenDrafts["telegram.botToken"]?.trim() ?? "";
        if (botDraft.length > 0) flushedKeys.push("telegram.botToken");
        const patch: Partial<MessagingGatewaysConfig> = {
          enabled: true,
          telegram: {
            ...config.telegram,
            enabled: true,
            ...(botDraft.length > 0 ? { botToken: botDraft } : {}),
          },
        };
        return { needsSave: needsEnable || flushedKeys.length > 0, patch, flushedKeys };
      }
      case "discord": {
        const botDraft = tokenDrafts["discord.botToken"]?.trim() ?? "";
        if (botDraft.length > 0) flushedKeys.push("discord.botToken");
        const patch: Partial<MessagingGatewaysConfig> = {
          enabled: true,
          discord: {
            ...config.discord,
            enabled: true,
            ...(botDraft.length > 0 ? { botToken: botDraft } : {}),
          },
        };
        return { needsSave: needsEnable || flushedKeys.length > 0, patch, flushedKeys };
      }
      case "slack": {
        const botDraft = tokenDrafts["slack.botToken"]?.trim() ?? "";
        const appDraft = tokenDrafts["slack.appToken"]?.trim() ?? "";
        if (botDraft.length > 0) flushedKeys.push("slack.botToken");
        if (appDraft.length > 0) flushedKeys.push("slack.appToken");
        const patch: Partial<MessagingGatewaysConfig> = {
          enabled: true,
          slack: {
            ...config.slack,
            enabled: true,
            ...(botDraft.length > 0 ? { botToken: botDraft } : {}),
            ...(appDraft.length > 0 ? { appToken: appDraft } : {}),
          },
        };
        return { needsSave: needsEnable || flushedKeys.length > 0, patch, flushedKeys };
      }
      case "whatsapp": {
        const patch: Partial<MessagingGatewaysConfig> = {
          enabled: true,
          whatsapp: {
            ...config.whatsapp,
            enabled: true,
          },
        };
        return { needsSave: needsEnable, patch, flushedKeys };
      }
    }
  };

  const handleChannelAction = async (
    channel: MessagingGatewayChannel,
    action: MessagingGatewayActionKind,
  ) => {
    if (!canRunAction || busyChannel !== null) return;
    setBusyChannel(channel);
    setChannelFeedback((prev) => ({ ...prev, [channel]: undefined }));

    if (action === "connect") {
      const { needsSave, patch, flushedKeys } = buildPreConnectPatch(channel);
      if (needsSave) {
        const saved = await saveGatewaysPatch(patch, channel);
        if (!saved) {
          setBusyChannel(null);
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          return;
        }
        if (flushedKeys.length > 0) {
          setTokenDrafts((prev) => {
            const next = { ...prev };
            for (const key of flushedKeys) {
              delete next[key];
            }
            return next;
          });
        }
      }
    }

    const result = await runGatewayAction({
      environmentId,
      input: { channel, action },
    });
    setBusyChannel(null);
    if (result._tag === "Success") {
      void Haptics.notificationAsync(
        result.value.ok
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning,
      );
      upsertChannelStatus(result.value.status);
      setChannelFeedback((prev) => ({
        ...prev,
        [channel]: { ok: result.value.ok, message: result.value.message },
      }));
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setChannelFeedback((prev) => ({
      ...prev,
      [channel]: {
        ok: false,
        message:
          (failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : null) ?? gt`Gateway action failed.`,
      },
    }));
  };

  const handleSendTest = async (channel: MessagingGatewayChannel) => {
    if (!canSendTest || busyChannel !== null) return;
    setBusyChannel(channel);
    setChannelFeedback((prev) => ({ ...prev, [channel]: undefined }));
    const result = await sendGatewayTest({
      environmentId,
      input: { channel },
    });
    setBusyChannel(null);
    if (result._tag === "Success") {
      void Haptics.notificationAsync(
        result.value.ok
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning,
      );
      upsertChannelStatus(result.value.status);
      setChannelFeedback((prev) => ({
        ...prev,
        [channel]: { ok: result.value.ok, message: result.value.message },
      }));
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setChannelFeedback((prev) => ({
      ...prev,
      [channel]: {
        ok: false,
        message:
          (failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : null) ?? gt`Failed to send test message.`,
      },
    }));
  };

  const selectedProjectValue = config.defaultProjectId ?? AUTO_FIRST_PROJECT_VALUE;
  const selectedProjectLabel =
    config.defaultProjectId === null
      ? gt`Auto (first active project)`
      : (environmentProjects.find((project) => project.id === config.defaultProjectId)?.title ??
        gt`Auto (first active project)`);

  const projectMenuActions: MenuAction[] = [
    {
      id: AUTO_FIRST_PROJECT_VALUE,
      title: gt`Auto (first active project)`,
      state: selectedProjectValue === AUTO_FIRST_PROJECT_VALUE ? "on" : "off",
    },
    ...environmentProjects.map((project) => ({
      id: project.id,
      title: project.title,
      state: selectedProjectValue === project.id ? ("on" as const) : ("off" as const),
    })),
  ];

  const defaultProjectRow = (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={gt`Default project, ${{ project: selectedProjectLabel }}`}
      accessibilityState={{ disabled: !canUpdateSettings || savingSettings }}
      disabled={!canUpdateSettings || savingSettings}
      className="border-t border-border bg-grouped-card"
    >
      <ListRowLayout
        icon="folder"
        label={gt`Default project`}
        detail={selectedProjectLabel}
        disabled={!canUpdateSettings || savingSettings}
        accessory={
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        }
      />
    </RowPressable>
  );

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

  const progressModeRow = (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={gt`Progress indicator, ${{ mode: m(selectedProgressModeOption.label) }}`}
      accessibilityState={{ disabled: !canUpdateSettings || savingSettings }}
      disabled={!canUpdateSettings || savingSettings}
      className="bg-grouped-card"
    >
      <ListRowLayout
        icon="ellipsis.bubble"
        label={gt`Progress indicator`}
        detail={m(selectedProgressModeOption.label)}
        disabled={!canUpdateSettings || savingSettings}
        accessory={
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        }
      />
    </RowPressable>
  );

  const voiceReplyModeRow = (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={gt`Voice reply mode, ${{ mode: m(selectedVoiceReplyOption.label) }}`}
      accessibilityState={{ disabled: !canUpdateSettings || savingSettings }}
      disabled={!canUpdateSettings || savingSettings}
      className="border-t border-border bg-grouped-card"
    >
      <ListRowLayout
        icon="mic"
        label={gt`Voice reply mode`}
        detail={m(selectedVoiceReplyOption.label)}
        disabled={!canUpdateSettings || savingSettings}
        accessory={
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        }
      />
    </RowPressable>
  );

  const ttsEngineRow = (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={gt`TTS engine, ${{ engine: m(selectedTtsEngineOption.label) }}`}
      accessibilityState={{ disabled: !canUpdateSettings || savingSettings }}
      disabled={!canUpdateSettings || savingSettings}
      className="border-t border-border bg-grouped-card"
    >
      <ListRowLayout
        icon="headphones"
        label={gt`TTS engine`}
        detail={m(selectedTtsEngineOption.label)}
        disabled={!canUpdateSettings || savingSettings}
        accessory={
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        }
      />
    </RowPressable>
  );

  const ttsLanguageRow = (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={gt`TTS language, ${{ language: m(selectedTtsLanguageOption.label) }}`}
      accessibilityState={{ disabled: !canUpdateSettings || savingSettings }}
      disabled={!canUpdateSettings || savingSettings}
      className="border-t border-border bg-grouped-card"
    >
      <ListRowLayout
        icon="globe"
        label={gt`TTS language`}
        detail={m(selectedTtsLanguageOption.label)}
        disabled={!canUpdateSettings || savingSettings}
        accessory={
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        }
      />
    </RowPressable>
  );

  const imageProviderRow = (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={gt`Image provider, ${{ provider: m(selectedImageProviderOption.label) }}`}
      accessibilityState={{ disabled: !canUpdateSettings || savingSettings }}
      disabled={!canUpdateSettings || savingSettings}
      className="bg-grouped-card"
    >
      <ListRowLayout
        icon="photo"
        label={gt`Image provider`}
        detail={m(selectedImageProviderOption.label)}
        disabled={!canUpdateSettings || savingSettings}
        accessory={
          <SymbolView
            name="chevron.down"
            size={14}
            tintColorClassName="accent-chevron"
            type="monochrome"
            weight="semibold"
          />
        }
      />
    </RowPressable>
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt`Messaging gateways`}
        onClose={() => navigation.goBack()}
        actions={[
          {
            icon: "arrow.clockwise",
            accessibilityLabel: gt`Refresh gateway status`,
            disabled: !canReadStatus || statusLoading,
            loading: statusLoading,
            onPress: () => void handleRefreshStatus(),
          },
        ]}
      />
      <ScreenContent>
        <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1">
          <ScrollView
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            className="flex-1"
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-3 px-5 pt-4"
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
            showsVerticalScrollIndicator={false}
          >
            {statusError ? <ErrorBanner message={statusError} /> : null}
            {settingsError ? <ErrorBanner message={settingsError} /> : null}

            <ListSection>
              <ListToggleRow
                icon="bubble.left.and.bubble.right"
                label={gt`Enable messaging gateways`}
                description={gt`Allow remote control from connected chat platforms.`}
                value={config.enabled}
                disabled={!canUpdateSettings || savingSettings}
                onValueChange={(enabled) => void saveGatewaysPatch({ enabled })}
              />
              {canUpdateSettings ? (
                <Menu
                  title={gt`Default project`}
                  actions={projectMenuActions}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === AUTO_FIRST_PROJECT_VALUE) {
                      void saveGatewaysPatch({ defaultProjectId: null });
                      return;
                    }
                    const matched = environmentProjects.find(
                      (project) => project.id === nativeEvent.event,
                    );
                    if (matched) {
                      void saveGatewaysPatch({ defaultProjectId: matched.id });
                    }
                  }}
                >
                  {defaultProjectRow}
                </Menu>
              ) : (
                defaultProjectRow
              )}
            </ListSection>

            {!canReadStatus ? (
              <EmptyState
                variant="plain"
                title={gt`Permission required`}
                detail={gt`This connection cannot view messaging gateway status on this environment.`}
              />
            ) : statusResult === null && statusError === null ? (
              <View className="py-10">
                <AppActivityIndicator />
              </View>
            ) : (
              CHANNELS.map((channel) => {
                const channelStatus = statusByChannel.get(channel.id);
                const state: MessagingGatewayConnectionState =
                  channelStatus?.state ?? "disconnected";
                const isBusy = busyChannel === channel.id;
                const isActive =
                  state === "connected" || state === "connecting" || state === "qr_ready";
                const feedback = channelFeedback[channel.id];
                const pairingCode = channelStatus?.pairingCode ?? null;
                const pairCommand = pairingCode ? `/pair ${pairingCode}` : null;
                const isExpanded = Boolean(expandedChannels[channel.id]);
                const connectLabel =
                  state === "connected"
                    ? gt`Disconnect`
                    : state === "connecting" || state === "qr_ready"
                      ? gt`Cancel`
                      : channel.id === "whatsapp"
                        ? gt`Connect & Show QR`
                        : gt`Connect`;

                return (
                  <View
                    key={channel.id}
                    className="gap-3 rounded-2xl border border-border bg-grouped-card p-4"
                  >
                    <View className="flex-row items-center justify-between gap-2">
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text className="text-base font-t3-bold text-foreground">
                          {m(channel.label)}
                        </Text>
                        <Text className="text-xs text-foreground-muted">
                          {channelStatus?.accountLabel
                            ? channelStatus.accountLabel
                            : channelEnabledMap[channel.id]
                              ? gt`Enabled in settings`
                              : gt`Disabled in settings`}
                        </Text>
                      </View>
                      <StatusPill {...gatewayStateTone(state, gt)} size="compact" />
                    </View>

                    {state === "connecting" ? (
                      <View className="flex-row items-center gap-2.5 rounded-xl border border-border bg-subtle px-3.5 py-2.5">
                        <AppActivityIndicator />
                        <Text
                          textRole="footnote"
                          className="min-w-0 flex-1 text-foreground-secondary"
                        >
                          {channel.id === "whatsapp"
                            ? gt`Starting WhatsApp Web session…`
                            : gt`Connecting to ${{ channel: m(channel.label) }}…`}
                        </Text>
                      </View>
                    ) : null}

                    {state === "qr_ready" && channelStatus?.qrCode ? (
                      <View className="items-center gap-3 rounded-xl border border-border bg-subtle p-4">
                        <View className="rounded-2xl bg-white p-3">
                          <QRCodeSvg
                            value={channelStatus.qrCode}
                            size={200}
                            accessibilityLabel={gt`WhatsApp QR pairing code`}
                          />
                        </View>
                        <Text textRole="footnote" className="text-center text-foreground-secondary">
                          {gt`Open WhatsApp → Settings → Linked Devices → Link a Device and scan.`}
                        </Text>
                      </View>
                    ) : null}

                    {channel.id === "whatsapp" &&
                    statusResult &&
                    !statusResult.whatsappDriverInstalled ? (
                      <Text textRole="caption" className="text-foreground-muted">
                        {gt`The Baileys WhatsApp Web driver is not installed on this server; install it to enable live QR pairing.`}
                      </Text>
                    ) : null}

                    {pairCommand ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={gt`Copy pairing command ${{ command: pairCommand }}`}
                        onPress={() => {
                          copyTextWithHaptic(pairCommand, { target: "pairing command" });
                          setCopiedChannel(channel.id);
                        }}
                        className="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-subtle px-3.5 py-2.5 active:opacity-70"
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text textRole="caption" className="text-foreground-muted">
                            {gt`Send in chat to authorize`}
                          </Text>
                          <Text
                            selectable
                            className="font-mono text-sm font-t3-bold text-foreground"
                          >
                            {pairCommand}
                          </Text>
                        </View>
                        <View className="flex-row items-center gap-1.5">
                          <SymbolView
                            name={copiedChannel === channel.id ? "checkmark" : "doc.on.doc"}
                            size={14}
                            tintColorClassName="accent-primary-text"
                          />
                          <Text textRole="caption" className="font-t3-medium text-primary-text">
                            {copiedChannel === channel.id ? gt`Copied` : gt`Copy`}
                          </Text>
                        </View>
                      </Pressable>
                    ) : null}

                    <ChannelStatusTimestamps channelStatus={channelStatus} />

                    <View className="flex-row flex-wrap items-center gap-2">
                      <Button
                        size="compact"
                        tone={isActive ? "secondary" : "primary"}
                        label={connectLabel}
                        loading={isBusy}
                        disabled={!canRunAction || busyChannel !== null}
                        onPress={() =>
                          void handleChannelAction(channel.id, isActive ? "disconnect" : "connect")
                        }
                      />
                      {channel.id === "whatsapp" ? (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt`Log out`}
                          disabled={!canRunAction || busyChannel !== null}
                          onPress={() => void handleChannelAction("whatsapp", "logout")}
                        />
                      ) : (
                        <Button
                          size="compact"
                          tone="secondary"
                          label={gt`Pairing code`}
                          disabled={!canRunAction || busyChannel !== null}
                          onPress={() =>
                            void handleChannelAction(channel.id, "generate_pairing_code")
                          }
                        />
                      )}
                      <Button
                        size="compact"
                        tone="secondary"
                        label={gt`Send test`}
                        disabled={!canSendTest || busyChannel !== null || state !== "connected"}
                        onPress={() => void handleSendTest(channel.id)}
                      />
                    </View>

                    {channelStatus?.lastError ? (
                      <Text selectable className="text-xs text-danger-foreground">
                        {channelStatus.lastError}
                      </Text>
                    ) : null}

                    {feedback ? (
                      <Text
                        selectable
                        className={
                          feedback.ok
                            ? "text-xs text-adaptive-emerald-700-300"
                            : "text-xs text-danger-foreground"
                        }
                      >
                        {feedback.message}
                      </Text>
                    ) : null}

                    {channel.id === "whatsapp" ? (
                      <WhatsAppBotSheetSection
                        environmentId={environmentId}
                        gatewayEnabled={config.enabled && config.whatsapp.enabled}
                        autoReply={config.whatsapp.autoReply ?? DEFAULT_WHATSAPP_AUTO_REPLY}
                        refreshNonce={botRefreshNonce}
                      />
                    ) : null}

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Configure ${{ channel: m(channel.label) }}`}
                      accessibilityState={{ expanded: isExpanded }}
                      onPress={() =>
                        setExpandedChannels((prev) => ({
                          ...prev,
                          [channel.id]: !prev[channel.id],
                        }))
                      }
                      className="flex-row items-center justify-between gap-2 border-t border-border pt-3 active:opacity-70"
                    >
                      <Text
                        textRole="footnote"
                        className="font-t3-medium text-foreground-secondary"
                      >
                        {gt`Configuration`}
                      </Text>
                      <View className="flex-row items-center gap-2">
                        <Text textRole="caption" className="text-foreground-muted">
                          {channelConfigSummary(channel.id, config, gt)}
                        </Text>
                        <SymbolView
                          name={isExpanded ? "chevron.up" : "chevron.down"}
                          size={13}
                          tintColorClassName="accent-icon-muted"
                        />
                      </View>
                    </Pressable>

                    {isExpanded ? (
                      <View className="gap-3.5 pt-1">
                        <View className="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-subtle px-3.5 py-2.5">
                          <Text textRole="footnote" className="font-t3-medium text-foreground">
                            {gt`Enable ${{ channel: m(channel.label) }}`}
                          </Text>
                          <ThemedSwitch
                            accessibilityLabel={gt`Enable ${{ channel: m(channel.label) }}`}
                            disabled={!canUpdateSettings || savingSettings}
                            value={channelEnabledMap[channel.id]}
                            onValueChange={(enabled) => {
                              switch (channel.id) {
                                case "telegram":
                                  void saveGatewaysPatch(
                                    { telegram: { ...config.telegram, enabled } },
                                    "telegram",
                                  );
                                  break;
                                case "discord":
                                  void saveGatewaysPatch(
                                    { discord: { ...config.discord, enabled } },
                                    "discord",
                                  );
                                  break;
                                case "slack":
                                  void saveGatewaysPatch(
                                    { slack: { ...config.slack, enabled } },
                                    "slack",
                                  );
                                  break;
                                case "whatsapp":
                                  void saveGatewaysPatch(
                                    { whatsapp: { ...config.whatsapp, enabled } },
                                    "whatsapp",
                                  );
                                  break;
                              }
                            }}
                          />
                        </View>

                        {channel.id === "telegram" ? (
                          <>
                            <GatewayTokenField
                              label={gt`Bot token`}
                              savedValue={config.telegram.botToken}
                              placeholder={gt`123456789:ABCdef...`}
                              draft={tokenDrafts["telegram.botToken"]}
                              editable={canUpdateSettings && !savingSettings}
                              onChangeDraft={(next) =>
                                setTokenDrafts((prev) => ({
                                  ...prev,
                                  "telegram.botToken": next,
                                }))
                              }
                              onCommit={(nextValue) =>
                                commitTokenField("telegram.botToken", "telegram", nextValue)
                              }
                            />
                            <AllowlistEditor
                              label={gt`Allowed chat IDs`}
                              placeholder={gt`e.g. 123456789`}
                              entries={config.telegram.allowedChatIds}
                              disabled={!canUpdateSettings || savingSettings}
                              onChange={(allowedChatIds) =>
                                void saveGatewaysPatch(
                                  {
                                    telegram: {
                                      ...config.telegram,
                                      allowedChatIds: [...allowedChatIds],
                                    },
                                  },
                                  "telegram",
                                )
                              }
                            />
                          </>
                        ) : null}

                        {channel.id === "discord" ? (
                          <>
                            <GatewayTokenField
                              label={gt`Bot token`}
                              savedValue={config.discord.botToken}
                              placeholder={gt`Discord bot token`}
                              draft={tokenDrafts["discord.botToken"]}
                              editable={canUpdateSettings && !savingSettings}
                              onChangeDraft={(next) =>
                                setTokenDrafts((prev) => ({
                                  ...prev,
                                  "discord.botToken": next,
                                }))
                              }
                              onCommit={(nextValue) =>
                                commitTokenField("discord.botToken", "discord", nextValue)
                              }
                            />
                            <AllowlistEditor
                              label={gt`Allowed user IDs`}
                              placeholder={gt`e.g. 987654321012345678`}
                              entries={config.discord.allowedUserIds}
                              disabled={!canUpdateSettings || savingSettings}
                              onChange={(allowedUserIds) =>
                                void saveGatewaysPatch(
                                  {
                                    discord: {
                                      ...config.discord,
                                      allowedUserIds: [...allowedUserIds],
                                    },
                                  },
                                  "discord",
                                )
                              }
                            />
                            <AllowlistEditor
                              label={gt`Allowed channel IDs`}
                              placeholder={gt`e.g. 123456789012345678`}
                              entries={config.discord.allowedChannelIds}
                              disabled={!canUpdateSettings || savingSettings}
                              onChange={(allowedChannelIds) =>
                                void saveGatewaysPatch(
                                  {
                                    discord: {
                                      ...config.discord,
                                      allowedChannelIds: [...allowedChannelIds],
                                    },
                                  },
                                  "discord",
                                )
                              }
                            />
                          </>
                        ) : null}

                        {channel.id === "slack" ? (
                          <>
                            <GatewayTokenField
                              label={gt`Bot token`}
                              savedValue={config.slack.botToken}
                              placeholder={gt`xoxb-...`}
                              draft={tokenDrafts["slack.botToken"]}
                              editable={canUpdateSettings && !savingSettings}
                              onChangeDraft={(next) =>
                                setTokenDrafts((prev) => ({
                                  ...prev,
                                  "slack.botToken": next,
                                }))
                              }
                              onCommit={(nextValue) =>
                                commitTokenField("slack.botToken", "slack", nextValue)
                              }
                            />
                            <GatewayTokenField
                              label={gt`App token`}
                              savedValue={config.slack.appToken}
                              placeholder={gt`xapp-...`}
                              draft={tokenDrafts["slack.appToken"]}
                              editable={canUpdateSettings && !savingSettings}
                              onChangeDraft={(next) =>
                                setTokenDrafts((prev) => ({
                                  ...prev,
                                  "slack.appToken": next,
                                }))
                              }
                              onCommit={(nextValue) =>
                                commitTokenField("slack.appToken", "slack", nextValue)
                              }
                            />
                            <AllowlistEditor
                              label={gt`Allowed user IDs`}
                              placeholder={gt`e.g. U012ABCDEF`}
                              entries={config.slack.allowedUserIds}
                              disabled={!canUpdateSettings || savingSettings}
                              onChange={(allowedUserIds) =>
                                void saveGatewaysPatch(
                                  {
                                    slack: {
                                      ...config.slack,
                                      allowedUserIds: [...allowedUserIds],
                                    },
                                  },
                                  "slack",
                                )
                              }
                            />
                            <AllowlistEditor
                              label={gt`Allowed channel IDs`}
                              placeholder={gt`e.g. C012ABCDEF`}
                              entries={config.slack.allowedChannelIds}
                              disabled={!canUpdateSettings || savingSettings}
                              onChange={(allowedChannelIds) =>
                                void saveGatewaysPatch(
                                  {
                                    slack: {
                                      ...config.slack,
                                      allowedChannelIds: [...allowedChannelIds],
                                    },
                                  },
                                  "slack",
                                )
                              }
                            />
                          </>
                        ) : null}

                        {channel.id === "whatsapp" ? (
                          <>
                            <View className="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-subtle px-3.5 py-2.5">
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text
                                  textRole="footnote"
                                  className="font-t3-medium text-foreground"
                                >
                                  {gt`Self-chat only`}
                                </Text>
                                <Text textRole="caption" className="text-foreground-muted">
                                  {gt`Only accept commands from your Message Yourself chat.`}
                                </Text>
                              </View>
                              <ThemedSwitch
                                accessibilityLabel={gt`Self-chat only`}
                                disabled={!canUpdateSettings || savingSettings}
                                value={config.whatsapp.selfChatOnly}
                                onValueChange={(selfChatOnly) =>
                                  void saveGatewaysPatch(
                                    { whatsapp: { ...config.whatsapp, selfChatOnly } },
                                    "whatsapp",
                                  )
                                }
                              />
                            </View>
                            {!config.whatsapp.selfChatOnly ? (
                              <AllowlistEditor
                                label={gt`Allowed phone numbers`}
                                placeholder={gt`e.g. +15551234567`}
                                entries={config.whatsapp.allowedPhoneNumbers}
                                disabled={!canUpdateSettings || savingSettings}
                                onChange={(allowedPhoneNumbers) =>
                                  void saveGatewaysPatch(
                                    {
                                      whatsapp: {
                                        ...config.whatsapp,
                                        allowedPhoneNumbers: [...allowedPhoneNumbers],
                                      },
                                    },
                                    "whatsapp",
                                  )
                                }
                              />
                            ) : null}
                          </>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}

            <EmailGatewayDigestCard
              environmentId={environmentId}
              emailGateway={emailGateway}
              refreshNonce={botRefreshNonce}
            />

            <ListSection
              title={gt`Presence & voice replies`}
              footer={gt`Typing and recording indicators always run automatically; WhatsApp stays silent.`}
            >
              {canUpdateSettings ? (
                <Menu
                  title={gt`Progress indicator`}
                  actions={PROGRESS_MODE_OPTIONS.map((option) => ({
                    id: option.value,
                    title: m(option.label),
                    state: progressMode === option.value ? "on" : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    if (isProgressMode(nativeEvent.event)) {
                      void saveGatewaysPatch({ progressMode: nativeEvent.event });
                    }
                  }}
                >
                  {progressModeRow}
                </Menu>
              ) : (
                progressModeRow
              )}

              <View className="border-t border-border">
                <ListToggleRow
                  icon="bolt.circle"
                  label={gt`Live status edits`}
                  description={gt`Opt-in live message edits while tools run.`}
                  value={config.streamingProgress}
                  disabled={!canUpdateSettings || savingSettings}
                  onValueChange={(streamingProgress) =>
                    void saveGatewaysPatch({ streamingProgress })
                  }
                />
              </View>

              {canUpdateSettings ? (
                <Menu
                  title={gt`Voice reply mode`}
                  actions={VOICE_REPLY_MODE_OPTIONS.map((option) => ({
                    id: option.value,
                    title: m(option.label),
                    state: voiceReplyMode === option.value ? "on" : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    if (isVoiceReplyMode(nativeEvent.event)) {
                      void saveGatewaysPatch({ voiceReplyMode: nativeEvent.event });
                    }
                  }}
                >
                  {voiceReplyModeRow}
                </Menu>
              ) : (
                voiceReplyModeRow
              )}

              {canUpdateSettings ? (
                <Menu
                  title={gt`TTS engine`}
                  actions={TTS_ENGINE_OPTIONS.map((option) => ({
                    id: option.value,
                    title: m(option.label),
                    state: tts.engine === option.value ? "on" : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    if (isTtsEngine(nativeEvent.event)) {
                      void saveGatewaysPatch({ tts: { ...tts, engine: nativeEvent.event } });
                    }
                  }}
                >
                  {ttsEngineRow}
                </Menu>
              ) : (
                ttsEngineRow
              )}

              {canUpdateSettings ? (
                <Menu
                  title={gt`TTS language`}
                  actions={TTS_LANGUAGE_OPTIONS.map((option) => ({
                    id: option.value,
                    title: m(option.label),
                    state: tts.language === option.value ? "on" : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    if (isTtsLanguage(nativeEvent.event)) {
                      void saveGatewaysPatch({ tts: { ...tts, language: nativeEvent.event } });
                    }
                  }}
                >
                  {ttsLanguageRow}
                </Menu>
              ) : (
                ttsLanguageRow
              )}

              <RowPressable
                accessibilityRole="button"
                accessibilityLabel={gt`Voice ID override`}
                accessibilityState={{ expanded: voiceIdExpanded }}
                onPress={() => setVoiceIdExpanded((prev) => !prev)}
                className="border-t border-border bg-grouped-card"
              >
                <ListRowLayout
                  icon="textformat"
                  label={gt`Voice ID`}
                  detail={tts.voiceId.trim().length > 0 ? tts.voiceId : gt`Default`}
                  accessory={
                    <SymbolView
                      name={voiceIdExpanded ? "chevron.up" : "chevron.down"}
                      size={13}
                      tintColorClassName="accent-icon-muted"
                    />
                  }
                />
              </RowPressable>

              {voiceIdExpanded ? (
                <View className="border-t border-border px-4 py-3.5">
                  <GatewayTextField
                    label={gt`Voice ID (optional)`}
                    savedValue={tts.voiceId}
                    placeholder={gt`e.g. id-ID-GadisNeural`}
                    maxLength={MAX_TTS_VOICE_ID_LENGTH}
                    draft={textDrafts["tts.voiceId"]}
                    editable={canUpdateSettings && !savingSettings}
                    onChangeDraft={(next) =>
                      setTextDrafts((prev) => ({ ...prev, "tts.voiceId": next }))
                    }
                    onCommit={(nextValue) => commitTextField("tts.voiceId", nextValue)}
                  />
                </View>
              ) : null}
            </ListSection>

            <ListSection
              title={gt`Image generation`}
              footer={gt`When Pollinations fallback is enabled, prompts are sent to a public third-party endpoint.`}
            >
              {canUpdateSettings ? (
                <Menu
                  title={gt`Image provider`}
                  actions={IMAGE_PROVIDER_OPTIONS.map((option) => ({
                    id: option.value,
                    title: m(option.label),
                    state: imageGeneration.provider === option.value ? "on" : "off",
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    if (isImageGenProvider(nativeEvent.event)) {
                      void saveGatewaysPatch({
                        imageGeneration: { ...imageGeneration, provider: nativeEvent.event },
                      });
                    }
                  }}
                >
                  {imageProviderRow}
                </Menu>
              ) : (
                imageProviderRow
              )}

              <View className="border-t border-border">
                <ListToggleRow
                  icon="cloud"
                  label={gt`Allow keyless Pollinations`}
                  description={gt`Fallback to public keyless endpoint.`}
                  value={imageGeneration.allowKeylessPollinations}
                  disabled={!canUpdateSettings || savingSettings}
                  onValueChange={(allowKeylessPollinations) =>
                    void saveGatewaysPatch({
                      imageGeneration: { ...imageGeneration, allowKeylessPollinations },
                    })
                  }
                />
              </View>

              <RowPressable
                accessibilityRole="button"
                accessibilityLabel={gt`API keys and local endpoint`}
                accessibilityState={{ expanded: imageGenExpanded }}
                onPress={() => setImageGenExpanded((prev) => !prev)}
                className="border-t border-border bg-grouped-card"
              >
                <ListRowLayout
                  icon="slider.horizontal.3"
                  label={gt`API keys & local endpoint`}
                  detail={
                    imageGenConfiguredCount > 0
                      ? gt`${{ count: imageGenConfiguredCount }} configured`
                      : gt`None set`
                  }
                  accessory={
                    <SymbolView
                      name={imageGenExpanded ? "chevron.up" : "chevron.down"}
                      size={13}
                      tintColorClassName="accent-icon-muted"
                    />
                  }
                />
              </RowPressable>

              {imageGenExpanded ? (
                <View className="gap-3.5 border-t border-border px-4 py-3.5">
                  <GatewayTextField
                    label={gt`Cloudflare Account ID`}
                    savedValue={imageGeneration.cloudflareAccountId}
                    placeholder={gt`e.g. a1b2c3d4e5f6...`}
                    maxLength={MAX_CLOUDFLARE_ACCOUNT_ID_LENGTH}
                    draft={textDrafts["imageGeneration.cloudflareAccountId"]}
                    editable={canUpdateSettings && !savingSettings}
                    onChangeDraft={(next) =>
                      setTextDrafts((prev) => ({
                        ...prev,
                        "imageGeneration.cloudflareAccountId": next,
                      }))
                    }
                    onCommit={(nextValue) =>
                      commitTextField("imageGeneration.cloudflareAccountId", nextValue)
                    }
                  />

                  <GatewayTokenField
                    label={gt`Cloudflare API Token`}
                    savedValue={imageGeneration.cloudflareApiToken}
                    placeholder={gt`Workers AI API token`}
                    draft={tokenDrafts["imageGeneration.cloudflareApiToken"]}
                    editable={canUpdateSettings && !savingSettings}
                    onChangeDraft={(next) =>
                      setTokenDrafts((prev) => ({
                        ...prev,
                        "imageGeneration.cloudflareApiToken": next,
                      }))
                    }
                    onCommit={(nextValue) =>
                      commitTokenField("imageGeneration.cloudflareApiToken", undefined, nextValue)
                    }
                  />

                  <GatewayTokenField
                    label={gt`Gemini API Key`}
                    savedValue={imageGeneration.geminiApiKey}
                    placeholder={gt`AIza...`}
                    draft={tokenDrafts["imageGeneration.geminiApiKey"]}
                    editable={canUpdateSettings && !savingSettings}
                    onChangeDraft={(next) =>
                      setTokenDrafts((prev) => ({
                        ...prev,
                        "imageGeneration.geminiApiKey": next,
                      }))
                    }
                    onCommit={(nextValue) =>
                      commitTokenField("imageGeneration.geminiApiKey", undefined, nextValue)
                    }
                  />

                  <View className="gap-1">
                    <GatewayTokenField
                      label={gt`OpenAI API Key`}
                      savedValue={imageGeneration.openaiApiKey}
                      placeholder={gt`sk-...`}
                      draft={tokenDrafts["imageGeneration.openaiApiKey"]}
                      editable={canUpdateSettings && !savingSettings}
                      onChangeDraft={(next) =>
                        setTokenDrafts((prev) => ({
                          ...prev,
                          "imageGeneration.openaiApiKey": next,
                        }))
                      }
                      onCommit={(nextValue) =>
                        commitTokenField("imageGeneration.openaiApiKey", undefined, nextValue)
                      }
                    />
                    <Text textRole="caption" className="text-foreground-muted">
                      {gt`Reused for OpenAI TTS fallback & GPT Image.`}
                    </Text>
                  </View>

                  <GatewayTextField
                    label={gt`Local endpoint or binary`}
                    savedValue={imageGeneration.localEndpointOrBin}
                    placeholder={gt`http://127.0.0.1:7860 or mflux-generate / sd`}
                    maxLength={MAX_LOCAL_IMAGE_ENDPOINT_LENGTH}
                    draft={textDrafts["imageGeneration.localEndpointOrBin"]}
                    editable={canUpdateSettings && !savingSettings}
                    onChangeDraft={(next) =>
                      setTextDrafts((prev) => ({
                        ...prev,
                        "imageGeneration.localEndpointOrBin": next,
                      }))
                    }
                    onCommit={(nextValue) =>
                      commitTextField("imageGeneration.localEndpointOrBin", nextValue)
                    }
                  />
                </View>
              ) : null}
            </ListSection>
          </ScrollView>
        </KeyboardAvoidingView>
      </ScreenContent>
    </View>
  );
}
