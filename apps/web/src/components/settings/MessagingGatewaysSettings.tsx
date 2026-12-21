import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  isSecretReference,
  type EnvironmentId,
  type MessagingGatewayActionKind,
  type MessagingGatewayChannel,
  type MessagingGatewayChannelStatus,
  type MessagingGatewayConnectionState,
  type MessagingGatewaysStatusResult,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import {
  DEFAULT_MESSAGING_GATEWAYS,
  MAX_GATEWAY_ALLOWLIST_ENTRIES,
  MAX_GATEWAY_IDENTIFIER_LENGTH,
  type MessagingGatewaysConfig,
} from "@t3tools/contracts/settings";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  KeyRoundIcon,
  MessageSquareIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const SECRET_MASK = "••••••";
const AUTO_FIRST_PROJECT_VALUE = "__first__";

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
      return "info";
    case "connecting":
      return "warning";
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
  onSave,
}: {
  readonly id: string;
  readonly label: string;
  readonly savedValue: SettingsSecretValue;
  readonly placeholder: string;
  readonly onSave: (nextValue: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const configured = isTokenConfigured(savedValue);
  const resolvedPlaceholder =
    savedValue === SECRET_MASK
      ? gt`Saved in secret store. Paste to replace`
      : isSecretReference(savedValue)
        ? gt`Managed by secret provider. Paste to replace`
        : placeholder;

  const commitDraft = (rawValue: string) => {
    const trimmed = rawValue.trim();
    setDraft(null);
    if (trimmed.length > 0) {
      onSave(trimmed);
    }
  };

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
          placeholder={resolvedPlaceholder}
          value={draft ?? ""}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={(event) => {
            if (draft !== null) {
              commitDraft(event.target.value);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commitDraft(event.currentTarget.value);
            }
          }}
        />
        {configured ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setDraft(null);
              onSave("");
            }}
          >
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
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly placeholder: string;
  readonly entries: ReadonlyArray<string>;
  readonly onChange: (next: ReadonlyArray<string>) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim().slice(0, MAX_GATEWAY_IDENTIFIER_LENGTH);
  const canAdd =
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
          disabled={entries.length >= MAX_GATEWAY_ALLOWLIST_ENTRIES}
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

export function MessagingGatewaysSettings({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null;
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

  return <MessagingGatewaysSettingsContent environmentId={targetEnvironmentId} />;
}

function MessagingGatewaysSettingsContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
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

  const [statusResult, setStatusResult] = useState<MessagingGatewaysStatusResult | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busyChannel, setBusyChannel] = useState<MessagingGatewayChannel | null>(null);
  const [channelFeedback, setChannelFeedback] = useState<
    Partial<Record<MessagingGatewayChannel, { readonly ok: boolean; readonly message: string }>>
  >({});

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads live messaging gateway connection states from the server when opening settings.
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
          (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
            gt`Failed to load messaging gateway status.`,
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls gateway connection and WhatsApp QR state from the server while connecting or awaiting scan.
  useEffect(() => {
    if (!shouldPollStatus) return;
    let cancelled = false;
    let trayHidden = false;
    let timer: number | null = null;

    const pollOnce = () => {
      void (async () => {
        const result = await fetchGatewaysStatus({ environmentId, input: {} });
        if (cancelled) return;
        if (result._tag === "Success") {
          setStatusResult(result.value);
          setStatusError(null);
        }
      })();
    };

    const isHidden = () => trayHidden || document.visibilityState === "hidden";

    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const startPolling = () => {
      if (isHidden() || timer !== null) return;
      timer = window.setInterval(pollOnce, 3_000);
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

  const updateGateways = (patch: Partial<MessagingGatewaysConfig>) => {
    updateSettings({
      messagingGateways: {
        ...config,
        ...patch,
      },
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
      (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to refresh messaging gateway status.`,
    );
  };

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
          gt`Gateway action failed.`,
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

  return (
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

      <SettingsRow
        serverScoped
        settingKeys={["messagingGateways"]}
        title={gt`Enable messaging gateways`}
        description={gt`Allow remote control of projects and threads from connected chat platforms.`}
        control={
          <Switch
            checked={config.enabled}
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
              <SelectTrigger size="sm" aria-label={gt`Default project`}>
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
            onCheckedChange={(checked) =>
              updateGateways({ requireApprovalForRemoteTools: Boolean(checked) })
            }
            aria-label={gt`Require approval for remote tools`}
          />
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["messagingGateways"]}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>
              <T>Telegram</T>
            </span>
            <Badge variant={statusBadgeVariant(tgState)} size="sm">
              {stateLabels[tgState]}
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
          <GatewayTokenField
            id="gateway-telegram-token"
            label={gt`Bot token`}
            savedValue={config.telegram.botToken}
            placeholder={gt`123456789:ABCdef...`}
            onSave={(nextToken) =>
              updateGateways({
                telegram: { ...config.telegram, botToken: nextToken },
              })
            }
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!canRunAction || busyChannel !== null}
              onClick={() =>
                void handleChannelAction(
                  "telegram",
                  tgState === "connected" || tgState === "connecting" ? "disconnect" : "connect",
                )
              }
            >
              {tgState === "connected" || tgState === "connecting" ? (
                <T>Disconnect</T>
              ) : (
                <T>Connect</T>
              )}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canRunAction || busyChannel !== null}
              onClick={() => void handleChannelAction("telegram", "generate_pairing_code")}
            >
              <KeyRoundIcon className="size-3" aria-hidden />
              <T>Generate pairing code</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canSendTest || busyChannel !== null || tgState !== "connected"}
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
        serverScoped
        settingKeys={["messagingGateways"]}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>
              <T>Discord</T>
            </span>
            <Badge variant={statusBadgeVariant(dcState)} size="sm">
              {stateLabels[dcState]}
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
          <GatewayTokenField
            id="gateway-discord-token"
            label={gt`Bot token`}
            savedValue={config.discord.botToken}
            placeholder={gt`Discord bot token`}
            onSave={(nextToken) =>
              updateGateways({
                discord: { ...config.discord, botToken: nextToken },
              })
            }
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!canRunAction || busyChannel !== null}
              onClick={() =>
                void handleChannelAction(
                  "discord",
                  dcState === "connected" || dcState === "connecting" ? "disconnect" : "connect",
                )
              }
            >
              {dcState === "connected" || dcState === "connecting" ? (
                <T>Disconnect</T>
              ) : (
                <T>Connect</T>
              )}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canRunAction || busyChannel !== null}
              onClick={() => void handleChannelAction("discord", "generate_pairing_code")}
            >
              <KeyRoundIcon className="size-3" aria-hidden />
              <T>Generate pairing code</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canSendTest || busyChannel !== null || dcState !== "connected"}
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
        serverScoped
        settingKeys={["messagingGateways"]}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>
              <T>Slack (Socket Mode)</T>
            </span>
            <Badge variant={statusBadgeVariant(slState)} size="sm">
              {stateLabels[slState]}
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
          <div className="grid gap-3 sm:grid-cols-2">
            <GatewayTokenField
              id="gateway-slack-bot-token"
              label={gt`Bot token`}
              savedValue={config.slack.botToken}
              placeholder={gt`xoxb-...`}
              onSave={(nextToken) =>
                updateGateways({
                  slack: { ...config.slack, botToken: nextToken },
                })
              }
            />
            <GatewayTokenField
              id="gateway-slack-app-token"
              label={gt`App token`}
              savedValue={config.slack.appToken}
              placeholder={gt`xapp-...`}
              onSave={(nextToken) =>
                updateGateways({
                  slack: { ...config.slack, appToken: nextToken },
                })
              }
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              disabled={!canRunAction || busyChannel !== null}
              onClick={() =>
                void handleChannelAction(
                  "slack",
                  slState === "connected" || slState === "connecting" ? "disconnect" : "connect",
                )
              }
            >
              {slState === "connected" || slState === "connecting" ? (
                <T>Disconnect</T>
              ) : (
                <T>Connect</T>
              )}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canRunAction || busyChannel !== null}
              onClick={() => void handleChannelAction("slack", "generate_pairing_code")}
            >
              <KeyRoundIcon className="size-3" aria-hidden />
              <T>Generate pairing code</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canSendTest || busyChannel !== null || slState !== "connected"}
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
        serverScoped
        settingKeys={["messagingGateways"]}
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>
              <T>WhatsApp (QR link)</T>
            </span>
            <Badge variant={statusBadgeVariant(waState)} size="sm">
              {stateLabels[waState]}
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
            <p className="text-xs text-muted-foreground">
              <T>
                The Baileys WhatsApp Web driver is not installed on this server; install it to
                enable live QR pairing.
              </T>
            </p>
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
              disabled={!canRunAction || busyChannel !== null}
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
              disabled={!canRunAction || busyChannel !== null}
              onClick={() => void handleChannelAction("whatsapp", "logout")}
            >
              <T>Log out</T>
            </Button>
            {waState === "connected" ? (
              <Button
                size="xs"
                variant="outline"
                disabled={!canSendTest || busyChannel !== null}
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
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
