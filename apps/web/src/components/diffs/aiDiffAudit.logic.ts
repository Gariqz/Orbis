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

export type AiDiffAuditSeverity = "critical" | "high" | "medium" | "low" | "info";

export interface AiDiffAuditFinding {
  readonly id: string;
  readonly filePath: string;
  readonly line: number;
  readonly severity: AiDiffAuditSeverity;
  readonly summary: string;
}

export interface AuditConversationMessage {
  readonly role: string;
  readonly text: string;
}

const SEVERITY_ORDER: Record<AiDiffAuditSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const AUDIT_PROMPT_MARKER = "Read-only audit only.";
const SEVERITY_HEADING_PATTERN =
  /^\s*(?:#{1,6}\s*|\*\*|-\s*\*\*)\s*(critical|high|medium|low|info)\b/i;
const SEVERITY_INLINE_PATTERN = /\b(critical|high|medium|low|info)\b/i;
const FILE_LINE_PATTERN =
  /`?((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.[A-Za-z0-9]+)`?(?::|#L|\s*\(?(?:line|L)\s*)(\d+)\)?\b/gi;

function normalizeAuditPath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/^`+|`+$/g, "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "");
}

function matchDiffFilePath(
  candidatePath: string,
  diffFilePaths: ReadonlyArray<string>,
): string | null {
  const normalized = normalizeAuditPath(candidatePath);
  if (normalized.length === 0) return null;
  if (diffFilePaths.includes(normalized)) return normalized;
  const suffixMatches = diffFilePaths.filter(
    (path) => path.endsWith(`/${normalized}`) || path === normalized,
  );
  return suffixMatches.length === 1 ? suffixMatches[0]! : null;
}

function parseSeverityToken(raw: string): AiDiffAuditSeverity | null {
  const lower = raw.toLowerCase();
  if (
    lower === "critical" ||
    lower === "high" ||
    lower === "medium" ||
    lower === "low" ||
    lower === "info"
  ) {
    return lower;
  }
  return null;
}

/**
 * Extracts line-anchored AI Diff Audit findings from thread assistant replies
 * whenever file paths and line numbers match the active diff.
 */
export function parseAiDiffAuditFindings(
  messages: ReadonlyArray<AuditConversationMessage>,
  diffFilePaths: ReadonlyArray<string>,
): ReadonlyArray<AiDiffAuditFinding> {
  if (messages.length === 0 || diffFilePaths.length === 0) return [];

  let auditPromptIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" && message.text.includes(AUDIT_PROMPT_MARKER)) {
      auditPromptIndex = index;
      break;
    }
  }

  const candidateMessages =
    auditPromptIndex >= 0
      ? messages.slice(auditPromptIndex + 1).filter((message) => message.role === "assistant")
      : messages.filter((message) => message.role === "assistant").slice(-3);

  const findings: AiDiffAuditFinding[] = [];
  const seen = new Set<string>();

  for (const message of candidateMessages) {
    let sectionSeverity: AiDiffAuditSeverity | null = null;
    for (const rawLine of message.text.split(/\r?\n/)) {
      const headingMatch = SEVERITY_HEADING_PATTERN.exec(rawLine);
      if (headingMatch?.[1]) {
        sectionSeverity = parseSeverityToken(headingMatch[1]);
      }

      FILE_LINE_PATTERN.lastIndex = 0;
      const fileMatch = FILE_LINE_PATTERN.exec(rawLine);
      if (!fileMatch) continue;

      const resolvedPath = matchDiffFilePath(fileMatch[1] ?? "", diffFilePaths);
      const lineNumber = Number.parseInt(fileMatch[2] ?? "", 10);
      if (!resolvedPath || !Number.isFinite(lineNumber) || lineNumber < 1) continue;

      const inlineSeverityMatch = SEVERITY_INLINE_PATTERN.exec(rawLine);
      const severity =
        (inlineSeverityMatch?.[1] ? parseSeverityToken(inlineSeverityMatch[1]) : null) ??
        sectionSeverity ??
        "medium";

      const cleanedSummary = rawLine
        .replace(/^\s*(?:[-*]|\d+\.)\s*/, "")
        .replace(/\*\*/g, "")
        .trim();
      const summary = cleanedSummary.length > 0 ? cleanedSummary : `${resolvedPath}:${lineNumber}`;
      const dedupeKey = `${resolvedPath}:${lineNumber}:${severity}:${summary}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      findings.push({
        id: `audit-${findings.length + 1}-${resolvedPath}-${lineNumber}`,
        filePath: resolvedPath,
        line: lineNumber,
        severity,
        summary,
      });
    }
  }

  return findings.toSorted((left, right) => {
    const sevDiff = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    if (sevDiff !== 0) return sevDiff;
    const pathDiff = left.filePath.localeCompare(right.filePath);
    return pathDiff !== 0 ? pathDiff : left.line - right.line;
  });
}
