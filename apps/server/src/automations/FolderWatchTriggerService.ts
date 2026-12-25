// @effect-diagnostics nodeBuiltinImport:off -- Uses native node:fs watch with zero external dependencies for folder triggers.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { AutomationFlowError } from "@t3tools/contracts";
import { validateFolderWatchPath } from "@t3tools/shared/automationFlows";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const DEFAULT_DEBOUNCE_MS = 1_500;

export interface FolderWatchFileEvent {
  readonly flowId: string;
  readonly folderPath: string;
  readonly filePath: string;
  readonly fileName: string;
  readonly eventType: string;
}

export interface FolderWatchEntry {
  readonly flowId: string;
  readonly folderPath: string;
  readonly fileExtensions?: ReadonlyArray<string> | undefined;
  readonly debounceMs?: number | undefined;
  readonly ignoreMissingDir?: boolean | undefined;
  readonly onFileEvent: (event: FolderWatchFileEvent) => Effect.Effect<void>;
}

interface ActiveWatcher {
  readonly signature: string;
  readonly watcher: NodeFS.FSWatcher;
  readonly debounceTimers: Map<string, ReturnType<typeof setTimeout>>;
}

function expandHomePrefix(normalizedPath: string): string {
  if (normalizedPath === "~") {
    return NodeOS.homedir();
  }
  if (normalizedPath.startsWith("~/")) {
    return NodePath.join(NodeOS.homedir(), normalizedPath.slice(2));
  }
  return normalizedPath;
}

function normalizeExtensionFilter(
  extensions: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (!extensions || extensions.length === 0) {
    return [];
  }
  const normalized: string[] = [];
  for (const raw of extensions) {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length === 0) continue;
    normalized.push(trimmed.startsWith(".") ? trimmed : `.${trimmed}`);
  }
  return normalized;
}

function matchesExtensionFilter(
  fileName: string,
  allowedExtensions: ReadonlyArray<string>,
): boolean {
  if (allowedExtensions.length === 0) {
    return true;
  }
  const ext = NodePath.extname(fileName).toLowerCase();
  return ext.length > 0 && allowedExtensions.includes(ext);
}

function validateAndResolveFolderPath(
  rawPath: string,
):
  | { readonly ok: true; readonly resolvedPath: string }
  | { readonly ok: false; readonly reason: string } {
  const initialValidation = validateFolderWatchPath(rawPath);
  if (!initialValidation.ok) {
    return initialValidation;
  }
  const expanded = expandHomePrefix(initialValidation.normalized);
  const resolved = NodePath.resolve(expanded);
  const resolvedValidation = validateFolderWatchPath(resolved);
  if (!resolvedValidation.ok) {
    return resolvedValidation;
  }
  return { ok: true, resolvedPath: resolved };
}

export class FolderWatchTriggerService extends Context.Service<
  FolderWatchTriggerService,
  {
    readonly syncWatches: (
      entries: ReadonlyArray<FolderWatchEntry>,
    ) => Effect.Effect<void, AutomationFlowError>;
    readonly closeAll: Effect.Effect<void>;
    readonly activeWatchCount: Effect.Effect<number>;
  }
>()("t3/automations/FolderWatchTriggerService") {}

const make = Effect.fn("FolderWatchTriggerService.make")(function* () {
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const activeWatchers = new Map<string, ActiveWatcher>();
  let closed = false;

  const closeWatcherEntry = (flowId: string, active: ActiveWatcher) => {
    for (const timer of active.debounceTimers.values()) {
      clearTimeout(timer);
    }
    active.debounceTimers.clear();
    try {
      active.watcher.close();
    } catch {
      // Ignore close errors on already-closed fs.watch handles.
    }
    activeWatchers.delete(flowId);
  };

  const closeAll: FolderWatchTriggerService["Service"]["closeAll"] = Effect.sync(() => {
    closed = true;
    for (const [flowId, active] of Array.from(activeWatchers.entries())) {
      closeWatcherEntry(flowId, active);
    }
  });

  yield* Effect.addFinalizer(() => closeAll);

  const syncWatches: FolderWatchTriggerService["Service"]["syncWatches"] = Effect.fn(
    "FolderWatchTriggerService.syncWatches",
  )(function* (entries) {
    if (closed) {
      return;
    }

    const validatedEntries: Array<{
      readonly entry: FolderWatchEntry;
      readonly resolvedPath: string;
      readonly normalizedExts: ReadonlyArray<string>;
      readonly debounceMs: number;
      readonly signature: string;
    }> = [];

    for (const entry of entries) {
      const checked = validateAndResolveFolderPath(entry.folderPath);
      if (!checked.ok) {
        return yield* new AutomationFlowError({
          message: checked.reason,
        });
      }
      const normalizedExts = normalizeExtensionFilter(entry.fileExtensions);
      const debounceMs = Math.max(0, Math.round(entry.debounceMs ?? DEFAULT_DEBOUNCE_MS));
      const signature = `${checked.resolvedPath}\0${normalizedExts.join(",")}\0${debounceMs}`;
      validatedEntries.push({
        entry,
        resolvedPath: checked.resolvedPath,
        normalizedExts,
        debounceMs,
        signature,
      });
    }

    const desiredIds = new Set(validatedEntries.map((item) => item.entry.flowId));
    for (const [existingFlowId, active] of Array.from(activeWatchers.entries())) {
      if (!desiredIds.has(existingFlowId)) {
        closeWatcherEntry(existingFlowId, active);
      }
    }

    for (const item of validatedEntries) {
      const existing = activeWatchers.get(item.entry.flowId);
      if (existing !== undefined) {
        if (existing.signature === item.signature) {
          continue;
        }
        closeWatcherEntry(item.entry.flowId, existing);
      }

      const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

      const watchResult = yield* Effect.try({
        try: () =>
          NodeFS.watch(item.resolvedPath, { persistent: false }, (eventType, rawFilename) => {
            if (closed) return;
            const fileName =
              typeof rawFilename === "string"
                ? rawFilename
                : rawFilename !== null && rawFilename !== undefined
                  ? Buffer.from(rawFilename).toString("utf8")
                  : "";
            if (fileName.length === 0) return;
            if (!matchesExtensionFilter(fileName, item.normalizedExts)) return;

            const fullFilePath = NodePath.join(item.resolvedPath, fileName);
            const prevTimer = debounceTimers.get(fileName);
            if (prevTimer !== undefined) {
              clearTimeout(prevTimer);
            }

            // @effect-diagnostics-next-line globalTimers:off -- Per-file debounce timer inside native fs.watch callback.
            const timer = setTimeout(() => {
              debounceTimers.delete(fileName);
              if (closed) return;
              if (!NodeFS.existsSync(fullFilePath)) return;
              runFork(
                item.entry
                  .onFileEvent({
                    flowId: item.entry.flowId,
                    folderPath: item.resolvedPath,
                    filePath: fullFilePath,
                    fileName,
                    eventType,
                  })
                  .pipe(Effect.ignoreCause),
              );
            }, item.debounceMs);
            timer.unref?.();
            debounceTimers.set(fileName, timer);
          }),
        catch: (error) =>
          new AutomationFlowError({
            message: `Failed to watch folder '${item.resolvedPath}': ${error instanceof Error ? error.message : String(error)}`,
            cause: error,
          }),
      }).pipe(Effect.result);

      if (watchResult._tag === "Failure") {
        const error = watchResult.failure;
        if (item.entry.ignoreMissingDir) {
          yield* Effect.logWarning(
            "Skipped folder_watch trigger for missing or unreadable folder",
            {
              flowId: item.entry.flowId,
              folderPath: item.resolvedPath,
              error: error.message,
            },
          );
          continue;
        }
        return yield* error;
      }

      const watcher = watchResult.success;

      watcher.on("error", () => {
        // Keep watcher map clean if the underlying directory disappears at runtime.
        const current = activeWatchers.get(item.entry.flowId);
        if (current && current.watcher === watcher) {
          closeWatcherEntry(item.entry.flowId, current);
        }
      });

      activeWatchers.set(item.entry.flowId, {
        signature: item.signature,
        watcher,
        debounceTimers,
      });
    }
  });

  const activeWatchCount: FolderWatchTriggerService["Service"]["activeWatchCount"] = Effect.sync(
    () => activeWatchers.size,
  );

  return FolderWatchTriggerService.of({
    syncWatches,
    closeAll,
    activeWatchCount,
  });
});

export const layer = Layer.effect(FolderWatchTriggerService, make());
