import { useAtomValue } from "@effect/atom-react";
import {
  MAX_AGENT_ROLES,
  type AgentRoleAccentColor,
  type AgentRoleConfig,
  type AgentRoleId,
  type AgentRoleInteractionMode,
  type AgentRoleIsolation,
} from "@t3tools/contracts/settings";
import { type EnvironmentId, type ModelSelection, type ServerProvider } from "@t3tools/contracts";
import { normalizeAgentRoleId, STARTER_AGENT_ROLES } from "@t3tools/shared/agentRoles";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { BotIcon, MoreVerticalIcon, PlusIcon, UsersIcon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import type { EnvironmentPresentation } from "../../state/environments";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useEnvironmentSessionState } from "../../state/session";
import { AgentRoleBadge, agentRoleDotClassName } from "../chat/AgentRoleBadge";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { TraitsPicker } from "../chat/TraitsPicker";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import {
  classifyProviderEnvironmentAccess,
  resolveRemoteOperateAccess,
} from "./ProviderSettingsPanel.logic";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ApprovalGatewaySettings } from "./ApprovalGatewaySettings";
import { HarnessPackManager } from "./HarnessPackManager";
import { HarnessSetupWizard } from "./HarnessSetupWizard";
import { MessagingGatewaysSettings } from "./MessagingGatewaysSettings";
import { ProjectMemorySettings } from "./ProjectMemorySettings";
import { VerificationGatesSettings } from "./VerificationGatesSettings";

const ROLE_COLORS: ReadonlyArray<{
  readonly value: AgentRoleAccentColor;
  readonly label: Msg | string;
}> = [
  { value: "info", label: msg({ context: "agent role accent color" })`Blue` },
  { value: "warning", label: msg({ context: "agent role accent color" })`Amber` },
  { value: "success", label: msg({ context: "agent role accent color" })`Green` },
  { value: "primary", label: msg({ context: "agent role accent color" })`Indigo` },
  { value: "guest", label: msg({ context: "agent role accent color" })`Violet` },
  { value: "error", label: msg({ context: "agent role accent color" })`Red` },
];

const INTERACTION_MODE_LABELS: Record<AgentRoleInteractionMode, Msg | string> = {
  inherit: msg({ context: "agent role interaction mode" })`Inherit parent`,
  plan: msg({ context: "agent role interaction mode" })`Plan (read-only)`,
  default: msg({ context: "agent role interaction mode" })`Build (execution)`,
};

const ISOLATION_LABELS: Record<AgentRoleIsolation, Msg | string> = {
  shared: msg({ context: "agent role workspace isolation" })`Shared checkout`,
  worktree: msg({ context: "agent role workspace isolation" })`Isolated worktree`,
};

type EditingRole =
  | { readonly kind: "new" }
  | { readonly kind: "edit"; readonly index: number; readonly role: AgentRoleConfig };

function modelSelectionDisplayLabel(
  selection: ModelSelection | null,
  providers: ReadonlyArray<ServerProvider>,
  inheritLabel: string,
): {
  readonly label: string;
  readonly provider: ServerProvider | undefined;
} {
  if (selection === null) {
    return { label: inheritLabel, provider: undefined };
  }
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const catalogModel = provider?.models.find((candidate) => candidate.slug === selection.model);
  const label = catalogModel
    ? getTriggerDisplayModelName(catalogModel, provider?.driver)
    : selection.model;
  return { label, provider };
}

export function AgentRolesSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const { scope, environment } = useSettingsScope();
  const connected = environment?.connection.phase === "connected";
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";

  return (
    <SettingsPageContainer>
      {connected ? (
        <EnvironmentAgentRoles
          key={environment.environmentId}
          environment={environment}
          projectScoped={projectScoped}
        />
      ) : (
        <SettingsSection {...searchableSetting("agent-roles")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {environment ? (
              <T>
                Reconnect <Var>{environment.label}</Var> to configure its custom agent roles.
              </T>
            ) : (
              <T>Connect an environment to configure custom agent roles.</T>
            )}
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

function EnvironmentAgentRoles({
  environment,
  projectScoped,
}: {
  readonly environment: EnvironmentPresentation;
  readonly projectScoped: boolean;
}) {
  const environmentId = environment.environmentId;
  const sessionState = useEnvironmentSessionState(environmentId);
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: environment.serverConfig !== null,
    operateAccess: resolveRemoteOperateAccess({
      session: sessionState.data,
      isPending: sessionState.isPending,
      hasError: sessionState.hasError,
    }),
  });
  const readOnly = access.kind !== "editable" || projectScoped;
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));

  return (
    <AgentRolesSettings environmentId={environmentId} providers={providers} readOnly={readOnly} />
  );
}

function AgentRolesSettings({
  environmentId,
  providers,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly readOnly: boolean;
}) {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [editing, setEditing] = useState<EditingRole | null>(null);
  const [removingIndex, setRemovingIndex] = useState<number | null>(null);

  const roles = settings.agentRoles;
  const removingRole = removingIndex === null ? undefined : roles[removingIndex];

  const handleLoadStarterTeam = () => {
    const defaultModel = settings.defaultModelSelection;
    const seeded = STARTER_AGENT_ROLES.map((preset) => ({
      ...preset,
      modelSelection: defaultModel,
    }));
    updateSettings({ agentRoles: seeded });
  };

  const handleSaveRole = (saved: AgentRoleConfig) => {
    if (editing === null) return;
    if (editing.kind === "new") {
      updateSettings({ agentRoles: [...roles, saved] });
    } else {
      updateSettings({
        agentRoles: roles.map((existing, index) => (index === editing.index ? saved : existing)),
      });
    }
    setEditing(null);
  };

  return (
    <>
      <HarnessSetupWizard environmentId={environmentId} />

      <SettingsSection
        {...searchableSetting("agent-roles")}
        headerAction={
          !readOnly ? (
            <div className="flex items-center gap-2">
              {roles.length === 0 ? (
                <Button size="xs" variant="ghost" onClick={handleLoadStarterTeam}>
                  <BotIcon className="size-3" aria-hidden />
                  <T>Load starter team</T>
                </Button>
              ) : null}
              {roles.length < MAX_AGENT_ROLES ? (
                <Button size="xs" variant="outline" onClick={() => setEditing({ kind: "new" })}>
                  <PlusIcon className="size-3" aria-hidden />
                  <T>Add role</T>
                </Button>
              ) : null}
            </div>
          ) : null
        }
      >
        {roles.length === 0 ? (
          <SettingsRow
            title={gt`No custom agent roles yet`}
            description={gt`Assign specialist roles like Architect, Coder, Reviewer, or Researcher to dedicated models so orchestrators split complex tasks automatically.`}
          />
        ) : null}
        {roles.map((role, index) => {
          const modelInfo = modelSelectionDisplayLabel(
            role.modelSelection,
            providers,
            gt`Inherit orchestrator model`,
          );
          return (
            <SettingsRow
              key={role.id}
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <AgentRoleBadge roleName={role.name} color={role.color} size="sm" />
                  <span className="font-mono text-2xs text-muted-foreground">{role.id}</span>
                  {role.interactionMode !== "inherit" ? (
                    <Badge variant="outline" size="sm">
                      {role.interactionMode === "plan" ? gt`Plan` : gt`Build`}
                    </Badge>
                  ) : null}
                  {role.isolation === "worktree" ? (
                    <Badge variant="outline" size="sm">
                      <T>Worktree</T>
                    </Badge>
                  ) : null}
                </span>
              }
              description={
                <span className="flex flex-col gap-1 pt-0.5">
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    {modelInfo.provider ? (
                      <ProviderInstanceIcon
                        driverKind={modelInfo.provider.driver}
                        displayName={modelInfo.provider.displayName ?? modelInfo.provider.driver}
                        showBadge={false}
                        size="compact"
                        iconClassName="size-3"
                      />
                    ) : (
                      <UsersIcon className="size-3 shrink-0" aria-hidden />
                    )}
                    <span>{modelInfo.label}</span>
                  </span>
                  {role.description ? (
                    <span className="text-xs text-muted-foreground/90">{role.description}</span>
                  ) : null}
                </span>
              }
              control={
                readOnly ? null : (
                  <div className="flex items-center gap-2">
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost-muted"
                            aria-label={gt`More actions for ${{ name: role.name }}`}
                          />
                        }
                      >
                        <MoreVerticalIcon />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => setEditing({ kind: "edit", index, role })}>
                          <T>Edit</T>
                        </MenuItem>
                        <MenuItem variant="destructive" onClick={() => setRemovingIndex(index)}>
                          <T>Remove</T>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                    <Switch
                      checked={role.enabled}
                      onCheckedChange={(enabled) =>
                        updateSettings({
                          agentRoles: roles.map((item, candidateIndex) =>
                            candidateIndex === index ? { ...item, enabled } : item,
                          ),
                        })
                      }
                      aria-label={gt`Enable ${{ name: role.name }}`}
                    />
                  </div>
                )
              }
            />
          );
        })}
      </SettingsSection>

      <VerificationGatesSettings environmentId={environmentId} />

      <ProjectMemorySettings environmentId={environmentId} />

      <ApprovalGatewaySettings environmentId={environmentId} />

      <MessagingGatewaysSettings environmentId={environmentId} />

      <HarnessPackManager environmentId={environmentId} />

      {editing !== null ? (
        <AgentRoleDialog
          environmentId={environmentId}
          editing={editing}
          existingRoles={roles}
          providers={providers}
          onClose={() => setEditing(null)}
          onSave={handleSaveRole}
        />
      ) : null}

      <AlertDialog
        open={removingRole !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemovingIndex(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{removingRole?.name ?? ""}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                Orchestrators will no longer see this custom role in capabilities. Existing threads
                remain untouched.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removingIndex !== null) {
                  updateSettings({
                    agentRoles: roles.filter(
                      (_, candidateIndex) => candidateIndex !== removingIndex,
                    ),
                  });
                }
                setRemovingIndex(null);
              }}
            >
              <T>Remove</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function AgentRoleDialog({
  environmentId,
  editing,
  existingRoles,
  providers,
  onClose,
  onSave,
}: {
  readonly environmentId: EnvironmentId;
  readonly editing: EditingRole;
  readonly existingRoles: ReadonlyArray<AgentRoleConfig>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onClose: () => void;
  readonly onSave: (role: AgentRoleConfig) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const settings = useEnvironmentSettings(environmentId);
  const entries = providerInstanceEntriesFor(providers, settings, null);

  const initialRole = editing.kind === "edit" ? editing.role : null;
  const [name, setName] = useState(initialRole?.name ?? "");
  const [id, setId] = useState(initialRole?.id ?? "");
  const [idEditedManually, setIdEditedManually] = useState(editing.kind === "edit");
  const [description, setDescription] = useState(initialRole?.description ?? "");
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    initialRole?.modelSelection ?? null,
  );
  const [interactionMode, setInteractionMode] = useState<AgentRoleInteractionMode>(
    initialRole?.interactionMode ?? "inherit",
  );
  const [isolation, setIsolation] = useState<AgentRoleIsolation>(
    initialRole?.isolation ?? "shared",
  );
  const [color, setColor] = useState<AgentRoleAccentColor>(initialRole?.color ?? "info");
  const [instructions, setInstructions] = useState(initialRole?.instructions ?? "");
  const [error, setError] = useState<string | null>(null);

  const firstSelectableEntry = entries.find((entry) => entry.enabled && entry.models.length > 0);
  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    modelSelection?.instanceId,
    modelSelection?.model,
  );
  const selectedEntry = modelSelection
    ? entries.find((entry) => entry.instanceId === modelSelection.instanceId)
    : undefined;

  const handleNameChange = (nextName: string) => {
    setName(nextName);
    if (!idEditedManually) {
      setId(normalizeAgentRoleId(nextName));
    }
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = name.trim();
    const cleanId = normalizeAgentRoleId(id);
    if (cleanName.length === 0) {
      setError(gt`Role name is required.`);
      return;
    }
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(cleanId)) {
      setError(gt`Role ID must use lowercase letters, numbers, hyphens, or underscores.`);
      return;
    }
    const duplicate = existingRoles.some(
      (candidate, candidateIndex) =>
        candidate.id.toLowerCase() === cleanId.toLowerCase() &&
        (editing.kind === "new" || candidateIndex !== editing.index),
    );
    if (duplicate) {
      setError(gt`A role with this ID already exists.`);
      return;
    }
    onSave({
      id: cleanId as AgentRoleId,
      name: cleanName.slice(0, 64),
      description: description.trim().slice(0, 240),
      modelSelection,
      interactionMode,
      isolation,
      instructions: instructions.trim().slice(0, 4_000),
      color,
      enabled: initialRole?.enabled ?? true,
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing.kind === "new" ? <T>Add agent role</T> : <T>Edit agent role</T>}
          </DialogTitle>
          <DialogDescription>
            <T>
              Bind a specialist role to a dedicated provider, model, and prompt so orchestrators can
              delegate sub-tasks to it.
            </T>
          </DialogDescription>
        </DialogHeader>
        <form id={formId} onSubmit={handleSubmit}>
          <DialogPanel>
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-name`}>
                    <T>Name</T>
                  </Label>
                  <Input
                    id={`${formId}-name`}
                    value={name}
                    onChange={(event) => handleNameChange(event.currentTarget.value)}
                    placeholder={gt`UI Designer`}
                    maxLength={64}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${formId}-id`}>
                    <T>Role ID</T>
                  </Label>
                  <Input
                    id={`${formId}-id`}
                    value={id}
                    onChange={(event) => {
                      setIdEditedManually(true);
                      setId(event.currentTarget.value);
                    }}
                    placeholder={gt`ui-designer`}
                    maxLength={40}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-description`}>
                  <T>When to use</T>
                </Label>
                <Input
                  id={`${formId}-description`}
                  value={description}
                  onChange={(event) => setDescription(event.currentTarget.value)}
                  placeholder={gt`When tasks need layout polish, styling, or visual review`}
                  maxLength={240}
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label>
                    <T>Model</T>
                  </Label>
                  {modelSelection !== null ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setModelSelection(null)}
                    >
                      <T>Inherit parent model</T>
                    </Button>
                  ) : null}
                </div>
                {modelSelection === null ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs">
                    <span className="text-muted-foreground">
                      <T>Inherits the orchestrator’s current model</T>
                    </span>
                    {firstSelectableEntry ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          const firstModel = firstSelectableEntry.models[0];
                          if (firstModel) {
                            setModelSelection(
                              createModelSelection(
                                firstSelectableEntry.instanceId,
                                firstModel.slug,
                              ),
                            );
                          }
                        }}
                      >
                        <T>Pick model</T>
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <ProviderModelPicker
                      environmentId={environmentId}
                      activeInstanceId={modelSelection.instanceId}
                      model={modelSelection.model}
                      lockedProvider={null}
                      instanceEntries={entries}
                      modelOptionsByInstance={modelOptions}
                      onInstanceModelChange={(instanceId, model) =>
                        setModelSelection(pickModelSelection(modelSelection, instanceId, model))
                      }
                    />
                    {selectedEntry ? (
                      <TraitsPicker
                        provider={selectedEntry.driverKind}
                        models={selectedEntry.models}
                        model={modelSelection.model}
                        modelOptions={modelSelection.options ?? []}
                        allowPromptInjectedEffort={false}
                        onModelOptionsChange={(options) =>
                          setModelSelection(
                            createModelSelection(
                              modelSelection.instanceId,
                              modelSelection.model,
                              options,
                            ),
                          )
                        }
                      />
                    ) : null}
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>
                    <T>Default mode</T>
                  </Label>
                  <Select
                    value={interactionMode}
                    onValueChange={(value) => {
                      if (value === "inherit" || value === "plan" || value === "default") {
                        setInteractionMode(value);
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-full">
                      <SelectValue>
                        {messages(INTERACTION_MODE_LABELS[interactionMode])}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      <SelectItem value="inherit">
                        {messages(INTERACTION_MODE_LABELS.inherit)}
                      </SelectItem>
                      <SelectItem value="plan">{messages(INTERACTION_MODE_LABELS.plan)}</SelectItem>
                      <SelectItem value="default">
                        {messages(INTERACTION_MODE_LABELS.default)}
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>
                    <T>Workspace isolation</T>
                  </Label>
                  <Select
                    value={isolation}
                    onValueChange={(value) => {
                      if (value === "shared" || value === "worktree") {
                        setIsolation(value);
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-full">
                      <SelectValue>{messages(ISOLATION_LABELS[isolation])}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="start" alignItemWithTrigger={false}>
                      <SelectItem value="shared">{messages(ISOLATION_LABELS.shared)}</SelectItem>
                      <SelectItem value="worktree">
                        {messages(ISOLATION_LABELS.worktree)}
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>
                  <T>Badge color</T>
                </Label>
                <div className="flex flex-wrap items-center gap-2">
                  {ROLE_COLORS.map((swatch) => (
                    <button
                      key={swatch.value}
                      type="button"
                      aria-pressed={color === swatch.value}
                      onClick={() => setColor(swatch.value)}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        color === swatch.value
                          ? "border-foreground bg-accent text-foreground"
                          : "border-border/70 bg-transparent text-muted-foreground hover:bg-accent/50",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn("size-2 rounded-full", agentRoleDotClassName(swatch.value))}
                      />
                      <span>{messages(swatch.label)}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={`${formId}-instructions`}>
                  <T>Role instructions</T>
                </Label>
                <Textarea
                  id={`${formId}-instructions`}
                  value={instructions}
                  onChange={(event) => setInstructions(event.currentTarget.value)}
                  rows={4}
                  maxLength={4000}
                  placeholder={gt`Always verify edge cases and write concise findings with exact file paths.`}
                />
              </div>

              {error ? <p className="text-xs text-destructive">{error}</p> : null}
            </div>
          </DialogPanel>
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId}>
            {editing.kind === "new" ? <T>Create role</T> : <T>Save role</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
