import {
  AuthPreviewOperateScope,
  type PreviewAnnotationPayload,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { isPreviewUrlNormalizationError, normalizePreviewUrl } from "@t3tools/shared/preview";
import { T, useGT } from "gt-react";
import { BugIcon, ExternalLinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import type { ComposerImageAttachment } from "~/composerDraftStore";
import { usePreviewAvailable, useUsesTauriNativePreview } from "~/browser/previewRuntime";
import { randomUUID } from "~/lib/utils";
import {
  getTauriPreviewBridge,
  rememberPreviewUrl,
  type TauriPreviewBridge,
  type TauriPreviewDiagnosticsSnapshot,
  type TauriPreviewWindowEntry,
} from "~/previewStateStore";
import { useEnvironmentScope } from "~/state/session";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  countPreviewDiagnostics,
  formatPreviewErrorFixPrompt,
  mergePreviewDiagnostics,
} from "./capturePreviewErrors.logic";
import { PreviewPanelShell, type PreviewPanelMode } from "./PreviewPanelShell";
import { PreviewView } from "./PreviewView";

interface Props {
  mode: PreviewPanelMode;
  threadRef: ScopedThreadRef;
  tabId?: string | null;
  configuredUrls?: ReadonlyArray<string> | undefined;
  visible: boolean;
  onSendAnnotation?: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
  onSendPrompt?: ((prompt: string) => void) | undefined;
}

function normalizeTauriPreviewUrl(
  rawUrl: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  try {
    return { ok: true, url: normalizePreviewUrl(rawUrl) };
  } catch (error) {
    return {
      ok: false,
      reason: isPreviewUrlNormalizationError(error)
        ? "invalid-url"
        : error instanceof Error
          ? error.message
          : "unknown",
    };
  }
}

async function readWindowDiagnosticsSnapshot(
  bridge: TauriPreviewBridge,
  tabId: string,
): Promise<TauriPreviewDiagnosticsSnapshot> {
  return bridge.getDiagnostics(tabId).catch(() => ({ consoleErrors: [], failedRequests: [] }));
}

function TauriNativePreviewController({
  threadRef,
  tabId: requestedTabId,
  configuredUrls,
  onSendPrompt,
  bridge,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly tabId?: string | null;
  readonly configuredUrls?: ReadonlyArray<string> | undefined;
  readonly onSendPrompt?: ((prompt: string) => void) | undefined;
  readonly bridge: TauriPreviewBridge;
}) {
  const gt = useGT();
  const [urlDraft, setUrlDraft] = useState(() => configuredUrls?.[0] ?? "http://localhost:3000");
  const [windows, setWindows] = useState<ReadonlyArray<TauriPreviewWindowEntry>>([]);
  const [diagnosticsByTabId, setDiagnosticsByTabId] = useState<
    Record<string, TauriPreviewDiagnosticsSnapshot>
  >({});
  const [loadingList, setLoadingList] = useState(false);
  const [opening, setOpening] = useState(false);
  const [busyTabId, setBusyTabId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const syncWindowList = async () => {
    setLoadingList(true);
    const entries = await bridge.list().catch(() => null);
    if (entries === null) {
      setLoadingList(false);
      return;
    }
    setWindows(entries);
    const diagnosticsEntries = await Promise.all(
      entries.map(async (entry) => [
        entry.tabId,
        await readWindowDiagnosticsSnapshot(bridge, entry.tabId),
      ]),
    );
    setDiagnosticsByTabId(Object.fromEntries(diagnosticsEntries));
    setLoadingList(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads open native Tauri preview windows from the desktop bridge on mount
  useEffect(() => {
    let cancelled = false;
    void bridge
      .list()
      .then(async (entries) => {
        if (cancelled) return;
        setWindows(entries);
        const diagnosticsEntries = await Promise.all(
          entries.map(async (entry) => [
            entry.tabId,
            await readWindowDiagnosticsSnapshot(bridge, entry.tabId),
          ]),
        );
        if (cancelled) return;
        setDiagnosticsByTabId(Object.fromEntries(diagnosticsEntries));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const handleOpenUrl = async (rawUrl: string) => {
    const normalized = normalizeTauriPreviewUrl(rawUrl);
    if (!normalized.ok) {
      setErrorMessage(
        normalized.reason === "invalid-url"
          ? gt`Enter a valid http or https URL.`
          : normalized.reason,
      );
      return;
    }
    setErrorMessage(null);
    setOpening(true);
    const existingForUrl = windows.find((entry) => entry.url === normalized.url);
    const targetTabId =
      existingForUrl?.tabId ??
      (requestedTabId && !windows.some((entry) => entry.tabId === requestedTabId)
        ? requestedTabId
        : `preview-${randomUUID().slice(0, 8)}`);
    const opened = await bridge
      .open(targetTabId, normalized.url, null)
      .then((entry) => ({ ok: true as const, entry }))
      .catch((error: unknown) => ({
        ok: false as const,
        message: error instanceof Error ? error.message : gt`Could not open preview window.`,
      }));
    setOpening(false);
    if (!opened.ok) {
      setErrorMessage(opened.message);
      return;
    }
    setUrlDraft(opened.entry.url);
    rememberPreviewUrl(threadRef, opened.entry.url);
    await syncWindowList();
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void handleOpenUrl(urlDraft);
  };

  const handleReloadWindow = async (targetTabId: string) => {
    setErrorMessage(null);
    setBusyTabId(targetTabId);
    const failedMessage = await bridge
      .reload(targetTabId)
      .then(() => null)
      .catch((error: unknown) =>
        error instanceof Error ? error.message : gt`Could not reload preview window.`,
      );
    setBusyTabId(null);
    if (failedMessage !== null) {
      setErrorMessage(failedMessage);
      return;
    }
    await syncWindowList();
  };

  const handleCloseWindow = async (targetTabId: string) => {
    setErrorMessage(null);
    setBusyTabId(targetTabId);
    const failedMessage = await bridge
      .close(targetTabId)
      .then(() => null)
      .catch((error: unknown) =>
        error instanceof Error ? error.message : gt`Could not close preview window.`,
      );
    setBusyTabId(null);
    if (failedMessage !== null) {
      setErrorMessage(failedMessage);
      return;
    }
    await syncWindowList();
  };

  const handleCaptureErrors = async (entry: TauriPreviewWindowEntry) => {
    if (!onSendPrompt) return;
    setErrorMessage(null);
    setBusyTabId(entry.tabId);
    const snapshot = await bridge.getDiagnostics(entry.tabId).catch(() => null);
    setBusyTabId(null);
    const liveDiagnostics = snapshot ?? diagnosticsByTabId[entry.tabId] ?? null;
    if (snapshot !== null) {
      setDiagnosticsByTabId((current) => ({ ...current, [entry.tabId]: snapshot }));
    }
    const merged = mergePreviewDiagnostics({ liveDiagnostics });
    onSendPrompt(
      formatPreviewErrorFixPrompt({
        url: entry.url,
        title: null,
        consoleErrors: merged.consoleErrors,
        failedRequests: merged.failedRequests,
      }),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background" data-tauri-native-preview="true">
      <form
        onSubmit={handleFormSubmit}
        className="flex flex-wrap items-center gap-2 border-b border-border/60 p-3"
      >
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            value={urlDraft}
            onChange={(event) => setUrlDraft(event.currentTarget.value)}
            placeholder="http://localhost:3000"
            aria-label={gt`Preview URL`}
          />
        </div>
        <Button type="submit" size="sm" variant="default" disabled={opening}>
          <ExternalLinkIcon aria-hidden="true" />
          <T>Open Preview Window</T>
        </Button>
      </form>

      {configuredUrls && configuredUrls.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border/40 px-3 py-2">
          <span className="text-muted-foreground text-xs">
            <T>Detected:</T>
          </span>
          {configuredUrls.map((candidateUrl) => (
            <Button
              key={candidateUrl}
              type="button"
              size="xs"
              variant="outline"
              disabled={opening}
              onClick={() => void handleOpenUrl(candidateUrl)}
            >
              {candidateUrl}
            </Button>
          ))}
        </div>
      ) : null}

      {errorMessage ? (
        <div className="border-b border-destructive/20 bg-destructive/5 px-3 py-2 text-destructive text-xs">
          {errorMessage}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-foreground text-xs">
            <T>Active preview windows</T>
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={loadingList}
            aria-label={gt`Refresh preview windows`}
            onClick={() => void syncWindowList()}
          >
            <RefreshCwIcon aria-hidden="true" />
            <T>Refresh</T>
          </Button>
        </div>

        {windows.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border p-6 text-center">
            <p className="max-w-xs text-muted-foreground text-xs">
              <T>Open a URL to launch a native desktop preview window.</T>
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {windows.map((entry) => {
              const diagnostics = diagnosticsByTabId[entry.tabId];
              const errorCount = diagnostics
                ? countPreviewDiagnostics(diagnostics.consoleErrors, diagnostics.failedRequests)
                : 0;
              const isRowBusy = busyTabId === entry.tabId;
              return (
                <div
                  key={entry.tabId}
                  className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/25 p-2.5"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-mono text-foreground text-xs">
                      {entry.url}
                    </span>
                    <Badge variant="secondary" size="sm">
                      {entry.tabId}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={isRowBusy}
                      onClick={() => void handleReloadWindow(entry.tabId)}
                    >
                      <RefreshCwIcon aria-hidden="true" />
                      <T>Reload</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={isRowBusy}
                      onClick={() => void handleCloseWindow(entry.tabId)}
                    >
                      <XIcon aria-hidden="true" />
                      <T>Close</T>
                    </Button>
                    {onSendPrompt ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={isRowBusy}
                        onClick={() => void handleCaptureErrors(entry)}
                      >
                        <BugIcon aria-hidden="true" />
                        <T>Capture Preview Errors</T>
                        {errorCount > 0 ? (
                          <Badge variant="error" size="sm">
                            {errorCount > 99 ? "99+" : String(errorCount)}
                          </Badge>
                        ) : null}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function PreviewPanel({
  mode,
  threadRef,
  tabId,
  configuredUrls,
  visible,
  onSendAnnotation,
  onSendPrompt,
}: Props) {
  const available = usePreviewAvailable(threadRef.environmentId);
  const usesTauriNativePreview = useUsesTauriNativePreview(threadRef.environmentId);
  const tauriBridge = usesTauriNativePreview ? getTauriPreviewBridge() : null;
  const gt = useGT();
  const canOperatePreview = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  if (!canOperatePreview || !available) {
    return (
      <PreviewPanelShell mode={mode}>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <p className="max-w-sm text-sm text-muted-foreground">
            {canOperatePreview
              ? gt`Preview is only available in the Orbis desktop app.`
              : gt`Pair this client again with preview access to control browser previews.`}
          </p>
        </div>
      </PreviewPanelShell>
    );
  }

  if (usesTauriNativePreview && tauriBridge !== null) {
    return (
      <PreviewPanelShell mode={mode}>
        <TauriNativePreviewController
          threadRef={threadRef}
          {...(tabId !== undefined ? { tabId } : {})}
          configuredUrls={configuredUrls}
          {...(onSendPrompt ? { onSendPrompt } : {})}
          bridge={tauriBridge}
        />
      </PreviewPanelShell>
    );
  }

  return (
    <PreviewPanelShell mode={mode}>
      <PreviewView
        threadRef={threadRef}
        {...(tabId !== undefined ? { tabId } : {})}
        configuredUrls={configuredUrls}
        visible={visible}
        {...(onSendAnnotation ? { onSendAnnotation } : {})}
        {...(onSendPrompt ? { onSendPrompt } : {})}
      />
    </PreviewPanelShell>
  );
}
