import type { ProviderInteractionMode } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CompassIcon, HammerIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const INTERACTION_MODE_BANNER_ID = "interaction-mode-plan";

export function interactionModeFrameClassName(mode: ProviderInteractionMode): string {
  return mode === "plan"
    ? "ring-1 ring-warning/40 [--chat-composer-outline:color-mix(in_srgb,var(--warning)_55%,transparent)]"
    : "ring-1 ring-success/50 [--chat-composer-outline:color-mix(in_srgb,var(--success)_55%,transparent)]";
}

export function interactionModeSurfaceClassName(mode: ProviderInteractionMode): string {
  return mode === "plan" ? "bg-warning-surface" : "bg-success-surface";
}

export function interactionModeSendButtonClassName(mode: ProviderInteractionMode): string {
  return mode === "plan"
    ? "bg-warning! text-white! hover:bg-warning/90! dark:text-background!"
    : "bg-success! text-white! hover:bg-success/90! dark:text-background!";
}

export function useInteractionModeBannerItem(input: {
  readonly interactionMode: ProviderInteractionMode;
  readonly shortcutLabel: string | null;
  readonly onSwitchToBuild: () => void;
}): ComposerBannerStackItem | null {
  const gt = useGT();
  if (input.interactionMode !== "plan") return null;
  return {
    id: INTERACTION_MODE_BANNER_ID,
    variant: "warning",
    icon: <CompassIcon aria-hidden="true" />,
    title: gt`Plan mode: read-only, no file edits or command execution`,
    actions: (
      <Button size="xs" variant="ghost" onClick={input.onSwitchToBuild}>
        {gt`Switch to Build`}
        {input.shortcutLabel ? <Kbd variant="outline">{input.shortcutLabel}</Kbd> : null}
      </Button>
    ),
  };
}

export function InteractionModeTogglePill(props: {
  readonly interactionMode: ProviderInteractionMode;
  readonly shortcutLabel: string | null;
  readonly size: "xs" | "sm";
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const isPlan = props.interactionMode === "plan";
  const label = isPlan
    ? gt({ context: "composer interaction mode" })`Plan`
    : gt({ context: "composer interaction mode" })`Build`;
  const tooltip = isPlan
    ? gt`Plan mode (read-only). Click or press Shift+Tab to switch to Build.`
    : gt`Build mode (execution enabled). Click or press Shift+Tab to switch to Plan.`;

  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          data-testid="interaction-mode-toggle"
          data-interaction-mode={props.interactionMode}
          aria-pressed={isPlan}
          aria-label={tooltip}
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onToggle}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-(--control-radius) border font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            props.size === "xs" ? "h-6 px-2 text-xs" : "h-7 px-2.5 text-xs",
            isPlan
              ? "border-warning/50 bg-warning-surface text-warning-foreground hover:bg-warning/20"
              : "border-success/55 bg-success-surface text-success-foreground hover:bg-success/20",
          )}
        />
      }
      label={
        <span className="inline-flex items-center gap-1.5">
          <span>{tooltip}</span>
          {props.shortcutLabel ? <Kbd variant="outline">{props.shortcutLabel}</Kbd> : null}
        </span>
      }
    >
      {isPlan ? (
        <CompassIcon className="size-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <HammerIcon className="size-3.5 shrink-0" aria-hidden="true" />
      )}
      <span>{label}</span>
    </SharedTooltipTrigger>
  );
}
