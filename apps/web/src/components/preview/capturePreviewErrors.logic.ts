const MAX_ITEMS_PER_SECTION = 8;
const MAX_ITEM_LINES = 4;
const MAX_ITEM_CHARS = 200;
const MAX_PROMPT_CHARS = 4_000;
const TRUNCATED_PROMPT_SUFFIX = "\n\n… (truncated)";

export interface FormatPreviewErrorFixPromptInput {
  readonly url: string | null;
  readonly title?: string | null | undefined;
  readonly consoleErrors: ReadonlyArray<string>;
  readonly failedRequests: ReadonlyArray<string>;
}

function normalizeDiagnosticEntries(entries: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of entries) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function boundDiagnosticItem(entry: string): string {
  const lines = entry.split(/\r?\n/);
  const boundedLines =
    lines.length > MAX_ITEM_LINES ? `${lines.slice(0, MAX_ITEM_LINES).join("\n")} …` : entry;
  if (boundedLines.length <= MAX_ITEM_CHARS) {
    return boundedLines;
  }
  return `${boundedLines.slice(0, MAX_ITEM_CHARS - 1).trimEnd()}…`;
}

function formatDiagnosticSection(heading: string, entries: ReadonlyArray<string>): string[] {
  if (entries.length === 0) {
    return [];
  }
  const lines = [`${heading} (${entries.length}):`];
  const shown = entries.slice(0, MAX_ITEMS_PER_SECTION);
  for (const entry of shown) {
    lines.push(`- ${boundDiagnosticItem(entry)}`);
  }
  const omitted = entries.length - shown.length;
  if (omitted > 0) {
    lines.push(`- … and ${omitted} more`);
  }
  return lines;
}

export interface TauriPreviewDiagnosticsBridge {
  readonly getDiagnostics?: ((tabId: string) => Promise<unknown>) | undefined;
  readonly clearDiagnostics?: ((tabId: string) => Promise<unknown>) | undefined;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

export async function readTauriPreviewDiagnostics(tabId: string): Promise<{
  readonly consoleErrors: ReadonlyArray<string>;
  readonly failedRequests: ReadonlyArray<string>;
} | null> {
  const trimmedTabId = tabId.trim();
  if (trimmedTabId.length === 0) {
    return null;
  }
  const host = (typeof window !== "undefined" ? window : globalThis) as typeof globalThis & {
    readonly __ORBIS_TAURI_PREVIEW__?: TauriPreviewDiagnosticsBridge | undefined;
  };
  const getDiagnostics = host.__ORBIS_TAURI_PREVIEW__?.getDiagnostics;
  if (typeof getDiagnostics !== "function") {
    return null;
  }
  try {
    const raw = await getDiagnostics(trimmedTabId);
    if (!raw || typeof raw !== "object") {
      return null;
    }
    const snapshot = raw as {
      readonly consoleErrors?: unknown;
      readonly failedRequests?: unknown;
    };
    return {
      consoleErrors: normalizeDiagnosticEntries(toStringArray(snapshot.consoleErrors)),
      failedRequests: normalizeDiagnosticEntries(toStringArray(snapshot.failedRequests)),
    };
  } catch {
    return null;
  }
}

export interface MergePreviewDiagnosticsInput {
  readonly loadFailure?: string | null | undefined;
  readonly liveDiagnostics?:
    | {
        readonly consoleErrors: ReadonlyArray<string>;
        readonly failedRequests: ReadonlyArray<string>;
      }
    | null
    | undefined;
}

export function mergePreviewDiagnostics(input: MergePreviewDiagnosticsInput): {
  readonly consoleErrors: ReadonlyArray<string>;
  readonly failedRequests: ReadonlyArray<string>;
} {
  return {
    consoleErrors: normalizeDiagnosticEntries([
      ...(input.loadFailure ? [input.loadFailure] : []),
      ...(input.liveDiagnostics?.consoleErrors ?? []),
    ]),
    failedRequests: normalizeDiagnosticEntries(input.liveDiagnostics?.failedRequests ?? []),
  };
}

export function countPreviewDiagnostics(
  consoleErrors: ReadonlyArray<string>,
  failedRequests: ReadonlyArray<string>,
): number {
  return (
    normalizeDiagnosticEntries(consoleErrors).length +
    normalizeDiagnosticEntries(failedRequests).length
  );
}

export function formatPreviewErrorFixPrompt(input: FormatPreviewErrorFixPromptInput): string {
  const url = input.url?.trim() || "(unknown URL)";
  const title = input.title?.trim() ?? "";
  const consoleErrors = normalizeDiagnosticEntries(input.consoleErrors);
  const failedRequests = normalizeDiagnosticEntries(input.failedRequests);

  const contextLines = [`URL: ${url}`];
  if (title.length > 0) {
    contextLines.push(`Page title: ${title}`);
  }

  if (consoleErrors.length === 0 && failedRequests.length === 0) {
    return [
      "Debug the browser preview:",
      ...contextLines,
      "",
      "No console errors or failed network requests were captured. Inspect the preview state and fix any broken behavior.",
    ].join("\n");
  }

  const sections = [
    ...formatDiagnosticSection("Console errors", consoleErrors),
    ...(consoleErrors.length > 0 && failedRequests.length > 0 ? [""] : []),
    ...formatDiagnosticSection("Failed requests", failedRequests),
  ];

  const prompt = [
    "Fix the runtime errors captured in the browser preview:",
    ...contextLines,
    "",
    ...sections,
    "",
    "Investigate the root cause, fix the failing behavior, and verify the preview loads without errors.",
  ].join("\n");

  if (prompt.length <= MAX_PROMPT_CHARS) {
    return prompt;
  }

  const maxBodyLength = Math.max(0, MAX_PROMPT_CHARS - TRUNCATED_PROMPT_SUFFIX.length);
  return `${prompt.slice(0, maxBodyLength).trimEnd()}${TRUNCATED_PROMPT_SUFFIX}`;
}
