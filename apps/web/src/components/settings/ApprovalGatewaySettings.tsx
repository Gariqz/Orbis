import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId } from "@t3tools/contracts";
import {
  type ApprovalGatewayConfig,
  type ApprovalGatewayFormat,
  type ApprovalRiskLevel,
  DEFAULT_APPROVAL_GATEWAY,
  MAX_APPROVAL_GATEWAY_URL_LENGTH,
} from "@t3tools/contracts/settings";
import { validateApprovalGatewayUrl } from "@t3tools/shared/approvalGateway";
import { T, useGT, useMessages } from "gt-react";
import { BellRingIcon, SendIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

const FORMAT_OPTIONS: ReadonlyArray<ApprovalGatewayFormat> = [
  "generic-json",
  "ntfy",
  "discord",
  "slack",
];

const RISK_THRESHOLD_OPTIONS: ReadonlyArray<ApprovalRiskLevel> = ["high", "medium", "low"];

export function ApprovalGatewaySettings({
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
        id="approval-gateway"
        title={gt`Approval push gateway`}
        icon={<BellRingIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <SettingsRow
          title={gt`Approval gateway unavailable`}
          description={gt`Connect an environment to configure remote approval notifications and high-risk safety gates.`}
        />
      </SettingsSection>
    );
  }

  return <ApprovalGatewaySettingsContent environmentId={targetEnvironmentId} />;
}

function ApprovalGatewaySettingsContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canTest = useAtomValue(serverEnvironment.testApprovalGateway.permissionAtom(environmentId));
  const testApprovalGateway = useAtomCommand(serverEnvironment.testApprovalGateway, {
    reportFailure: false,
  });

  const config = settings.approvalGateway ?? DEFAULT_APPROVAL_GATEWAY;
  const [webhookUrlDraft, setWebhookUrlDraft] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const webhookUrlValue = webhookUrlDraft ?? config.webhookUrl;
  const trimmedWebhookUrl = webhookUrlValue.trim();
  const urlValidation =
    trimmedWebhookUrl.length > 0 ? validateApprovalGatewayUrl(trimmedWebhookUrl) : null;

  const formatLabels: Readonly<Record<ApprovalGatewayFormat, string>> = {
    "generic-json": gt`Generic JSON`,
    ntfy: "ntfy",
    discord: "Discord",
    slack: "Slack",
  };

  const riskThresholdLabels: Readonly<Record<ApprovalRiskLevel, string>> = {
    high: gt`High risk only`,
    medium: gt`Medium & high`,
    low: gt`All approvals`,
  };

  const updateApprovalGateway = (patch: Partial<ApprovalGatewayConfig>) => {
    updateSettings({
      approvalGateway: {
        ...config,
        ...patch,
      },
    });
  };

  const handleSendTest = async () => {
    if (testing || !canTest || trimmedWebhookUrl.length === 0) return;
    setTesting(true);
    setTestFeedback(null);
    const result = await testApprovalGateway({
      environmentId,
      input: {
        webhookUrl: trimmedWebhookUrl,
        webhookFormat: config.webhookFormat,
      },
    });
    setTesting(false);
    if (result._tag === "Success") {
      setTestFeedback({
        ok: result.value.ok,
        message: result.value.message,
      });
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setTestFeedback({
      ok: false,
      message:
        (failure instanceof Error ? (thrownErrorMessage(failure, m) ?? failure.message) : null) ??
        gt`Failed to send test push notification.`,
    });
  };

  return (
    <SettingsSection
      id="approval-gateway"
      title={gt`Approval push gateway`}
      icon={<BellRingIcon className="size-4 text-muted-foreground" aria-hidden />}
    >
      <SettingsRow
        serverScoped
        settingKeys={["approvalGateway"]}
        title={gt`Enable approval push gateway`}
        description={gt`Forward pending approval alerts to an external webhook so you can respond from mobile.`}
        control={
          <Switch
            checked={config.enabled}
            onCheckedChange={(checked) => updateApprovalGateway({ enabled: Boolean(checked) })}
            aria-label={gt`Enable approval push gateway`}
          />
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["approvalGateway"]}
        title={gt`Webhook URL`}
        description={gt`HTTPS endpoint (or loopback HTTP for local testing) receiving approval notifications.`}
        resetAction={
          config.webhookUrl !== DEFAULT_APPROVAL_GATEWAY.webhookUrl ? (
            <SettingResetButton
              ariaLabel={gt`Reset webhook URL to default`}
              onClick={() => {
                setWebhookUrlDraft(null);
                setTestFeedback(null);
                updateApprovalGateway({ webhookUrl: DEFAULT_APPROVAL_GATEWAY.webhookUrl });
              }}
            />
          ) : null
        }
      >
        <div className="mt-2.5 space-y-2 pb-2">
          <div className="flex max-w-xl items-center gap-2">
            <Input
              aria-label={gt`Webhook URL`}
              type="url"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={MAX_APPROVAL_GATEWAY_URL_LENGTH}
              placeholder="https://ntfy.sh/orbis-approvals"
              value={webhookUrlValue}
              onChange={(event) => {
                setWebhookUrlDraft(event.target.value);
                setTestFeedback(null);
              }}
              onBlur={(event) => {
                const next = event.target.value.trim().slice(0, MAX_APPROVAL_GATEWAY_URL_LENGTH);
                if (next !== config.webhookUrl) {
                  updateApprovalGateway({ webhookUrl: next });
                }
                setWebhookUrlDraft(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canTest || testing || trimmedWebhookUrl.length === 0}
              onClick={() => void handleSendTest()}
            >
              <SendIcon className="size-3.5" aria-hidden />
              {testing ? <T>Sending…</T> : <T>Send test push</T>}
            </Button>
          </div>
          {urlValidation && !urlValidation.ok ? (
            <p className="text-xs text-destructive">{urlValidation.reason}</p>
          ) : null}
          {testFeedback ? (
            <p
              role="status"
              className={
                testFeedback.ok ? "text-xs text-success-foreground" : "text-xs text-destructive"
              }
            >
              {testFeedback.message}
            </p>
          ) : null}
        </div>
      </SettingsRow>

      <SettingsRow
        serverScoped
        settingKeys={["approvalGateway"]}
        title={gt`Payload format`}
        description={gt`Select how notification payloads are formatted for your webhook receiver.`}
        control={
          <div className="w-44 shrink-0">
            <Select
              value={config.webhookFormat}
              onValueChange={(next) => {
                if (
                  next === "generic-json" ||
                  next === "ntfy" ||
                  next === "discord" ||
                  next === "slack"
                ) {
                  updateApprovalGateway({ webhookFormat: next });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Payload format`}>
                <SelectValue>{formatLabels[config.webhookFormat]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {FORMAT_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {formatLabels[option]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["approvalGateway"]}
        title={gt`Minimum risk threshold`}
        description={gt`Choose which approval risk levels trigger a push notification.`}
        control={
          <div className="w-44 shrink-0">
            <Select
              value={config.minRiskLevel}
              onValueChange={(next) => {
                if (next === "high" || next === "medium" || next === "low") {
                  updateApprovalGateway({ minRiskLevel: next });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Minimum risk threshold`}>
                <SelectValue>{riskThresholdLabels[config.minRiskLevel]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {RISK_THRESHOLD_OPTIONS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {riskThresholdLabels[option]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["approvalGateway"]}
        title={gt`Require high-risk confirmation`}
        description={gt`Require a second tap on mobile before approving destructive commands, deploys, or push hooks.`}
        control={
          <Switch
            checked={config.requireConfirmForHighRisk}
            onCheckedChange={(checked) =>
              updateApprovalGateway({ requireConfirmForHighRisk: Boolean(checked) })
            }
            aria-label={gt`Require high-risk confirmation`}
          />
        }
      />
    </SettingsSection>
  );
}
