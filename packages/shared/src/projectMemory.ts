import type { ProjectMemoryConfig } from "@t3tools/contracts/settings";

const FALLBACK_PROJECT_FOLDER_NAME = "Project";

/**
 * Sanitizes a project display name into a safe single Obsidian folder name.
 * Strips path separators and filesystem-unsafe characters while preventing `.` / `..` traversal.
 */
export function sanitizeObsidianProjectFolderName(projectName: string): string {
  const sanitized = projectName
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .replace(/^[.\s-]+|[.\s-]+$/g, "");

  if (sanitized.length === 0 || sanitized === "." || sanitized === "..") {
    return FALLBACK_PROJECT_FOLDER_NAME;
  }

  return sanitized;
}

/**
 * Resolves the project's Obsidian memory directory (`<vaultPath>/Projects/<sanitizedName>`)
 * using pure string handling so both web and server runtimes can share it without Node `path`.
 */
export function resolveObsidianProjectDir(vaultPath: string, projectName: string): string | null {
  const trimmedVault = vaultPath.trim();
  if (trimmedVault.length === 0) {
    return null;
  }

  const folder = sanitizeObsidianProjectFolderName(projectName);
  const useBackslash = trimmedVault.includes("\\") && !trimmedVault.includes("/");
  const separator = useBackslash ? "\\" : "/";
  const isRoot =
    trimmedVault === "/" || trimmedVault === "\\" || /^[a-zA-Z]:[\\/]$/.test(trimmedVault);
  const base = isRoot ? trimmedVault : trimmedVault.replace(/[\\/]+$/g, "");
  if (base.length === 0) {
    return null;
  }

  const prefix = base.endsWith("/") || base.endsWith("\\") ? base : `${base}${separator}`;
  return `${prefix}Projects${separator}${folder}`;
}

function normalizeInstructionFiles(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const file of files) {
    const trimmed = file.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

/**
 * Builds a compact `<project_memory_context>` prefix for new threads when project memory is enabled.
 * Returns `null` when disabled or when neither instruction files nor a vault path are configured.
 */
export function buildProjectMemoryInjectionPrefix(input: {
  readonly config: ProjectMemoryConfig;
  readonly projectName: string;
}): string | null {
  const { config, projectName } = input;
  if (!config.enabled) {
    return null;
  }

  const instructionFiles = normalizeInstructionFiles(config.instructionFiles);
  const obsidianDir = resolveObsidianProjectDir(config.obsidianVaultPath, projectName);
  if (instructionFiles.length === 0 && obsidianDir === null) {
    return null;
  }

  const folderName = sanitizeObsidianProjectFolderName(projectName);
  const lines: string[] = ["<project_memory_context>", `Project: ${folderName}`];

  if (instructionFiles.length > 0) {
    lines.push(
      `Instruction files: check and follow ${instructionFiles.join(", ")} in the workspace if present.`,
    );
  }

  if (obsidianDir !== null) {
    lines.push(
      `Obsidian project directory: ${obsidianDir}`,
      `Obsidian notes: Overview.md, Current Work.md, Decisions.md. Read relevant notes before acting and keep them updated after verified work.`,
    );
  }

  lines.push(
    "Vault security rule: NEVER write secrets, API keys, tokens, cookies, signed URLs, or private personal data into the Obsidian Vault.",
    "</project_memory_context>",
  );

  return lines.join("\n");
}

/**
 * Builds a prompt asking the agent to synchronize verified session progress and decisions
 * into the project's Obsidian memory notes.
 */
export function buildObsidianSessionSyncPrompt(input: {
  readonly config: ProjectMemoryConfig;
  readonly projectName: string;
  readonly threadTitle?: string | null;
}): string {
  const { config, projectName, threadTitle } = input;
  const folderName = sanitizeObsidianProjectFolderName(projectName);
  const obsidianDir = resolveObsidianProjectDir(config.obsidianVaultPath, projectName);
  const instructionFiles = normalizeInstructionFiles(config.instructionFiles);
  const cleanThreadTitle = threadTitle?.trim() ?? "";

  const lines: string[] = [
    `Sync project memory for "${folderName}"${cleanThreadTitle.length > 0 ? ` (session: "${cleanThreadTitle}")` : ""}.`,
  ];

  if (obsidianDir !== null) {
    lines.push(`Target Obsidian project directory: ${obsidianDir}`);
  } else {
    lines.push(
      `Target Obsidian folder: Projects/${folderName} (configure an Obsidian vault path in Project Memory settings if none is set).`,
    );
  }

  lines.push(
    `Update Current Work.md (and Decisions.md or Overview.md if architecture or durable project context changed) with today's date, concrete evidence, checks run, and remaining gaps.`,
  );

  if (instructionFiles.length > 0) {
    lines.push(
      `Keep repository code and workspace instruction files (${instructionFiles.join(", ")}) authoritative.`,
    );
  } else {
    lines.push("Keep repository code and project documentation authoritative.");
  }

  lines.push(
    "Strictly NEVER write secrets, tokens, credentials, cookies, signed URLs, or private personal data into the Obsidian Vault.",
  );

  return lines.join("\n");
}
