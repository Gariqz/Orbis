import {
  COMPOSER_CONTEXT_PAGE_TITLE_MAX_CHARS,
  COMPOSER_CONTEXT_PAGE_URL_MAX_CHARS,
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  type PickedElementPayload,
  type PickedElementStackFrame,
  type PreviewAnnotationPayload,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";

const ELEMENT_CONTEXT_HTML_PREVIEW_LIMIT = 4000;
const ELEMENT_CONTEXT_STYLES_LIMIT = 4000;
const DIAGNOSTIC_MAX_ITEMS_PER_SECTION = 8;
const DIAGNOSTIC_MAX_ITEM_CHARS = 240;
const DIAGNOSTICS_BLOCK_MAX_CHARS = 2400;

export interface PreviewDiagnosticsBundle {
  readonly consoleErrors: ReadonlyArray<string>;
  readonly failedRequests: ReadonlyArray<string>;
}

export interface ElementContextSelection {
  pageUrl: string;
  pageTitle: string | null;
  tagName: string;
  selector: string | null;
  htmlPreview: string;
  componentName: string | null;
  source: PickedElementStackFrame | null;
  styles: string;
}

function truncateString(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const cut = Math.max(0, limit - 1);
  return `${value.slice(0, splitsSurrogatePair(value, cut) ? cut - 1 : cut)}…`;
}

export function clampPageUrl(pageUrl: string): string {
  return truncateString(pageUrl, COMPOSER_CONTEXT_PAGE_URL_MAX_CHARS);
}

export function clampPageTitle(pageTitle: string | null): string | null {
  return pageTitle === null
    ? null
    : truncateString(pageTitle, COMPOSER_CONTEXT_PAGE_TITLE_MAX_CHARS);
}

function normalizeText(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");
}

/** Clamps string fields to keep large outerHTML payloads within localStorage limits. */
export function normalizeElementContextSelection(
  raw: PickedElementPayload,
): ElementContextSelection | null {
  const pageUrl = raw.pageUrl.trim();
  const tagName = raw.tagName.trim().toLowerCase();
  if (pageUrl.length === 0 || tagName.length === 0) {
    return null;
  }
  const stackFrame = raw.source ?? raw.stack[0] ?? null;
  return {
    pageUrl: clampPageUrl(pageUrl),
    pageTitle: clampPageTitle(raw.pageTitle?.trim() ?? null),
    tagName,
    selector: raw.selector?.trim() || null,
    htmlPreview: truncateString(normalizeText(raw.htmlPreview), ELEMENT_CONTEXT_HTML_PREVIEW_LIMIT),
    componentName: raw.componentName?.trim() || null,
    source: stackFrame
      ? {
          functionName: stackFrame.functionName?.trim() || null,
          fileName: stackFrame.fileName?.trim() || null,
          lineNumber: stackFrame.lineNumber ?? null,
          columnNumber: stackFrame.columnNumber ?? null,
        }
      : null,
    styles: truncateString(normalizeText(raw.styles), ELEMENT_CONTEXT_STYLES_LIMIT),
  };
}

function sanitizeDiagnosticEntry(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return truncateString(cleaned, DIAGNOSTIC_MAX_ITEM_CHARS);
}

function normalizeDiagnosticList(entries: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of entries) {
    const cleaned = sanitizeDiagnosticEntry(raw);
    if (cleaned.length === 0 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    normalized.push(cleaned);
  }
  return normalized;
}

function formatDiagnosticSection(heading: string, entries: ReadonlyArray<string>): string[] {
  if (entries.length === 0) return [];
  const shown = entries.slice(0, DIAGNOSTIC_MAX_ITEMS_PER_SECTION);
  const lines = [`${heading} (${entries.length}):`, ...shown.map((entry) => `- ${entry}`)];
  const omitted = entries.length - shown.length;
  if (omitted > 0) {
    lines.push(`- … and ${omitted} more`);
  }
  return lines;
}

function formatPreviewDiagnosticsContext(
  diagnostics: PreviewDiagnosticsBundle | null | undefined,
): string {
  if (!diagnostics) return "";
  const consoleErrors = normalizeDiagnosticList(diagnostics.consoleErrors);
  const failedRequests = normalizeDiagnosticList(diagnostics.failedRequests);
  if (consoleErrors.length === 0 && failedRequests.length === 0) {
    return "";
  }
  const lines = [
    "Live diagnostics:",
    ...formatDiagnosticSection("Console errors", consoleErrors),
    ...formatDiagnosticSection("Failed requests", failedRequests),
  ];
  return truncateString(lines.join("\n"), DIAGNOSTICS_BLOCK_MAX_CHARS);
}

export function attachDiagnosticsToPreviewAnnotation(
  annotation: PreviewAnnotationPayload,
  diagnostics: PreviewDiagnosticsBundle | null | undefined,
): PreviewAnnotationPayload {
  const block = formatPreviewDiagnosticsContext(diagnostics);
  if (block.length === 0) {
    return annotation;
  }
  const existingComment = annotation.comment.trim();
  if (existingComment.includes(block)) {
    return annotation;
  }
  const combined = existingComment.length > 0 ? `${existingComment}\n\n${block}` : block;
  return {
    ...annotation,
    comment: truncateString(combined, COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS),
  };
}

export function elementContextToPreviewAnnotation(
  element: ElementContextSelection,
  id: string,
  pickedAt: string,
  options?: {
    readonly comment?: string | undefined;
    readonly rect?:
      | {
          readonly x: number;
          readonly y: number;
          readonly width: number;
          readonly height: number;
        }
      | undefined;
    readonly screenshot?: PreviewAnnotationPayload["screenshot"] | undefined;
    readonly diagnostics?: PreviewDiagnosticsBundle | null | undefined;
  },
): PreviewAnnotationPayload {
  const base: PreviewAnnotationPayload = {
    id,
    pageUrl: element.pageUrl,
    pageTitle: element.pageTitle,
    comment: options?.comment ?? "",
    elements: [
      {
        id,
        element: { ...element, stack: [], pickedAt },
        rect: options?.rect ?? { x: 0, y: 0, width: 0, height: 0 },
      },
    ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: options?.screenshot ?? null,
    createdAt: pickedAt,
  };
  return attachDiagnosticsToPreviewAnnotation(base, options?.diagnostics);
}
