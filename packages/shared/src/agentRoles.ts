import {
  DEFAULT_AGENT_ROLES,
  type AgentRoleAccentColor,
  type AgentRoleConfig,
} from "@t3tools/contracts/settings";

const BUILTIN_ROLE_COLORS: Readonly<Record<string, AgentRoleAccentColor>> = {
  architect: "warning",
  design: "warning",
  implementation: "info",
  coder: "info",
  debugger: "error",
  "ui-ux": "guest",
  security: "error",
  "game-dev": "success",
  "docs-writer": "warning",
  research: "primary",
  researcher: "primary",
  review: "guest",
  reviewer: "guest",
  test: "success",
  tester: "success",
};

/** Starter roles users can add in one click and customize with any provider/model. */
export const STARTER_AGENT_ROLES: ReadonlyArray<AgentRoleConfig> = DEFAULT_AGENT_ROLES;

export function normalizeAgentRoleId(raw: string): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/g, "")
    .slice(0, 40);
  return slug;
}

export function findConfiguredAgentRole(
  roles: ReadonlyArray<AgentRoleConfig>,
  roleIdOrName: string | undefined,
): AgentRoleConfig | undefined {
  if (!roleIdOrName) return undefined;
  const normalized = roleIdOrName.trim().toLowerCase();
  return roles.find(
    (role) =>
      role.enabled &&
      (role.id.toLowerCase() === normalized || role.name.trim().toLowerCase() === normalized),
  );
}

const TITLE_PROMPT_PREVIEW_LENGTH = 72;

export function formatSubagentTitleWithRole(
  roleName: string,
  explicitTitle: string | undefined,
  prompt: string,
): string {
  const cleanRole = roleName.trim();
  const baseTitle =
    explicitTitle?.trim() ||
    prompt
      .split(/[\r\n\u2028\u2029]/, 1)[0]
      ?.trim()
      .slice(0, TITLE_PROMPT_PREVIEW_LENGTH) ||
    cleanRole;
  const prefixPattern = /^\[([^\]]{1,48})\]\s*/;
  if (prefixPattern.test(baseTitle)) {
    return baseTitle;
  }
  return `[${cleanRole}] ${baseTitle}`;
}

export interface ParsedSubagentRoleBadge {
  readonly roleName: string;
  readonly color: AgentRoleAccentColor;
  readonly displayTitle: string;
}

/** Extracts a leading `[Role]` badge from a subagent title and resolves its configured color. */
export function parseSubagentRoleBadge(
  title: string | null | undefined,
  roles: ReadonlyArray<AgentRoleConfig>,
): {
  readonly badge: ParsedSubagentRoleBadge | null;
  readonly displayTitle: string;
} {
  const trimmed = title?.trim() ?? "";
  if (trimmed.length === 0) {
    return { badge: null, displayTitle: "" };
  }
  const match = /^\[([^\]]{1,48})\]\s*(.*)$/s.exec(trimmed);
  if (!match) {
    return { badge: null, displayTitle: trimmed };
  }
  const roleLabel = match[1]!.trim();
  const rest = match[2]!.trim();
  const normalized = roleLabel.toLowerCase();
  const configured = roles.find(
    (role) => role.name.trim().toLowerCase() === normalized || role.id.toLowerCase() === normalized,
  );
  const color: AgentRoleAccentColor =
    configured?.color ?? BUILTIN_ROLE_COLORS[normalized] ?? "info";
  const displayTitle = rest.length > 0 ? rest : roleLabel;
  return {
    badge: {
      roleName: configured?.name ?? roleLabel,
      color,
      displayTitle,
    },
    displayTitle,
  };
}
