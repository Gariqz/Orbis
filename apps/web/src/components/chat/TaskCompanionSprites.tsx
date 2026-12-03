import type { AgentRoleAccentColor, TaskCompanionStyle } from "@t3tools/contracts/settings";
import {
  BotIcon,
  BrainIcon,
  CompassIcon,
  FolderGit2Icon,
  HammerIcon,
  Minimize2Icon,
  SearchIcon,
  TerminalIcon,
  UsersIcon,
} from "lucide-react";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import { agentRoleDotClassName } from "./AgentRoleBadge";
import type { CompanionPose } from "./taskCompanion.logic";

function poseAccentClassName(pose: CompanionPose): string {
  switch (pose) {
    case "waiting":
      return "text-warning-foreground";
    case "coding":
      return "text-success-foreground";
    case "running":
      return "text-info-foreground";
    case "orchestrating":
      return "text-guest-foreground";
    case "exploring":
    case "thinking":
    case "compacting":
    case "worktree":
      return "text-primary";
  }
}

function PoseAccessory({ pose }: { readonly pose: CompanionPose }) {
  switch (pose) {
    case "exploring":
      return (
        <g className="text-info-foreground">
          <rect x="18" y="3" width="3" height="1" fill="currentColor" />
          <rect x="17" y="4" width="1" height="3" fill="currentColor" />
          <rect x="21" y="4" width="1" height="3" fill="currentColor" />
          <rect x="18" y="7" width="3" height="1" fill="currentColor" />
          <rect x="21" y="7" width="2" height="2" fill="currentColor" />
        </g>
      );
    case "coding":
      return (
        <g className="text-success-foreground">
          <rect x="18" y="3" width="2" height="2" fill="currentColor" />
          <rect x="20" y="5" width="2" height="2" fill="currentColor" />
          <rect x="19" y="7" width="1" height="1" fill="currentColor" />
        </g>
      );
    case "running":
      return (
        <g className="text-info-foreground">
          <rect x="18" y="4" width="5" height="4" rx="0.5" fill="currentColor" opacity="0.28" />
          <rect x="19" y="5" width="2" height="1" fill="currentColor" />
          <rect x="21" y="6" width="1" height="1" fill="currentColor" />
        </g>
      );
    case "orchestrating":
      return (
        <g className="text-guest-foreground">
          <rect x="19" y="2" width="1" height="3" fill="currentColor" />
          <rect x="18" y="3" width="3" height="1" fill="currentColor" />
          <rect x="21" y="6" width="2" height="2" fill="currentColor" />
        </g>
      );
    case "waiting":
      return (
        <g className="text-warning-foreground">
          <rect x="19" y="3" width="2" height="4" fill="currentColor" />
          <rect x="19" y="8" width="2" height="2" fill="currentColor" />
        </g>
      );
    case "thinking":
    case "compacting":
    case "worktree":
      return (
        <g className="text-primary">
          <rect x="18" y="5" width="1" height="1" fill="currentColor" />
          <rect x="20" y="3" width="2" height="2" fill="currentColor" />
        </g>
      );
  }
}

function PixelCatSvg({ pose }: { readonly pose: CompanionPose }) {
  const accent = poseAccentClassName(pose);
  return (
    <svg
      viewBox="0 0 24 24"
      shapeRendering="crispEdges"
      className={cn("size-6 shrink-0", accent)}
      aria-hidden
    >
      {/* Ears */}
      <rect x="5" y="4" width="2" height="3" fill="currentColor" />
      <rect x="13" y="4" width="2" height="3" fill="currentColor" />
      <rect x="7" y="6" width="6" height="1" fill="currentColor" />
      {/* Head & body */}
      <rect x="4" y="7" width="12" height="7" fill="currentColor" />
      <rect x="5" y="14" width="10" height="5" fill="currentColor" />
      {/* Tail */}
      <rect x="2" y="14" width="2" height="3" fill="currentColor" />
      <rect x="3" y="17" width="2" height="2" fill="currentColor" />
      {/* Paws */}
      <rect x="6" y="19" width="3" height="2" fill="currentColor" />
      <rect x="11" y="19" width="3" height="2" fill="currentColor" />
      {/* Eyes */}
      <rect x="7" y="10" width="2" height="2" className="fill-background" />
      <rect x="11" y="10" width="2" height="2" className="fill-background" />
      {/* Nose */}
      <rect x="9" y="12" width="2" height="1" className="fill-background" opacity="0.8" />
      <PoseAccessory pose={pose} />
    </svg>
  );
}

function PixelBotSvg({ pose }: { readonly pose: CompanionPose }) {
  const accent = poseAccentClassName(pose);
  return (
    <svg
      viewBox="0 0 24 24"
      shapeRendering="crispEdges"
      className={cn("size-6 shrink-0", accent)}
      aria-hidden
    >
      {/* Antenna */}
      <rect x="9" y="2" width="2" height="2" fill="currentColor" />
      <rect x="9" y="4" width="2" height="2" fill="currentColor" opacity="0.65" />
      {/* Head */}
      <rect x="4" y="6" width="12" height="8" fill="currentColor" />
      {/* Visor */}
      <rect x="6" y="8" width="8" height="4" className="fill-background" />
      <rect x="7" y="9" width="2" height="2" fill="currentColor" />
      <rect x="11" y="9" width="2" height="2" fill="currentColor" />
      {/* Torso */}
      <rect x="5" y="15" width="10" height="5" fill="currentColor" opacity="0.9" />
      <rect x="3" y="15" width="2" height="4" fill="currentColor" opacity="0.7" />
      <rect x="15" y="15" width="2" height="4" fill="currentColor" opacity="0.7" />
      <PoseAccessory pose={pose} />
    </svg>
  );
}

function SparkOrbSvg({ pose }: { readonly pose: CompanionPose }) {
  const accent = poseAccentClassName(pose);
  return (
    <svg viewBox="0 0 24 24" className={cn("size-6 shrink-0", accent)} aria-hidden>
      <circle cx="11" cy="13" r="6.5" fill="currentColor" opacity="0.2" />
      <circle cx="11" cy="13" r="4.2" fill="currentColor" />
      <ellipse
        cx="11"
        cy="13"
        rx="8.5"
        ry="3.2"
        transform="rotate(-22 11 13)"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        opacity="0.7"
      />
      <PoseAccessory pose={pose} />
    </svg>
  );
}

function MinimalPoseIcon({ pose }: { readonly pose: CompanionPose }) {
  const className = cn("size-4 shrink-0", poseAccentClassName(pose));
  switch (pose) {
    case "exploring":
      return <SearchIcon className={className} aria-hidden />;
    case "coding":
      return <HammerIcon className={className} aria-hidden />;
    case "running":
      return <TerminalIcon className={className} aria-hidden />;
    case "orchestrating":
      return <UsersIcon className={className} aria-hidden />;
    case "waiting":
      return <CompassIcon className={className} aria-hidden />;
    case "compacting":
      return <Minimize2Icon className={className} aria-hidden />;
    case "worktree":
      return <FolderGit2Icon className={className} aria-hidden />;
    case "thinking":
      return <BrainIcon className={className} aria-hidden />;
  }
}

export function TaskCompanionSprite({
  style,
  pose,
}: {
  readonly style: Exclude<TaskCompanionStyle, "off">;
  readonly pose: CompanionPose;
}) {
  const animated = pose !== "waiting";
  return (
    <span
      ref={animated ? observeVisibleAnimation : undefined}
      data-companion-style={style}
      data-companion-pose={pose}
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background/60",
        animated && "task-companion-sprite",
      )}
    >
      {style === "pixel-cat" ? <PixelCatSvg pose={pose} /> : null}
      {style === "pixel-bot" ? <PixelBotSvg pose={pose} /> : null}
      {style === "spark-orb" ? <SparkOrbSvg pose={pose} /> : null}
      {style === "minimal" ? <MinimalPoseIcon pose={pose} /> : null}
    </span>
  );
}

export function MiniSubagentCompanionDot({
  style,
  active,
  color,
}: {
  readonly style: Exclude<TaskCompanionStyle, "off">;
  readonly active: boolean;
  readonly color: AgentRoleAccentColor;
}) {
  if (style === "minimal") {
    return (
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", agentRoleDotClassName(color))}
      />
    );
  }
  return (
    <span
      ref={active ? observeVisibleAnimation : undefined}
      aria-hidden
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center",
        active && "task-companion-sprite",
      )}
    >
      <BotIcon className="size-3 text-muted-foreground" />
    </span>
  );
}
