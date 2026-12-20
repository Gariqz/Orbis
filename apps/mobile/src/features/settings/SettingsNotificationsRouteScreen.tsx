import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { msg, useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { managedCapabilityDenial } from "@t3tools/client-runtime/contract-labels";
import {
  AuthRelayConfigureScope,
  AuthRelayWriteScope,
  AuthSettingsWriteScope,
  DEFAULT_APPROVAL_GATEWAY,
  MAX_APPROVAL_GATEWAY_URL_LENGTH,
  type ApprovalGatewayConfig,
  type ApprovalGatewayFormat,
  type ApprovalRiskLevel,
  type EnvironmentId,
} from "@t3tools/contracts";
import { validateApprovalGatewayUrl } from "@t3tools/shared/approvalGateway";
import * as Haptics from "expo-haptics";
import { readEnvironmentScope } from "../../state/session";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAuth } from "@clerk/expo";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Notifications from "expo-notifications";
import { useNavigation } from "@react-navigation/native";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { useRef, useState, useSyncExternalStore } from "react";
import { Linking, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { m as resolveMessage } from "../../i18n/messages";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { Notice } from "../../components/ui/Notice";
import {
  createEnvironmentCommand,
  isAtomCommandInterrupted,
  reportAtomCommandResult,
  settleAsyncResult,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { supportsAgentAwarenessPush } from "../agent-awareness/capabilities";
import {
  openAndroidLiveUpdateSettings,
  supportsAndroidLiveUpdateSettings,
} from "../agent-awareness/androidNotifications";
import {
  LiveActivityEnvironmentUpdateError,
  setLiveActivityUpdatesEnabled,
} from "../agent-awareness/liveActivityPreferences";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import {
  agentAwarenessNotificationsReady,
  getAgentAwarenessRegistrationStatus,
  refreshAgentAwarenessRegistration,
  subscribeAgentAwarenessRegistrationStatus,
} from "../agent-awareness/remoteRegistration";
import { connectionAtomRuntime } from "../../connection/runtime";
import {
  CloudEnvironmentLinkError,
  linkEnvironmentToCloudWithPreference,
  updateLinkedEnvironmentLiveActivityPreference,
} from "../cloud/linkEnvironment";
import { refreshManagedRelayEnvironments } from "../cloud/managedRelayState";
import { hasCloudPublicConfig, resolveRelayClerkTokenOptions } from "../cloud/publicConfig";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import { runtime } from "../../lib/runtime";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { resolveAgentAwarenessPlatformPresentation } from "./SettingsRouteScreen.logic";

const updateLiveActivityPreference = createEnvironmentCommand(connectionAtomRuntime, {
  label: "updateLiveActivityPreference",
  execute: updateLinkedEnvironmentLiveActivityPreference,
});

const linkLiveActivityEnvironment = createEnvironmentCommand(connectionAtomRuntime, {
  label: "linkLiveActivityEnvironment",
  execute: linkEnvironmentToCloudWithPreference,
});

const isLiveActivityEnvironmentUpdateError = Schema.is(LiveActivityEnvironmentUpdateError);
const isCloudEnvironmentLinkError = Schema.is(CloudEnvironmentLinkError);

const WEBHOOK_FORMATS: ReadonlyArray<ApprovalGatewayFormat> = [
  "generic-json",
  "ntfy",
  "discord",
  "slack",
];

const RISK_LEVELS: ReadonlyArray<ApprovalRiskLevel> = ["high", "medium", "low"];

function toCloudEnvironmentLinkError(cause: unknown, message: string) {
  return isCloudEnvironmentLinkError(cause)
    ? cause
    : new CloudEnvironmentLinkError({ message, cause });
}

const updateEnvironmentPreference = Effect.fn("updateEnvironmentPreference")(function* (
  environmentId: EnvironmentId,
  enabled: boolean,
) {
  const exit = yield* Effect.exit(
    updateLiveActivityPreference.run(appAtomRegistry, { environmentId, input: enabled }),
  );
  if (Exit.isSuccess(exit)) return exit.value;
  return yield* toCloudEnvironmentLinkError(
    Cause.squash(exit.cause),
    resolveMessage(msg("Could not update the environment's Live Activity preference.")),
  );
});

const saveLocalPreference = (liveActivitiesEnabled: boolean) =>
  saveMobilePreferences.run(appAtomRegistry, { liveActivitiesEnabled });

const linkEnvironmentWithPreference = Effect.fn("linkEnvironmentWithPreference")(function* (
  environmentId: EnvironmentId,
  input: { readonly clerkToken: string; readonly liveActivitiesEnabled: boolean },
) {
  const exit = yield* Effect.exit(
    linkLiveActivityEnvironment.run(appAtomRegistry, { environmentId, input }),
  );
  if (Exit.isSuccess(exit)) return;
  return yield* toCloudEnvironmentLinkError(
    Cause.squash(exit.cause),
    resolveMessage(msg("Could not configure environment relay access.")),
  );
});

/**
 * A policy that turns Connect off refuses relay links and preferences, which would fail the
 * whole batch, so those environments are skipped like ones this session cannot configure.
 */
function canManageConnect(
  environmentId: EnvironmentId,
  scope: typeof AuthRelayConfigureScope | typeof AuthRelayWriteScope,
) {
  const policy = appAtomRegistry.get(
    serverEnvironment.configValueAtom(environmentId),
  )?.managedPolicy;
  return (
    readEnvironmentScope(environmentId, scope) &&
    managedCapabilityDenial(policy, "connect") === undefined
  );
}

type NotificationStatus = "checking" | "enabled" | "disabled" | "unsupported";
type LiveActivityStatus = "checking" | "enabled" | "disabled" | "signed-out" | "linking";

const notificationStatusAtom = makePermissionStatusAtom<NotificationStatus>({
  label: "mobile:notification-permission",
  initial: "checking",
  read: async () => {
    if (Platform.OS !== "ios" && Platform.OS !== "android") return "unsupported";
    const result = await settlePromise(() => Notifications.getPermissionsAsync());
    if (result._tag === "Failure") {
      reportAtomCommandResult(result, { label: "notification permission refresh" });
      return "disabled";
    }
    return result.value.granted ? "enabled" : "disabled";
  },
});

type LiveActivityBasis = {
  readonly isLoaded: boolean;
  readonly isSignedIn: boolean | undefined;
  readonly preferencesResult: unknown;
};

function liveActivityStatusFrom(
  isLoaded: boolean,
  isSignedIn: boolean | undefined,
  preferencesResult: AsyncResult.AsyncResult<{ readonly liveActivitiesEnabled?: boolean }, unknown>,
): LiveActivityStatus {
  if (!isLoaded) return "checking";
  if (!isSignedIn) return "signed-out";
  if (AsyncResult.isFailure(preferencesResult)) return "enabled";
  if (!AsyncResult.isSuccess(preferencesResult)) return "checking";
  return preferencesResult.value.liveActivitiesEnabled === false ? "disabled" : "enabled";
}

function useDeviceRegistered(): boolean {
  const status = useSyncExternalStore(
    subscribeAgentAwarenessRegistrationStatus,
    getAgentAwarenessRegistrationStatus,
    () => "unknown" as const,
  );
  return status === "registered";
}

function useNotificationsReady(): boolean {
  return useSyncExternalStore(
    subscribeAgentAwarenessRegistrationStatus,
    agentAwarenessNotificationsReady,
    () => false,
  );
}

export function SettingsNotificationsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets, availableTargets } = useSettingsEnvironmentFilter();
  const targetEnvironment = selectedTargets[0] ?? availableTargets[0] ?? null;
  const cloudConfigured = hasCloudPublicConfig();

  return (
    <SettingsScreen title={gt`Notifications`} menus={[environmentMenu]}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        {cloudConfigured ? <CloudAgentActivitySection /> : null}

        {targetEnvironment ? (
          <ApprovalPushWebhookSection
            target={targetEnvironment}
            multipleEnvironments={availableTargets.length > 1}
          />
        ) : (
          <SettingsSection title={gt`Approval push webhook`}>
            <View className="px-4 py-3.5">
              <Text className="text-sm text-foreground-muted">
                {gt`Connect an environment to configure and test self-hosted approval push webhooks (ntfy, Discord, Slack, or generic JSON).`}
              </Text>
            </View>
          </SettingsSection>
        )}

        {!cloudConfigured ? (
          <Text textRole="footnote" className="px-2 text-foreground-muted">
            {gt`Device push and Live Activities require ${{ product: "T3 Connect" }}. Self-hosted approval push webhooks work with any connected environment.`}
          </Text>
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}

function ApprovalPushWebhookSection({
  target,
  multipleEnvironments,
}: {
  readonly target: SettingsTarget;
  readonly multipleEnvironments: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = target;
  const config = target.serverConfig.settings.approvalGateway ?? DEFAULT_APPROVAL_GATEWAY;
  const canWrite = readEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canTest = useAtomValue(serverEnvironment.testApprovalGateway.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "approval webhook settings update",
    reportFailure: false,
  });
  const testApprovalGateway = useAtomCommand(serverEnvironment.testApprovalGateway, {
    reportFailure: false,
  });

  const [webhookUrlDraft, setWebhookUrlDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const webhookUrlValue = webhookUrlDraft ?? config.webhookUrl;
  const trimmedWebhookUrl = webhookUrlValue.trim().slice(0, MAX_APPROVAL_GATEWAY_URL_LENGTH);
  const urlValidation =
    trimmedWebhookUrl.length > 0 ? validateApprovalGatewayUrl(trimmedWebhookUrl) : null;
  const hasUnsavedUrl = webhookUrlDraft !== null && trimmedWebhookUrl !== config.webhookUrl;

  const formatLabels: Readonly<Record<ApprovalGatewayFormat, string>> = {
    "generic-json": gt`Generic JSON`,
    ntfy: "ntfy",
    discord: "Discord",
    slack: "Slack",
  };

  const riskLabels: Readonly<Record<ApprovalRiskLevel, string>> = {
    high: gt`High risk only`,
    medium: gt`Medium & high`,
    low: gt`All approvals`,
  };

  const patchApprovalGateway = async (patch: Partial<ApprovalGatewayConfig>) => {
    if (!canWrite || saving) return;
    setSaving(true);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          approvalGateway: {
            ...config,
            ...patch,
          },
        },
      },
    });
    setSaving(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setFeedback({
        ok: false,
        message:
          (failure instanceof Error
            ? (errorDisplayMessage(failure, m) ?? failure.message)
            : null) ?? gt`Could not save approval webhook settings.`,
      });
    }
  };

  const commitWebhookUrl = () => {
    if (!hasUnsavedUrl) {
      setWebhookUrlDraft(null);
      return;
    }
    if (urlValidation && !urlValidation.ok) {
      setFeedback({ ok: false, message: urlValidation.reason });
      return;
    }
    setWebhookUrlDraft(null);
    void patchApprovalGateway({ webhookUrl: trimmedWebhookUrl });
  };

  const handleSendTest = async () => {
    if (testing || !canTest || trimmedWebhookUrl.length === 0) return;
    if (urlValidation && !urlValidation.ok) {
      setFeedback({ ok: false, message: urlValidation.reason });
      return;
    }
    if (hasUnsavedUrl && canWrite) {
      await patchApprovalGateway({ webhookUrl: trimmedWebhookUrl });
      setWebhookUrlDraft(null);
    }
    setTesting(true);
    setFeedback(null);
    const result = await testApprovalGateway({
      environmentId,
      input: {
        webhookUrl: trimmedWebhookUrl,
        webhookFormat: config.webhookFormat,
      },
    });
    setTesting(false);
    if (result._tag === "Success") {
      void Haptics.notificationAsync(
        result.value.ok
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning,
      );
      setFeedback({ ok: result.value.ok, message: result.value.message });
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    const failure = squashAtomCommandFailure(result);
    setFeedback({
      ok: false,
      message:
        (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to send test push notification.`,
    });
  };

  return (
    <SettingsSection
      title={
        multipleEnvironments
          ? gt`Approval push webhook · ${{ environment: target.label }}`
          : gt`Approval push webhook`
      }
      footer={gt`Self-hosted webhook alerts work without ${{ product: "T3 Connect" }}. Use HTTPS or loopback HTTP.`}
    >
      <SettingsSwitchRow
        icon="bell.badge"
        label={gt`Enable gateway`}
        subtitle={gt`Forward pending approval alerts to your configured webhook or ntfy topic.`}
        value={config.enabled}
        disabled={!canWrite || saving}
        onValueChange={(enabled) => void patchApprovalGateway({ enabled })}
      />
      <SettingsSwitchRow
        icon="exclamationmark.shield"
        label={gt`Confirm high-risk approvals`}
        subtitle={gt`Require a second tap before approving destructive commands, deploys, or push hooks.`}
        value={config.requireConfirmForHighRisk}
        disabled={!canWrite || saving}
        onValueChange={(requireConfirmForHighRisk) =>
          void patchApprovalGateway({ requireConfirmForHighRisk })
        }
      />

      <View className="gap-3 border-t border-border-subtle px-4 py-3.5">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-base font-t3-medium text-foreground">{gt`Webhook URL`}</Text>
          <Text textRole="caption" className="text-foreground-muted">
            {config.webhookUrl.trim().length > 0 ? gt`Configured` : gt`Not configured`}
          </Text>
        </View>
        <AppTextInput
          accessibilityLabel={gt`Webhook URL`}
          value={webhookUrlValue}
          onChangeText={(text) => {
            setWebhookUrlDraft(text);
            setFeedback(null);
          }}
          onEndEditing={commitWebhookUrl}
          placeholder="https://ntfy.sh/orbis-approvals"
          editable={canWrite && !saving}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          maxLength={MAX_APPROVAL_GATEWAY_URL_LENGTH}
          className="min-h-11 rounded-xl border border-border bg-subtle px-3 py-2 text-base text-foreground"
        />

        {urlValidation && !urlValidation.ok ? (
          <Text className="text-xs text-danger-foreground">{urlValidation.reason}</Text>
        ) : null}

        <View className="gap-2 pt-1">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt`Payload format`}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {WEBHOOK_FORMATS.map((format) => (
              <Chip
                key={format}
                label={formatLabels[format]}
                selected={config.webhookFormat === format}
                disabled={!canWrite || saving}
                onPress={() => {
                  void Haptics.selectionAsync();
                  void patchApprovalGateway({ webhookFormat: format });
                }}
              />
            ))}
          </View>
        </View>

        <View className="gap-2 pt-1">
          <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
            {gt`Minimum risk threshold`}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {RISK_LEVELS.map((level) => (
              <Chip
                key={level}
                label={riskLabels[level]}
                selected={config.minRiskLevel === level}
                disabled={!canWrite || saving}
                onPress={() => {
                  void Haptics.selectionAsync();
                  void patchApprovalGateway({ minRiskLevel: level });
                }}
              />
            ))}
          </View>
        </View>

        <View className="flex-row flex-wrap items-center gap-2 pt-1">
          {hasUnsavedUrl ? (
            <Button
              size="compact"
              tone="secondary"
              label={gt`Save URL`}
              loading={saving}
              disabled={!canWrite || (urlValidation !== null && !urlValidation.ok)}
              onPress={commitWebhookUrl}
            />
          ) : null}
          <Button
            size="compact"
            tone="primary"
            icon="bell.badge"
            label={testing ? gt`Sending…` : gt`Send test push`}
            loading={testing}
            disabled={
              !canTest ||
              testing ||
              trimmedWebhookUrl.length === 0 ||
              (urlValidation !== null && !urlValidation.ok)
            }
            onPress={() => void handleSendTest()}
          />
          {config.webhookUrl.length > 0 ? (
            <Button
              size="compact"
              tone="text"
              label={gt`Clear`}
              disabled={!canWrite || saving}
              onPress={() => {
                setWebhookUrlDraft(null);
                setFeedback(null);
                void patchApprovalGateway({ webhookUrl: "" });
              }}
            />
          ) : null}
        </View>

        {feedback ? (
          feedback.ok ? (
            <Notice
              icon="checkmark.circle"
              message={feedback.message}
              onDismiss={() => setFeedback(null)}
            />
          ) : (
            <ErrorBanner message={feedback.message} />
          )
        ) : null}
      </View>
    </SettingsSection>
  );
}

function CloudAgentActivitySection() {
  const gt = useGT();
  const m = useMessages();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const agentAwarenessPushAvailable = supportsAgentAwarenessPush();
  const agentAwarenessPlatform = resolveAgentAwarenessPlatformPresentation(Platform.OS, m);
  const agentAwarenessSubtitle =
    Platform.OS === "android" && !agentAwarenessPushAvailable
      ? gt`Install a newer app build to enable notifications`
      : agentAwarenessPlatform.subtitle;
  const navigation = useNavigation();
  const { getToken, isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { savedConnectionsById } = useSavedRemoteConnections();
  const notificationStatus = useAtomValue(notificationStatusAtom);
  const setNotificationStatus = useAtomSet(notificationStatusAtom);
  // A write in progress or a failed one shows its own status until the auth or
  // preference state it was based on changes.
  const [liveActivityOverride, setLiveActivityOverride] = useState<{
    readonly status: LiveActivityStatus;
    readonly basis: LiveActivityBasis;
  } | null>(null);
  const liveActivityBasis: LiveActivityBasis = { isLoaded, isSignedIn, preferencesResult };
  const liveActivityStatus =
    liveActivityOverride !== null &&
    liveActivityOverride.basis.isLoaded === isLoaded &&
    liveActivityOverride.basis.isSignedIn === isSignedIn &&
    liveActivityOverride.basis.preferencesResult === preferencesResult
      ? liveActivityOverride.status
      : liveActivityStatusFrom(isLoaded, isSignedIn, preferencesResult);
  const setLiveActivityStatus = (status: LiveActivityStatus) =>
    setLiveActivityOverride({ status, basis: liveActivityBasis });
  const liveActivityWriteInFlight = useRef(false);
  const deviceRegistered = useDeviceRegistered();
  const notificationsReady = useNotificationsReady();
  const liveActivitiesPreferenceEnabled = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.liveActivitiesEnabled !== false
    : true;
  const canClearLiveActivitiesPreference =
    AsyncResult.isSuccess(preferencesResult) &&
    preferencesResult.value.liveActivitiesEnabled !== false;

  const connections = Object.values(savedConnectionsById);
  const environmentCount = connections.length;

  const requestNotifications = async () => {
    const result = await settleAsyncResult(() =>
      runtime.runPromiseExit(
        requestAgentNotificationPermission.pipe(
          Effect.tap((permission) =>
            permission.type === "granted" ? refreshAgentAwarenessRegistration() : Effect.void,
          ),
        ),
      ),
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Notifications unavailable`,
          error instanceof Error
            ? (errorDisplayMessage(error, resolveMessage) ?? error.message)
            : gt`Could not request notification permission.`,
        );
      }
      return;
    }
    if (result.value.type === "granted") {
      setNotificationStatus("enabled");
      if (!agentAwarenessNotificationsReady()) {
        Dialog.alert(
          gt`Couldn't finish enabling notifications`,
          gt`Notification access was granted, but this device could not be registered with ${{ product: "T3 Connect" }}. Notifications will start once registration succeeds.`,
        );
      }
      return;
    }
    if (result.value.type === "unsupported") {
      setNotificationStatus("unsupported");
      Dialog.alert(
        gt`Notifications unavailable`,
        gt`Agent notifications are unavailable on this platform.`,
      );
      return;
    }
    setNotificationStatus("disabled");
    if (result.value.canAskAgain) {
      Dialog.alert(gt`Notifications disabled`, gt`Notifications were not enabled.`);
      return;
    }
    Dialog.alert(
      gt`Notifications disabled`,
      gt`Notifications were denied for this app. Open Settings to enable them.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  const promptSignIn = () => {
    Dialog.alert(
      gt`Sign in to ${{ product: "T3 Connect" }}`,
      gt`Live Activity updates require ${{ product: "T3 Connect" }} so relay can deliver updates to this device.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Continue`,
          onPress: () => navigation.navigate("SettingsAuth"),
        },
      ],
    );
  };

  const linkEnvironments = async () => {
    if (!isSignedIn) {
      promptSignIn();
      return;
    }

    setLiveActivityStatus("linking");
    if (Platform.OS === "android") {
      const permission = await settleAsyncResult(() =>
        runtime.runPromiseExit(requestAgentNotificationPermission),
      );
      if (permission._tag === "Failure") {
        setLiveActivityStatus("disabled");
        const error = squashAtomCommandFailure(permission);
        Dialog.alert(
          gt`Ongoing activity unavailable`,
          error instanceof Error
            ? (errorDisplayMessage(error, resolveMessage) ?? error.message)
            : gt`Could not enable agent notifications.`,
        );
        return;
      }
      if (permission.value.type !== "granted") {
        setLiveActivityStatus("disabled");
        Dialog.alert(
          gt`Notification permission needed`,
          gt`Enable notifications in system Settings to show ongoing agent activity.`,
          [
            { text: gt`Cancel`, style: "cancel" },
            { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
          ],
        );
        return;
      }
      setNotificationStatus("enabled");
    }
    const tokenResult = await settlePromise(() => getToken(resolveRelayClerkTokenOptions()));
    if (tokenResult._tag === "Failure") {
      setLiveActivityStatus("disabled");
      const error = squashAtomCommandFailure(tokenResult);
      Dialog.alert(
        Platform.OS === "android"
          ? gt`Ongoing activity unavailable`
          : gt`Live Activities unavailable`,
        error instanceof Error
          ? (errorDisplayMessage(error, resolveMessage) ?? error.message)
          : gt`Could not enable agent activity updates.`,
      );
      return;
    }
    if (!tokenResult.value) {
      promptSignIn();
      setLiveActivityStatus("signed-out");
      return;
    }

    const updateResult = await settleAsyncResult(() =>
      runtime.runPromiseExit(
        setLiveActivityUpdatesEnabled({
          updateEnvironment: updateEnvironmentPreference,
          linkEnvironment: linkEnvironmentWithPreference,
          saveLocalPreference,
          canConfigureEnvironment: (id) =>
            canManageConnect(id, AuthRelayConfigureScope) &&
            canManageConnect(id, AuthRelayWriteScope),
          canUpdateEnvironment: (id) => canManageConnect(id, AuthRelayWriteScope),
          enabled: true,
          previousEnabled: liveActivitiesPreferenceEnabled,
          clerkToken: tokenResult.value,
          connections,
        }),
      ),
    );
    if (updateResult._tag === "Failure") {
      setLiveActivityStatus("disabled");
      if (!isAtomCommandInterrupted(updateResult)) {
        const error = squashAtomCommandFailure(updateResult);
        if (reportPartialEnvironmentUpdate(error)) return;
        Dialog.alert(
          Platform.OS === "android"
            ? gt`Ongoing activity unavailable`
            : gt`Live Activities unavailable`,
          error instanceof Error
            ? (errorDisplayMessage(error, resolveMessage) ?? error.message)
            : gt`Could not enable agent activity updates.`,
        );
      }
      return;
    }

    refreshManagedRelayEnvironments();
    setLiveActivityStatus("enabled");
    // Environment linking can precede device registration; only registered devices can receive Live Activities.
    if (updateResult.value) {
      Dialog.alert(
        gt`Some environments need an update`,
        gt`The device preference was saved. Update older environment servers to apply the setting there.`,
      );
    } else if (getAgentAwarenessRegistrationStatus() === "registered") {
      Dialog.alert(
        Platform.OS === "android" ? gt`Ongoing activity enabled` : gt`Live Activities enabled`,
        environmentCount > 0
          ? gt`Agent activity updates are enabled for eligible environments.`
          : gt`Agent activity updates are enabled. Add an environment to start receiving updates.`,
      );
    } else {
      Dialog.alert(
        gt`Couldn't finish enabling activity updates`,
        gt`This device could not be registered with ${{ product: "T3 Connect" }}, so activity updates won't appear yet. They'll start once registration succeeds.`,
      );
    }
  };

  const handleDeviceNotificationsChange = (enabled: boolean) => {
    if (enabled) {
      if (!isSignedIn) {
        promptSignIn();
        return;
      }
      void requestNotifications();
      return;
    }

    Dialog.alert(
      gt`Disable notifications`,
      gt`Open system Settings to disable notifications for ${{ product: "Orbis" }}.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Open Settings`, onPress: () => void Linking.openSettings() },
      ],
    );
  };

  async function disableLiveActivities() {
    let token: string | null = null;
    if (isSignedIn) {
      const tokenResult = await settlePromise(() => getToken(resolveRelayClerkTokenOptions()));
      if (tokenResult._tag === "Failure") {
        setLiveActivityStatus("enabled");
        reportAtomCommandResult(tokenResult, {
          label: "live activity disable token lookup",
        });
        return;
      }
      token = tokenResult.value;
    }

    const updateResult = await settleAsyncResult(() =>
      runtime.runPromiseExit(
        setLiveActivityUpdatesEnabled({
          updateEnvironment: updateEnvironmentPreference,
          linkEnvironment: linkEnvironmentWithPreference,
          saveLocalPreference,
          canConfigureEnvironment: (id) =>
            canManageConnect(id, AuthRelayConfigureScope) &&
            canManageConnect(id, AuthRelayWriteScope),
          canUpdateEnvironment: (id) => canManageConnect(id, AuthRelayWriteScope),
          enabled: false,
          previousEnabled: liveActivitiesPreferenceEnabled,
          clerkToken: token,
          connections,
        }),
      ),
    );
    if (updateResult._tag === "Failure") {
      setLiveActivityStatus(isSignedIn ? "enabled" : "signed-out");
      if (!reportPartialEnvironmentUpdate(squashAtomCommandFailure(updateResult))) {
        reportAtomCommandResult(updateResult, {
          label: "live activity disable",
        });
      }
      return;
    }
    refreshManagedRelayEnvironments();
    setLiveActivityStatus("disabled");
    if (updateResult.value) {
      Dialog.alert(
        gt`Some environments need an update`,
        gt`The device preference was saved. Update older environment servers to apply the setting there.`,
      );
    }
  }

  function reportPartialEnvironmentUpdate(error: unknown): boolean {
    if (!isLiveActivityEnvironmentUpdateError(error)) return false;
    refreshManagedRelayEnvironments();
    Dialog.alert(
      gt`Some environments were updated`,
      gt`The device setting was not saved. The new setting was applied to: ${{ environments: error.updatedEnvironments.join(", ") }}.`,
    );
    return true;
  }

  // Both writers settle their own failures, so awaiting them never throws.
  const handleLiveActivitiesChange = async (enabled: boolean) => {
    if (liveActivityWriteInFlight.current) return;
    if (!enabled) {
      liveActivityWriteInFlight.current = true;
      setLiveActivityStatus("linking");
      await disableLiveActivities();
      liveActivityWriteInFlight.current = false;
      return;
    }

    if (!isSignedIn) {
      promptSignIn();
      return;
    }

    liveActivityWriteInFlight.current = true;
    await linkEnvironments();
    liveActivityWriteInFlight.current = false;
  };

  return (
    <SettingsSection title={gt`Agent activity`}>
      <SettingsSwitchRow
        icon="bell.badge"
        label={gt`Device Notifications`}
        disabled={
          !agentAwarenessPlatform.supported ||
          !agentAwarenessPushAvailable ||
          notificationStatus === "checking" ||
          notificationStatus === "unsupported"
        }
        subtitle={agentAwarenessSubtitle}
        value={
          agentAwarenessPushAvailable && notificationStatus === "enabled" && notificationsReady
        }
        onValueChange={handleDeviceNotificationsChange}
      />
      <SettingsSwitchRow
        disabled={
          !agentAwarenessPlatform.supported ||
          !agentAwarenessPushAvailable ||
          !isLoaded ||
          liveActivityStatus === "checking" ||
          liveActivityStatus === "linking"
        }
        icon="bolt.circle"
        label={
          Platform.OS === "android"
            ? supportsAndroidLiveUpdateSettings()
              ? gt`Agent Live Updates`
              : gt`Ongoing Agent Activity`
            : gt`Live Activity Updates`
        }
        subtitle={agentAwarenessSubtitle}
        value={
          agentAwarenessPushAvailable &&
          (liveActivityStatus === "enabled" || liveActivityStatus === "linking") &&
          deviceRegistered
        }
        onValueChange={(enabled) => void handleLiveActivitiesChange(enabled)}
      />
      {liveActivityStatus === "signed-out" && canClearLiveActivitiesPreference ? (
        <SettingsRow
          icon="bolt.circle"
          label={gt`Turn off Live Activity preference`}
          onPress={() => void handleLiveActivitiesChange(false)}
        />
      ) : null}
      {supportsAndroidLiveUpdateSettings() ? (
        <SettingsRow
          icon="bolt.circle"
          label={gt`Live Update Settings`}
          onPress={() => {
            void openAndroidLiveUpdateSettings().catch(() => {
              Dialog.alert(
                gt`Couldn't open Settings`,
                gt`Open Android Settings, select ${{ product: "Orbis" }}, then enable Live Updates in Notifications.`,
              );
            });
          }}
        />
      ) : null}
    </SettingsSection>
  );
}
