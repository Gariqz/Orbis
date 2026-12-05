import type { AgentRoleConfig } from "@t3tools/contracts/settings";
import { findConfiguredAgentRole } from "@t3tools/shared/agentRoles";
import {
  type AgentRolePipeline,
  DEFAULT_ROLE_PIPELINES,
  findRolePipeline,
} from "@t3tools/shared/agentRolePipelines";
import { T, useGT } from "gt-react";
import { BotIcon, CheckIcon, LayersIcon, UsersIcon } from "lucide-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentRoleBadge, agentRoleDotClassName } from "./AgentRoleBadge";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";

export interface ComposerRolePickerProps {
  readonly roles: ReadonlyArray<AgentRoleConfig>;
  readonly pipelines?: ReadonlyArray<AgentRolePipeline>;
  readonly selectedRoleId: string | null;
  readonly selectedPipelineId: string | null;
  readonly onSelectRole: (roleId: string | null) => void;
  readonly onSelectPipeline: (pipelineId: string | null) => void;
  readonly size?: ComposerControlSize;
  readonly disabled?: boolean;
  readonly hidden?: boolean;
  readonly align?: "start" | "center" | "end";
}

export const ComposerRolePicker = memo(function ComposerRolePicker(props: ComposerRolePickerProps) {
  const gt = useGT();
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);

  const size = props.size ?? "sm";
  const align = props.align ?? "start";
  const pipelines = props.pipelines ?? DEFAULT_ROLE_PIPELINES;
  const enabledRoles = props.roles.filter((role) => role.enabled);

  const activeRole = findConfiguredAgentRole(props.roles, props.selectedRoleId ?? undefined);
  const activePipeline = activeRole
    ? undefined
    : findRolePipeline(pipelines, props.selectedPipelineId ?? undefined);

  const isAuto = !activeRole && !activePipeline;
  const triggerAriaLabel = activeRole
    ? gt`Active role: ${{ roleName: activeRole.name }}`
    : activePipeline
      ? gt`Active pipeline: ${{ pipelineName: activePipeline.name }}`
      : gt`Assign role or team pipeline`;
  const tooltipLabel = activeRole
    ? gt`Role: ${{ roleName: activeRole.name }} (click to change)`
    : activePipeline
      ? gt`Pipeline: ${{ pipelineName: activePipeline.name }} (click to change)`
      : gt`Assign a specialist role or team pipeline (/role, @role, /pipeline)`;

  const handleSelectAuto = () => {
    props.onSelectRole(null);
    props.onSelectPipeline(null);
  };

  const handleSelectRole = (roleId: string) => {
    props.onSelectPipeline(null);
    props.onSelectRole(roleId);
  };

  const handleSelectPipeline = (pipelineId: string) => {
    props.onSelectRole(null);
    props.onSelectPipeline(pipelineId);
  };

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  size={size}
                  disabled={props.disabled}
                  aria-label={triggerAriaLabel}
                  aria-pressed={!isAuto}
                  data-testid="composer-role-picker-trigger"
                />
              }
            />
          }
        >
          {activeRole ? (
            <AgentRoleBadge roleName={activeRole.name} color={activeRole.color} size={size} />
          ) : activePipeline ? (
            <Badge variant="info" size={size === "xs" ? "sm" : "control"}>
              <LayersIcon aria-hidden="true" />
              <span>{activePipeline.name}</span>
            </Badge>
          ) : (
            <>
              <ComposerControlIcon icon={UsersIcon} size={size} />
              <span data-composer-control-label>
                <T>Roles</T>
              </span>
            </>
          )}
        </TooltipTrigger>
        <TooltipPopup side="top">{tooltipLabel}</TooltipPopup>
      </Tooltip>

      <MenuPopup align={align} className="w-80" {...composerFloatingLayerProps}>
        <MenuItem onClick={handleSelectAuto}>
          <BotIcon aria-hidden="true" />
          <MenuItemLabel>
            <T>Auto (Orchestrator)</T>
          </MenuItemLabel>
          {isAuto ? <CheckIcon aria-hidden="true" className="ms-auto" /> : null}
        </MenuItem>

        <MenuSeparator />

        <MenuGroup>
          <MenuGroupLabel>
            <T>Roles</T>
          </MenuGroupLabel>
          {enabledRoles.length === 0 ? (
            <div className="px-2 py-1.5 text-muted-foreground text-xs">
              <T>No enabled roles configured.</T>
            </div>
          ) : (
            enabledRoles.map((role) => {
              const selected = activeRole?.id === role.id;
              return (
                <MenuItem key={role.id} onClick={() => handleSelectRole(role.id)}>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      agentRoleDotClassName(role.color),
                    )}
                  />
                  <MenuItemLabel>{role.name}</MenuItemLabel>
                  <MenuItemDetail>{`@${role.id}`}</MenuItemDetail>
                  {selected ? <CheckIcon aria-hidden="true" /> : null}
                </MenuItem>
              );
            })
          )}
        </MenuGroup>

        {pipelines.length > 0 ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>
                <T>Team Pipelines</T>
              </MenuGroupLabel>
              {pipelines.map((pipeline) => {
                const selected = activePipeline?.id === pipeline.id;
                return (
                  <MenuItem key={pipeline.id} onClick={() => handleSelectPipeline(pipeline.id)}>
                    <LayersIcon aria-hidden="true" />
                    <MenuItemLabel>{pipeline.name}</MenuItemLabel>
                    <MenuItemDetail>{`/pipeline ${pipeline.id}`}</MenuItemDetail>
                    {selected ? <CheckIcon aria-hidden="true" /> : null}
                  </MenuItem>
                );
              })}
            </MenuGroup>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});
