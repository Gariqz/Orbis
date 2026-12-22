import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { useIsFocused, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_MESSAGING_GATEWAYS,
  MAX_GATEWAY_ALLOWLIST_ENTRIES,
  MAX_GATEWAY_IDENTIFIER_LENGTH,
  isSecretReference,
  type EnvironmentId,
  type MessagingGatewayActionKind,
  type MessagingGatewayChannel,
  type MessagingGatewayChannelStatus,
  type MessagingGatewayConnectionState,
  type MessagingGatewaysConfig,
  type MessagingGatewaysStatusResult,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react-native";
import { useEffect, useState } from "react";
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
import { QRCodeSvg } from "../../components/ui/QRCodeSvg";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SecretTextInput } from "../../components/ui/SecretTextInput";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useAppActive } from "../../lib/appState";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useEnvironmentServerConfig, useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

type MessagingGatewaysRouteParams = { readonly environmentId: EnvironmentId };

type TokenFieldKey = "telegram.botToken" | "discord.botToken" | "slack.botToken" | "slack.appToken";

const SECRET_MASK = "••••••";
const AUTO_FIRST_PROJECT_VALUE = "__first__";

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
  const [tokenDrafts, setTokenDrafts] = useState<Partial<Record<TokenFieldKey, string>>>({});
  const [channelFeedback, setChannelFeedback] = useState<
    Partial<Record<MessagingGatewayChannel, { readonly ok: boolean; readonly message: string }>>
  >({});

  const config = serverConfig?.settings.messagingGateways ?? DEFAULT_MESSAGING_GATEWAYS;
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
    channel: MessagingGatewayChannel,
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
          </ScrollView>
        </KeyboardAvoidingView>
      </ScreenContent>
    </View>
  );
}
