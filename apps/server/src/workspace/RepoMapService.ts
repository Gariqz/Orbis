// @effect-diagnostics-next-line nodeBuiltinImport:off -- Computes synchronous SHA-256 content hashes for incremental file cache validation.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const DEFAULT_MAX_CHARS = 6_000;
const MAX_FILE_BYTES = 128n * 1024n;
const MAX_SIGNATURE_CHARS = 160;
const MAX_TSCONFIG_EXTENDS_DEPTH = 5;

const SKIPPED_DIRS = new Set(["node_modules", ".git", "dist", "target", ".repos"]);

const TS_JS_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cjs", ".cts"]);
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

const CALL_IGNORED_IDENTIFIERS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "throw",
  "typeof",
  "await",
  "yield",
  "import",
  "require",
  "function",
  "super",
  "this",
  "class",
  "sizeof",
  "def",
  "lambda",
  "print",
]);

export interface RepoMapSymbol {
  readonly name: string;
  readonly kind: string;
}

export interface ExtractedSymbolsAndImports {
  readonly symbols: ReadonlyArray<RepoMapSymbol>;
  readonly imports: ReadonlyArray<string>;
}

export interface RepoSymbolEntry {
  readonly name: string;
  readonly kind: string;
  readonly exported: boolean;
  readonly line: number;
  readonly signature: string;
}

export type RepoSymbolEdgeKind = "import" | "reexport" | "call";

export interface RepoSymbolEdge {
  readonly fromPath: string;
  readonly fromSymbol: string;
  readonly toPath: string;
  readonly toSymbol: string;
  readonly edgeKind: RepoSymbolEdgeKind;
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

export interface RepoMapSubgraphInput {
  readonly workspaceRoot: string;
  readonly symbol?: string | undefined;
  readonly filePath?: string | undefined;
  readonly depth?: number | undefined;
  readonly maxNodes?: number | undefined;
}

export interface RepoMapSubgraphNode {
  readonly filePath: string;
  readonly language: string;
  readonly distance: number;
  readonly symbols: ReadonlyArray<RepoSymbolEntry>;
}

export interface RepoMapSubgraphResult {
  readonly workspaceRoot: string;
  readonly nodes: ReadonlyArray<RepoMapSubgraphNode>;
  readonly edges: ReadonlyArray<RepoSymbolEdge>;
  readonly truncated: boolean;
}

export interface RepoMapImpactRadiusInput {
  readonly workspaceRoot: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly changedSymbols?: ReadonlyArray<string> | undefined;
  readonly maxDepth?: number | undefined;
  readonly maxFiles?: number | undefined;
}

export interface RepoMapAffectedFile {
  readonly filePath: string;
  readonly distance: number;
  readonly edgeKinds: ReadonlyArray<string>;
  readonly matchedSymbols: ReadonlyArray<string>;
  readonly via: string;
}

export interface RepoMapSuggestedTestFile {
  readonly filePath: string;
  readonly reason: "direct_dependent" | "transitive_dependent" | "naming_match";
  readonly distance: number;
}

export interface RepoMapImpactRadiusResult {
  readonly workspaceRoot: string;
  readonly seedFiles: ReadonlyArray<string>;
  readonly affectedFiles: ReadonlyArray<RepoMapAffectedFile>;
  readonly suggestedTestFiles: ReadonlyArray<RepoMapSuggestedTestFile>;
  readonly totalAffected: number;
  readonly truncated: boolean;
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
    readonly querySubgraph: (
      input: RepoMapSubgraphInput,
    ) => Effect.Effect<RepoMapSubgraphResult, RepoMapWorkspaceError>;
    readonly computeImpactRadius: (
      input: RepoMapImpactRadiusInput,
    ) => Effect.Effect<RepoMapImpactRadiusResult, RepoMapWorkspaceError>;
    readonly invalidate: (workspaceRoot?: string) => Effect.Effect<void>;
  }
>()("t3/workspace/RepoMapService") {}

interface RawImportBinding {
  readonly localName: string;
  readonly importedName: string;
}

interface RawImportRef {
  readonly specifier: string;
  readonly edgeKind: "import" | "reexport";
  readonly importedSymbols: ReadonlyArray<RawImportBinding>;
  readonly namespaceAlias?: string | undefined;
}

interface RawCallRef {
  readonly fromSymbol: string;
  readonly calleeName: string;
  readonly qualifier?: string | undefined;
}

interface ExtractedFileGraph {
  readonly language: string;
  readonly symbols: ReadonlyArray<RepoSymbolEntry>;
  readonly rawImports: ReadonlyArray<RawImportRef>;
  readonly rawCalls: ReadonlyArray<RawCallRef>;
}

interface CachedFileEntry {
  readonly relativePath: string;
  readonly language: string;
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  readonly contentHash: string;
  readonly symbols: ReadonlyArray<RepoSymbolEntry>;
  readonly rawImports: ReadonlyArray<RawImportRef>;
  readonly rawCalls: ReadonlyArray<RawCallRef>;
  readonly resolvedEdges: ReadonlyArray<RepoSymbolEdge>;
}

interface TsConfigEntry {
  readonly dirRel: string;
  readonly baseUrlRel: string | null;
  readonly paths: Readonly<Record<string, ReadonlyArray<string>>>;
}

interface WorkspaceScanCache {
  readonly files: Map<string, CachedFileEntry>;
  readonly tsConfigs: Map<string, TsConfigEntry>;
}

interface RankedRepoFile {
  readonly relativePath: string;
  readonly inboundImports: number;
  readonly symbols: ReadonlyArray<RepoMapSymbol>;
}

interface TsNode {
  readonly kind: number;
  readonly pos: number;
  readonly end: number;
  readonly modifiers?: ReadonlyArray<{ readonly kind: number }> | undefined;
  readonly name?: { readonly text?: string; readonly getText?: () => string } | undefined;
  readonly text?: string | undefined;
  readonly declarationList?:
    | {
        readonly flags: number;
        readonly declarations: ReadonlyArray<TsNode>;
      }
    | undefined;
  readonly moduleSpecifier?: { readonly text?: string } | undefined;
  readonly importClause?:
    | {
        readonly name?: { readonly text?: string } | undefined;
        readonly namedBindings?: TsNode | undefined;
      }
    | undefined;
  readonly exportClause?: TsNode | undefined;
  readonly elements?:
    | ReadonlyArray<{
        readonly name: { readonly text?: string };
        readonly propertyName?: { readonly text?: string } | undefined;
      }>
    | undefined;
  readonly members?: ReadonlyArray<TsNode> | undefined;
  readonly expression?: TsNode | undefined;
  readonly arguments?: ReadonlyArray<TsNode> | undefined;
  readonly initializer?: TsNode | undefined;
  readonly body?: TsNode | undefined;
}

interface TsSourceFile extends TsNode {
  readonly statements: ReadonlyArray<TsNode>;
  readonly getLineAndCharacterOfPosition: (pos: number) => {
    readonly line: number;
    readonly character: number;
  };
}

interface TsCompiler {
  readonly ScriptTarget: { readonly Latest: number };
  readonly NodeFlags: { readonly Const: number; readonly Let: number };
  readonly SyntaxKind: Readonly<Record<string, number>>;
  readonly createSourceFile: (
    fileName: string,
    sourceText: string,
    languageVersion: number,
    setParentNodes?: boolean,
  ) => TsSourceFile;
  readonly forEachChild: (node: TsNode, cb: (child: TsNode) => void) => void;
}

const serverRequire = NodeModule.createRequire(import.meta.url);
let cachedTsCompiler: TsCompiler | null | undefined;

function loadTypeScriptCompiler(): TsCompiler | null {
  if (cachedTsCompiler !== undefined) {
    return cachedTsCompiler;
  }
  try {
    const loaded = serverRequire("typescript") as TsCompiler | undefined;
    if (
      loaded !== undefined &&
      typeof loaded.createSourceFile === "function" &&
      typeof loaded.forEachChild === "function" &&
      loaded.SyntaxKind !== undefined
    ) {
      cachedTsCompiler = loaded;
      return loaded;
    }
  } catch {
    // TypeScript compiler is optional in server runtime; fall back cleanly.
  }
  cachedTsCompiler = null;
  return null;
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

function detectLanguage(ext: string): string {
  if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") return "typescript";
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs") return "javascript";
  if (ext === ".rs") return "rust";
  if (ext === ".py") return "python";
  return "unknown";
}

function computeSha256(content: string): string {
  return NodeCrypto.createHash("sha256").update(content).digest("hex");
}

function formatSignature(raw: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (cleaned.length <= MAX_SIGNATURE_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_SIGNATURE_CHARS - 3)}...`;
}

function countLineAtOffset(source: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, source.length);
  for (let i = 0; i < limit; i += 1) {
    if (source.charCodeAt(i) === 10) {
      line += 1;
    }
  }
  return line;
}

function sliceLine(source: string, offset: number): string {
  const lineStart = source.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
  const nextNewline = source.indexOf("\n", offset);
  const lineEnd = nextNewline === -1 ? source.length : nextNewline;
  return source.slice(lineStart, lineEnd);
}

function extractHeaderSignature(source: string, offset: number): string {
  const chunk = source.slice(offset, offset + 240);
  const braceIdx = chunk.indexOf("{");
  const semiIdx = chunk.indexOf(";");
  const eqArrowIdx = chunk.indexOf("=>");
  let stop = chunk.indexOf("\n");
  if (stop === -1) stop = chunk.length;
  for (const candidate of [braceIdx, semiIdx]) {
    if (candidate !== -1 && candidate < stop) {
      stop = candidate;
    }
  }
  if (eqArrowIdx !== -1 && eqArrowIdx + 2 <= chunk.length && eqArrowIdx < braceIdx) {
    const lineEnd = chunk.indexOf("\n");
    stop = lineEnd === -1 ? chunk.length : Math.min(lineEnd, eqArrowIdx + 2);
  }
  return formatSignature(chunk.slice(0, stop));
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

function pushRichSymbol(
  out: Array<RepoSymbolEntry>,
  seen: Set<string>,
  entry: RepoSymbolEntry,
): void {
  const key = `${entry.kind}:${entry.name}:${entry.line}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push(entry);
}

/**
 * Replaces comment interiors and string literal interiors with spaces while keeping newlines
 * and string quotes intact so character offsets match `source` 1:1.
 */
function sanitizeCodeForScan(
  source: string,
  options: {
    readonly slashComments: boolean;
    readonly hashComments: boolean;
    readonly backticks: boolean;
    readonly tripleQuotes: boolean;
    readonly nestedBlockComments: boolean;
  },
): string {
  const out = Array.from(source);
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i]!;
    const next = i + 1 < len ? source[i + 1] : "";

    if (options.slashComments && ch === "/" && next === "/") {
      out[i] = " ";
      out[i + 1] = " ";
      i += 2;
      while (i < len && source[i] !== "\n") {
        out[i] = " ";
        i += 1;
      }
      continue;
    }

    if (options.slashComments && ch === "/" && next === "*") {
      out[i] = " ";
      out[i + 1] = " ";
      i += 2;
      let depth = 1;
      while (i < len && depth > 0) {
        if (options.nestedBlockComments && source[i] === "/" && source[i + 1] === "*") {
          out[i] = " ";
          out[i + 1] = " ";
          depth += 1;
          i += 2;
          continue;
        }
        if (source[i] === "*" && source[i + 1] === "/") {
          out[i] = " ";
          out[i + 1] = " ";
          depth -= 1;
          i += 2;
          continue;
        }
        if (source[i] !== "\n") {
          out[i] = " ";
        }
        i += 1;
      }
      continue;
    }

    if (options.hashComments && ch === "#") {
      out[i] = " ";
      i += 1;
      while (i < len && source[i] !== "\n") {
        out[i] = " ";
        i += 1;
      }
      continue;
    }

    if (
      options.tripleQuotes &&
      ((ch === '"' && source.slice(i, i + 3) === '"""') ||
        (ch === "'" && source.slice(i, i + 3) === "'''"))
    ) {
      const delim = source.slice(i, i + 3);
      out[i] = " ";
      out[i + 1] = " ";
      out[i + 2] = " ";
      i += 3;
      while (i < len) {
        if (source[i] === "\\" && i + 1 < len) {
          if (source[i] !== "\n") out[i] = " ";
          if (source[i + 1] !== "\n") out[i + 1] = " ";
          i += 2;
          continue;
        }
        if (source.slice(i, i + 3) === delim) {
          out[i] = " ";
          out[i + 1] = " ";
          out[i + 2] = " ";
          i += 3;
          break;
        }
        if (source[i] !== "\n") {
          out[i] = " ";
        }
        i += 1;
      }
      continue;
    }

    if (ch === '"' || ch === "'" || (options.backticks && ch === "`")) {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (source[i] === "\\" && i + 1 < len) {
          if (source[i] !== "\n") out[i] = " ";
          if (source[i + 1] !== "\n") out[i + 1] = " ";
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        if (source[i] !== "\n") {
          out[i] = " ";
        }
        i += 1;
      }
      continue;
    }

    i += 1;
  }

  return out.join("");
}

function parseTsNamedList(clause: string): ReadonlyArray<RawImportBinding> {
  const result: Array<RawImportBinding> = [];
  for (const part of clause.split(",")) {
    const cleaned = part.replace(/\btype\s+/g, "").trim();
    if (cleaned.length === 0) continue;
    const asParts = cleaned.split(/\s+as\s+/);
    const importedName = asParts[0]?.trim() ?? "";
    const localName = (asParts[1] ?? importedName).trim();
    if (/^[A-Za-z_$][\w$]*$/.test(importedName) && /^[A-Za-z_$][\w$]*$/.test(localName)) {
      result.push({ localName, importedName });
    }
  }
  return result;
}

function parseTsImportClause(clause: string): {
  readonly importedSymbols: ReadonlyArray<RawImportBinding>;
  readonly namespaceAlias?: string | undefined;
} {
  const trimmed = clause.replace(/^\s*type\s+/, "").trim();
  const importedSymbols: Array<RawImportBinding> = [];
  let namespaceAlias: string | undefined;

  const braceMatch = /\{([\s\S]*?)\}/.exec(trimmed);
  if (braceMatch) {
    importedSymbols.push(...parseTsNamedList(braceMatch[1]!));
  }

  const withoutBraces = trimmed.replace(/\{[\s\S]*?\}/g, "").trim();
  for (const segment of withoutBraces.split(",")) {
    const item = segment.trim();
    if (item.length === 0) continue;
    const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(item);
    if (nsMatch) {
      namespaceAlias = nsMatch[1];
      continue;
    }
    if (/^[A-Za-z_$][\w$]*$/.test(item)) {
      importedSymbols.push({ localName: item, importedName: "default" });
    }
  }

  return { importedSymbols, namespaceAlias };
}

function findMatchingBrace(sanitized: string, openBraceIndex: number): number {
  let depth = 0;
  for (let i = openBraceIndex; i < sanitized.length; i += 1) {
    const ch = sanitized[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return sanitized.length - 1;
}

function extractCallsFromBlock(
  blockText: string,
  fromSymbol: string,
  out: Array<RawCallRef>,
): void {
  const seen = new Set<string>();
  const callRe = /\b([A-Za-z_$][\w$]*)(?:\s*\.\s*([A-Za-z_$][\w$]*))?\s*\(/g;
  for (const match of blockText.matchAll(callRe)) {
    const first = match[1]!;
    const second = match[2];
    if (second !== undefined) {
      if (CALL_IGNORED_IDENTIFIERS.has(second)) continue;
      const key = `${fromSymbol}:${first}.${second}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ fromSymbol, qualifier: first, calleeName: second });
    } else {
      if (CALL_IGNORED_IDENTIFIERS.has(first)) continue;
      const key = `${fromSymbol}:${first}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ fromSymbol, calleeName: first });
    }
  }
}

function extractTsWithCompiler(
  ts: TsCompiler,
  source: string,
  filePathOrExt: string,
  language: string,
): ExtractedFileGraph {
  const sf = ts.createSourceFile(filePathOrExt, source, ts.ScriptTarget.Latest, true);
  const sk = ts.SyntaxKind;
  const symbols: Array<RepoSymbolEntry> = [];
  const seenSymbols = new Set<string>();
  const rawImports: Array<RawImportRef> = [];
  const rawCalls: Array<RawCallRef> = [];
  const exportedNames = new Set<string>();

  const hasModifier = (node: TsNode, modifierKind: number | undefined): boolean =>
    modifierKind !== undefined &&
    (node.modifiers?.some((mod) => mod.kind === modifierKind) ?? false);

  const lineOf = (node: TsNode): number => {
    const trimmedOffset = source.slice(node.pos, node.end).search(/\S/);
    const pos = trimmedOffset === -1 ? node.pos : node.pos + trimmedOffset;
    return sf.getLineAndCharacterOfPosition(pos).line + 1;
  };

  const sigOf = (node: TsNode): string => {
    const trimmedOffset = source.slice(node.pos, node.end).search(/\S/);
    const pos = trimmedOffset === -1 ? node.pos : node.pos + trimmedOffset;
    return extractHeaderSignature(source, pos);
  };

  const collectCalls = (node: TsNode, enclosingSymbol: string) => {
    const visit = (cur: TsNode) => {
      if (cur.kind === sk.CallExpression) {
        const expr = cur.expression;
        if (expr !== undefined) {
          const firstArg = cur.arguments?.[0];
          if (
            expr.kind === sk.ImportKeyword &&
            firstArg !== undefined &&
            firstArg.kind === sk.StringLiteral
          ) {
            const spec = firstArg.text;
            if (spec) {
              rawImports.push({ specifier: spec, edgeKind: "import", importedSymbols: [] });
            }
          } else if (
            expr.kind === sk.Identifier &&
            expr.text === "require" &&
            firstArg !== undefined &&
            firstArg.kind === sk.StringLiteral
          ) {
            const spec = firstArg.text;
            if (spec) {
              rawImports.push({ specifier: spec, edgeKind: "import", importedSymbols: [] });
            }
          } else if (expr.kind === sk.Identifier && expr.text) {
            if (!CALL_IGNORED_IDENTIFIERS.has(expr.text)) {
              rawCalls.push({ fromSymbol: enclosingSymbol, calleeName: expr.text });
            }
          } else if (
            expr.kind === sk.PropertyAccessExpression &&
            expr.name?.text &&
            !CALL_IGNORED_IDENTIFIERS.has(expr.name.text)
          ) {
            rawCalls.push({
              fromSymbol: enclosingSymbol,
              qualifier: expr.expression?.text,
              calleeName: expr.name.text,
            });
          }
        }
      } else if (
        cur.kind === sk.NewExpression &&
        cur.expression !== undefined &&
        cur.expression.kind === sk.Identifier
      ) {
        const name = cur.expression.text;
        if (name && !CALL_IGNORED_IDENTIFIERS.has(name)) {
          rawCalls.push({ fromSymbol: enclosingSymbol, calleeName: name });
        }
      }
      ts.forEachChild(cur, visit);
    };
    ts.forEachChild(node, visit);
  };

  for (const stmt of sf.statements) {
    const isExported = hasModifier(stmt, sk.ExportKeyword);
    if (stmt.kind === sk.ImportDeclaration) {
      const specifier = stmt.moduleSpecifier?.text?.trim();
      if (!specifier) continue;
      const bindings: Array<RawImportBinding> = [];
      let namespaceAlias: string | undefined;
      const clause = stmt.importClause;
      if (clause?.name?.text) {
        bindings.push({ localName: clause.name.text, importedName: "default" });
      }
      const nb = clause?.namedBindings;
      if (nb !== undefined) {
        if (nb.kind === sk.NamespaceImport && nb.name?.text) {
          namespaceAlias = nb.name.text;
        } else if (nb.kind === sk.NamedImports && nb.elements !== undefined) {
          for (const el of nb.elements) {
            const localName = el.name.text;
            const importedName = el.propertyName?.text ?? localName;
            if (localName && importedName) {
              bindings.push({ localName, importedName });
            }
          }
        }
      }
      rawImports.push({
        specifier,
        edgeKind: "import",
        importedSymbols: bindings,
        namespaceAlias,
      });
      continue;
    }

    if (stmt.kind === sk.ExportDeclaration) {
      const specifier = stmt.moduleSpecifier?.text?.trim();
      if (specifier) {
        const bindings: Array<RawImportBinding> = [];
        if (stmt.exportClause?.elements !== undefined) {
          for (const el of stmt.exportClause.elements) {
            const exportedName = el.name.text;
            const importedName = el.propertyName?.text ?? exportedName;
            if (exportedName && importedName) {
              bindings.push({ localName: exportedName, importedName });
            }
          }
        }
        rawImports.push({
          specifier,
          edgeKind: "reexport",
          importedSymbols: bindings,
        });
      } else if (stmt.exportClause?.elements !== undefined) {
        for (const el of stmt.exportClause.elements) {
          const localName = el.propertyName?.text ?? el.name.text;
          if (localName) exportedNames.add(localName);
        }
      }
      continue;
    }

    if (
      stmt.kind === sk.ExportAssignment &&
      stmt.expression !== undefined &&
      stmt.expression.kind === sk.Identifier
    ) {
      if (stmt.expression.text) exportedNames.add(stmt.expression.text);
      continue;
    }

    if (stmt.kind === sk.FunctionDeclaration) {
      const name = stmt.name?.text;
      if (name) {
        pushRichSymbol(symbols, seenSymbols, {
          name,
          kind: "function",
          exported: isExported,
          line: lineOf(stmt),
          signature: sigOf(stmt),
        });
        collectCalls(stmt, name);
      }
      continue;
    }

    if (stmt.kind === sk.ClassDeclaration) {
      const className = stmt.name?.text;
      if (className) {
        pushRichSymbol(symbols, seenSymbols, {
          name: className,
          kind: "class",
          exported: isExported,
          line: lineOf(stmt),
          signature: sigOf(stmt),
        });
        for (const member of stmt.members ?? []) {
          if (member.kind === sk.MethodDeclaration && member.name?.text) {
            const methodFullName = `${className}.${member.name.text}`;
            pushRichSymbol(symbols, seenSymbols, {
              name: methodFullName,
              kind: "method",
              exported: false,
              line: lineOf(member),
              signature: sigOf(member),
            });
            collectCalls(member, methodFullName);
          } else {
            collectCalls(member, className);
          }
        }
      }
      continue;
    }

    if (stmt.kind === sk.VariableStatement && stmt.declarationList !== undefined) {
      const isLet = (stmt.declarationList.flags & ts.NodeFlags.Let) !== 0;
      const kind = isLet ? "let" : "const";
      for (const decl of stmt.declarationList.declarations) {
        const name = decl.name?.text;
        if (name) {
          pushRichSymbol(symbols, seenSymbols, {
            name,
            kind,
            exported: isExported,
            line: lineOf(decl),
            signature: sigOf(stmt),
          });
          collectCalls(decl, name);
        }
      }
      continue;
    }

    if (stmt.kind === sk.TypeAliasDeclaration && stmt.name?.text) {
      pushRichSymbol(symbols, seenSymbols, {
        name: stmt.name.text,
        kind: "type",
        exported: isExported,
        line: lineOf(stmt),
        signature: sigOf(stmt),
      });
      continue;
    }

    if (stmt.kind === sk.InterfaceDeclaration && stmt.name?.text) {
      pushRichSymbol(symbols, seenSymbols, {
        name: stmt.name.text,
        kind: "interface",
        exported: isExported,
        line: lineOf(stmt),
        signature: sigOf(stmt),
      });
      continue;
    }

    if (stmt.kind === sk.EnumDeclaration && stmt.name?.text) {
      pushRichSymbol(symbols, seenSymbols, {
        name: stmt.name.text,
        kind: "enum",
        exported: isExported,
        line: lineOf(stmt),
        signature: sigOf(stmt),
      });
      continue;
    }

    collectCalls(stmt, "<module>");
  }

  const finalSymbols =
    exportedNames.size === 0
      ? symbols
      : symbols.map((sym) => (exportedNames.has(sym.name) ? { ...sym, exported: true } : sym));

  return { language, symbols: finalSymbols, rawImports, rawCalls };
}

function extractTsWithFallback(source: string, language: string): ExtractedFileGraph {
  const sanitized = sanitizeCodeForScan(source, {
    slashComments: true,
    hashComments: false,
    backticks: true,
    tripleQuotes: false,
    nestedBlockComments: false,
  });

  const symbols: Array<RepoSymbolEntry> = [];
  const seenSymbols = new Set<string>();
  const rawImports: Array<RawImportRef> = [];
  const rawCalls: Array<RawCallRef> = [];
  const exportedNames = new Set<string>();

  const importFromRe = /\bimport\s+([\s\S]*?)\s+from\s*(["'])\s*\2/g;
  for (const match of sanitized.matchAll(importFromRe)) {
    const quoteIdx = match[0].lastIndexOf(match[2]!);
    const openQuoteOffset = match.index + match[0].indexOf(match[2]!);
    const closeQuoteOffset = match.index + quoteIdx;
    const specifier = source.slice(openQuoteOffset + 1, closeQuoteOffset).trim();
    if (specifier.length === 0) continue;
    const fromOffset = match.index + match[0].lastIndexOf("from");
    const clause = parseTsImportClause(source.slice(match.index + "import".length, fromOffset));
    rawImports.push({
      specifier,
      edgeKind: "import",
      importedSymbols: clause.importedSymbols,
      namespaceAlias: clause.namespaceAlias,
    });
  }

  const sideEffectRe = /(?:^|[;\n])\s*import\s*(["'])\s*\1/g;
  for (const match of sanitized.matchAll(sideEffectRe)) {
    const quote = match[1]!;
    const openIdx = match.index + match[0].indexOf(quote);
    const closeIdx = match.index + match[0].lastIndexOf(quote);
    const specifier = source.slice(openIdx + 1, closeIdx).trim();
    if (specifier.length > 0) {
      rawImports.push({ specifier, edgeKind: "import", importedSymbols: [] });
    }
  }

  const exportFromRe = /\bexport\s+(?:type\s+)?(\*|\{[\s\S]*?\})\s+from\s*(["'])\s*\2/g;
  for (const match of sanitized.matchAll(exportFromRe)) {
    const quote = match[2]!;
    const openIdx = match.index + match[0].indexOf(quote);
    const closeIdx = match.index + match[0].lastIndexOf(quote);
    const specifier = source.slice(openIdx + 1, closeIdx).trim();
    if (specifier.length === 0) continue;
    const clauseRaw = match[1]!;
    const importedSymbols = clauseRaw.startsWith("{")
      ? parseTsNamedList(clauseRaw.slice(1, -1))
      : [];
    rawImports.push({
      specifier,
      edgeKind: "reexport",
      importedSymbols,
    });
  }

  const dynamicImportRe = /\b(?:import|require)\s*\(\s*(["'])\s*\1\s*\)/g;
  for (const match of sanitized.matchAll(dynamicImportRe)) {
    const quote = match[1]!;
    const openIdx = match.index + match[0].indexOf(quote);
    const closeIdx = match.index + match[0].lastIndexOf(quote);
    const specifier = source.slice(openIdx + 1, closeIdx).trim();
    if (specifier.length > 0) {
      rawImports.push({ specifier, edgeKind: "import", importedSymbols: [] });
    }
  }

  const exportListRe = /(?:^|[;\n])\s*export\s*(?:type\s*)?\{([^}]+)\}/g;
  for (const match of sanitized.matchAll(exportListRe)) {
    const tail = sanitized.slice(match.index + match[0].length).trimStart();
    if (tail.startsWith("from")) continue;
    for (const binding of parseTsNamedList(match[1]!)) {
      exportedNames.add(binding.importedName);
    }
  }

  const exportDefaultIdRe = /(?:^|[;\n])\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*(?:;|\n|$)/g;
  for (const match of sanitized.matchAll(exportDefaultIdRe)) {
    const id = match[1]!;
    if (id !== "function" && id !== "class" && id !== "async" && id !== "abstract") {
      exportedNames.add(id);
    }
  }

  // Scan top-level (depth 0) declarations and extract body calls.
  let depth = 0;
  let i = 0;
  const lines = sanitized.split("\n");
  let offset = 0;
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const sanitizedLine = lines[lineIdx]!;
    const rawLine = sliceLine(source, offset);
    if (depth === 0) {
      const declMatch =
        /^\s*(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function|class|const|let|var|type|interface|enum)\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
          sanitizedLine,
        );
      if (declMatch) {
        const exported = declMatch[1] !== undefined;
        const rawKind = declMatch[2]!;
        const kind = rawKind === "var" ? "const" : rawKind;
        const name = declMatch[3]!;
        const line = lineIdx + 1;
        const signature = extractHeaderSignature(source, offset);
        pushRichSymbol(symbols, seenSymbols, {
          name,
          kind,
          exported,
          line,
          signature,
        });

        const openBraceOffset = sanitized.indexOf("{", offset);
        const lineEndOffset = offset + sanitizedLine.length;
        if (
          (kind === "function" || kind === "const" || kind === "let" || kind === "class") &&
          openBraceOffset !== -1 &&
          openBraceOffset <= lineEndOffset + 120
        ) {
          const closeOffset = findMatchingBrace(sanitized, openBraceOffset);
          const bodySlice = sanitized.slice(openBraceOffset, closeOffset + 1);
          if (kind === "class") {
            const methodRe =
              /^\s*(?:public|private|protected|static|async|\s)*([A-Za-z_$][\w$]*)\s*\(/gm;
            for (const m of bodySlice.matchAll(methodRe)) {
              const methodName = m[1]!;
              if (methodName === "constructor" || CALL_IGNORED_IDENTIFIERS.has(methodName))
                continue;
              const methodStart = openBraceOffset + m.index;
              const methodBrace = sanitized.indexOf("{", methodStart);
              if (methodBrace !== -1 && methodBrace < closeOffset) {
                const methodEnd = findMatchingBrace(sanitized, methodBrace);
                const methodFull = `${name}.${methodName}`;
                pushRichSymbol(symbols, seenSymbols, {
                  name: methodFull,
                  kind: "method",
                  exported: false,
                  line: countLineAtOffset(source, methodStart),
                  signature: extractHeaderSignature(source, methodStart),
                });
                extractCallsFromBlock(
                  sanitized.slice(methodBrace, methodEnd + 1),
                  methodFull,
                  rawCalls,
                );
              }
            }
          } else {
            extractCallsFromBlock(bodySlice, name, rawCalls);
          }
        }
      } else {
        void rawLine;
      }
    }

    for (let j = 0; j < sanitizedLine.length; j += 1) {
      const ch = sanitizedLine[j];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    offset += sanitizedLine.length + 1;
    i = lineIdx;
  }
  void i;

  const finalSymbols =
    exportedNames.size === 0
      ? symbols
      : symbols.map((sym) => (exportedNames.has(sym.name) ? { ...sym, exported: true } : sym));

  return { language, symbols: finalSymbols, rawImports, rawCalls };
}

function expandRustUseTree(prefix: string, body: string, out: Array<string>): void {
  const items: Array<string> = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      items.push(body.slice(start, i));
      start = i + 1;
    }
  }
  items.push(body.slice(start));

  for (const rawItem of items) {
    const item = rawItem.trim();
    if (item.length === 0) continue;
    const braceIdx = item.indexOf("{");
    if (braceIdx !== -1 && item.endsWith("}")) {
      const subPrefix = item
        .slice(0, braceIdx)
        .replace(/::\s*$/, "")
        .trim();
      const nextPrefix =
        subPrefix.length === 0
          ? prefix
          : prefix.length === 0
            ? subPrefix
            : `${prefix}::${subPrefix}`;
      expandRustUseTree(nextPrefix, item.slice(braceIdx + 1, -1), out);
      continue;
    }
    const cleanTarget = item.split(/\s+as\s+/)[0]!.trim();
    if (cleanTarget === "self" || cleanTarget === "*") {
      if (prefix.length > 0) out.push(prefix);
      continue;
    }
    const full = prefix.length === 0 ? cleanTarget : `${prefix}::${cleanTarget}`;
    out.push(full);
  }
}

function extractRustGraph(source: string): ExtractedFileGraph {
  const sanitized = sanitizeCodeForScan(source, {
    slashComments: true,
    hashComments: false,
    backticks: false,
    tripleQuotes: false,
    nestedBlockComments: true,
  });

  const symbols: Array<RepoSymbolEntry> = [];
  const seenSymbols = new Set<string>();
  const rawImports: Array<RawImportRef> = [];
  const rawCalls: Array<RawCallRef> = [];

  const modRe = /(?:^|\n)\s*(pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
  for (const match of sanitized.matchAll(modRe)) {
    const isPub = match[1] !== undefined;
    const modName = match[2]!;
    rawImports.push({
      specifier: `./${modName}`,
      edgeKind: isPub ? "reexport" : "import",
      importedSymbols: [],
    });
  }

  const useRe = /(?:^|\n)\s*(pub(?:\s*\([^)]*\))?\s+)?use\s+([\s\S]*?)\s*;/g;
  for (const match of sanitized.matchAll(useRe)) {
    const isPub = match[1] !== undefined;
    const useExpr = match[2]!.replace(/\s+/g, " ").trim();
    if (
      !useExpr.startsWith("crate::") &&
      !useExpr.startsWith("super::") &&
      !useExpr.startsWith("self::")
    ) {
      continue;
    }
    const expanded: Array<string> = [];
    expandRustUseTree("", useExpr, expanded);
    for (const fullPath of expanded) {
      const segments = fullPath.split("::").filter(Boolean);
      const leaf = segments[segments.length - 1] ?? "";
      rawImports.push({
        specifier: fullPath,
        edgeKind: isPub ? "reexport" : "import",
        importedSymbols: leaf ? [{ localName: leaf, importedName: leaf }] : [],
      });
    }
  }

  let depth = 0;
  let offset = 0;
  const lines = sanitized.split("\n");
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const lineText = lines[lineIdx]!;
    if (depth === 0) {
      const itemMatch =
        /^\s*(pub(?:\s*\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|type|const|static)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
          lineText,
        );
      if (itemMatch) {
        const exported = itemMatch[1] !== undefined;
        const kind = itemMatch[2]!;
        const name = itemMatch[3]!;
        pushRichSymbol(symbols, seenSymbols, {
          name,
          kind,
          exported,
          line: lineIdx + 1,
          signature: extractHeaderSignature(source, offset),
        });
        if (kind === "fn") {
          const openBrace = sanitized.indexOf("{", offset);
          const nextSemi = sanitized.indexOf(";", offset);
          if (openBrace !== -1 && (nextSemi === -1 || openBrace < nextSemi)) {
            const closeBrace = findMatchingBrace(sanitized, openBrace);
            extractCallsFromBlock(sanitized.slice(openBrace, closeBrace + 1), name, rawCalls);
          }
        }
      } else {
        const implMatch =
          /^\s*impl(?:<[^>]+>)?\s+(?:([A-Za-z_][A-Za-z0-9_:]*)\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(
            lineText,
          );
        if (implMatch) {
          const target = implMatch[2]!;
          const traitName = implMatch[1];
          const implLabel = traitName ? `${traitName} for ${target}` : target;
          pushRichSymbol(symbols, seenSymbols, {
            name: implLabel,
            kind: "impl",
            exported: false,
            line: lineIdx + 1,
            signature: extractHeaderSignature(source, offset),
          });
          const openBrace = sanitized.indexOf("{", offset);
          if (openBrace !== -1) {
            const closeBrace = findMatchingBrace(sanitized, openBrace);
            const implBody = sanitized.slice(openBrace, closeBrace + 1);
            const methodRe =
              /^\s*(?:pub(?:\s*\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
            for (const m of implBody.matchAll(methodRe)) {
              const fnName = m[1]!;
              const fnOffset = openBrace + m.index;
              const fnBrace = sanitized.indexOf("{", fnOffset);
              if (fnBrace !== -1 && fnBrace < closeBrace) {
                const fnClose = findMatchingBrace(sanitized, fnBrace);
                const fullMethod = `${target}.${fnName}`;
                pushRichSymbol(symbols, seenSymbols, {
                  name: fullMethod,
                  kind: "fn",
                  exported: m[0].includes("pub"),
                  line: countLineAtOffset(source, fnOffset),
                  signature: extractHeaderSignature(source, fnOffset),
                });
                extractCallsFromBlock(sanitized.slice(fnBrace, fnClose + 1), fullMethod, rawCalls);
              }
            }
          }
        }
      }
    }

    for (let j = 0; j < lineText.length; j += 1) {
      const ch = lineText[j];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    offset += lineText.length + 1;
  }

  return { language: "rust", symbols, rawImports, rawCalls };
}

function extractPythonGraph(source: string): ExtractedFileGraph {
  const sanitized = sanitizeCodeForScan(source, {
    slashComments: false,
    hashComments: true,
    backticks: false,
    tripleQuotes: true,
    nestedBlockComments: false,
  });

  const symbols: Array<RepoSymbolEntry> = [];
  const seenSymbols = new Set<string>();
  const rawImports: Array<RawImportRef> = [];
  const rawCalls: Array<RawCallRef> = [];

  const fromImportRe = /(?:^|\n)\s*from\s+(\.*[A-Za-z0-9_.]+|\.+)\s+import\s+(\([^)]*\)|[^\n]+)/g;
  for (const match of sanitized.matchAll(fromImportRe)) {
    const modulePart = match[1]!.trim();
    const namesRaw = match[2]!.replace(/[()]/g, "").replace(/\\\n/g, " ");
    const bindings = parseTsNamedList(namesRaw);
    if (/^\.+$/.test(modulePart)) {
      for (const item of bindings) {
        rawImports.push({
          specifier: `${modulePart}${item.importedName}`,
          edgeKind: "import",
          importedSymbols: [item],
        });
      }
    } else {
      rawImports.push({
        specifier: modulePart,
        edgeKind: "import",
        importedSymbols: bindings,
      });
    }
  }

  const plainImportRe = /(?:^|\n)\s*import\s+([^\n]+)/g;
  for (const match of sanitized.matchAll(plainImportRe)) {
    for (const part of match[1]!.split(",")) {
      const [modRaw, aliasRaw] = part.trim().split(/\s+as\s+/);
      const modName = modRaw?.trim() ?? "";
      if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(modName)) {
        rawImports.push({
          specifier: modName,
          edgeKind: "import",
          importedSymbols: [],
          namespaceAlias: aliasRaw?.trim() ?? modName.split(".")[0],
        });
      }
    }
  }

  const lines = sanitized.split("\n");
  let currentClass: { readonly name: string; readonly indent: number } | null = null;
  let activeFn: { readonly name: string; readonly indent: number } | null = null;
  let offset = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const lineText = lines[lineIdx]!;
    const trimmed = lineText.trim();
    if (trimmed.length === 0) {
      offset += lineText.length + 1;
      continue;
    }

    const indent = lineText.length - lineText.trimStart().length;
    if (currentClass !== null && indent <= currentClass.indent) {
      currentClass = null;
    }
    if (activeFn !== null && indent <= activeFn.indent) {
      activeFn = null;
    }

    const topMatch = /^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
    if (topMatch && indent === 0) {
      const kind = topMatch[1]!;
      const name = topMatch[2]!;
      pushRichSymbol(symbols, seenSymbols, {
        name,
        kind,
        exported: !name.startsWith("_"),
        line: lineIdx + 1,
        signature: formatSignature(sliceLine(source, offset).replace(/:\s*$/, "")),
      });
      if (kind === "class") {
        currentClass = { name, indent };
      } else {
        activeFn = { name, indent };
      }
    } else if (topMatch && currentClass !== null && indent > currentClass.indent) {
      const kind = topMatch[1]!;
      const name = topMatch[2]!;
      if (kind === "def") {
        const fullName = `${currentClass.name}.${name}`;
        pushRichSymbol(symbols, seenSymbols, {
          name: fullName,
          kind: "method",
          exported: false,
          line: lineIdx + 1,
          signature: formatSignature(sliceLine(source, offset).replace(/:\s*$/, "")),
        });
        activeFn = { name: fullName, indent };
      }
    } else if (activeFn !== null) {
      extractCallsFromBlock(trimmed, activeFn.name, rawCalls);
    }

    offset += lineText.length + 1;
  }

  return { language: "python", symbols, rawImports, rawCalls };
}

function extractSymbolGraphData(source: string, filePathOrExt: string): ExtractedFileGraph {
  const ext = normalizeExtension(filePathOrExt);
  if (!SOURCE_EXTENSIONS.has(ext)) {
    return { language: "unknown", symbols: [], rawImports: [], rawCalls: [] };
  }
  const language = detectLanguage(ext);
  if (TS_JS_EXTENSIONS.has(ext)) {
    const ts = loadTypeScriptCompiler();
    if (ts !== null) {
      return extractTsWithCompiler(ts, source, filePathOrExt, language);
    }
    return extractTsWithFallback(source, language);
  }
  if (ext === ".rs") {
    return extractRustGraph(source);
  }
  return extractPythonGraph(source);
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
  const parts = baseDir.length > 0 ? baseDir.split("/").filter(Boolean) : [];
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

function expandTsPathCandidates(resolved: string): ReadonlyArray<string> {
  const candidates: Array<string> = [resolved];
  if (resolved.endsWith(".js")) {
    const stem = resolved.slice(0, -3);
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  } else if (resolved.endsWith(".jsx")) {
    const stem = resolved.slice(0, -4);
    candidates.push(`${stem}.tsx`);
  } else if (resolved.endsWith(".mjs")) {
    const stem = resolved.slice(0, -4);
    candidates.push(`${stem}.ts`, `${stem}.mts`);
  } else if (resolved.endsWith(".cjs")) {
    const stem = resolved.slice(0, -4);
    candidates.push(`${stem}.ts`, `${stem}.cts`);
  }

  for (const candidateExt of SOURCE_EXTENSIONS) {
    candidates.push(`${resolved}${candidateExt}`, `${resolved}/index${candidateExt}`);
  }
  return candidates;
}

function stripJsonc(text: string): string {
  let result = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      result += text.slice(start, i);
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    result += ch;
    i += 1;
  }
  return result.replace(/,\s*([}\]])/g, "$1");
}

function findNearestTsConfig(
  importerRelPath: string,
  tsConfigs: ReadonlyMap<string, TsConfigEntry>,
): TsConfigEntry | undefined {
  let dir = importerRelPath.includes("/")
    ? importerRelPath.slice(0, importerRelPath.lastIndexOf("/"))
    : "";
  for (;;) {
    const found = tsConfigs.get(dir);
    if (found !== undefined) return found;
    if (dir.length === 0) return undefined;
    const slash = dir.lastIndexOf("/");
    dir = slash === -1 ? "" : dir.slice(0, slash);
  }
}

function resolveTsConfigAliasCandidates(
  importerRelPath: string,
  specifier: string,
  tsConfigs: ReadonlyMap<string, TsConfigEntry>,
): ReadonlyArray<string> {
  const config = findNearestTsConfig(importerRelPath, tsConfigs);
  if (config === undefined) return [];

  const anchorDir = config.baseUrlRel ?? config.dirRel;
  const candidates: Array<string> = [];

  let matchedPattern: { readonly star: string; readonly targets: ReadonlyArray<string> } | null =
    null;
  let bestSpecificity = -1;

  for (const [pattern, targets] of Object.entries(config.paths)) {
    const starIdx = pattern.indexOf("*");
    if (starIdx === -1) {
      if (pattern === specifier && pattern.length > bestSpecificity) {
        bestSpecificity = pattern.length + 10_000;
        matchedPattern = { star: "", targets };
      }
      continue;
    }
    const prefix = pattern.slice(0, starIdx);
    const suffix = pattern.slice(starIdx + 1);
    if (
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix)
    ) {
      const specificity = prefix.length + suffix.length;
      if (specificity > bestSpecificity) {
        bestSpecificity = specificity;
        matchedPattern = {
          star: specifier.slice(prefix.length, specifier.length - suffix.length),
          targets,
        };
      }
    }
  }

  if (matchedPattern !== null) {
    for (const target of matchedPattern.targets) {
      const substituted = target.includes("*") ? target.replace("*", matchedPattern.star) : target;
      const resolved = normalizePosixSegments(anchorDir, substituted);
      if (resolved !== null && resolved.length > 0) {
        candidates.push(...expandTsPathCandidates(resolved));
      }
    }
  }

  if (config.baseUrlRel !== null) {
    const resolved = normalizePosixSegments(config.baseUrlRel, specifier);
    if (resolved !== null && resolved.length > 0) {
      candidates.push(...expandTsPathCandidates(resolved));
    }
  }

  return candidates;
}

function resolveImportCandidates(
  importerRelPath: string,
  specifier: string,
  tsConfigs?: ReadonlyMap<string, TsConfigEntry>,
): ReadonlyArray<string> {
  const slashIndex = importerRelPath.lastIndexOf("/");
  const baseDir = slashIndex === -1 ? "" : importerRelPath.slice(0, slashIndex);
  const ext = normalizeExtension(importerRelPath);

  if (ext === ".py") {
    if (specifier.startsWith(".")) {
      const dotMatch = /^(\.+)(.*)$/.exec(specifier);
      if (!dotMatch) return [];
      const upLevels = dotMatch[1]!.length - 1;
      const prefix = upLevels > 0 ? `${"../".repeat(upLevels)}` : "./";
      const modPath = dotMatch[2]!.replaceAll(".", "/");
      const resolved = normalizePosixSegments(baseDir, `${prefix}${modPath}`);
      if (resolved === null) return [];
      return resolved.length === 0
        ? ["__init__.py"]
        : [`${resolved}.py`, `${resolved}/__init__.py`];
    }
    const modPath = specifier.replaceAll(".", "/");
    return [`${modPath}.py`, `${modPath}/__init__.py`];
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
    if (TS_JS_EXTENSIONS.has(ext) && tsConfigs !== undefined && tsConfigs.size > 0) {
      return resolveTsConfigAliasCandidates(importerRelPath, specifier, tsConfigs);
    }
    return [];
  }

  const resolved = normalizePosixSegments(baseDir, specifier);
  if (resolved === null || resolved.length === 0) {
    return [];
  }

  const candidates = [...expandTsPathCandidates(resolved)];
  if (ext === ".rs") {
    candidates.push(`${resolved}.rs`, `${resolved}/mod.rs`);
  }
  return candidates;
}

function resolveEdgesForFile(
  entry: Pick<CachedFileEntry, "relativePath" | "symbols" | "rawImports" | "rawCalls">,
  knownFiles: ReadonlySet<string>,
  tsConfigs: ReadonlyMap<string, TsConfigEntry>,
): ReadonlyArray<RepoSymbolEdge> {
  const edges: Array<RepoSymbolEdge> = [];
  const seenEdges = new Set<string>();
  const localSymbolNames = new Set(entry.symbols.map((sym) => sym.name));
  const importedBindings = new Map<
    string,
    { readonly targetPath: string; readonly targetSymbol: string }
  >();
  const namespaceBindings = new Map<string, string>();

  const pushEdge = (edge: RepoSymbolEdge) => {
    const key = `${edge.fromPath}\0${edge.fromSymbol}\0${edge.toPath}\0${edge.toSymbol}\0${edge.edgeKind}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push(edge);
  };

  for (const rawImport of entry.rawImports) {
    let resolvedTarget: string | null = null;
    for (const candidate of resolveImportCandidates(
      entry.relativePath,
      rawImport.specifier,
      tsConfigs,
    )) {
      if (candidate !== entry.relativePath && knownFiles.has(candidate)) {
        resolvedTarget = candidate;
        break;
      }
    }
    if (resolvedTarget === null) continue;

    if (rawImport.importedSymbols.length > 0) {
      for (const binding of rawImport.importedSymbols) {
        pushEdge({
          fromPath: entry.relativePath,
          fromSymbol: "",
          toPath: resolvedTarget,
          toSymbol: binding.importedName,
          edgeKind: rawImport.edgeKind,
        });
        importedBindings.set(binding.localName, {
          targetPath: resolvedTarget,
          targetSymbol: binding.importedName,
        });
      }
    } else {
      pushEdge({
        fromPath: entry.relativePath,
        fromSymbol: "",
        toPath: resolvedTarget,
        toSymbol: "",
        edgeKind: rawImport.edgeKind,
      });
    }

    if (rawImport.namespaceAlias !== undefined) {
      namespaceBindings.set(rawImport.namespaceAlias, resolvedTarget);
    }
  }

  for (const rawCall of entry.rawCalls) {
    if (rawCall.qualifier !== undefined) {
      const nsTarget = namespaceBindings.get(rawCall.qualifier);
      if (nsTarget !== undefined) {
        pushEdge({
          fromPath: entry.relativePath,
          fromSymbol: rawCall.fromSymbol,
          toPath: nsTarget,
          toSymbol: rawCall.calleeName,
          edgeKind: "call",
        });
      }
      continue;
    }

    const imported = importedBindings.get(rawCall.calleeName);
    if (imported !== undefined) {
      pushEdge({
        fromPath: entry.relativePath,
        fromSymbol: rawCall.fromSymbol,
        toPath: imported.targetPath,
        toSymbol: imported.targetSymbol,
        edgeKind: "call",
      });
      continue;
    }

    if (localSymbolNames.has(rawCall.calleeName) && rawCall.fromSymbol !== rawCall.calleeName) {
      pushEdge({
        fromPath: entry.relativePath,
        fromSymbol: rawCall.fromSymbol,
        toPath: entry.relativePath,
        toSymbol: rawCall.calleeName,
        edgeKind: "call",
      });
    }
  }

  return edges;
}

function rankFilesByInboundImports(
  entries: ReadonlyArray<CachedFileEntry>,
): ReadonlyArray<RankedRepoFile> {
  const inboundCounts = new Map<string, number>();

  for (const entry of entries) {
    const targetsFromThisFile = new Set<string>();
    for (const edge of entry.resolvedEdges) {
      if (
        (edge.edgeKind === "import" || edge.edgeKind === "reexport") &&
        edge.toPath !== entry.relativePath
      ) {
        targetsFromThisFile.add(edge.toPath);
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
      symbols: entry.symbols
        .filter((sym) => sym.exported)
        .map((sym) => ({ name: sym.name, kind: sym.kind })),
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
): { readonly map: string; readonly truncated: boolean } {
  if (maxChars <= 0 || ranked.length === 0) {
    return { map: "", truncated: ranked.length > 0 };
  }

  const lines: Array<string> = [];
  let currentLength = 0;
  let truncated = false;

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

function clampBoundedInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function normalizeRelativeInputPath(workspaceRoot: string, rawPath: string): string {
  const trimmed = rawPath.trim().replaceAll("\\", "/");
  const normalizedRoot = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
  if (trimmed.startsWith(`${normalizedRoot}/`)) {
    return trimmed.slice(normalizedRoot.length + 1).replace(/^\.\//, "");
  }
  return trimmed.replace(/^\.\//, "").replace(/^\/+/, "");
}

function isTestFilePath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  if (
    lower.includes("/__tests__/") ||
    lower.startsWith("__tests__/") ||
    /\.(test|spec)\.(ts|tsx|js|jsx|mjs|mts|cjs|cts)$/.test(lower) ||
    /_test\.rs$/.test(lower) ||
    /^tests\/.*\.rs$/.test(lower) ||
    (lower.includes("/tests/") && /\.rs$/.test(lower))
  ) {
    return true;
  }
  const baseName = lower.slice(lower.lastIndexOf("/") + 1);
  return /^test_.*\.py$/.test(baseName) || /_test\.py$/.test(baseName);
}

function extractTestStem(relPath: string): string {
  const base = relPath.slice(relPath.lastIndexOf("/") + 1);
  return base
    .replace(/\.(test|spec)\.(ts|tsx|js|jsx|mjs|mts|cjs|cts)$/i, "")
    .replace(/_test\.(rs|py)$/i, "")
    .replace(/^test_/i, "")
    .replace(/\.[^.]+$/, "")
    .toLowerCase();
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const maybeSql = yield* Effect.serviceOption(SqlClient.SqlClient);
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

  const hasSymbolGraphTables = Effect.fn("RepoMapService.hasSymbolGraphTables")(function* (
    sql: SqlClient.SqlClient,
  ) {
    const rows = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('repo_symbol_files', 'repo_symbols', 'repo_symbol_edges')
    `.pipe(Effect.orElseSucceed(() => []));
    return rows.length === 3;
  });

  const loadWorkspaceFromSql = Effect.fn("RepoMapService.loadWorkspaceFromSql")(function* (
    normalizedRoot: string,
  ) {
    if (Option.isNone(maybeSql)) {
      return null;
    }
    const sql = maybeSql.value;
    if (!(yield* hasSymbolGraphTables(sql))) {
      return null;
    }

    const fileRows = yield* sql<{
      readonly rel_path: string;
      readonly language: string;
      readonly mtime_ms: number;
      readonly size_bytes: number;
      readonly content_hash: string;
    }>`
      SELECT rel_path, language, mtime_ms, size_bytes, content_hash
      FROM repo_symbol_files
      WHERE repo_root = ${normalizedRoot}
    `.pipe(Effect.orElseSucceed(() => null));

    if (fileRows === null || fileRows.length === 0) {
      return null;
    }

    const symbolRows = yield* sql<{
      readonly rel_path: string;
      readonly name: string;
      readonly kind: string;
      readonly exported: number;
      readonly line: number;
      readonly signature: string;
    }>`
      SELECT rel_path, name, kind, exported, line, signature
      FROM repo_symbols
      WHERE repo_root = ${normalizedRoot}
      ORDER BY rel_path ASC, line ASC
    `.pipe(Effect.orElseSucceed(() => []));

    const edgeRows = yield* sql<{
      readonly from_path: string;
      readonly from_symbol: string;
      readonly to_path: string;
      readonly to_symbol: string;
      readonly edge_kind: string;
    }>`
      SELECT from_path, from_symbol, to_path, to_symbol, edge_kind
      FROM repo_symbol_edges
      WHERE repo_root = ${normalizedRoot}
    `.pipe(Effect.orElseSucceed(() => []));

    const symbolsByPath = new Map<string, Array<RepoSymbolEntry>>();
    for (const row of symbolRows) {
      const list = symbolsByPath.get(row.rel_path) ?? [];
      list.push({
        name: row.name,
        kind: row.kind,
        exported: row.exported === 1,
        line: row.line,
        signature: row.signature,
      });
      symbolsByPath.set(row.rel_path, list);
    }

    const edgesByPath = new Map<string, Array<RepoSymbolEdge>>();
    for (const row of edgeRows) {
      const edgeKind: RepoSymbolEdgeKind =
        row.edge_kind === "call" || row.edge_kind === "reexport" ? row.edge_kind : "import";
      const list = edgesByPath.get(row.from_path) ?? [];
      list.push({
        fromPath: row.from_path,
        fromSymbol: row.from_symbol,
        toPath: row.to_path,
        toSymbol: row.to_symbol,
        edgeKind,
      });
      edgesByPath.set(row.from_path, list);
    }

    const files = new Map<string, CachedFileEntry>();
    for (const row of fileRows) {
      files.set(row.rel_path, {
        relativePath: row.rel_path,
        language: row.language,
        mtimeMs: row.mtime_ms,
        sizeBytes: row.size_bytes,
        contentHash: row.content_hash,
        symbols: symbolsByPath.get(row.rel_path) ?? [],
        rawImports: [],
        rawCalls: [],
        resolvedEdges: edgesByPath.get(row.rel_path) ?? [],
      });
    }

    return files;
  });

  const loadTsConfigFile = Effect.fn("RepoMapService.loadTsConfigFile")(function* (
    normalizedRoot: string,
    absFile: string,
    depth: number,
  ): Effect.fn.Return<{
    readonly baseUrlRel: string | null;
    readonly paths: Record<string, ReadonlyArray<string>>;
  }> {
    if (depth > MAX_TSCONFIG_EXTENDS_DEPTH) {
      return { baseUrlRel: null, paths: {} };
    }
    const raw = yield* fs.readFileString(absFile).pipe(Effect.orElseSucceed(() => null));
    if (raw === null) {
      return { baseUrlRel: null, paths: {} };
    }
    const parsed = yield* decodeUnknownJson(stripJsonc(raw)).pipe(Effect.orElseSucceed(() => null));
    if (typeof parsed !== "object" || parsed === null) {
      return { baseUrlRel: null, paths: {} };
    }
    const obj = parsed as {
      readonly extends?: unknown;
      readonly compilerOptions?: {
        readonly baseUrl?: unknown;
        readonly paths?: unknown;
      };
    };

    let baseUrlRel: string | null = null;
    const paths: Record<string, ReadonlyArray<string>> = {};

    if (typeof obj.extends === "string" && obj.extends.trim().startsWith(".")) {
      const parentAbs = path.resolve(path.dirname(absFile), obj.extends.trim());
      const resolvedParent = parentAbs.endsWith(".json") ? parentAbs : `${parentAbs}.json`;
      if (resolvedParent.startsWith(`${normalizedRoot}${path.sep}`)) {
        const parentConfig = yield* loadTsConfigFile(normalizedRoot, resolvedParent, depth + 1);
        baseUrlRel = parentConfig.baseUrlRel;
        Object.assign(paths, parentConfig.paths);
      }
    }

    const configDirRel = path
      .relative(normalizedRoot, path.dirname(absFile))
      .split(path.sep)
      .join("/");

    if (typeof obj.compilerOptions?.baseUrl === "string") {
      const resolvedBase = normalizePosixSegments(configDirRel, obj.compilerOptions.baseUrl.trim());
      if (resolvedBase !== null) {
        baseUrlRel = resolvedBase;
      }
    }

    if (typeof obj.compilerOptions?.paths === "object" && obj.compilerOptions.paths !== null) {
      for (const [key, value] of Object.entries(obj.compilerOptions.paths)) {
        if (Array.isArray(value)) {
          const targets = value.filter((item): item is string => typeof item === "string");
          if (targets.length > 0) {
            paths[key] = targets;
          }
        }
      }
    }

    return { baseUrlRel, paths };
  });

  const persistIncrementalChanges = Effect.fn("RepoMapService.persistIncrementalChanges")(
    function* (
      normalizedRoot: string,
      input: {
        readonly deletedPaths: ReadonlyArray<string>;
        readonly touchedMetadataOnly: ReadonlyArray<CachedFileEntry>;
        readonly reparsedEntries: ReadonlyArray<CachedFileEntry>;
        readonly edgeUpdatedEntries: ReadonlyArray<CachedFileEntry>;
      },
    ) {
      if (Option.isNone(maybeSql)) return;
      if (
        input.deletedPaths.length === 0 &&
        input.touchedMetadataOnly.length === 0 &&
        input.reparsedEntries.length === 0 &&
        input.edgeUpdatedEntries.length === 0
      ) {
        return;
      }
      const sql = maybeSql.value;
      if (!(yield* hasSymbolGraphTables(sql))) return;

      const indexedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            for (const delPath of input.deletedPaths) {
              yield* sql`
                DELETE FROM repo_symbol_edges
                WHERE repo_root = ${normalizedRoot} AND (from_path = ${delPath} OR to_path = ${delPath})
              `;
              yield* sql`
                DELETE FROM repo_symbols
                WHERE repo_root = ${normalizedRoot} AND rel_path = ${delPath}
              `;
              yield* sql`
                DELETE FROM repo_symbol_files
                WHERE repo_root = ${normalizedRoot} AND rel_path = ${delPath}
              `;
            }

            for (const entry of input.touchedMetadataOnly) {
              yield* sql`
                UPDATE repo_symbol_files
                SET mtime_ms = ${entry.mtimeMs},
                    size_bytes = ${entry.sizeBytes},
                    indexed_at = ${indexedAt}
                WHERE repo_root = ${normalizedRoot} AND rel_path = ${entry.relativePath}
              `;
            }

            for (const entry of input.reparsedEntries) {
              yield* sql`
                DELETE FROM repo_symbol_edges
                WHERE repo_root = ${normalizedRoot} AND from_path = ${entry.relativePath}
              `;
              yield* sql`
                DELETE FROM repo_symbols
                WHERE repo_root = ${normalizedRoot} AND rel_path = ${entry.relativePath}
              `;
              yield* sql`
                INSERT OR REPLACE INTO repo_symbol_files (
                  repo_root, rel_path, language, mtime_ms, size_bytes, content_hash, indexed_at
                )
                VALUES (
                  ${normalizedRoot}, ${entry.relativePath}, ${entry.language},
                  ${entry.mtimeMs}, ${entry.sizeBytes}, ${entry.contentHash}, ${indexedAt}
                )
              `;

              for (const sym of entry.symbols) {
                const symId = NodeCrypto.createHash("sha256")
                  .update(
                    `${normalizedRoot}\0${entry.relativePath}\0${sym.kind}\0${sym.name}\0${sym.line}`,
                  )
                  .digest("hex")
                  .slice(0, 32);
                yield* sql`
                  INSERT OR REPLACE INTO repo_symbols (
                    id, repo_root, rel_path, name, kind, exported, line, signature
                  )
                  VALUES (
                    ${symId}, ${normalizedRoot}, ${entry.relativePath}, ${sym.name},
                    ${sym.kind}, ${sym.exported ? 1 : 0}, ${sym.line}, ${sym.signature}
                  )
                `;
              }
            }

            const edgesToPersist = new Map<string, CachedFileEntry>();
            for (const entry of input.reparsedEntries) {
              edgesToPersist.set(entry.relativePath, entry);
            }
            for (const entry of input.edgeUpdatedEntries) {
              edgesToPersist.set(entry.relativePath, entry);
            }

            for (const entry of edgesToPersist.values()) {
              if (!input.reparsedEntries.some((r) => r.relativePath === entry.relativePath)) {
                yield* sql`
                  DELETE FROM repo_symbol_edges
                  WHERE repo_root = ${normalizedRoot} AND from_path = ${entry.relativePath}
                `;
              }
              for (const edge of entry.resolvedEdges) {
                yield* sql`
                  INSERT OR IGNORE INTO repo_symbol_edges (
                    repo_root, from_path, from_symbol, to_path, to_symbol, edge_kind
                  )
                  VALUES (
                    ${normalizedRoot}, ${edge.fromPath}, ${edge.fromSymbol},
                    ${edge.toPath}, ${edge.toSymbol}, ${edge.edgeKind}
                  )
                `;
              }
            }
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to persist repo symbol graph cache to SQLite").pipe(
              Effect.annotateLogs({ workspaceRoot: normalizedRoot, cause: String(cause) }),
            ),
          ),
        );
    },
  );

  const ensureWorkspaceIndex = Effect.fn("RepoMapService.ensureWorkspaceIndex")(function* (
    normalizedRoot: string,
  ) {
    let previousCache = workspaceCaches.get(normalizedRoot);
    if (previousCache === undefined) {
      const sqlFiles = yield* loadWorkspaceFromSql(normalizedRoot);
      if (sqlFiles !== null) {
        previousCache = { files: sqlFiles, tsConfigs: new Map() };
      }
    }

    const nextFiles = new Map<string, CachedFileEntry>();
    const tsConfigDirs = new Set<string>();
    const queue: Array<string> = [""];
    const touchedMetadataOnly: Array<CachedFileEntry> = [];
    const reparsedEntries: Array<CachedFileEntry> = [];
    let cachedFiles = 0;
    let parsedFiles = 0;
    let structureChanged = false;

    while (queue.length > 0) {
      const relDir = queue.shift()!;
      const absDir = relDir.length === 0 ? normalizedRoot : path.join(normalizedRoot, relDir);
      const entries = yield* fs.readDirectory(absDir).pipe(Effect.orElseSucceed(() => null));
      if (entries === null) {
        continue;
      }

      const sortedEntries = [...entries].toSorted((a, b) => a.localeCompare(b));
      for (const entryName of sortedEntries) {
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

        if (entryName === "tsconfig.json") {
          tsConfigDirs.add(relDir.split(path.sep).join("/"));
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

        const contentHash = computeSha256(content);
        if (cached !== undefined && cached.contentHash === contentHash) {
          const updatedEntry: CachedFileEntry = {
            ...cached,
            mtimeMs,
            sizeBytes,
          };
          nextFiles.set(relativePosix, updatedEntry);
          touchedMetadataOnly.push(updatedEntry);
          cachedFiles += 1;
          continue;
        }

        if (cached === undefined) {
          structureChanged = true;
        }
        const extracted = extractSymbolGraphData(content, relativePosix);
        const parsedEntry: CachedFileEntry = {
          relativePath: relativePosix,
          language: extracted.language,
          mtimeMs,
          sizeBytes,
          contentHash,
          symbols: extracted.symbols,
          rawImports: extracted.rawImports,
          rawCalls: extracted.rawCalls,
          resolvedEdges: [],
        };
        nextFiles.set(relativePosix, parsedEntry);
        reparsedEntries.push(parsedEntry);
        parsedFiles += 1;
      }
    }

    const deletedPaths: Array<string> = [];
    if (previousCache !== undefined) {
      for (const oldPath of previousCache.files.keys()) {
        if (!nextFiles.has(oldPath)) {
          deletedPaths.push(oldPath);
          structureChanged = true;
        }
      }
    }

    const tsConfigs = new Map<string, TsConfigEntry>();
    for (const dirRel of tsConfigDirs) {
      const absTsConfig =
        dirRel.length === 0
          ? path.join(normalizedRoot, "tsconfig.json")
          : path.join(normalizedRoot, dirRel, "tsconfig.json");
      const loaded = yield* loadTsConfigFile(normalizedRoot, absTsConfig, 0);
      tsConfigs.set(dirRel, {
        dirRel,
        baseUrlRel: loaded.baseUrlRel,
        paths: loaded.paths,
      });
    }

    const knownFiles = new Set(nextFiles.keys());
    const edgeUpdatedEntries: Array<CachedFileEntry> = [];

    for (const [relPath, entry] of nextFiles.entries()) {
      const wasReparsed = reparsedEntries.some((r) => r.relativePath === relPath);
      if (wasReparsed || (structureChanged && entry.rawImports.length > 0)) {
        const nextEdges = resolveEdgesForFile(entry, knownFiles, tsConfigs);
        const updatedEntry: CachedFileEntry = { ...entry, resolvedEdges: nextEdges };
        nextFiles.set(relPath, updatedEntry);
        if (!wasReparsed) {
          edgeUpdatedEntries.push(updatedEntry);
        } else {
          const idx = reparsedEntries.findIndex((r) => r.relativePath === relPath);
          if (idx !== -1) reparsedEntries[idx] = updatedEntry;
        }
      } else if (deletedPaths.length > 0 && entry.resolvedEdges.length > 0) {
        const filtered = entry.resolvedEdges.filter((e) => knownFiles.has(e.toPath));
        if (filtered.length !== entry.resolvedEdges.length) {
          const updatedEntry: CachedFileEntry = { ...entry, resolvedEdges: filtered };
          nextFiles.set(relPath, updatedEntry);
          edgeUpdatedEntries.push(updatedEntry);
        }
      }
    }

    yield* persistIncrementalChanges(normalizedRoot, {
      deletedPaths,
      touchedMetadataOnly,
      reparsedEntries,
      edgeUpdatedEntries,
    });

    const scanCache: WorkspaceScanCache = { files: nextFiles, tsConfigs };
    workspaceCaches.set(normalizedRoot, scanCache);

    return {
      files: nextFiles,
      cachedFiles,
      parsedFiles,
    };
  });

  const getRepoMap: RepoMapService["Service"]["getRepoMap"] = Effect.fn(
    "RepoMapService.getRepoMap",
  )(function* (input) {
    const normalizedRoot = yield* validateWorkspaceRoot(input.workspaceRoot);
    const effectiveMaxChars = clampMaxChars(input.maxChars);
    const { files, cachedFiles, parsedFiles } = yield* ensureWorkspaceIndex(normalizedRoot);

    const fileEntries = Array.from(files.values());
    const ranked = rankFilesByInboundImports(fileEntries);
    const formatted = formatRepoMapText(ranked, effectiveMaxChars);

    return {
      workspaceRoot: normalizedRoot,
      map: formatted.map,
      fileCount: fileEntries.length,
      truncated: formatted.truncated,
      cachedFiles,
      parsedFiles,
    };
  });

  const querySubgraph: RepoMapService["Service"]["querySubgraph"] = Effect.fn(
    "RepoMapService.querySubgraph",
  )(function* (input) {
    const normalizedRoot = yield* validateWorkspaceRoot(input.workspaceRoot);
    const depth = clampBoundedInt(input.depth, 1, 0, 4);
    const maxNodes = clampBoundedInt(input.maxNodes, 30, 1, 100);
    const { files } = yield* ensureWorkspaceIndex(normalizedRoot);

    const normalizedFileFilter =
      input.filePath !== undefined && input.filePath.trim().length > 0
        ? normalizeRelativeInputPath(normalizedRoot, input.filePath)
        : undefined;
    const symbolQuery = input.symbol?.trim();

    const seedPaths: Array<string> = [];
    const seenSeeds = new Set<string>();
    const addSeed = (relPath: string) => {
      if (!files.has(relPath) || seenSeeds.has(relPath)) return;
      seenSeeds.add(relPath);
      seedPaths.push(relPath);
    };

    if (normalizedFileFilter !== undefined) {
      addSeed(normalizedFileFilter);
    }

    if (symbolQuery !== undefined && symbolQuery.length > 0) {
      const lowerQuery = symbolQuery.toLowerCase();
      const exactMatches: Array<string> = [];
      const ciMatches: Array<string> = [];
      const partialMatches: Array<string> = [];

      for (const entry of files.values()) {
        if (normalizedFileFilter !== undefined && entry.relativePath !== normalizedFileFilter) {
          continue;
        }
        for (const sym of entry.symbols) {
          const shortName = sym.name.includes(".") ? sym.name.split(".").pop()! : sym.name;
          if (sym.name === symbolQuery || shortName === symbolQuery) {
            exactMatches.push(entry.relativePath);
          } else if (
            sym.name.toLowerCase() === lowerQuery ||
            shortName.toLowerCase() === lowerQuery
          ) {
            ciMatches.push(entry.relativePath);
          } else if (sym.name.toLowerCase().includes(lowerQuery)) {
            partialMatches.push(entry.relativePath);
          }
        }
      }

      for (const candidate of [
        ...exactMatches.toSorted(),
        ...ciMatches.toSorted(),
        ...partialMatches.toSorted(),
      ]) {
        addSeed(candidate);
      }
    }

    if (seedPaths.length === 0 && normalizedFileFilter === undefined && !symbolQuery) {
      const ranked = rankFilesByInboundImports(Array.from(files.values()));
      for (const item of ranked.slice(0, Math.min(3, maxNodes))) {
        addSeed(item.relativePath);
      }
    }

    const outgoing = new Map<string, Array<RepoSymbolEdge>>();
    const incoming = new Map<string, Array<RepoSymbolEdge>>();
    for (const entry of files.values()) {
      for (const edge of entry.resolvedEdges) {
        const outList = outgoing.get(edge.fromPath) ?? [];
        outList.push(edge);
        outgoing.set(edge.fromPath, outList);

        const inList = incoming.get(edge.toPath) ?? [];
        inList.push(edge);
        incoming.set(edge.toPath, inList);
      }
    }

    const distances = new Map<string, number>();
    const bfsQueue: Array<{ readonly filePath: string; readonly distance: number }> = [];
    let truncated = false;

    for (const seed of seedPaths) {
      if (distances.size >= maxNodes) {
        truncated = true;
        break;
      }
      if (!distances.has(seed)) {
        distances.set(seed, 0);
        bfsQueue.push({ filePath: seed, distance: 0 });
      }
    }

    while (bfsQueue.length > 0) {
      const current = bfsQueue.shift()!;
      if (current.distance >= depth) continue;

      const neighbors = new Set<string>();
      for (const edge of outgoing.get(current.filePath) ?? []) {
        neighbors.add(edge.toPath);
      }
      for (const edge of incoming.get(current.filePath) ?? []) {
        neighbors.add(edge.fromPath);
      }

      for (const neighbor of Array.from(neighbors).toSorted()) {
        if (distances.has(neighbor)) continue;
        if (distances.size >= maxNodes) {
          truncated = true;
          break;
        }
        distances.set(neighbor, current.distance + 1);
        bfsQueue.push({ filePath: neighbor, distance: current.distance + 1 });
      }
    }

    const includedFiles = new Set(distances.keys());
    const nodes: Array<RepoMapSubgraphNode> = Array.from(distances.entries())
      .toSorted(([pathA, distA], [pathB, distB]) =>
        distA !== distB ? distA - distB : pathA.localeCompare(pathB),
      )
      .flatMap(([filePath, distance]) => {
        const entry = files.get(filePath);
        if (entry === undefined) return [];
        return [
          {
            filePath,
            language: entry.language,
            distance,
            symbols: entry.symbols,
          },
        ];
      });

    const edges: Array<RepoSymbolEdge> = [];
    const seenEdgeKeys = new Set<string>();
    for (const filePath of includedFiles) {
      const entry = files.get(filePath);
      if (entry === undefined) continue;
      for (const edge of entry.resolvedEdges) {
        if (!includedFiles.has(edge.fromPath) || !includedFiles.has(edge.toPath)) continue;
        const key = `${edge.fromPath}\0${edge.fromSymbol}\0${edge.toPath}\0${edge.toSymbol}\0${edge.edgeKind}`;
        if (seenEdgeKeys.has(key)) continue;
        seenEdgeKeys.add(key);
        edges.push(edge);
      }
    }

    edges.sort((a, b) =>
      a.fromPath !== b.fromPath
        ? a.fromPath.localeCompare(b.fromPath)
        : a.toPath !== b.toPath
          ? a.toPath.localeCompare(b.toPath)
          : a.toSymbol.localeCompare(b.toSymbol),
    );

    return {
      workspaceRoot: normalizedRoot,
      nodes,
      edges,
      truncated,
    };
  });

  const computeImpactRadius: RepoMapService["Service"]["computeImpactRadius"] = Effect.fn(
    "RepoMapService.computeImpactRadius",
  )(function* (input) {
    const normalizedRoot = yield* validateWorkspaceRoot(input.workspaceRoot);
    const maxDepth = clampBoundedInt(input.maxDepth, 3, 1, 6);
    const maxFiles = clampBoundedInt(input.maxFiles, 50, 1, 200);
    const { files } = yield* ensureWorkspaceIndex(normalizedRoot);

    const seedFiles = Array.from(
      new Set(
        input.changedFiles
          .map((file) => normalizeRelativeInputPath(normalizedRoot, file))
          .filter((file) => file.length > 0),
      ),
    ).toSorted();
    const seedSet = new Set(seedFiles);

    const changedSymbolSet = new Set(
      (input.changedSymbols ?? []).map((sym) => sym.trim()).filter((sym) => sym.length > 0),
    );

    const reverseEdgesByTarget = new Map<string, Array<RepoSymbolEdge>>();
    for (const entry of files.values()) {
      for (const edge of entry.resolvedEdges) {
        if (edge.fromPath === edge.toPath) continue;
        const list = reverseEdgesByTarget.get(edge.toPath) ?? [];
        list.push(edge);
        reverseEdgesByTarget.set(edge.toPath, list);
      }
    }

    const visited = new Map<
      string,
      {
        readonly distance: number;
        readonly edgeKinds: Set<string>;
        readonly matchedSymbols: Set<string>;
        readonly via: string;
      }
    >();

    const bfsQueue: Array<{ readonly filePath: string; readonly distance: number }> = [];
    for (const seed of seedFiles) {
      bfsQueue.push({ filePath: seed, distance: 0 });
    }

    let truncated = false;

    while (bfsQueue.length > 0) {
      const current = bfsQueue.shift()!;
      if (current.distance >= maxDepth) continue;

      const incomingEdges = reverseEdgesByTarget.get(current.filePath) ?? [];
      const edgesBySource = new Map<string, Array<RepoSymbolEdge>>();
      for (const edge of incomingEdges) {
        const list = edgesBySource.get(edge.fromPath) ?? [];
        list.push(edge);
        edgesBySource.set(edge.fromPath, list);
      }

      for (const [dependentPath, edgesToCurrent] of Array.from(edgesBySource.entries()).toSorted(
        ([a], [b]) => a.localeCompare(b),
      )) {
        if (seedSet.has(dependentPath)) continue;

        let relevantEdges = edgesToCurrent;
        if (current.distance === 0 && changedSymbolSet.size > 0) {
          const matching = edgesToCurrent.filter(
            (edge) => edge.toSymbol === "" || changedSymbolSet.has(edge.toSymbol),
          );
          if (matching.length === 0) {
            continue;
          }
          relevantEdges = matching;
        }

        const existing = visited.get(dependentPath);
        if (existing === undefined) {
          if (visited.size >= maxFiles) {
            truncated = true;
            continue;
          }
          const edgeKinds = new Set(relevantEdges.map((e) => e.edgeKind));
          const matchedSymbols = new Set(
            relevantEdges.map((e) => e.toSymbol).filter((s) => s.length > 0),
          );
          visited.set(dependentPath, {
            distance: current.distance + 1,
            edgeKinds,
            matchedSymbols,
            via: current.filePath,
          });
          bfsQueue.push({ filePath: dependentPath, distance: current.distance + 1 });
        } else if (existing.distance === current.distance + 1) {
          for (const edge of relevantEdges) {
            existing.edgeKinds.add(edge.edgeKind);
            if (edge.toSymbol.length > 0) existing.matchedSymbols.add(edge.toSymbol);
          }
        }
      }
    }

    const affectedFiles: Array<RepoMapAffectedFile> = Array.from(visited.entries())
      .map(([filePath, info]) => ({
        filePath,
        distance: info.distance,
        edgeKinds: Array.from(info.edgeKinds).toSorted(),
        matchedSymbols: Array.from(info.matchedSymbols).toSorted(),
        via: info.via,
      }))
      .toSorted((a, b) =>
        a.distance !== b.distance ? a.distance - b.distance : a.filePath.localeCompare(b.filePath),
      );

    const suggestedTestMap = new Map<string, RepoMapSuggestedTestFile>();
    const addSuggestedTest = (entry: RepoMapSuggestedTestFile) => {
      const existing = suggestedTestMap.get(entry.filePath);
      if (existing === undefined || entry.distance < existing.distance) {
        suggestedTestMap.set(entry.filePath, entry);
      }
    };

    for (const seed of seedFiles) {
      if (isTestFilePath(seed) && files.has(seed)) {
        addSuggestedTest({ filePath: seed, reason: "direct_dependent", distance: 0 });
      }
    }

    for (const affected of affectedFiles) {
      if (isTestFilePath(affected.filePath)) {
        addSuggestedTest({
          filePath: affected.filePath,
          reason: affected.distance === 1 ? "direct_dependent" : "transitive_dependent",
          distance: affected.distance,
        });
      }
    }

    const targetStems = new Set(
      [...seedFiles, ...affectedFiles.map((a) => a.filePath)]
        .filter((p) => !isTestFilePath(p))
        .map((p) => extractTestStem(p))
        .filter((stem) => stem.length > 0),
    );
    for (const candidatePath of files.keys()) {
      if (!isTestFilePath(candidatePath)) continue;
      if (suggestedTestMap.has(candidatePath)) continue;
      const stem = extractTestStem(candidatePath);
      if (targetStems.has(stem)) {
        addSuggestedTest({
          filePath: candidatePath,
          reason: "naming_match",
          distance: 1,
        });
      }
    }

    const suggestedTestFiles = Array.from(suggestedTestMap.values()).toSorted((a, b) =>
      a.distance !== b.distance ? a.distance - b.distance : a.filePath.localeCompare(b.filePath),
    );

    return {
      workspaceRoot: normalizedRoot,
      seedFiles,
      affectedFiles,
      suggestedTestFiles,
      totalAffected: affectedFiles.length,
      truncated,
    };
  });

  const invalidate: RepoMapService["Service"]["invalidate"] = Effect.fn(
    "RepoMapService.invalidate",
  )(function* (workspaceRoot) {
    const resolvedRoot =
      workspaceRoot === undefined ? undefined : path.resolve(workspaceRoot.trim());
    if (resolvedRoot === undefined) {
      workspaceCaches.clear();
    } else {
      workspaceCaches.delete(resolvedRoot);
    }

    if (Option.isSome(maybeSql)) {
      const sql = maybeSql.value;
      if (yield* hasSymbolGraphTables(sql)) {
        yield* Effect.gen(function* () {
          if (resolvedRoot === undefined) {
            yield* sql`DELETE FROM repo_symbol_edges`;
            yield* sql`DELETE FROM repo_symbols`;
            yield* sql`DELETE FROM repo_symbol_files`;
          } else {
            yield* sql`DELETE FROM repo_symbol_edges WHERE repo_root = ${resolvedRoot}`;
            yield* sql`DELETE FROM repo_symbols WHERE repo_root = ${resolvedRoot}`;
            yield* sql`DELETE FROM repo_symbol_files WHERE repo_root = ${resolvedRoot}`;
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to invalidate SQLite repo symbol graph cache").pipe(
              Effect.annotateLogs({ workspaceRoot: resolvedRoot ?? "*", cause: String(cause) }),
            ),
          ),
        );
      }
    }
  });

  return RepoMapService.of({
    getRepoMap,
    querySubgraph,
    computeImpactRadius,
    invalidate,
  });
});

export const layer = Layer.effect(RepoMapService, make);
