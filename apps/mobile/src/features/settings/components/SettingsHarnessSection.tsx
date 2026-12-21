import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_MESSAGING_GATEWAYS,
  type EnvironmentId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { detectHarnessSetupReadiness } from "@t3tools/shared/harnessOnboarding";
import { T, useGT, useMessages, Var } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import * as Dialog from "../../../components/ui/Dialog";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useSettingsEnvironmentFilter } from "../settings-environment-filter";
import { SettingsRow } from "./SettingsRow";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

function formatUsdLimit(limit: number | null, fallback: string): string {
  if (limit === null) return fallback;
  return `$${Number.isInteger(limit) ? String(limit) : limit.toFixed(2)}`;
}

export function SettingsHarnessSection({
  environmentId,
  settings,
  canWrite,
  onPatch,
}: {
  readonly environmentId?: EnvironmentId | null;
  readonly settings: Pick<
    ServerSettings,
    | "planBuildModelPair"
    | "verificationGates"
    | "quotaFailover"
    | "projectMemory"
    | "costBudget"
    | "approvalGateway"
  > & {
    readonly agentRoles?: ServerSettings["agentRoles"] | undefined;
    readonly messagingGateways?: ServerSettings["messagingGateways"] | undefined;
  };
  readonly canWrite: boolean;
  readonly onPatch: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const targetEnvironmentId = environmentId ?? selectedTargets[0]?.environmentId ?? null;
  const testApprovalGateway = useAtomCommand(serverEnvironment.testApprovalGateway, {
    reportFailure: false,
  });
  const [testingPush, setTestingPush] = useState(false);

  const readiness = detectHarnessSetupReadiness({
    agentRoles: settings.agentRoles ?? [],
    planBuildModelPair: settings.planBuildModelPair,
    verificationGates: settings.verificationGates,
    costBudget: settings.costBudget,
    projectMemory: settings.projectMemory,
    approvalGateway: settings.approvalGateway,
  });

  const enabledGatesCount = settings.verificationGates.commands.filter(
    (gate) => gate.enabled && gate.command.trim().length > 0,
  ).length;
  const fallbackChainCount = settings.quotaFailover.chain.length;
  const instructionFilesCount = settings.projectMemory.instructionFiles.length;
  const hasModelPairConfigured =
    settings.planBuildModelPair.planModel !== null ||
    settings.planBuildModelPair.buildModel !== null;
  const hasBudgetLimits =
    settings.costBudget.monthlySoftLimitUsd !== null ||
    settings.costBudget.monthlyHardLimitUsd !== null;
  const softLimitText = formatUsdLimit(settings.costBudget.monthlySoftLimitUsd, gt`None`);
  const hardLimitText = formatUsdLimit(settings.costBudget.monthlyHardLimitUsd, gt`None`);
  const costBudgetLimitsSummary = hasBudgetLimits
    ? gt`Soft ${{ soft: softLimitText }} · Hard ${{ hard: hardLimitText }}`
    : gt`Configure on desktop or web`;
  const approvalRiskThresholdLabel =
    settings.approvalGateway.minRiskLevel === "high"
      ? gt`High risk only`
      : settings.approvalGateway.minRiskLevel === "medium"
        ? gt`Medium & high`
        : gt`All approvals`;
  const approvalFormatLabel =
    settings.approvalGateway.webhookFormat === "ntfy"
      ? "ntfy"
      : settings.approvalGateway.webhookFormat === "discord"
        ? "Discord"
        : settings.approvalGateway.webhookFormat === "slack"
          ? "Slack"
          : gt`Generic JSON`;
  const hasApprovalWebhookUrl = settings.approvalGateway.webhookUrl.trim().length > 0;
  const approvalWebhookStatus = hasApprovalWebhookUrl
    ? gt`${{ format: approvalFormatLabel }} · Configured`
    : gt`Not configured`;
  const selfImproveMode = settings.projectMemory.selfImproveMode ?? "off";
  const selfImproveLabel =
    selfImproveMode === "auto-apply"
      ? gt`Auto-apply`
      : selfImproveMode === "review-queue"
        ? gt`Review queue`
        : gt`Off`;
  const messagingGateways = settings.messagingGateways ?? DEFAULT_MESSAGING_GATEWAYS;
  const activeGatewayChannelsCount = [
    messagingGateways.telegram.enabled,
    messagingGateways.discord.enabled,
    messagingGateways.slack.enabled,
    messagingGateways.whatsapp.enabled,
  ].filter(Boolean).length;

  const openVerificationGates = () => {
    if (targetEnvironmentId === null) return;
    navigation.navigate("SettingsVerificationGates", { environmentId: targetEnvironmentId });
  };

  const openMemoryProposals = () => {
    if (targetEnvironmentId === null) return;
    navigation.navigate("SettingsMemoryProposals", { environmentId: targetEnvironmentId });
  };

  const openMessagingGateways = () => {
    if (targetEnvironmentId === null) return;
    navigation.navigate("SettingsMessagingGateways", { environmentId: targetEnvironmentId });
  };

  const openApprovalWebhookSettings = () => {
    navigation.navigate("SettingsNotifications");
  };

  const handleTestApprovalPush = async () => {
    const webhookUrl = settings.approvalGateway.webhookUrl.trim();
    if (webhookUrl.length === 0) {
      openApprovalWebhookSettings();
      return;
    }
    if (targetEnvironmentId === null || !canWrite || testingPush) return;
    setTestingPush(true);
    const result = await testApprovalGateway({
      environmentId: targetEnvironmentId,
      input: {
        webhookUrl,
        webhookFormat: settings.approvalGateway.webhookFormat,
      },
    });
    setTestingPush(false);
    if (result._tag === "Success") {
      Dialog.alert(
        result.value.ok ? gt`Test push sent` : gt`Test push failed`,
        result.value.message,
      );
      return;
    }
    const failure = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Test push failed`,
      (failure instanceof Error ? (errorDisplayMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to send test push notification.`,
    );
  };

  return (
    <View className="gap-6">
      <SettingsSection title={gt`Harness readiness`}>
        <SettingsRow
          icon="slider.horizontal.3"
          label={gt`Harness readiness`}
          value={gt`${{ completed: readiness.completedCount }}/${{ total: readiness.totalCount }} ready (${{ percent: readiness.percent }}%)`}
        />
      </SettingsSection>

      <SettingsSection title={gt`Plan and Build`}>
        <SettingsSwitchRow
          icon="arrow.left.arrow.right"
          label={gt`Plan / Build auto-switch`}
          subtitle={gt`Automatically switch between configured plan and build models.`}
          value={settings.planBuildModelPair.enabled}
          disabled={!canWrite}
          onValueChange={(enabled) =>
            onPatch({
              planBuildModelPair: {
                ...settings.planBuildModelPair,
                enabled,
              },
            })
          }
        />
        <SettingsRow
          icon="bolt.circle"
          label={gt`Model pair`}
          value={hasModelPairConfigured ? gt`Configured` : gt`Thread defaults`}
        />
      </SettingsSection>

      <SettingsSection title={gt`Verification gates`}>
        <SettingsSwitchRow
          icon="checkmark.circle"
          label={gt`Enable verification gates`}
          subtitle={gt`Require configured check commands to pass before work finishes.`}
          value={settings.verificationGates.enabled}
          disabled={!canWrite}
          onValueChange={(enabled) =>
            onPatch({
              verificationGates: {
                ...settings.verificationGates,
                enabled,
              },
            })
          }
        />
        <SettingsSwitchRow
          icon="bolt.circle"
          label={gt`Auto-verify after build`}
          subtitle={gt`Run verification gates automatically after build tasks.`}
          value={settings.verificationGates.autoRunAfterBuild}
          disabled={!canWrite || !settings.verificationGates.enabled}
          onValueChange={(autoRunAfterBuild) =>
            onPatch({
              verificationGates: {
                ...settings.verificationGates,
                autoRunAfterBuild,
              },
            })
          }
        />
        <SettingsRow
          icon="play"
          label={gt`Run verification gates`}
          value={gt`${{ count: enabledGatesCount }} enabled`}
          disabled={targetEnvironmentId === null}
          onPress={openVerificationGates}
        />
      </SettingsSection>

      <SettingsSection title={gt`Quota auto-failover`}>
        <SettingsSwitchRow
          icon="arrow.triangle.branch"
          label={gt`Enable quota failover`}
          subtitle={gt`Switch to fallback providers when a quota limit is reached.`}
          value={settings.quotaFailover.enabled}
          disabled={!canWrite}
          onValueChange={(enabled) =>
            onPatch({
              quotaFailover: {
                ...settings.quotaFailover,
                enabled,
              },
            })
          }
        />
        <SettingsSwitchRow
          icon="arrow.clockwise"
          label={gt`Auto-resume on failover`}
          subtitle={gt`Continue interrupted turns automatically after switching providers.`}
          value={settings.quotaFailover.autoResumeOnFailover}
          disabled={!canWrite || !settings.quotaFailover.enabled}
          onValueChange={(autoResumeOnFailover) =>
            onPatch({
              quotaFailover: {
                ...settings.quotaFailover,
                autoResumeOnFailover,
              },
            })
          }
        />
        <SettingsRow
          icon="list.number"
          label={gt`Fallback chain`}
          value={gt`${{ count: fallbackChainCount }} entries`}
        />
      </SettingsSection>

      <SettingsSection title={gt`Project memory`}>
        <SettingsSwitchRow
          icon="brain"
          label={gt`Enable project memory`}
          subtitle={gt`Reference workspace instruction files and Obsidian project notes.`}
          value={settings.projectMemory.enabled}
          disabled={!canWrite}
          onValueChange={(enabled) =>
            onPatch({
              projectMemory: {
                ...settings.projectMemory,
                enabled,
              },
            })
          }
        />
        <SettingsSwitchRow
          icon="doc.text"
          label={gt`Auto-inject on new threads`}
          subtitle={gt`Include a project memory hint on the first prompt of new threads.`}
          value={settings.projectMemory.autoInjectOnNewThread}
          disabled={!canWrite || !settings.projectMemory.enabled}
          onValueChange={(autoInjectOnNewThread) =>
            onPatch({
              projectMemory: {
                ...settings.projectMemory,
                autoInjectOnNewThread,
              },
            })
          }
        />
        <SettingsRow
          icon="doc.on.doc"
          label={gt`Instruction files`}
          value={gt`${{ count: instructionFilesCount }} files`}
        />
        <SettingsRow icon="arrow.clockwise" label={gt`Self-improving`} value={selfImproveLabel} />
        <SettingsRow
          icon="brain"
          label={gt`Pending memory proposals`}
          value={gt`Review`}
          disabled={targetEnvironmentId === null}
          onPress={openMemoryProposals}
        />
      </SettingsSection>

      <SettingsSection title={gt`Cost budget`}>
        <SettingsSwitchRow
          icon={{ ios: "dollarsign.circle", android: "bolt" }}
          label={gt`Monthly cost budget`}
          subtitle={gt`Warn or pause new agent runs when monthly spend crosses configured limits.`}
          value={settings.costBudget.enabled}
          disabled={!canWrite}
          onValueChange={(enabled) =>
            onPatch({
              costBudget: {
                ...settings.costBudget,
                enabled,
              },
            })
          }
        />
        <SettingsRow
          icon="chart.bar.xaxis"
          label={gt`USD limits`}
          value={costBudgetLimitsSummary}
        />
      </SettingsSection>

      <SettingsSection title={gt`Approval push gateway`}>
        <SettingsSwitchRow
          icon="bell.badge"
          label={gt`Enable gateway`}
          subtitle={gt`Forward pending approval alerts to your configured webhook endpoint.`}
          value={settings.approvalGateway.enabled}
          disabled={!canWrite}
          onValueChange={(enabled) =>
            onPatch({
              approvalGateway: {
                ...settings.approvalGateway,
                enabled,
              },
            })
          }
        />
        <SettingsSwitchRow
          icon="exclamationmark.shield"
          label={gt`Confirm high-risk approvals`}
          subtitle={gt`Require a second tap before approving destructive commands, deploys, or push hooks.`}
          value={settings.approvalGateway.requireConfirmForHighRisk}
          disabled={!canWrite}
          onValueChange={(requireConfirmForHighRisk) =>
            onPatch({
              approvalGateway: {
                ...settings.approvalGateway,
                requireConfirmForHighRisk,
              },
            })
          }
        />
        <SettingsRow
          icon="exclamationmark.triangle"
          label={gt`Risk threshold`}
          value={approvalRiskThresholdLabel}
          onPress={openApprovalWebhookSettings}
        />
        <SettingsRow
          icon="link"
          label={gt`Webhook`}
          value={approvalWebhookStatus}
          onPress={openApprovalWebhookSettings}
        />
        <SettingsRow
          icon="bell.badge"
          label={gt`Send test push`}
          value={testingPush ? gt`Sending…` : hasApprovalWebhookUrl ? gt`Test` : gt`Configure URL`}
          disabled={
            targetEnvironmentId === null || (hasApprovalWebhookUrl && !canWrite) || testingPush
          }
          onPress={() => void handleTestApprovalPush()}
        />
      </SettingsSection>

      <SettingsSection title={gt`Messaging gateways`}>
        <SettingsSwitchRow
          icon="bubble.left.and.bubble.right"
          label={gt`Enable messaging gateways`}
          subtitle={gt`Control Orbis remotely from Telegram, Discord, Slack, or WhatsApp.`}
          value={messagingGateways.enabled}
          disabled={!canWrite}
          onValueChange={(enabled) =>
            onPatch({
              messagingGateways: {
                ...messagingGateways,
                enabled,
              },
            })
          }
        />
        <SettingsRow
          icon="ellipsis.bubble"
          label={gt`Manage channels`}
          value={
            messagingGateways.enabled
              ? gt`${{ count: activeGatewayChannelsCount }}/4 active`
              : gt`Off`
          }
          disabled={targetEnvironmentId === null}
          onPress={openMessagingGateways}
        />
      </SettingsSection>

      <Text textRole="footnote" className="px-2 text-foreground-muted">
        <T>
          Harness summary: <Var>{enabledGatesCount}</Var> enabled gates,{" "}
          <Var>{fallbackChainCount}</Var> failover targets, <Var>{instructionFilesCount}</Var>{" "}
          instruction files.
        </T>
      </Text>
    </View>
  );
}
