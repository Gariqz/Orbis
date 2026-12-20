import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const DEFAULT_MAX_CHARS = 6_000;
const MAX_SOURCE_FILES = 1_000;
const MAX_FILE_BYTES = 128n * 1024n;

const SKIPPED_DIRS = new Set(["node_modules", ".git", "dist", "target", ".repos"]);

const TS_JS_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);
const SOURCE_EXTENSIONS = new Set([...TS_JS_EXTENSIONS, ".rs", ".py"]);

const TS_EXPORT_RE =
  /^\s*export\s+(?:default\s+)?(?:async\s+)?(function|class|const|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/;
const TS_IMPORT_FROM_RE = /\b(?:import|export)\b[^"'\n]*?\bfrom\s*["'](\.[^"'\n]+)["']/g;
const TS_SIDE_EFFECT_IMPORT_RE = /^\s*import\s*["'](\.[^"'\n]+)["']/;
const TS_DYNAMIC_IMPORT_RE = /\b(?:import|require)\s*\(\s*["'](\.[^"'\n]+)["']\s*\)/g;

const RUST_PUB_RE =
  /^\s*pub(?:\s*\([^)]*\))?\s+(?:async\s+)?(fn|struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/;
const RUST_MOD_RE = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/;
const RUST_USE_RE = /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?use\s+((?:crate|super|self)::[A-Za-z0-9_:]+)/;

const PYTHON_TOP_LEVEL_RE = /^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/;
const PYTHON_REL_IMPORT_RE = /^\s*from\s+(\.+[A-Za-z0-9_.]*)\s+import\s+([^\n#]+)/;

export interface RepoMapSymbol {
  readonly name: string;
  readonly kind: string;
}

export interface ExtractedSymbolsAndImports {
  readonly symbols: ReadonlyArray<RepoMapSymbol>;
  readonly imports: ReadonlyArray<string>;
}

export interface RepoMapInput {
  readonly workspaceRoot: string;
  readonly maxChars?: number | undefined;
}

export interface RepoMapResult {
  readonly workspaceRoot: string;
  readonly map: string;
  readonly fileCount: number;
  readonly truncated: boolean;
  readonly cachedFiles: number;
  readonly parsedFiles: number;
}

export class RepoMapWorkspaceError extends Schema.TaggedError<RepoMapWorkspaceError>()(
  "RepoMapWorkspaceError",
  {
    workspaceRoot: Schema.String,
    reason: Schema.Literals(["missing", "not_directory", "scan_failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "missing":
        return `Workspace root does not exist: ${this.workspaceRoot}`;
      case "not_directory":
        return `Workspace root is not a directory: ${this.workspaceRoot}`;
      case "scan_failed":
        return `Failed to scan workspace root: ${this.workspaceRoot}`;
    }
  }
}

export class RepoMapService extends Context.Service<
  RepoMapService,
  {
    readonly getRepoMap: (
      input: RepoMapInput,
    ) => Effect.Effect<RepoMapResult, RepoMapWorkspaceError>;
    readonly invalidate: (workspaceRoot?: string) => Effect.Effect<void>;
  }
>()("t3/workspace/RepoMapService") {}

interface CachedFileEntry {
  readonly relativePath: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly symbols: ReadonlyArray<RepoMapSymbol>;
  readonly imports: ReadonlyArray<string>;
}

interface WorkspaceScanCache {
  readonly files: Map<string, CachedFileEntry>;
}

interface RankedRepoFile {
  readonly relativePath: string;
  readonly inboundImports: number;
  readonly symbols: ReadonlyArray<RepoMapSymbol>;
}

function normalizeExtension(filePathOrExt: string): string {
  const trimmed = filePathOrExt.trim().toLowerCase();
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = lastSlash === -1 ? trimmed : trimmed.slice(lastSlash + 1);
  const dotIndex = base.lastIndexOf(".");
  if (dotIndex === -1) {
    return `.${base}`;
  }
  return base.slice(dotIndex);
}

function pushUniqueSymbol(
  out: Array<RepoMapSymbol>,
  seen: Set<string>,
  kind: string,
  name: string,
): void {
  const key = `${kind}:${name}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ name, kind });
}

function pushUniqueImport(out: Array<string>, seen: Set<string>, specifier: string): void {
  const trimmed = specifier.trim();
  if (trimmed.length === 0 || seen.has(trimmed)) return;
  seen.add(trimmed);
  out.push(trimmed);
}

/**
 * Extracts exported symbols and relative import specifiers from TS/JS, Rust, or Python source text.
 */
export function extractExportedSymbolsAndImports(
  source: string,
  filePathOrExt: string,
): ExtractedSymbolsAndImports {
  const ext = normalizeExtension(filePathOrExt);
  if (!SOURCE_EXTENSIONS.has(ext)) {
    return { symbols: [], imports: [] };
  }

  const symbols: Array<RepoMapSymbol> = [];
  const seenSymbols = new Set<string>();
  const imports: Array<string> = [];
  const seenImports = new Set<string>();
  const lines = source.split(/\r?\n/);

  if (TS_JS_EXTENSIONS.has(ext)) {
    let inBlockComment = false;
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (inBlockComment) {
        if (trimmed.includes("*/")) {
          inBlockComment = false;
        }
        continue;
      }
      if (trimmed.startsWith("/*")) {
        if (!trimmed.includes("*/")) {
          inBlockComment = true;
        }
        continue;
      }
      if (trimmed.startsWith("//") || trimmed.length === 0) {
        continue;
      }

      const exportMatch = TS_EXPORT_RE.exec(rawLine);
      if (exportMatch) {
        pushUniqueSymbol(symbols, seenSymbols, exportMatch[1]!, exportMatch[2]!);
      }

      const sideEffectMatch = TS_SIDE_EFFECT_IMPORT_RE.exec(rawLine);
      if (sideEffectMatch) {
        pushUniqueImport(imports, seenImports, sideEffectMatch[1]!);
      }

      for (const match of rawLine.matchAll(TS_IMPORT_FROM_RE)) {
        if (match[1]) pushUniqueImport(imports, seenImports, match[1]);
      }
      for (const match of rawLine.matchAll(TS_DYNAMIC_IMPORT_RE)) {
        if (match[1]) pushUniqueImport(imports, seenImports, match[1]);
      }
    }
    return { symbols, imports };
  }

  if (ext === ".rs") {
    let inBlockComment = false;
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (inBlockComment) {
        if (trimmed.includes("*/")) {
          inBlockComment = false;
        }
        continue;
      }
      if (trimmed.startsWith("/*")) {
        if (!trimmed.includes("*/")) {
          inBlockComment = true;
        }
        continue;
      }
      if (trimmed.startsWith("//") || trimmed.length === 0) {
        continue;
      }

      const pubMatch = RUST_PUB_RE.exec(rawLine);
      if (pubMatch) {
        pushUniqueSymbol(symbols, seenSymbols, pubMatch[1]!, pubMatch[2]!);
      }

      const modMatch = RUST_MOD_RE.exec(rawLine);
      if (modMatch) {
        pushUniqueImport(imports, seenImports, `./${modMatch[1]!}`);
      }

      const useMatch = RUST_USE_RE.exec(rawLine);
      if (useMatch) {
        pushUniqueImport(imports, seenImports, useMatch[1]!);
      }
    }
    return { symbols, imports };
  }

  // Python (.py): only column-0 top-level `def` / `class` definitions.
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("#") || trimmed.length === 0) {
      continue;
    }

    const pyMatch = PYTHON_TOP_LEVEL_RE.exec(rawLine);
    if (pyMatch) {
      pushUniqueSymbol(symbols, seenSymbols, pyMatch[1]!, pyMatch[2]!);
    }

    const relImportMatch = PYTHON_REL_IMPORT_RE.exec(rawLine);
    if (relImportMatch) {
      const modulePart = relImportMatch[1]!;
      const importedNames = relImportMatch[2]!;
      if (/^\.+$/.test(modulePart)) {
        for (const item of importedNames.split(",")) {
          const name = item
            .trim()
            .split(/\s+as\s+/)[0]
            ?.trim();
          if (name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
            pushUniqueImport(imports, seenImports, `${modulePart}${name}`);
          }
        }
      } else {
        pushUniqueImport(imports, seenImports, modulePart);
      }
    }
  }

  return { symbols, imports };
}

function normalizePosixSegments(baseDir: string, relativeSpecifier: string): string | null {
  const parts = baseDir.length > 0 ? baseDir.split("/") : [];
  for (const segment of relativeSpecifier.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  return parts.join("/");
}

function resolveImportCandidates(
  importerRelPath: string,
  specifier: string,
): ReadonlyArray<string> {
  const slashIndex = importerRelPath.lastIndexOf("/");
  const baseDir = slashIndex === -1 ? "" : importerRelPath.slice(0, slashIndex);
  const ext = normalizeExtension(importerRelPath);

  if (ext === ".py" && specifier.startsWith(".")) {
    const dotMatch = /^(\.+)(.*)$/.exec(specifier);
    if (!dotMatch) return [];
    const upLevels = dotMatch[1]!.length - 1;
    const prefix = upLevels > 0 ? `${"../".repeat(upLevels)}` : "./";
    const modPath = dotMatch[2]!.replaceAll(".", "/");
    const resolved = normalizePosixSegments(baseDir, `${prefix}${modPath}`);
    if (resolved === null) return [];
    return resolved.length === 0 ? ["__init__.py"] : [`${resolved}.py`, `${resolved}/__init__.py`];
  }

  if (ext === ".rs" && !specifier.startsWith(".")) {
    if (specifier.startsWith("crate::")) {
      const segments = specifier.slice("crate::".length).split("::").filter(Boolean);
      const candidates: Array<string> = [];
      for (let len = segments.length; len >= 1; len -= 1) {
        const sub = segments.slice(0, len).join("/");
        candidates.push(`src/${sub}.rs`, `src/${sub}/mod.rs`, `${sub}.rs`, `${sub}/mod.rs`);
      }
      return candidates;
    }
    if (specifier.startsWith("super::") || specifier.startsWith("self::")) {
      const isSuper = specifier.startsWith("super::");
      const rest = specifier.slice(isSuper ? "super::".length : "self::".length);
      const segments = rest.split("::").filter(Boolean);
      const prefix = isSuper ? "../" : "./";
      const candidates: Array<string> = [];
      for (let len = segments.length; len >= 1; len -= 1) {
        const resolved = normalizePosixSegments(
          baseDir,
          `${prefix}${segments.slice(0, len).join("/")}`,
        );
        if (resolved !== null) {
          candidates.push(`${resolved}.rs`, `${resolved}/mod.rs`);
        }
      }
      return candidates;
    }
    return [];
  }

  if (!specifier.startsWith(".")) {
    return [];
  }

  const resolved = normalizePosixSegments(baseDir, specifier);
  if (resolved === null || resolved.length === 0) {
    return [];
  }

  const candidates: Array<string> = [resolved];
  if (resolved.endsWith(".js")) {
    const stem = resolved.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  } else if (resolved.endsWith(".jsx")) {
    const stem = resolved.slice(0, -4);
    candidates.push(`${stem}.tsx`);
  } else if (resolved.endsWith(".mjs")) {
    const stem = resolved.slice(0, -4);
    candidates.push(`${stem}.ts`);
  }

  for (const candidateExt of SOURCE_EXTENSIONS) {
    candidates.push(`${resolved}${candidateExt}`, `${resolved}/index${candidateExt}`);
  }
  if (ext === ".rs") {
    candidates.push(`${resolved}.rs`, `${resolved}/mod.rs`);
  }
  if (ext === ".py") {
    candidates.push(`${resolved}.py`, `${resolved}/__init__.py`);
  }

  return candidates;
}

function rankFilesByInboundImports(
  entries: ReadonlyArray<CachedFileEntry>,
): ReadonlyArray<RankedRepoFile> {
  const knownFiles = new Set(entries.map((entry) => entry.relativePath));
  const inboundCounts = new Map<string, number>();

  for (const entry of entries) {
    const targetsFromThisFile = new Set<string>();
    for (const specifier of entry.imports) {
      for (const candidate of resolveImportCandidates(entry.relativePath, specifier)) {
        if (candidate !== entry.relativePath && knownFiles.has(candidate)) {
          targetsFromThisFile.add(candidate);
          break;
        }
      }
    }
    for (const target of targetsFromThisFile) {
      inboundCounts.set(target, (inboundCounts.get(target) ?? 0) + 1);
    }
  }

  return entries
    .map((entry) => ({
      relativePath: entry.relativePath,
      inboundImports: inboundCounts.get(entry.relativePath) ?? 0,
      symbols: entry.symbols,
    }))
    .toSorted((a, b) => {
      if (b.inboundImports !== a.inboundImports) {
        return b.inboundImports - a.inboundImports;
      }
      if (b.symbols.length !== a.symbols.length) {
        return b.symbols.length - a.symbols.length;
      }
      return a.relativePath.localeCompare(b.relativePath);
    });
}

function formatRepoMapText(
  ranked: ReadonlyArray<RankedRepoFile>,
  maxChars: number,
  scanTruncated: boolean,
): { readonly map: string; readonly truncated: boolean } {
  if (maxChars <= 0 || ranked.length === 0) {
    return { map: "", truncated: scanTruncated || ranked.length > 0 };
  }

  const lines: Array<string> = [];
  let currentLength = 0;
  let truncated = scanTruncated;

  for (const entry of ranked) {
    const importBadge = entry.inboundImports > 0 ? ` (${entry.inboundImports})` : "";
    const symbolText =
      entry.symbols.length > 0
        ? `: ${entry.symbols.map((sym) => `${sym.kind} ${sym.name}`).join(", ")}`
        : "";
    const line = `${entry.relativePath}${importBadge}${symbolText}`;
    const separatorLength = lines.length === 0 ? 0 : 1;

    if (currentLength + separatorLength + line.length <= maxChars) {
      lines.push(line);
      currentLength += separatorLength + line.length;
      continue;
    }

    if (lines.length === 0) {
      const clipped = maxChars >= 4 ? `${line.slice(0, maxChars - 3)}...` : line.slice(0, maxChars);
      lines.push(clipped);
    }
    truncated = true;
    break;
  }

  const map = lines.join("\n").slice(0, maxChars);
  return { map, truncated };
}

function clampMaxChars(maxChars: number | undefined): number {
  if (maxChars === undefined || !Number.isFinite(maxChars)) {
    return DEFAULT_MAX_CHARS;
  }
  return Math.max(0, Math.min(DEFAULT_MAX_CHARS, Math.trunc(maxChars)));
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceCaches = new Map<string, WorkspaceScanCache>();

  const validateWorkspaceRoot = Effect.fn("RepoMapService.validateWorkspaceRoot")(function* (
    rawRoot: string,
  ) {
    const trimmed = rawRoot.trim();
    if (trimmed.length === 0) {
      return yield* new RepoMapWorkspaceError({
        workspaceRoot: rawRoot,
        reason: "missing",
      });
    }
    const normalizedRoot = path.resolve(trimmed);
    const rootInfo = yield* fs.stat(normalizedRoot).pipe(
      Effect.matchEffect({
        onFailure: (cause) =>
          cause.reason._tag === "NotFound"
            ? Effect.fail(
                new RepoMapWorkspaceError({
                  workspaceRoot: normalizedRoot,
                  reason: "missing",
                  cause,
                }),
              )
            : Effect.fail(
                new RepoMapWorkspaceError({
                  workspaceRoot: normalizedRoot,
                  reason: "scan_failed",
                  cause,
                }),
              ),
        onSuccess: Effect.succeed,
      }),
    );
    if (rootInfo.type !== "Directory") {
      return yield* new RepoMapWorkspaceError({
        workspaceRoot: normalizedRoot,
        reason: "not_directory",
      });
    }
    return normalizedRoot;
  });

  const getRepoMap: RepoMapService["Service"]["getRepoMap"] = Effect.fn(
    "RepoMapService.getRepoMap",
  )(function* (input) {
    const normalizedRoot = yield* validateWorkspaceRoot(input.workspaceRoot);
    const effectiveMaxChars = clampMaxChars(input.maxChars);

    const previousCache = workspaceCaches.get(normalizedRoot);
    const nextFiles = new Map<string, CachedFileEntry>();
    const queue: Array<string> = [""];
    let scannedCount = 0;
    let scanTruncated = false;
    let cachedFiles = 0;
    let parsedFiles = 0;

    while (queue.length > 0 && scannedCount < MAX_SOURCE_FILES) {
      const relDir = queue.shift()!;
      const absDir = relDir.length === 0 ? normalizedRoot : path.join(normalizedRoot, relDir);
      const entries = yield* fs.readDirectory(absDir).pipe(Effect.orElseSucceed(() => null));
      if (entries === null) {
        continue;
      }

      const sortedEntries = [...entries].toSorted((a, b) => a.localeCompare(b));
      for (const entryName of sortedEntries) {
        if (scannedCount >= MAX_SOURCE_FILES) {
          scanTruncated = true;
          break;
        }

        const nextRel = relDir.length === 0 ? entryName : path.join(relDir, entryName);
        const nextAbs = path.join(normalizedRoot, nextRel);

        // Strictly check lstat so symlinks (files or directories) are never followed.
        const info = yield* fs.lstat(nextAbs).pipe(Effect.orElseSucceed(() => null));
        if (info === null || info.type === "SymbolicLink") {
          continue;
        }

        if (info.type === "Directory") {
          if (!SKIPPED_DIRS.has(entryName)) {
            queue.push(nextRel);
          }
          continue;
        }

        if (info.type !== "File") {
          continue;
        }

        const ext = normalizeExtension(entryName);
        if (!SOURCE_EXTENSIONS.has(ext)) {
          continue;
        }

        const sizeBigInt = ByteSize.toBigInt(info.size);
        if (sizeBigInt > MAX_FILE_BYTES) {
          continue;
        }

        scannedCount += 1;
        const relativePosix = nextRel.split(path.sep).join("/");
        const sizeBytes = Number(sizeBigInt);
        const mtimeMs = Option.match(info.mtime, {
          onNone: () => 0,
          onSome: (date) => date.getTime(),
        });

        const cached = previousCache?.files.get(relativePosix);
        if (cached !== undefined && cached.mtimeMs === mtimeMs && cached.sizeBytes === sizeBytes) {
          nextFiles.set(relativePosix, cached);
          cachedFiles += 1;
          continue;
        }

        const content = yield* fs.readFileString(nextAbs).pipe(Effect.orElseSucceed(() => null));
        if (content === null) {
          continue;
        }

        const extracted = extractExportedSymbolsAndImports(content, ext);
        nextFiles.set(relativePosix, {
          relativePath: relativePosix,
          mtimeMs,
          sizeBytes,
          symbols: extracted.symbols,
          imports: extracted.imports,
        });
        parsedFiles += 1;
      }
    }

    if (queue.length > 0 && scannedCount >= MAX_SOURCE_FILES) {
      scanTruncated = true;
    }

    workspaceCaches.set(normalizedRoot, { files: nextFiles });

    const fileEntries = Array.from(nextFiles.values());
    const ranked = rankFilesByInboundImports(fileEntries);
    const formatted = formatRepoMapText(ranked, effectiveMaxChars, scanTruncated);

    return {
      workspaceRoot: normalizedRoot,
      map: formatted.map,
      fileCount: fileEntries.length,
      truncated: formatted.truncated,
      cachedFiles,
      parsedFiles,
    };
  });

  const invalidate: RepoMapService["Service"]["invalidate"] = (workspaceRoot) =>
    Effect.sync(() => {
      if (workspaceRoot === undefined) {
        workspaceCaches.clear();
        return;
      }
      workspaceCaches.delete(path.resolve(workspaceRoot.trim()));
    }).pipe(Effect.withSpan("RepoMapService.invalidate"));

  return RepoMapService.of({
    getRepoMap,
    invalidate,
  });
});

export const layer = Layer.effect(RepoMapService, make);
