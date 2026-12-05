export type AiDiffAuditFocus = "full" | "security" | "review";

export const MAX_AI_DIFF_AUDIT_FILES = 40;

export interface BuildAiDiffAuditPromptInput {
  readonly files: ReadonlyArray<string>;
  readonly additions?: number;
  readonly deletions?: number;
  readonly commitSha?: string | null;
  readonly focus: AiDiffAuditFocus;
}

function normalizeFileList(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const file of files) {
    const trimmed = file.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique;
}

function describeAuditDelegation(focus: AiDiffAuditFocus): ReadonlyArray<string> {
  switch (focus) {
    case "security":
      return [
        "Delegate a read-only security audit to @security over the current diff.",
        "Focus on vulnerabilities, authentication and permission checks, input validation, secret exposure, injection vectors, and unsafe state transitions.",
      ];
    case "review":
      return [
        "Delegate a read-only code review audit to @reviewer over the current diff.",
        "Focus on correctness, edge cases, regressions, architecture, readability, performance, and test coverage.",
      ];
    case "full":
      return [
        "Delegate a comprehensive read-only diff audit to @reviewer and @security.",
        "Coordinate @reviewer (correctness, edge cases, architecture, tests) and @security (vulnerabilities, access control, validation, secrets) and synthesize a unified report.",
      ];
  }
}

/**
 * Builds a read-only AI diff audit prompt delegating `@reviewer` and/or `@security`
 * over the changed files, capped at 40 paths with a `+N more` overflow note.
 */
export function buildAiDiffAuditPrompt(input: BuildAiDiffAuditPromptInput): string {
  const files = normalizeFileList(input.files);
  const visibleFiles = files.slice(0, MAX_AI_DIFF_AUDIT_FILES);
  const remainingCount = files.length - visibleFiles.length;
  const commitSha = input.commitSha?.trim() ?? "";

  const lines: string[] = [
    ...describeAuditDelegation(input.focus),
    "Constraint: Read-only audit only. Do NOT edit files, apply patches, or create commits.",
  ];

  const scopeParts: string[] = [];
  if (commitSha.length > 0) {
    scopeParts.push(`commit ${commitSha}`);
  }
  if (input.additions !== undefined || input.deletions !== undefined) {
    scopeParts.push(`+${input.additions ?? 0} / -${input.deletions ?? 0}`);
  }
  if (scopeParts.length > 0) {
    lines.push(`Scope: ${scopeParts.join(" · ")}`);
  }

  if (visibleFiles.length > 0) {
    lines.push("Changed files:");
    for (const file of visibleFiles) {
      lines.push(`- ${file}`);
    }
    if (remainingCount > 0) {
      lines.push(`- ... +${remainingCount} more`);
    }
  } else {
    lines.push("Changed files: inspect the active diff in the workspace.");
  }

  lines.push(
    "Report findings ordered by severity with exact file paths, line numbers, impact, and concrete remediation steps.",
  );

  return lines.join("\n");
}
