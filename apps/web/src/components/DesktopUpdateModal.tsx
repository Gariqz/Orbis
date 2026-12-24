import type {
  DesktopBridge,
  DesktopUpdateActionResult,
  DesktopUpdateChecksumStatus,
  DesktopUpdateState,
} from "@t3tools/contracts";
import { msg, T, useGT, Var } from "gt-react";
import {
  AlertCircleIcon,
  ArrowUpCircleIcon,
  CheckCircle2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useState } from "react";

import { m } from "~/i18n/messages";
import { formatBytes } from "~/lib/formatBytes";
import { useDesktopUpdateState } from "~/state/desktopUpdate";
import {
  canCheckForUpdate,
  getDesktopUpdateActionError,
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
  installDesktopUpdate,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";
import { openDesktopUpdateReleaseNotes } from "./desktopUpdate.toast";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { toastManager } from "./ui/toast";

const MAX_SNOOZE_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_SNOOZE_HOURS = 24;
const OPEN_DESKTOP_UPDATE_MODAL_EVENT = "orbis:open-desktop-update-modal";

export interface OpenDesktopUpdateModalOptions {
  readonly checkIfIdle?: boolean;
}

export function openDesktopUpdateModal(options?: OpenDesktopUpdateModalOptions): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OpenDesktopUpdateModalOptions>(OPEN_DESKTOP_UPDATE_MODAL_EVENT, {
      detail: options ?? {},
    }),
  );
}

type DesktopUpdateBridge = Pick<
  DesktopBridge,
  | "checkForUpdate"
  | "downloadUpdate"
  | "installUpdate"
  | "onUpdateState"
  | "openExternal"
  | "downloadAndInstallUpdate"
  | "skipUpdateVersion"
  | "snoozeUpdate"
  | "onOpenUpdateModal"
>;

function getDesktopUpdateBridge(): DesktopUpdateBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge;
}

export function shouldShowFloatingUpdateBanner(
  state: DesktopUpdateState | null,
  nowMs: number = Date.now(),
): boolean {
  if (!state) return false;
  if (
    state.status !== "available" &&
    state.status !== "downloading" &&
    state.status !== "downloaded"
  ) {
    return false;
  }
  const availableVersion = state.availableVersion?.trim();
  if (!availableVersion) return false;
  const skippedVersion = state.skippedVersion?.trim();
  if (skippedVersion && skippedVersion === availableVersion) {
    return false;
  }
  const snoozedUntil = state.snoozedUntil?.trim();
  if (snoozedUntil) {
    const snoozedMs = Date.parse(snoozedUntil);
    if (Number.isFinite(snoozedMs) && snoozedMs > nowMs) {
      return false;
    }
  }
  return true;
}

export function formatUpdateBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  return formatBytes(bytes);
}

export function resolveDownloadPercent(
  state: Pick<
    DesktopUpdateState,
    "status" | "downloadPercent" | "downloadedBytes" | "assetSizeBytes"
  > | null,
): number {
  if (!state) return 0;
  if (typeof state.downloadPercent === "number" && Number.isFinite(state.downloadPercent)) {
    return Math.min(100, Math.max(0, state.downloadPercent));
  }
  if (
    typeof state.downloadedBytes === "number" &&
    typeof state.assetSizeBytes === "number" &&
    Number.isFinite(state.downloadedBytes) &&
    Number.isFinite(state.assetSizeBytes) &&
    state.assetSizeBytes > 0
  ) {
    return Math.min(100, Math.max(0, (state.downloadedBytes / state.assetSizeBytes) * 100));
  }
  if (state.status === "downloaded") return 100;
  return 0;
}

type InlineToken =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly href: string };

type MarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: ReadonlyArray<string> }
  | { readonly kind: "blockquote"; readonly text: string }
  | { readonly kind: "code"; readonly text: string };

function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function tokenizeInlineMarkdown(input: string): ReadonlyArray<InlineToken> {
  const tokens: Array<InlineToken> = [];
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\))/gu;
  let lastIndex = 0;
  for (const match of input.matchAll(pattern)) {
    const matchIndex = match.index ?? 0;
    if (matchIndex > lastIndex) {
      tokens.push({ kind: "text", text: input.slice(lastIndex, matchIndex) });
    }
    const raw = match[0];
    if (raw.startsWith("**") && raw.endsWith("**") && raw.length > 4) {
      tokens.push({ kind: "strong", text: raw.slice(2, -2) });
    } else if (raw.startsWith("`") && raw.endsWith("`") && raw.length > 2) {
      tokens.push({ kind: "code", text: raw.slice(1, -1) });
    } else if (raw.startsWith("[")) {
      const splitIndex = raw.indexOf("](");
      if (splitIndex > 1 && raw.endsWith(")")) {
        const label = raw.slice(1, splitIndex);
        const href = raw.slice(splitIndex + 2, -1);
        if (isSafeExternalUrl(href)) {
          tokens.push({ kind: "link", label, href });
        } else {
          tokens.push({ kind: "text", text: label });
        }
      } else {
        tokens.push({ kind: "text", text: raw });
      }
    } else {
      tokens.push({ kind: "text", text: raw });
    }
    lastIndex = matchIndex + raw.length;
  }
  if (lastIndex < input.length) {
    tokens.push({ kind: "text", text: input.slice(lastIndex) });
  }
  return tokens;
}

function parseReleaseNotesMarkdownBlocks(markdown: string): ReadonlyArray<MarkdownBlock> {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const blocks: Array<MarkdownBlock> = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();

    if (trimmed === "") {
      index += 1;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const codeLines: Array<string> = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({ kind: "code", text: codeLines.join("\n") });
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/u.exec(trimmed);
    if (headingMatch) {
      const hashes = headingMatch[1]?.length ?? 1;
      const level = Math.min(4, Math.max(1, hashes)) as 1 | 2 | 3 | 4;
      blocks.push({ kind: "heading", level, text: headingMatch[2] ?? "" });
      index += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: Array<string> = [];
      while (index < lines.length && (lines[index] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[index] ?? "").trim().replace(/^>\s?/u, ""));
        index += 1;
      }
      blocks.push({ kind: "blockquote", text: quoteLines.join(" ") });
      continue;
    }

    const unorderedMatch = /^[-*+]\s+(.+)$/u.exec(trimmed);
    if (unorderedMatch) {
      const items: Array<string> = [];
      while (index < lines.length) {
        const itemMatch = /^[-*+]\s+(.+)$/u.exec((lines[index] ?? "").trim());
        if (!itemMatch) break;
        items.push(itemMatch[1] ?? "");
        index += 1;
      }
      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }

    const orderedMatch = /^\d+\.\s+(.+)$/u.exec(trimmed);
    if (orderedMatch) {
      const items: Array<string> = [];
      while (index < lines.length) {
        const itemMatch = /^\d+\.\s+(.+)$/u.exec((lines[index] ?? "").trim());
        if (!itemMatch) break;
        items.push(itemMatch[1] ?? "");
        index += 1;
      }
      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }

    const paragraphLines: Array<string> = [];
    while (index < lines.length) {
      const current = (lines[index] ?? "").trim();
      if (
        current === "" ||
        current.startsWith("```") ||
        current.startsWith(">") ||
        /^(#{1,4})\s+/u.test(current) ||
        /^[-*+]\s+/u.test(current) ||
        /^\d+\.\s+/u.test(current)
      ) {
        break;
      }
      paragraphLines.push(current);
      index += 1;
    }
    if (paragraphLines.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraphLines.join(" ") });
    } else {
      index += 1;
    }
  }

  return blocks;
}

function keyOccurrences(items: ReadonlyArray<string>) {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const occurrence = counts.get(item) ?? 0;
    counts.set(item, occurrence + 1);
    return { item, key: JSON.stringify([item, occurrence]) };
  });
}

function renderInlineTokens(text: string, bridge: Pick<DesktopBridge, "openExternal"> | undefined) {
  const tokens = tokenizeInlineMarkdown(text);
  const counts = new Map<string, number>();
  return tokens.map((token) => {
    const signature =
      token.kind === "link"
        ? `${token.kind}:${token.label}:${token.href}`
        : `${token.kind}:${token.text}`;
    const occurrence = counts.get(signature) ?? 0;
    counts.set(signature, occurrence + 1);
    const key = `${signature}:${occurrence}`;
    if (token.kind === "strong") {
      return (
        <strong key={key} className="font-semibold text-foreground">
          {token.text}
        </strong>
      );
    }
    if (token.kind === "code") {
      return (
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-2xs text-foreground">
          {token.text}
        </code>
      );
    }
    if (token.kind === "link") {
      return (
        <a
          key={key}
          href={token.href}
          className="rounded-sm font-medium text-foreground underline underline-offset-2 outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={(event) => {
            event.preventDefault();
            void openDesktopUpdateReleaseNotes(bridge, token.href);
          }}
        >
          {token.label}
        </a>
      );
    }
    return <Fragment key={key}>{token.text}</Fragment>;
  });
}

function ReleaseNotesMarkdown({
  markdown,
  bridge,
}: {
  readonly markdown: string;
  readonly bridge: Pick<DesktopBridge, "openExternal"> | undefined;
}) {
  const blocks = parseReleaseNotesMarkdownBlocks(markdown);
  const blockCounts = new Map<string, number>();
  return (
    <div className="space-y-2.5 text-xs leading-5 text-muted-foreground">
      {blocks.map((block) => {
        const signature =
          block.kind === "list"
            ? `${block.kind}:${block.ordered}:${block.items.join("\n")}`
            : `${block.kind}:${block.text}`;
        const occurrence = blockCounts.get(signature) ?? 0;
        blockCounts.set(signature, occurrence + 1);
        const key = `${signature}:${occurrence}`;
        if (block.kind === "heading") {
          const headingClass =
            block.level === 1
              ? "text-sm font-semibold text-foreground"
              : block.level === 2
                ? "pt-1 text-xs font-semibold text-foreground"
                : "pt-0.5 text-xs font-medium text-foreground";
          return (
            <h4 key={key} className={headingClass}>
              {renderInlineTokens(block.text, bridge)}
            </h4>
          );
        }
        if (block.kind === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag
              key={key}
              className={
                block.ordered
                  ? "list-decimal space-y-1 pl-4 text-popover-foreground/90"
                  : "list-disc space-y-1 pl-4 text-popover-foreground/90"
              }
            >
              {keyOccurrences(block.items).map(({ item, key: itemKey }) => (
                <li key={itemKey} className="break-words">
                  {renderInlineTokens(item, bridge)}
                </li>
              ))}
            </ListTag>
          );
        }
        if (block.kind === "blockquote") {
          return (
            <blockquote
              key={key}
              className="border-l-2 border-border pl-3 italic text-muted-foreground"
            >
              {renderInlineTokens(block.text, bridge)}
            </blockquote>
          );
        }
        if (block.kind === "code") {
          return (
            <pre
              key={key}
              className="overflow-x-auto rounded-lg border border-border/60 bg-muted/60 p-2.5 font-mono text-2xs text-foreground"
            >
              <code>{block.text}</code>
            </pre>
          );
        }
        return (
          <p key={key} className="break-words text-popover-foreground/90">
            {renderInlineTokens(block.text, bridge)}
          </p>
        );
      })}
    </div>
  );
}

function ChecksumBadge({
  checksumStatus,
}: {
  readonly checksumStatus: DesktopUpdateChecksumStatus | null | undefined;
}) {
  if (checksumStatus === "verifying") {
    return (
      <Badge variant="info" size="sm">
        <ShieldCheckIcon aria-hidden />
        <T>Verifying SHA-256…</T>
      </Badge>
    );
  }
  if (checksumStatus === "verified") {
    return (
      <Badge variant="success" size="sm">
        <ShieldCheckIcon aria-hidden />
        <T>SHA-256 verified</T>
      </Badge>
    );
  }
  if (checksumStatus === "failed") {
    return (
      <Badge variant="error" size="sm">
        <ShieldAlertIcon aria-hidden />
        <T>Verification failed</T>
      </Badge>
    );
  }
  return null;
}

async function performUpdateAndInstall(
  bridge: DesktopUpdateBridge,
  state: DesktopUpdateState,
): Promise<{
  readonly nextState: DesktopUpdateState | null;
  readonly errorMessage: string | null;
}> {
  const action = resolveDesktopUpdateButtonAction(state);

  if (typeof bridge.downloadAndInstallUpdate === "function") {
    const result = await bridge.downloadAndInstallUpdate();
    return {
      nextState: result.state,
      errorMessage: getDesktopUpdateActionError(result),
    };
  }

  if (action === "install" || state.status === "downloaded") {
    const result = await installDesktopUpdate(
      bridge,
      getDesktopUpdateDownloadedVersion(state) ?? undefined,
    );
    return {
      nextState: result.state,
      errorMessage: getDesktopUpdateActionError(result),
    };
  }

  const downloadResult: DesktopUpdateActionResult = await bridge.downloadUpdate();
  const downloadError = getDesktopUpdateActionError(downloadResult);
  if (downloadError || !downloadResult.accepted) {
    return {
      nextState: downloadResult.state,
      errorMessage: downloadError,
    };
  }
  if (downloadResult.completed || downloadResult.state.status === "downloaded") {
    const installResult = await installDesktopUpdate(
      bridge,
      getDesktopUpdateDownloadedVersion(downloadResult.state) ?? undefined,
    );
    return {
      nextState: installResult.state,
      errorMessage: getDesktopUpdateActionError(installResult),
    };
  }
  return {
    nextState: downloadResult.state,
    errorMessage: null,
  };
}

export function DesktopUpdateModal() {
  const gt = useGT();
  const bridgeState = useDesktopUpdateState();
  const [overrideState, setOverrideState] = useState<{
    readonly fromBridge: DesktopUpdateState | null;
    readonly state: DesktopUpdateState;
  } | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const state =
    overrideState && overrideState.fromBridge === bridgeState ? overrideState.state : bridgeState;

  const applyNextState = (nextState: DesktopUpdateState | null) => {
    if (!nextState) return;
    setOverrideState({ fromBridge: bridgeState, state: nextState });
    setNowMs(Date.now());
  };

  const handleOpenModalEvent = useEffectEvent((options?: OpenDesktopUpdateModalOptions) => {
    setModalOpen(true);
    if (!options?.checkIfIdle) return;
    if (state && !state.enabled) return;
    const status = state?.status;
    if (status !== "idle" && status !== "up-to-date" && status !== "error") return;
    const currentBridge = getDesktopUpdateBridge();
    if (typeof currentBridge?.checkForUpdate !== "function" || actionBusy) return;
    setActionBusy(true);
    void currentBridge.checkForUpdate().then(
      (result) => {
        setActionBusy(false);
        applyNextState(result.state);
      },
      (error: unknown) => {
        setActionBusy(false);
        toastManager.add({
          type: "error",
          title: m(msg("Could not check for updates")),
          description: error instanceof Error ? error.message : m(msg("Update check failed.")),
        });
      },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to native and renderer "open update modal" events on mount.
  useEffect(() => {
    const onCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<OpenDesktopUpdateModalOptions | undefined>).detail;
      handleOpenModalEvent(detail);
    };
    window.addEventListener(OPEN_DESKTOP_UPDATE_MODAL_EVENT, onCustomEvent);
    const currentBridge = getDesktopUpdateBridge();
    const unsubscribeBridge =
      typeof currentBridge?.onOpenUpdateModal === "function"
        ? currentBridge.onOpenUpdateModal(() => {
            handleOpenModalEvent();
          })
        : undefined;
    return () => {
      window.removeEventListener(OPEN_DESKTOP_UPDATE_MODAL_EVENT, onCustomEvent);
      unsubscribeBridge?.();
    };
  }, []);

  const snoozedUntil = state?.snoozedUntil?.trim() ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Schedules a single one-shot wake-up when a 24h update snooze expires.
  useEffect(() => {
    if (!snoozedUntil) return;
    const snoozedMs = Date.parse(snoozedUntil);
    if (!Number.isFinite(snoozedMs)) return;
    const remainingMs = snoozedMs - Date.now();
    if (remainingMs <= 0) return;
    const timer = setTimeout(
      () => {
        setNowMs(Date.now());
      },
      Math.min(remainingMs, MAX_SNOOZE_TIMEOUT_MS),
    );
    return () => clearTimeout(timer);
  }, [snoozedUntil]);

  const bridge = getDesktopUpdateBridge();
  const targetVersion = state?.availableVersion?.trim() || state?.downloadedVersion?.trim() || null;
  const percent = resolveDownloadPercent(state);
  const roundedPercent = Math.round(percent);
  const isDownloading = state?.status === "downloading";
  const isDownloaded = state?.status === "downloaded";
  const showBanner = !modalOpen && shouldShowFloatingUpdateBanner(state, nowMs);

  const handleUpdateAndRestart = () => {
    if (!bridge || !state || actionBusy || isDownloading) return;
    setActionBusy(true);
    void performUpdateAndInstall(bridge, state).then(
      ({ nextState, errorMessage }) => {
        setActionBusy(false);
        applyNextState(nextState);
        if (errorMessage) {
          toastManager.add({
            type: "error",
            title: m(msg("Update failed")),
            description: errorMessage,
          });
        }
      },
      (error: unknown) => {
        setActionBusy(false);
        toastManager.add({
          type: "error",
          title: m(msg("Update failed")),
          description: error instanceof Error ? error.message : m(msg("Unable to install update.")),
        });
      },
    );
  };

  const handleCheckNow = () => {
    if (!bridge || actionBusy || !canCheckForUpdate(state)) return;
    setActionBusy(true);
    void bridge.checkForUpdate().then(
      (result) => {
        setActionBusy(false);
        applyNextState(result.state);
      },
      (error: unknown) => {
        setActionBusy(false);
        toastManager.add({
          type: "error",
          title: m(msg("Could not check for updates")),
          description: error instanceof Error ? error.message : m(msg("Update check failed.")),
        });
      },
    );
  };

  const handleSnooze = () => {
    if (!bridge || typeof bridge.snoozeUpdate !== "function" || actionBusy) return;
    setActionBusy(true);
    void bridge.snoozeUpdate(DEFAULT_SNOOZE_HOURS).then(
      (nextState) => {
        setActionBusy(false);
        applyNextState(nextState);
        setModalOpen(false);
      },
      (error: unknown) => {
        setActionBusy(false);
        toastManager.add({
          type: "error",
          title: m(msg("Could not snooze update")),
          description: error instanceof Error ? error.message : m(msg("Failed to snooze update.")),
        });
      },
    );
  };

  const handleSkipVersion = () => {
    if (!bridge || typeof bridge.skipUpdateVersion !== "function" || !targetVersion || actionBusy) {
      return;
    }
    setActionBusy(true);
    void bridge.skipUpdateVersion(targetVersion).then(
      (nextState) => {
        setActionBusy(false);
        applyNextState(nextState);
        setModalOpen(false);
      },
      (error: unknown) => {
        setActionBusy(false);
        toastManager.add({
          type: "error",
          title: m(msg("Could not skip version")),
          description: error instanceof Error ? error.message : m(msg("Failed to skip update.")),
        });
      },
    );
  };

  const handleRetry = () => {
    if (!state) return;
    if (state.errorContext === "check" || !targetVersion) {
      handleCheckNow();
      return;
    }
    handleUpdateAndRestart();
  };

  if (!bridge) return null;

  const releaseUrl =
    getDesktopUpdateReleaseUrl(targetVersion) ?? getDesktopUpdateReleaseHistoryUrl();
  const hasProgress = isDownloading || isDownloaded || state?.checksumStatus === "verifying";
  const hasError =
    state !== null &&
    (state.status === "error" || (state.message !== null && state.errorContext !== null));
  const hasActionableUpdate =
    state !== null &&
    targetVersion !== null &&
    (state.status === "available" ||
      state.status === "downloading" ||
      state.status === "downloaded" ||
      (state.status === "error" &&
        (state.errorContext === "download" || state.errorContext === "install")));
  const isChecking = state?.status === "checking" || (actionBusy && !hasActionableUpdate);
  const showProgressBytes =
    state?.downloadedBytes !== null &&
    state?.downloadedBytes !== undefined &&
    state?.assetSizeBytes !== null &&
    state?.assetSizeBytes !== undefined &&
    state.assetSizeBytes > 0;

  return (
    <>
      {showBanner && state && targetVersion ? (
        <section
          aria-label={gt`Application update`}
          className="fixed right-4 bottom-4 z-40 w-[min(24.5rem,calc(100vw-2rem))] rounded-xl border border-border/80 bg-popover/95 p-3.5 text-popover-foreground shadow-lg backdrop-blur-md [-webkit-app-region:no-drag]"
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              {isDownloaded ? (
                <CheckCircle2Icon className="size-4" aria-hidden />
              ) : isDownloading ? (
                <DownloadIcon className="size-4" aria-hidden />
              ) : (
                <ArrowUpCircleIcon className="size-4" aria-hidden />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-sm font-medium text-foreground">
                  {state.checksumStatus === "verifying" ? (
                    <T>
                      Verifying Orbis v<Var>{targetVersion}</Var>…
                    </T>
                  ) : isDownloading ? (
                    <T>
                      Downloading Orbis v<Var>{targetVersion}</Var> (<Var>{roundedPercent}</Var>%)
                    </T>
                  ) : isDownloaded ? (
                    <T>
                      Orbis v<Var>{targetVersion}</Var> ready to restart
                    </T>
                  ) : (
                    <T>
                      Orbis v<Var>{targetVersion}</Var> available
                    </T>
                  )}
                </p>
                {state.assetSizeBytes ? (
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    {formatUpdateBytes(state.assetSizeBytes)}
                  </span>
                ) : null}
              </div>

              <p className="text-xs text-muted-foreground">
                <span className="font-mono">v{state.currentVersion}</span>
                {" → "}
                <span className="font-mono">v{targetVersion}</span>
              </p>

              {isDownloading ? (
                <div className="pt-1">
                  <div
                    role="progressbar"
                    aria-label={gt`Update download progress`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={roundedPercent}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>
              ) : null}

              {state.message && state.errorContext ? (
                <p className="text-xs text-destructive-foreground">{state.message}</p>
              ) : null}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant="default"
                disabled={isDownloading || actionBusy}
                onClick={handleUpdateAndRestart}
              >
                {isDownloading ? <T>Downloading…</T> : <T>Update & restart</T>}
              </Button>
              <Button size="xs" variant="outline" onClick={() => setModalOpen(true)}>
                <T>View changelog</T>
              </Button>
            </div>
            <div className="flex items-center gap-1">
              {typeof bridge.snoozeUpdate === "function" ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={actionBusy}
                  onClick={handleSnooze}
                >
                  <T>Later (24h)</T>
                </Button>
              ) : null}
              {typeof bridge.skipUpdateVersion === "function" ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={actionBusy}
                  onClick={handleSkipVersion}
                >
                  <T>Skip</T>
                </Button>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogPopup className="sm:max-w-xl">
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2 pr-8">
              <DialogTitle>
                {targetVersion ? (
                  <T>
                    Orbis v<Var>{targetVersion}</Var>
                  </T>
                ) : (
                  <T>Orbis updates</T>
                )}
              </DialogTitle>
              <ChecksumBadge checksumStatus={state?.checksumStatus} />
            </div>
            <DialogDescription>
              {state ? (
                <span className="inline-flex flex-wrap items-center gap-2">
                  {targetVersion ? (
                    <span className="font-mono text-xs">
                      v{state.currentVersion} → v{targetVersion}
                    </span>
                  ) : (
                    <span className="font-mono text-xs">v{state.currentVersion}</span>
                  )}
                  {state.assetSizeBytes ? (
                    <>
                      <span aria-hidden>·</span>
                      <span>{formatUpdateBytes(state.assetSizeBytes)}</span>
                    </>
                  ) : null}
                </span>
              ) : (
                <T>Check for the latest Orbis desktop release.</T>
              )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            {hasError && state ? (
              <Alert variant="error" size="compact">
                <AlertCircleIcon aria-hidden />
                <AlertTitle>
                  <T>Update failed</T>
                </AlertTitle>
                <AlertDescription>
                  {state.message ?? gt`An error occurred while updating Orbis.`}
                </AlertDescription>
                {state.canRetry ? (
                  <AlertAction>
                    <Button size="xs" variant="outline" disabled={actionBusy} onClick={handleRetry}>
                      <T>Retry</T>
                    </Button>
                  </AlertAction>
                ) : null}
              </Alert>
            ) : null}

            {hasProgress && state ? (
              <div className="space-y-1.5 rounded-xl border border-border/70 bg-muted/35 p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">
                    {state.checksumStatus === "verifying" ? (
                      <T>Verifying SHA-256…</T>
                    ) : isDownloaded ? (
                      <T>Ready to install and restart</T>
                    ) : (
                      <T>Downloading update…</T>
                    )}
                  </span>
                  <span className="font-mono text-muted-foreground">{roundedPercent}%</span>
                </div>
                <div
                  role="progressbar"
                  aria-label={gt`Update download progress`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={roundedPercent}
                  className="h-2 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                {showProgressBytes ? (
                  <p className="font-mono text-2xs text-muted-foreground">
                    {formatUpdateBytes(state.downloadedBytes)} /{" "}
                    {formatUpdateBytes(state.assetSizeBytes)}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <T>Release notes</T>
                </h3>
                <a
                  href={releaseUrl}
                  className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground underline-offset-2 outline-none transition-colors hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={(event) => {
                    event.preventDefault();
                    void openDesktopUpdateReleaseNotes(bridge, releaseUrl);
                  }}
                >
                  <T>View on GitHub</T>
                  <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
                </a>
              </div>

              {state?.releaseNotesMarkdown?.trim() ? (
                <div className="rounded-xl border border-border/60 bg-background/50 p-3.5">
                  <ReleaseNotesMarkdown markdown={state.releaseNotesMarkdown} bridge={bridge} />
                </div>
              ) : state && state.releaseNotes.length > 0 ? (
                <div className="space-y-3 rounded-xl border border-border/60 bg-background/50 p-3.5 text-xs leading-5 text-popover-foreground/90">
                  {state.releaseNotes.map((note) => (
                    <section key={note.version} className="space-y-1.5">
                      <h4 className="font-semibold text-foreground">v{note.version}</h4>
                      {note.intro ? <p className="text-muted-foreground">{note.intro}</p> : null}
                      {note.items.length > 0 ? (
                        <ul className="list-disc space-y-1 pl-4">
                          {keyOccurrences(note.items).map(({ item, key }) => (
                            <li key={key} className="break-words">
                              {renderInlineTokens(item, bridge)}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {note.footer ? (
                        <p className="font-medium text-foreground">{note.footer}</p>
                      ) : null}
                    </section>
                  ))}
                </div>
              ) : (
                <p className="rounded-xl border border-border/60 bg-background/40 p-3.5 text-xs text-muted-foreground">
                  {isChecking ? (
                    <T>Checking GitHub Releases for updates…</T>
                  ) : state?.status === "up-to-date" ? (
                    <T>You are running the latest version of Orbis.</T>
                  ) : targetVersion ? (
                    <T>No release notes were included with this release.</T>
                  ) : (
                    <T>Check for updates to view release notes for the latest Orbis version.</T>
                  )}
                </p>
              )}
            </div>
          </DialogPanel>

          <DialogFooter className="sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {hasActionableUpdate && typeof bridge.snoozeUpdate === "function" ? (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  disabled={actionBusy}
                  onClick={handleSnooze}
                >
                  <T>Remind in 24h</T>
                </Button>
              ) : null}
              {hasActionableUpdate &&
              targetVersion &&
              state?.skippedVersion?.trim() !== targetVersion &&
              typeof bridge.skipUpdateVersion === "function" ? (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  disabled={actionBusy}
                  onClick={handleSkipVersion}
                >
                  <T>Skip version</T>
                </Button>
              ) : null}
            </div>

            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <DialogClose render={<Button size="sm" variant="outline" />}>
                <T>Close</T>
              </DialogClose>
              {hasActionableUpdate ? (
                <DialogAction
                  size="sm"
                  variant="default"
                  disabled={isDownloading || actionBusy}
                  onClick={handleUpdateAndRestart}
                >
                  {isDownloading ? <T>Downloading…</T> : <T>Update & restart</T>}
                </DialogAction>
              ) : (
                <DialogAction
                  size="sm"
                  variant="default"
                  disabled={actionBusy || !canCheckForUpdate(state)}
                  onClick={handleCheckNow}
                >
                  <RefreshCwIcon aria-hidden />
                  {isChecking ? <T>Checking…</T> : <T>Check now</T>}
                </DialogAction>
              )}
            </div>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
