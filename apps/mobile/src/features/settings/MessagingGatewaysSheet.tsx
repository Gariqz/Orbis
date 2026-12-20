import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_MESSAGING_GATEWAYS,
  type EnvironmentId,
  type MessagingGatewayActionKind,
  type MessagingGatewayChannel,
  type MessagingGatewayChannelStatus,
  type MessagingGatewayConnectionState,
  type MessagingGatewaysStatusResult,
} from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { StatusPill, type StatusTone } from "../../components/StatusPill";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

type MessagingGatewaysRouteParams = { readonly environmentId: EnvironmentId };

const CHANNELS: ReadonlyArray<{
  readonly id: MessagingGatewayChannel;
  readonly label: string | Msg;
}> = [
  { id: "telegram", label: msg("Telegram") },
  { id: "discord", label: msg("Discord") },
  { id: "slack", label: msg("Slack") },
  { id: "whatsapp", label: msg("WhatsApp") },
];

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

export function MessagingGatewaysSheet({ route }: StaticScreenProps<MessagingGatewaysRouteParams>) {
  const { environmentId } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useEnvironmentServerConfig(environmentId);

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

  const [statusResult, setStatusResult] = useState<MessagingGatewaysStatusResult | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busyChannel, setBusyChannel] = useState<MessagingGatewayChannel | null>(null);
  const [copiedChannel, setCopiedChannel] = useState<MessagingGatewayChannel | null>(null);
  const [channelFeedback, setChannelFeedback] = useState<
    Partial<Record<MessagingGatewayChannel, { readonly ok: boolean; readonly message: string }>>
  >({});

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

  const shouldPollStatus =
    canReadStatus &&
    (statusResult?.channels.some(
      (channel) => channel.state === "connecting" || channel.state === "qr_ready",
    ) ??
      false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls gateway status while a channel is connecting or waiting for QR scan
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

  const handleChannelAction = async (
    channel: MessagingGatewayChannel,
    action: MessagingGatewayActionKind,
  ) => {
    if (!canRunAction || busyChannel !== null) return;
    setBusyChannel(channel);
    setChannelFeedback((prev) => ({ ...prev, [channel]: undefined }));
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

  const config = serverConfig?.settings.messagingGateways ?? DEFAULT_MESSAGING_GATEWAYS;
  const channelEnabledMap: Readonly<Record<MessagingGatewayChannel, boolean>> = {
    telegram: config.telegram.enabled,
    discord: config.discord.enabled,
    slack: config.slack.enabled,
    whatsapp: config.whatsapp.enabled,
  };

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
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-3 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
          showsVerticalScrollIndicator={false}
        >
          {statusError ? <ErrorBanner message={statusError} /> : null}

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
              const state: MessagingGatewayConnectionState = channelStatus?.state ?? "disconnected";
              const isBusy = busyChannel === channel.id;
              const isActive = state === "connected" || state === "connecting";
              const feedback = channelFeedback[channel.id];
              const pairingCode = channelStatus?.pairingCode ?? null;
              const pairCommand = pairingCode ? `/pair ${pairingCode}` : null;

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
                        <Text selectable className="font-mono text-sm font-t3-bold text-foreground">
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

                  <View className="flex-row flex-wrap items-center gap-2">
                    <Button
                      size="compact"
                      tone={isActive ? "secondary" : "primary"}
                      label={isActive ? gt`Disconnect` : gt`Connect`}
                      loading={isBusy}
                      disabled={!canRunAction || busyChannel !== null}
                      onPress={() =>
                        void handleChannelAction(channel.id, isActive ? "disconnect" : "connect")
                      }
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      label={gt`Pairing code`}
                      disabled={!canRunAction || busyChannel !== null}
                      onPress={() => void handleChannelAction(channel.id, "generate_pairing_code")}
                    />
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
                </View>
              );
            })
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
