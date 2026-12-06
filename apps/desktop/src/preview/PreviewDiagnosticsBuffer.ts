import type { DesktopPreviewDiagnostics } from "@t3tools/contracts";

export const DEFAULT_PREVIEW_DIAGNOSTICS_MAX_ENTRIES = 25;
export const MAX_PREVIEW_DIAGNOSTIC_CHARS = 500;

interface DiagnosticsBucket {
  consoleErrors: string[];
  failedRequests: string[];
}

export interface PreviewDiagnosticsBuffer {
  recordConsoleError(webContentsId: number, rawMessage: string): boolean;
  recordFailedRequest(webContentsId: number, rawSummary: string): boolean;
  clear(webContentsId: number): boolean;
  delete(webContentsId: number): void;
  snapshot(webContentsId: number): DesktopPreviewDiagnostics;
}

function normalizeDiagnosticEntry(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length <= MAX_PREVIEW_DIAGNOSTIC_CHARS) {
    return trimmed;
  }
  return `${trimmed.slice(0, MAX_PREVIEW_DIAGNOSTIC_CHARS - 1).trimEnd()}…`;
}

function pushDiagnosticEntry(entries: string[], raw: string, maxEntries: number): boolean {
  if (maxEntries <= 0) {
    return false;
  }
  const normalized = normalizeDiagnosticEntry(raw);
  if (normalized === null || entries.includes(normalized)) {
    return false;
  }
  while (entries.length >= maxEntries) {
    entries.shift();
  }
  entries.push(normalized);
  return true;
}

export function createPreviewDiagnosticsBuffer(
  maxEntries = DEFAULT_PREVIEW_DIAGNOSTICS_MAX_ENTRIES,
): PreviewDiagnosticsBuffer {
  const cap = Math.max(0, Math.floor(maxEntries));
  const buckets = new Map<number, DiagnosticsBucket>();

  function getOrCreateBucket(webContentsId: number): DiagnosticsBucket {
    let bucket = buckets.get(webContentsId);
    if (!bucket) {
      bucket = { consoleErrors: [], failedRequests: [] };
      buckets.set(webContentsId, bucket);
    }
    return bucket;
  }

  return {
    recordConsoleError(webContentsId, rawMessage) {
      return pushDiagnosticEntry(getOrCreateBucket(webContentsId).consoleErrors, rawMessage, cap);
    },
    recordFailedRequest(webContentsId, rawSummary) {
      return pushDiagnosticEntry(getOrCreateBucket(webContentsId).failedRequests, rawSummary, cap);
    },
    clear(webContentsId) {
      const bucket = buckets.get(webContentsId);
      if (!bucket || (bucket.consoleErrors.length === 0 && bucket.failedRequests.length === 0)) {
        return false;
      }
      bucket.consoleErrors = [];
      bucket.failedRequests = [];
      return true;
    },
    delete(webContentsId) {
      buckets.delete(webContentsId);
    },
    snapshot(webContentsId) {
      const bucket = buckets.get(webContentsId);
      if (!bucket) {
        return { consoleErrors: [], failedRequests: [] };
      }
      return {
        consoleErrors: [...bucket.consoleErrors],
        failedRequests: [...bucket.failedRequests],
      };
    },
  };
}
