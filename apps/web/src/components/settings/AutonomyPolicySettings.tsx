import { type EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_AUTONOMY_POLICY,
  type AutonomyPolicyConfig,
  type AutonomySandboxMode,
} from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { PlusIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const MAX_COMMAND_PATTERNS = 64;

function PatternListEditor({
  patterns,
  disabled,
  placeholder,
  inputAriaLabel,
  emptyLabel,
  onAdd,
  onRemove,
}: {
  readonly patterns: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly inputAriaLabel: string;
  readonly emptyLabel: string;
  readonly onAdd: (pattern: string) => void;
  readonly onRemove: (pattern: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const trimmed = draft.trim();
  const atLimit = patterns.length >= MAX_COMMAND_PATTERNS;
  const isDuplicate = trimmed.length > 0 && patterns.includes(trimmed);

  const submitDraft = () => {
    if (disabled || atLimit || trimmed.length === 0 || isDuplicate) return;
    onAdd(trimmed);
    setDraft("");
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1 font-mono">
          <Input
            size="sm"
            value={draft}
            disabled={disabled || atLimit}
            placeholder={placeholder}
            aria-label={inputAriaLabel}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                submitDraft();
              }
            }}
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || atLimit || trimmed.length === 0 || isDuplicate}
          onClick={submitDraft}
        >
          <PlusIcon className="size-3.5" aria-hidden />
          <T>Add</T>
        </Button>
      </div>
      {patterns.length === 0 ? (
        <p className="text-xs text-muted-foreground">{emptyLabel}</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {patterns.map((pattern) => (
            <Badge key={pattern} variant="outline" size="sm">
              <span className="font-mono">{pattern}</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={gt`Remove pattern ${{ pattern }}`}
                className="inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                onClick={() => onRemove(pattern)}
              >
                <XIcon className="size-3" aria-hidden />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

export function AutonomyPolicySettings({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return (
      <SettingsSection
        id="autonomy-policy"
        title={gt`Autonomy policy & guardrails`}
        icon={<ShieldAlertIcon className="size-4" aria-hidden />}
      >
        <SettingsRow
          title={gt`Autonomy policy unavailable`}
          description={gt`Connect an environment to configure command, file-write, and network guardrails.`}
        />
      </SettingsSection>
    );
  }

  return <AutonomyPolicySettingsContent environmentId={resolvedEnvironmentId} />;
}

function AutonomyPolicySettingsContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const policy: AutonomyPolicyConfig = settings.autonomyPolicy ?? DEFAULT_AUTONOMY_POLICY;

  const patchPolicy = (patch: Partial<AutonomyPolicyConfig>) => {
    void updateSettings({
      autonomyPolicy: {
        ...policy,
        ...patch,
      },
    });
  };

  const isDirty = JSON.stringify(policy) !== JSON.stringify(DEFAULT_AUTONOMY_POLICY);
  const sandboxMode: AutonomySandboxMode =
    policy.sandboxMode ?? (policy.restrictWritesToWorkspace ? "workspace-write" : "unrestricted");

  return (
    <SettingsSection
      id="autonomy-policy"
      title={gt`Autonomy policy & guardrails`}
      icon={<ShieldAlertIcon className="size-4" aria-hidden />}
      headerAction={
        isDirty ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => void updateSettings({ autonomyPolicy: DEFAULT_AUTONOMY_POLICY })}
          >
            <T>Reset to default</T>
          </Button>
        ) : null
      }
    >
      <SettingsRow
        id="autonomy-policy-enabled"
        title={gt`Enforce autonomy guardrails`}
        description={gt`Evaluate shell commands, file writes, and outbound HTTP calls against workspace guardrails during autonomous runs.`}
        serverScoped
        settingKeys={["autonomyPolicy"]}
        control={
          <Switch
            checked={policy.enabled}
            aria-label={gt`Enforce autonomy guardrails`}
            onCheckedChange={(checked) => patchPolicy({ enabled: checked })}
          />
        }
      />

      <SettingsRow
        id="autonomy-policy-sandbox-mode"
        title={gt`Execution sandbox mode`}
        description={gt`Confine autonomous shell and verification commands to the workspace directory using the OS sandbox when available.`}
        serverScoped
        settingKeys={["autonomyPolicy"]}
        control={
          <ToggleGroup
            aria-label={gt`Execution sandbox mode`}
            variant="segmented"
            value={[sandboxMode]}
            onValueChange={(next) => {
              const chosen = next[0];
              if (chosen === "workspace-write" || chosen === "unrestricted") {
                patchPolicy({
                  sandboxMode: chosen,
                  restrictWritesToWorkspace: chosen === "workspace-write",
                });
              }
            }}
          >
            <Toggle value="workspace-write">
              <T>Workspace Sandbox (Recommended)</T>
            </Toggle>
            <Toggle value="unrestricted">
              <T>Unrestricted</T>
            </Toggle>
          </ToggleGroup>
        }
      />

      <SettingsRow
        id="autonomy-policy-deny-patterns"
        title={gt`Deny command patterns`}
        description={gt`Shell commands matching these patterns are blocked automatically without running.`}
        serverScoped
        settingKeys={["autonomyPolicy"]}
      >
        <div className="pb-3">
          <PatternListEditor
            patterns={policy.denyCommandPatterns}
            disabled={!policy.enabled}
            placeholder={gt`e.g. rm -rf /, git push --force, curl * | sh`}
            inputAriaLabel={gt`Add deny command pattern`}
            emptyLabel={gt`No denied command patterns configured.`}
            onAdd={(pattern) => {
              if (
                policy.denyCommandPatterns.length >= MAX_COMMAND_PATTERNS ||
                policy.denyCommandPatterns.includes(pattern)
              ) {
                return;
              }
              patchPolicy({
                denyCommandPatterns: [...policy.denyCommandPatterns, pattern],
              });
            }}
            onRemove={(pattern) =>
              patchPolicy({
                denyCommandPatterns: policy.denyCommandPatterns.filter((item) => item !== pattern),
              })
            }
          />
        </div>
      </SettingsRow>

      <SettingsRow
        id="autonomy-policy-ask-patterns"
        title={gt`Ask before command patterns`}
        description={gt`Shell commands matching these patterns pause autonomous execution for explicit user confirmation.`}
        serverScoped
        settingKeys={["autonomyPolicy"]}
      >
        <div className="pb-3">
          <PatternListEditor
            patterns={policy.askCommandPatterns}
            disabled={!policy.enabled}
            placeholder={gt`e.g. git reset, pnpm publish, docker rm`}
            inputAriaLabel={gt`Add ask command pattern`}
            emptyLabel={gt`No confirmation command patterns configured.`}
            onAdd={(pattern) => {
              if (
                policy.askCommandPatterns.length >= MAX_COMMAND_PATTERNS ||
                policy.askCommandPatterns.includes(pattern)
              ) {
                return;
              }
              patchPolicy({
                askCommandPatterns: [...policy.askCommandPatterns, pattern],
              });
            }}
            onRemove={(pattern) =>
              patchPolicy({
                askCommandPatterns: policy.askCommandPatterns.filter((item) => item !== pattern),
              })
            }
          />
        </div>
      </SettingsRow>

      <SettingsRow
        id="autonomy-policy-restrict-writes"
        title={gt`Restrict writes to workspace`}
        description={gt`Block file mutations outside the active project workspace or worktree directory.`}
        serverScoped
        settingKeys={["autonomyPolicy"]}
        control={
          <Switch
            checked={policy.restrictWritesToWorkspace}
            disabled={!policy.enabled}
            aria-label={gt`Restrict writes to workspace`}
            onCheckedChange={(checked) =>
              patchPolicy({
                restrictWritesToWorkspace: checked,
                sandboxMode: checked ? "workspace-write" : "unrestricted",
              })
            }
          />
        }
      />

      <SettingsRow
        id="autonomy-policy-block-private-network"
        title={gt`Block private-network HTTP`}
        description={gt`Prevent autonomous HTTP requests to loopback, link-local, or private RFC1918 addresses.`}
        serverScoped
        settingKeys={["autonomyPolicy"]}
        control={
          <Switch
            checked={policy.blockPrivateNetworkHttp}
            disabled={!policy.enabled}
            aria-label={gt`Block private-network HTTP`}
            onCheckedChange={(checked) => patchPolicy({ blockPrivateNetworkHttp: checked })}
          />
        }
      />
    </SettingsSection>
  );
}
