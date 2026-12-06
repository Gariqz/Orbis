import { DISTRIBUTED_GOAL_SCHEDULED_PRESET } from "@t3tools/shared/distributedGoal";
import { GOAL_AUTOPILOT_PRESETS, type GoalAutopilotPreset } from "@t3tools/shared/goalAutopilot";
import { PR_AUTOPILOT_SCHEDULED_PRESET } from "@t3tools/shared/prAutopilot";
import { T, useGT } from "gt-react";
import { GitBranchIcon, TargetIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const ALL_AUTOPILOT_PRESETS: ReadonlyArray<GoalAutopilotPreset> = [
  ...GOAL_AUTOPILOT_PRESETS,
  PR_AUTOPILOT_SCHEDULED_PRESET,
  DISTRIBUTED_GOAL_SCHEDULED_PRESET,
];

export function GoalAutopilotPresetsRow({
  onSelectPreset,
  selectedPresetId,
  disabled = false,
  className,
}: {
  readonly onSelectPreset: (preset: GoalAutopilotPreset) => void;
  readonly selectedPresetId?: string | null | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const gt = useGT();

  return (
    <div data-slot="goal-autopilot-presets-row" className={cn("space-y-2", className)}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <TargetIcon className="size-3.5 shrink-0" aria-hidden />
        <span>
          <T>Autopilot presets</T>
        </span>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {ALL_AUTOPILOT_PRESETS.map((preset) => {
          const isSelected = selectedPresetId === preset.id;
          return (
            <Button
              key={preset.id}
              type="button"
              variant={isSelected ? "secondary" : "outline"}
              size="sm-multiline"
              disabled={disabled}
              aria-pressed={selectedPresetId !== undefined ? isSelected : undefined}
              aria-label={gt`Apply ${{ title: preset.title }} preset`}
              className="w-full min-w-0 justify-start"
              onClick={() => onSelectPreset(preset)}
            >
              <span className="flex w-full min-w-0 flex-col items-start gap-1 py-0.5 text-left">
                <span className="flex w-full min-w-0 items-center justify-between gap-2">
                  <span className="truncate font-medium text-foreground">{preset.title}</span>
                  {preset.recommendedWorktree ? (
                    <Badge variant="outline" size="sm">
                      <GitBranchIcon aria-hidden />
                      <T>Worktree</T>
                    </Badge>
                  ) : null}
                </span>
                <span className="line-clamp-2 text-xs font-normal text-muted-foreground">
                  {preset.description}
                </span>
              </span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
