import type { ProjectId } from "@t3tools/contracts";
import {
  MAX_GATEWAY_CHANNEL_BINDINGS,
  MAX_GATEWAY_IDENTIFIER_LENGTH,
  type AgentRoleConfig,
  type MessagingGatewayChannel,
  type MessagingGatewayChannelBinding,
  type MessagingGatewaysConfig,
  type MessagingGatewayVoiceTranscriptionMode,
} from "@t3tools/contracts/settings";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { ArrowRightIcon, GitBranchIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { randomUUID } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

const NO_ROLE_VALUE = "__default__";
const MAX_CHANNEL_BINDING_LABEL_LENGTH = 120;

const CHANNEL_LABELS: Readonly<Record<MessagingGatewayChannel, string>> = {
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  whatsapp: "WhatsApp",
};

const CHANNEL_PLACEHOLDERS: Readonly<Record<MessagingGatewayChannel, string>> = {
  telegram: "e.g. 123456789",
  discord: "e.g. 123456789012345678",
  slack: "e.g. C012ABCDEF",
  whatsapp: "e.g. +15551234567",
};

const VOICE_TRANSCRIPTION_OPTIONS: ReadonlyArray<{
  readonly value: MessagingGatewayVoiceTranscriptionMode;
  readonly label: Msg | string;
}> = [
  { value: "auto", label: msg("Auto (local first, cloud fallback)") },
  { value: "local", label: msg("Local Whisper") },
  { value: "cloud", label: msg("Cloud transcription") },
  { value: "off", label: msg("Off") },
];

export interface ChannelBindingsProjectOption {
  readonly id: ProjectId;
  readonly title: string;
}

export interface ChannelBindingsSectionProps {
  readonly gateways: MessagingGatewaysConfig;
  readonly projects: ReadonlyArray<ChannelBindingsProjectOption>;
  readonly roles: ReadonlyArray<AgentRoleConfig>;
  readonly onUpdateGateways: (patch: Partial<MessagingGatewaysConfig>) => void;
  readonly readOnly?: boolean;
}

function createChannelBindingId(channel: MessagingGatewayChannel): string {
  return `${channel}-${randomUUID()}`.slice(0, 80);
}

function isVoiceTranscriptionMode(value: unknown): value is MessagingGatewayVoiceTranscriptionMode {
  return value === "auto" || value === "local" || value === "cloud" || value === "off";
}

function isMessagingGatewayChannel(value: unknown): value is MessagingGatewayChannel {
  return value === "telegram" || value === "discord" || value === "slack" || value === "whatsapp";
}

export function ChannelBindingsSection({
  gateways,
  projects,
  roles,
  onUpdateGateways,
  readOnly = false,
}: ChannelBindingsSectionProps) {
  const gt = useGT();
  const m = useMessages();

  const [channelDraft, setChannelDraft] = useState<MessagingGatewayChannel>("telegram");
  const [conversationIdDraft, setConversationIdDraft] = useState("");
  const [projectIdDraft, setProjectIdDraft] = useState<string>(projects[0]?.id ?? "");
  const [roleIdDraft, setRoleIdDraft] = useState<string>(NO_ROLE_VALUE);
  const [labelDraft, setLabelDraft] = useState("");
  const [useWorktreeDraft, setUseWorktreeDraft] = useState(false);

  const bindings = gateways.channelBindings;
  const effectiveProjectId = projects.some((project) => project.id === projectIdDraft)
    ? projectIdDraft
    : (projects[0]?.id ?? "");
  const effectiveRoleValue = roles.some((role) => role.id === roleIdDraft)
    ? roleIdDraft
    : NO_ROLE_VALUE;

  const trimmedConversationId = conversationIdDraft.trim().slice(0, MAX_GATEWAY_IDENTIFIER_LENGTH);
  const trimmedLabel = labelDraft.trim().slice(0, MAX_CHANNEL_BINDING_LABEL_LENGTH);
  const atLimit = bindings.length >= MAX_GATEWAY_CHANNEL_BINDINGS;
  const isDuplicate =
    trimmedConversationId.length > 0 &&
    bindings.some(
      (binding) =>
        binding.channel === channelDraft && binding.conversationId.trim() === trimmedConversationId,
    );
  const canAdd =
    !readOnly &&
    !atLimit &&
    trimmedConversationId.length > 0 &&
    effectiveProjectId.length > 0 &&
    !isDuplicate;

  const selectedVoiceOption =
    VOICE_TRANSCRIPTION_OPTIONS.find(
      (option) => option.value === gateways.voiceTranscriptionMode,
    ) ?? VOICE_TRANSCRIPTION_OPTIONS[0]!;

  const selectedProjectTitle =
    projects.find((project) => project.id === effectiveProjectId)?.title ??
    gt`No projects available`;

  const selectedRoleTitle =
    effectiveRoleValue === NO_ROLE_VALUE
      ? gt`Default orchestrator`
      : (roles.find((role) => role.id === effectiveRoleValue)?.name ?? effectiveRoleValue);

  const handleAddBinding = () => {
    if (!canAdd) return;
    const nextBinding: MessagingGatewayChannelBinding = {
      id: createChannelBindingId(channelDraft),
      channel: channelDraft,
      conversationId: trimmedConversationId,
      projectId: effectiveProjectId as ProjectId,
      defaultRoleId: effectiveRoleValue === NO_ROLE_VALUE ? null : effectiveRoleValue,
      useWorktree: useWorktreeDraft,
      label: trimmedLabel.length > 0 ? trimmedLabel : null,
    };
    onUpdateGateways({
      channelBindings: [...bindings, nextBinding].slice(0, MAX_GATEWAY_CHANNEL_BINDINGS),
    });
    setConversationIdDraft("");
    setLabelDraft("");
    setUseWorktreeDraft(false);
  };

  const handleRemoveBinding = (bindingId: string) => {
    if (readOnly) return;
    onUpdateGateways({
      channelBindings: bindings.filter((binding) => binding.id !== bindingId),
    });
  };

  return (
    <>
      <SettingsRow
        id="gateway-streaming-progress"
        serverScoped
        settingKeys={["messagingGateways"]}
        title={gt`Streaming progress edits`}
        description={gt`Edit the live status reply in chat as tool calls and reasoning steps run instead of waiting for completion.`}
        control={
          <Switch
            checked={gateways.streamingProgress}
            disabled={readOnly}
            aria-label={gt`Streaming progress edits`}
            onCheckedChange={(checked) => onUpdateGateways({ streamingProgress: Boolean(checked) })}
          />
        }
      />

      <SettingsRow
        id="gateway-voice-transcription"
        serverScoped
        settingKeys={["messagingGateways"]}
        title={gt`Voice note transcription`}
        description={gt`Choose how incoming voice notes from connected chat channels are transcribed into prompts.`}
        control={
          <div className="w-60 shrink-0">
            <Select
              value={gateways.voiceTranscriptionMode}
              disabled={readOnly}
              onValueChange={(next) => {
                if (isVoiceTranscriptionMode(next)) {
                  onUpdateGateways({ voiceTranscriptionMode: next });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label={gt`Voice note transcription`}
                disabled={readOnly}
              >
                <SelectValue>{m(selectedVoiceOption.label)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {VOICE_TRANSCRIPTION_OPTIONS.map((option) => (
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
        id="gateway-channel-bindings"
        serverScoped
        settingKeys={["messagingGateways"]}
        title={gt`Per-chat project routing`}
        description={gt`Route specific chats, channels, or phone numbers to a dedicated project, agent role, and optional worktree.`}
        control={
          <Badge variant="outline" size="sm">
            <Var>{bindings.length}</Var> / <Var>{MAX_GATEWAY_CHANNEL_BINDINGS}</Var>
          </Badge>
        }
      >
        <div className="mt-2.5 space-y-3 pb-1">
          {bindings.length > 0 ? (
            <ul className="divide-y divide-border/50 rounded-lg border border-border/70 bg-background/60">
              {bindings.map((binding) => {
                const projectTitle =
                  projects.find((project) => project.id === binding.projectId)?.title ??
                  binding.projectId;
                const roleName = binding.defaultRoleId
                  ? (roles.find((role) => role.id === binding.defaultRoleId)?.name ??
                    binding.defaultRoleId)
                  : null;
                return (
                  <li
                    key={binding.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Badge variant="outline" size="sm">
                        {CHANNEL_LABELS[binding.channel]}
                      </Badge>
                      {binding.label ? (
                        <span className="truncate text-xs font-medium text-foreground">
                          {binding.label}
                        </span>
                      ) : null}
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {binding.conversationId}
                      </span>
                      <ArrowRightIcon
                        className="size-3 shrink-0 text-muted-foreground/70"
                        aria-hidden
                      />
                      <span className="truncate text-xs font-medium text-foreground">
                        {projectTitle}
                      </span>
                      {roleName ? (
                        <Badge variant="secondary" size="sm">
                          {roleName}
                        </Badge>
                      ) : null}
                      {binding.useWorktree ? (
                        <Badge variant="outline" size="sm">
                          <GitBranchIcon aria-hidden />
                          <T>Worktree</T>
                        </Badge>
                      ) : null}
                    </div>

                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      disabled={readOnly}
                      aria-label={gt`Remove route for ${{ conversationId: binding.conversationId }}`}
                      onClick={() => handleRemoveBinding(binding.id)}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden />
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>No per-chat routes configured. Unmapped chats use the default project above.</T>
            </p>
          )}

          <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="gateway-binding-channel">
                  <T>Channel</T>
                </Label>
                <Select
                  value={channelDraft}
                  disabled={readOnly || atLimit}
                  onValueChange={(next) => {
                    if (isMessagingGatewayChannel(next)) {
                      setChannelDraft(next);
                    }
                  }}
                >
                  <SelectTrigger
                    id="gateway-binding-channel"
                    size="sm"
                    aria-label={gt`Binding channel`}
                    disabled={readOnly || atLimit}
                  >
                    <SelectValue>{CHANNEL_LABELS[channelDraft]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem value="telegram">
                      <T>Telegram</T>
                    </SelectItem>
                    <SelectItem value="discord">
                      <T>Discord</T>
                    </SelectItem>
                    <SelectItem value="slack">
                      <T>Slack</T>
                    </SelectItem>
                    <SelectItem value="whatsapp">
                      <T>WhatsApp</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-binding-conversation">
                  <T>Chat or channel ID</T>
                </Label>
                <Input
                  id="gateway-binding-conversation"
                  size="sm"
                  font="mono"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={MAX_GATEWAY_IDENTIFIER_LENGTH}
                  disabled={readOnly || atLimit}
                  placeholder={CHANNEL_PLACEHOLDERS[channelDraft]}
                  value={conversationIdDraft}
                  onChange={(event) => setConversationIdDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleAddBinding();
                    }
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-binding-project">
                  <T>Target project</T>
                </Label>
                <Select
                  value={effectiveProjectId}
                  disabled={readOnly || atLimit || projects.length === 0}
                  onValueChange={(next) => {
                    if (typeof next === "string") {
                      setProjectIdDraft(next);
                    }
                  }}
                >
                  <SelectTrigger
                    id="gateway-binding-project"
                    size="sm"
                    aria-label={gt`Target project`}
                    disabled={readOnly || atLimit || projects.length === 0}
                  >
                    <SelectValue>{selectedProjectTitle}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="gateway-binding-role">
                  <T>Default role (optional)</T>
                </Label>
                <Select
                  value={effectiveRoleValue}
                  disabled={readOnly || atLimit}
                  onValueChange={(next) => {
                    if (typeof next === "string") {
                      setRoleIdDraft(next);
                    }
                  }}
                >
                  <SelectTrigger
                    id="gateway-binding-role"
                    size="sm"
                    aria-label={gt`Default role`}
                    disabled={readOnly || atLimit}
                  >
                    <SelectValue>{selectedRoleTitle}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem value={NO_ROLE_VALUE}>{gt`Default orchestrator`}</SelectItem>
                    {roles.map((role) => (
                      <SelectItem key={role.id} value={role.id}>
                        {role.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="gateway-binding-label">
                  <T>Label (optional)</T>
                </Label>
                <Input
                  id="gateway-binding-label"
                  size="sm"
                  maxLength={MAX_CHANNEL_BINDING_LABEL_LENGTH}
                  disabled={readOnly || atLimit}
                  placeholder={gt`e.g. Ops alerts`}
                  value={labelDraft}
                  onChange={(event) => setLabelDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleAddBinding();
                    }
                  }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
              <div className="flex items-center gap-2">
                <Switch
                  id="gateway-binding-worktree"
                  size="sm"
                  checked={useWorktreeDraft}
                  disabled={readOnly || atLimit}
                  onCheckedChange={(checked) => setUseWorktreeDraft(Boolean(checked))}
                />
                <Label htmlFor="gateway-binding-worktree">
                  <T>Start new threads in an isolated worktree</T>
                </Label>
              </div>

              <Button size="sm" variant="outline" disabled={!canAdd} onClick={handleAddBinding}>
                <PlusIcon className="size-3.5" aria-hidden />
                <T>Add route</T>
              </Button>
            </div>

            {isDuplicate ? (
              <p role="status" className="text-xs text-warning-foreground">
                <T>A route for this channel and chat ID already exists.</T>
              </p>
            ) : null}

            {atLimit ? (
              <p role="status" className="text-xs text-muted-foreground">
                <T>
                  Maximum of <Var>{MAX_GATEWAY_CHANNEL_BINDINGS}</Var> per-chat routes reached.
                </T>
              </p>
            ) : null}
          </div>
        </div>
      </SettingsRow>
    </>
  );
}
