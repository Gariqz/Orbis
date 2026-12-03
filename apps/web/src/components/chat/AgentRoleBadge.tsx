import type { AgentRoleAccentColor } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";

const ROLE_BADGE_CLASSES: Readonly<Record<AgentRoleAccentColor, string>> = {
  primary: "border-primary/35 bg-primary/12 text-primary",
  info: "border-info/40 bg-info-surface text-info-foreground",
  success: "border-success/40 bg-success-surface text-success-foreground",
  warning: "border-warning/40 bg-warning-surface text-warning-foreground",
  guest: "border-guest/40 bg-guest-surface text-guest-foreground",
  error: "border-error/40 bg-error-surface text-error-foreground",
};

const ROLE_DOT_CLASSES: Readonly<Record<AgentRoleAccentColor, string>> = {
  primary: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  guest: "bg-guest",
  error: "bg-error",
};

function agentRoleBadgeClassName(color: AgentRoleAccentColor): string {
  return ROLE_BADGE_CLASSES[color];
}

export function agentRoleDotClassName(color: AgentRoleAccentColor): string {
  return ROLE_DOT_CLASSES[color];
}

export function AgentRoleBadge({
  roleName,
  color = "info",
  size = "xs",
  className,
}: {
  readonly roleName: string;
  readonly color?: AgentRoleAccentColor;
  readonly size?: "xs" | "sm";
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-28 shrink-0 items-center gap-1 truncate rounded-full border font-medium leading-none",
        size === "xs" ? "px-1.5 py-0.5 text-3xs" : "px-2 py-0.5 text-2xs",
        agentRoleBadgeClassName(color),
        className,
      )}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", agentRoleDotClassName(color))}
      />
      <span className="truncate">{roleName}</span>
    </span>
  );
}
