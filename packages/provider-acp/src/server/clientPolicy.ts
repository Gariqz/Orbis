// @effect-diagnostics nodeBuiltinImport:off
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export interface AcpRuntimePolicy {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly cwd: string | null;
  readonly approvalPolicy?: unknown;
  readonly sandboxPolicy?: unknown;
  readonly workspace?: { readonly extraRoots: ReadonlyArray<string> } | undefined;
}

export type AcpPermissionDisposition = "allow" | "ask" | "deny";

export function unknownRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

// The path is joined and resolved exactly as written; only the operating system may read it differently.
function resolveAcpPermissionPath(path: string, cwd: string | null): string | undefined {
  if (path.trim().length === 0) return undefined;
  if (NodePath.isAbsolute(path)) return path;
  if (cwd === null || cwd.trim().length === 0) return undefined;
  return `${cwd}${cwd.endsWith(NodePath.sep) ? "" : NodePath.sep}${path}`;
}

function acpPathIsWithinRoot(path: string, root: string): boolean {
  const relative = NodePath.relative(root, path);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
}

// Canonicalize existing ancestors for symlink-aware checks of new paths; fail closed on errors.
function acpCanonicalPathForContainment(path: string): string | undefined {
  // realpath must resolve symlinks before ..; lexical normalization can hide traversal.
  let candidate = path;
  const missingSuffix: Array<string> = [];

  while (true) {
    try {
      return NodePath.resolve(NodeFS.realpathSync.native(candidate), ...missingSuffix);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return undefined;
      }
    }

    try {
      NodeFS.lstatSync(candidate);
      return undefined;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return undefined;
      }
    }

    const parent = NodePath.dirname(candidate);
    if (parent === candidate) return undefined;
    missingSuffix.unshift(NodePath.basename(candidate));
    candidate = parent;
  }
}

/**
 * Every path a file change touches, each exactly as the agent sent it, or "unknown" when any
 * part of the change could not be read. An unknown change is never approved by a folder check.
 */
export type AcpChangedPaths = ReadonlyArray<string> | "unknown";

/** A change that names more paths than this is treated as unknown rather than resolved one by one. */
const MAX_ACP_CHANGED_PATHS = 256;

/**
 * The path as given when policy can resolve it the way the agent will. Blank strings, non-strings
 * and NUL bytes name no file. A relative path that starts with `~`, has a URL scheme or drive
 * prefix, or uses backslashes on a POSIX host may mean another file to the agent than it does
 * when joined to the working directory.
 */
function acpCheckablePath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0 || value.includes("\0")) {
    return undefined;
  }
  if (NodePath.isAbsolute(value)) return value;
  if (value.startsWith("~") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) return undefined;
  if (NodePath.sep === "/" && value.includes("\\")) return undefined;
  return value;
}

/** Both sets together; unknown stays unknown. */
export function mergeAcpChangedPaths(
  left: AcpChangedPaths | undefined,
  right: AcpChangedPaths | undefined,
): AcpChangedPaths {
  if (left === "unknown" || right === "unknown") return "unknown";
  if (left === undefined || left.length === 0) return right ?? [];
  if (right === undefined || right.length === 0) return left;
  const merged = [...new Set([...left, ...right])];
  return merged.length > MAX_ACP_CHANGED_PATHS ? "unknown" : merged;
}

/** The keys of a tool call's raw input that name a file it changes. */
export const ACP_RAW_INPUT_PATH_KEYS = ["path", "filePath", "file_path"] as const;

/**
 * The one reading of which files a tool call changes, for a permission request and for every
 * notification of the call it names: its locations, its diffs and the path keys of its raw input.
 * A part without a checkable path, or of a kind this client does not know, makes it all unknown.
 */
export function acpChangedPathsOfToolCall(toolCall: {
  readonly locations?: unknown;
  readonly content?: unknown;
  readonly rawInput?: unknown;
}): AcpChangedPaths {
  const paths = new Set<string>();
  let complete = true;
  const requirePath = (value: unknown) => {
    const path = acpCheckablePath(value);
    if (path === undefined) complete = false;
    else paths.add(path);
  };
  const { locations, content, rawInput } = toolCall;
  if (Array.isArray(locations)) {
    for (const location of locations) requirePath(unknownRecord(location)?.path);
  } else if (locations !== undefined && locations !== null) {
    complete = false;
  }
  if (Array.isArray(content)) {
    for (const value of content) {
      const entry = unknownRecord(value);
      if (entry?.type === "content" || entry?.type === "terminal") continue;
      if (entry?.type !== "diff") {
        complete = false;
        continue;
      }
      if (entry.changes === undefined || entry.changes === null) {
        requirePath(entry.path);
        continue;
      }
      if (!Array.isArray(entry.changes)) {
        complete = false;
        continue;
      }
      if (entry.path !== undefined && entry.path !== null) requirePath(entry.path);
      for (const value of entry.changes) {
        const change = unknownRecord(value);
        switch (change?.operation) {
          case "move":
            requirePath(change.oldPath);
            requirePath(change.path);
            break;
          case "add":
          case "delete":
          case "modify":
          // A copy only reads its source.
          case "copy":
            requirePath(change.path);
            break;
          default:
            // An operation this client does not know may write where its fields do not show.
            complete = false;
        }
      }
    }
  } else if (content !== undefined && content !== null) {
    complete = false;
  }
  const input = unknownRecord(rawInput);
  if (input !== undefined) {
    for (const key of ACP_RAW_INPUT_PATH_KEYS) {
      const value = input[key];
      if (value !== undefined && value !== null) requirePath(value);
    }
  }
  return complete && paths.size <= MAX_ACP_CHANGED_PATHS ? [...paths] : "unknown";
}

interface AcpPolicyOperation {
  readonly kind: string | null | undefined;
  readonly changedPaths: AcpChangedPaths;
}

function acpPolicyRequiresApproval(runtimePolicy: AcpRuntimePolicy): boolean {
  return runtimePolicy.approvalPolicy === undefined
    ? runtimePolicy.runtimeMode === "approval-required"
    : runtimePolicy.approvalPolicy !== "never";
}

function isAcpReadKind(toolKind: string): boolean {
  return toolKind === "read" || toolKind === "search" || toolKind === "think";
}

const COMMAND_LINE_INPUT_KEYS = ["CommandLine", "command_line", "commandLine", "command"] as const;

export function extractAcpPermissionCommandLine(
  request: EffectAcpSchema.RequestPermissionRequest,
): string | undefined {
  const rawInput = unknownRecord(request.toolCall.rawInput);
  if (rawInput === undefined) return undefined;
  for (const key of COMMAND_LINE_INPUT_KEYS) {
    const value = rawInput[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return undefined;
}

const READ_ONLY_PLAN_COMMANDS = new Set([
  "ls",
  "pwd",
  "tree",
  "stat",
  "file",
  "wc",
  "du",
  "df",
  "realpath",
  "dirname",
  "basename",
  "readlink",
  "cat",
  "head",
  "tail",
  "nl",
  "cut",
  "sort",
  "uniq",
  "tr",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "ag",
  "fd",
  "diff",
  "comm",
  "jq",
  "echo",
  "printf",
  "true",
  "false",
  "test",
  "[",
  "which",
  "uname",
  "date",
  "md5",
  "shasum",
  "sha256sum",
  "env",
  "printenv",
  "id",
  "whoami",
  "hostname",
  "sw_vers",
]);

const UNSAFE_FIND_FLAGS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

const CODEGRAPH_READ_ONLY_SUBCOMMANDS = new Set(["explore", "status", "context"]);

const GIT_READ_ONLY_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "grep",
  "ls-files",
  "ls-tree",
  "rev-parse",
  "rev-list",
  "describe",
  "shortlog",
  "blame",
  "cat-file",
  "merge-base",
  "name-rev",
  "for-each-ref",
  "show-ref",
  "check-ignore",
]);

const GIT_READ_ONLY_BRANCH_FLAGS = new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--list",
  "--show-current",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged",
]);

const GIT_VALUE_GLOBAL_FLAGS = new Set(["-C", "--git-dir", "--work-tree"]);
const GIT_BARE_GLOBAL_FLAGS = new Set(["--no-pager", "-P", "--literal-pathspecs"]);
const ENV_ASSIGNMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SAFE_STDERR_REDIRECTS = new Set(["2>/dev/null", "2>&1"]);

const VERSION_FLAGS = new Set(["-v", "-V", "--version", "version"]);
const VERSION_INSPECT_COMMANDS = new Set([
  "node",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "vp",
  "deno",
  "python",
  "python3",
  "rustc",
  "cargo",
  "go",
  "git",
  "gh",
  "docker",
  "psql",
  "supabase",
  "tsc",
  "eslint",
  "vitest",
  "playwright",
  "agy",
  "claude",
  "codex",
  "opencode",
]);

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "vp"]);
const PM_ALWAYS_READ_ONLY_SUBCOMMANDS = new Set(["test", "ls", "list", "audit", "outdated"]);
const PM_READ_ONLY_SCRIPT_NAMES = new Set([
  "typecheck",
  "type-check",
  "types",
  "check-types",
  "lint",
  "test",
  "check",
  "audit",
  "verify",
  "validate",
  "status",
  "fmt:check",
  "format:check",
  "i18n:check",
  "knip:check",
]);
const PM_READ_ONLY_SCRIPT_PREFIX = /^(?:test|check|lint|verify|audit|uat|typecheck):/;
const PM_READ_ONLY_SCRIPT_SUFFIX = /:(?:check|test|lint|typecheck|verify|audit)$/;

const MUTATING_PLAN_COMMANDS = new Set([
  "rm",
  "rmdir",
  "mv",
  "cp",
  "touch",
  "mkdir",
  "chmod",
  "chown",
  "chgrp",
  "ln",
  "dd",
  "tee",
  "truncate",
  "install",
  "mktemp",
  "patch",
  "sudo",
  "su",
  "kill",
  "pkill",
  "killall",
  "launchctl",
  "osascript",
  "curl",
  "wget",
  "open",
  "pbcopy",
]);

const GIT_MUTATING_SUBCOMMANDS = new Set([
  "add",
  "commit",
  "push",
  "pull",
  "checkout",
  "switch",
  "merge",
  "rebase",
  "reset",
  "revert",
  "cherry-pick",
  "stash",
  "rm",
  "mv",
  "clean",
  "apply",
  "am",
  "clone",
  "init",
  "submodule",
  "worktree",
  "gc",
  "prune",
  "config",
]);

const MUTATING_PM_COMMANDS = new Set([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "vp",
  "pip",
  "pip3",
  "brew",
  "cargo",
]);

const MUTATING_PM_SUBCOMMANDS = new Set([
  "i",
  "install",
  "ci",
  "add",
  "remove",
  "rm",
  "uninstall",
  "update",
  "upgrade",
  "up",
  "publish",
  "unpublish",
  "link",
  "unlink",
  "init",
  "create",
  "dlx",
]);

interface ParsedPlanToken {
  readonly value: string;
  readonly quoted: boolean;
}

function splitAndTokenizePlanCommand(
  commandLine: string,
): ReadonlyArray<ReadonlyArray<ParsedPlanToken>> | undefined {
  if (commandLine.includes("\0")) return undefined;

  const segments: Array<Array<ParsedPlanToken>> = [];
  let currentSegment: Array<ParsedPlanToken> = [];
  let currentToken = "";
  let hasTokenContent = false;
  let tokenQuoted = false;
  let quote: "'" | '"' | null = null;

  const flushToken = () => {
    if (!hasTokenContent) return;
    currentSegment.push({ value: currentToken, quoted: tokenQuoted });
    currentToken = "";
    hasTokenContent = false;
    tokenQuoted = false;
  };

  const flushSegment = (): boolean => {
    flushToken();
    if (currentSegment.length === 0) return false;
    segments.push(currentSegment);
    currentSegment = [];
    return true;
  };

  for (let i = 0; i < commandLine.length; i++) {
    const ch = commandLine[i]!;
    const next = commandLine[i + 1];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        currentToken += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === "`" || (ch === "$" && next === "(")) {
        return undefined;
      }
      if (ch === "\\" && next !== undefined) {
        currentToken += next;
        i++;
        continue;
      }
      if (ch === '"') {
        quote = null;
      } else {
        currentToken += ch;
      }
      continue;
    }

    if (ch === "`" || ((ch === "$" || ch === "<" || ch === ">") && next === "(")) {
      return undefined;
    }

    if (ch === "\\" && next !== undefined) {
      currentToken += next;
      hasTokenContent = true;
      i++;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      hasTokenContent = true;
      tokenQuoted = true;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      flushToken();
      continue;
    }

    if (ch === "\n" || ch === ";") {
      if (!flushSegment()) return undefined;
      continue;
    }

    if (ch === "|") {
      if (next === "|") i++;
      if (!flushSegment()) return undefined;
      continue;
    }

    if (ch === "&") {
      if (next === "&") {
        i++;
        if (!flushSegment()) return undefined;
        continue;
      }
      return undefined;
    }

    if (ch === ">") {
      if (
        currentToken === "2" &&
        !tokenQuoted &&
        (commandLine.slice(i) === ">/dev/null" ||
          commandLine.slice(i).startsWith(">/dev/null ") ||
          commandLine.slice(i).startsWith(">/dev/null\t") ||
          commandLine.slice(i).startsWith(">/dev/null;") ||
          commandLine.slice(i).startsWith(">/dev/null|") ||
          commandLine.slice(i).startsWith(">/dev/null&") ||
          commandLine.slice(i).startsWith(">/dev/null\n") ||
          commandLine.slice(i) === ">&1" ||
          commandLine.slice(i).startsWith(">&1 ") ||
          commandLine.slice(i).startsWith(">&1\t") ||
          commandLine.slice(i).startsWith(">&1;") ||
          commandLine.slice(i).startsWith(">&1|") ||
          commandLine.slice(i).startsWith(">&1&") ||
          commandLine.slice(i).startsWith(">&1\n"))
      ) {
        const suffix = commandLine.slice(i).startsWith(">/dev/null") ? ">/dev/null" : ">&1";
        currentToken += suffix;
        hasTokenContent = true;
        i += suffix.length - 1;
        continue;
      }
      return undefined;
    }

    currentToken += ch;
    hasTokenContent = true;
  }

  if (quote !== null) return undefined;
  flushToken();
  if (currentSegment.length === 0) return undefined;
  segments.push(currentSegment);
  return segments;
}

function resolveAllowlistedCommandName(commandToken: string): string | undefined {
  if (!commandToken.includes("/")) return commandToken;
  if (commandToken.startsWith("/bin/")) return commandToken.slice("/bin/".length);
  if (commandToken.startsWith("/usr/bin/")) return commandToken.slice("/usr/bin/".length);
  return undefined;
}

function stripLeadingEnvAndRedirects(
  tokens: ReadonlyArray<ParsedPlanToken>,
): ReadonlyArray<ParsedPlanToken> {
  const filtered: Array<ParsedPlanToken> = [];
  for (const token of tokens) {
    if (!token.quoted && SAFE_STDERR_REDIRECTS.has(token.value)) {
      continue;
    }
    filtered.push(token);
  }
  let commandIndex = 0;
  while (
    commandIndex < filtered.length &&
    !filtered[commandIndex]!.quoted &&
    ENV_ASSIGNMENT_PATTERN.test(filtered[commandIndex]!.value)
  ) {
    commandIndex++;
  }
  return filtered.slice(commandIndex);
}

function parseGitSubcommand(args: ReadonlyArray<string>): {
  readonly validGlobalFlags: boolean;
  readonly subcommand: string | undefined;
  readonly subArgs: ReadonlyArray<string>;
} {
  let index = 0;
  while (index < args.length) {
    const token = args[index]!;
    if (!token.startsWith("-") || token === "--") break;
    if (GIT_BARE_GLOBAL_FLAGS.has(token)) {
      index++;
      continue;
    }
    if (GIT_VALUE_GLOBAL_FLAGS.has(token)) {
      if (index + 1 >= args.length) {
        return { validGlobalFlags: false, subcommand: undefined, subArgs: [] };
      }
      index += 2;
      continue;
    }
    if (token.startsWith("--git-dir=") || token.startsWith("--work-tree=")) {
      index++;
      continue;
    }
    return { validGlobalFlags: false, subcommand: undefined, subArgs: [] };
  }
  return {
    validGlobalFlags: true,
    subcommand: args[index],
    subArgs: args.slice(index + 1),
  };
}

function isReadOnlyGitArgs(args: ReadonlyArray<string>): boolean {
  const parsed = parseGitSubcommand(args);
  if (!parsed.validGlobalFlags || parsed.subcommand === undefined) return false;
  const { subcommand, subArgs } = parsed;
  if (GIT_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return true;
  }
  if (subcommand === "branch") {
    return subArgs.every(
      (arg) =>
        arg.startsWith("-") &&
        (GIT_READ_ONLY_BRANCH_FLAGS.has(arg) ||
          arg.startsWith("--sort=") ||
          arg.startsWith("--format=")),
    );
  }
  if (subcommand === "tag") {
    if (subArgs.length === 0) return true;
    return subArgs.every(
      (arg) =>
        arg === "-l" ||
        arg === "--list" ||
        arg === "--contains" ||
        arg.startsWith("--sort=") ||
        arg.startsWith("--contains="),
    );
  }
  if (subcommand === "remote") {
    if (subArgs.length === 0) return true;
    const first = subArgs[0]!;
    return first === "-v" || first === "--verbose" || first === "show" || first === "get-url";
  }
  return false;
}

function isReadOnlyScriptName(scriptName: string): boolean {
  return (
    PM_READ_ONLY_SCRIPT_NAMES.has(scriptName) ||
    PM_READ_ONLY_SCRIPT_PREFIX.test(scriptName) ||
    PM_READ_ONLY_SCRIPT_SUFFIX.test(scriptName)
  );
}

function isReadOnlySedArgs(args: ReadonlyArray<string>): boolean {
  let hasQuiet = false;
  for (const arg of args) {
    if (
      arg === "-i" ||
      arg.startsWith("-i") ||
      arg === "--in-place" ||
      arg.startsWith("--in-place=") ||
      arg === "-f" ||
      arg === "--file" ||
      arg.startsWith("--file=")
    ) {
      return false;
    }
    if (arg === "-n" || arg === "--quiet" || arg === "--silent") {
      hasQuiet = true;
    } else if (/^-[A-Za-z]+$/.test(arg) && !arg.includes("i") && arg.includes("n")) {
      hasQuiet = true;
    }
  }
  return hasQuiet;
}

const PLAN_READ_ONLY_SCRIPT_MUTATING_FLAGS = new Set([
  "--fix",
  "--write",
  "--apply",
  "--update",
  "-u",
]);
const PLAN_READ_ONLY_NODE_SCRIPT_NAME =
  /^(?:check|verify|audit|inspect|lint|test|plan)[-_a-z0-9.]*\.(?:m?js|cjs|ts)$/i;
const PLAN_READ_ONLY_PYTHON_SCRIPT_NAME =
  /^(?:check|verify|audit|inspect|lint|test|plan)[-_a-z0-9.]*\.py$/i;

function firstNonFlagArg(args: ReadonlyArray<string>): string | undefined {
  for (const arg of args) {
    if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

function isReadOnlyAwkArgs(args: ReadonlyArray<string>): boolean {
  for (const arg of args) {
    if (
      arg === "-i" ||
      arg.startsWith("-i") ||
      arg === "--inplace" ||
      arg.startsWith("--inplace=") ||
      /\bsystem\s*\(|\bgetline\b|[>|]/.test(arg)
    ) {
      return false;
    }
  }
  return args.length > 0;
}

function isExplicitlyMutatingAwkArgs(args: ReadonlyArray<string>): boolean {
  return args.some(
    (arg) =>
      arg === "-i" ||
      arg.startsWith("-i") ||
      arg === "--inplace" ||
      arg.startsWith("--inplace=") ||
      /\bsystem\s*\(/.test(arg),
  );
}

function isReadOnlyNodeArgs(args: ReadonlyArray<string>): boolean {
  if (
    args.some(
      (arg) =>
        PLAN_READ_ONLY_SCRIPT_MUTATING_FLAGS.has(arg) ||
        arg.startsWith("--fix=") ||
        arg.startsWith("--write=") ||
        arg === "-e" ||
        arg === "--eval" ||
        arg.startsWith("--eval=") ||
        arg === "-p" ||
        arg === "--print" ||
        arg.startsWith("--inspect"),
    )
  ) {
    return false;
  }
  if (args.includes("--test")) {
    return true;
  }
  const script = firstNonFlagArg(args);
  if (script === undefined) return false;
  return PLAN_READ_ONLY_NODE_SCRIPT_NAME.test(NodePath.posix.basename(script));
}

function isReadOnlyPythonArgs(args: ReadonlyArray<string>): boolean {
  if (
    args.some(
      (arg) =>
        PLAN_READ_ONLY_SCRIPT_MUTATING_FLAGS.has(arg) ||
        arg.startsWith("--fix=") ||
        arg.startsWith("--write=") ||
        arg === "-c" ||
        arg === "-m",
    )
  ) {
    return false;
  }
  const script = firstNonFlagArg(args);
  if (script === undefined) return false;
  return PLAN_READ_ONLY_PYTHON_SCRIPT_NAME.test(NodePath.posix.basename(script));
}

function extractXargsInnerTokens(
  argTokens: ReadonlyArray<ParsedPlanToken>,
): ReadonlyArray<ParsedPlanToken> {
  const XARGS_VALUE_FLAGS = new Set(["-I", "-n", "-L", "-P", "-s", "-E", "-d", "-a"]);
  let index = 0;
  while (index < argTokens.length) {
    const token = argTokens[index]!.value;
    if (!token.startsWith("-") || token === "--") {
      if (token === "--") index++;
      break;
    }
    if (XARGS_VALUE_FLAGS.has(token)) {
      index += 2;
      continue;
    }
    index++;
  }
  return argTokens.slice(index);
}

function isReadOnlyPackageManagerArgs(
  commandName: string,
  argTokens: ReadonlyArray<ParsedPlanToken>,
): boolean {
  const args = argTokens.map((token) => token.value);
  let index = 0;
  while (index < args.length && args[index]!.startsWith("-")) {
    const flag = args[index]!;
    if (flag === "--filter" || flag === "-C" || flag === "--prefix" || flag === "--cwd") {
      if (index + 1 >= args.length) return false;
      index += 2;
      continue;
    }
    if (flag === "-s" || flag === "--silent" || flag.startsWith("--filter=")) {
      index++;
      continue;
    }
    return false;
  }
  const subcommand = args[index];
  if (subcommand === undefined) return false;
  const subArgs = args.slice(index + 1);

  if (subcommand === "audit") {
    return !subArgs.includes("fix");
  }
  if (PM_ALWAYS_READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return true;
  }
  if (commandName === "vp") {
    if (subcommand === "fmt") return subArgs.includes("--check") && !subArgs.includes("--write");
    if (subcommand === "lint") {
      return !subArgs.some((arg) => arg === "--fix" || arg.startsWith("--fix="));
    }
    if (subcommand === "check") return true;
  }
  if (subcommand === "run") {
    const scriptName = subArgs[0];
    return scriptName !== undefined && isReadOnlyScriptName(scriptName);
  }
  if (commandName === "pnpm" && subcommand === "exec") {
    const inner = argTokens.slice(index + 1);
    return inner.length > 0 && isReadOnlyPlanSegment(inner);
  }
  if ((commandName === "pnpm" || commandName === "yarn") && isReadOnlyScriptName(subcommand)) {
    return true;
  }
  return false;
}

function isReadOnlyPlanSegment(tokens: ReadonlyArray<ParsedPlanToken>): boolean {
  const segment = stripLeadingEnvAndRedirects(tokens);
  if (segment.length === 0) return false;
  const commandName = resolveAllowlistedCommandName(segment[0]!.value);
  if (commandName === undefined || commandName.includes("/")) return false;
  const argTokens = segment.slice(1);
  const args = argTokens.map((token) => token.value);

  if (
    args.length === 1 &&
    VERSION_FLAGS.has(args[0]!) &&
    VERSION_INSPECT_COMMANDS.has(commandName)
  ) {
    return true;
  }
  if (commandName === "find") {
    return !args.some((arg) => UNSAFE_FIND_FLAGS.has(arg));
  }
  if (commandName === "codegraph") {
    const subcommand = args[0];
    return subcommand !== undefined && CODEGRAPH_READ_ONLY_SUBCOMMANDS.has(subcommand);
  }
  if (commandName === "git") {
    return isReadOnlyGitArgs(args);
  }
  if (commandName === "rg") {
    return !args.some(
      (arg) =>
        arg === "--pre" ||
        arg.startsWith("--pre=") ||
        arg === "--pre-glob" ||
        arg.startsWith("--pre-glob="),
    );
  }
  if (commandName === "sed") {
    return isReadOnlySedArgs(args);
  }
  if (commandName === "awk") {
    return isReadOnlyAwkArgs(args);
  }
  if (commandName === "xargs") {
    const inner = extractXargsInnerTokens(argTokens);
    return inner.length === 0 ? true : isReadOnlyPlanSegment(inner);
  }
  if (commandName === "node") {
    return isReadOnlyNodeArgs(args);
  }
  if (commandName === "python" || commandName === "python3") {
    return isReadOnlyPythonArgs(args);
  }
  if (commandName === "sysctl") {
    return !args.some((arg) => arg === "-w" || arg.includes("="));
  }
  if (commandName === "tsc") {
    return args.includes("--noEmit");
  }
  if (commandName === "eslint" || commandName === "oxlint") {
    return !args.some(
      (arg) =>
        arg === "--fix" ||
        arg.startsWith("--fix=") ||
        arg === "--fix-suggestions" ||
        arg === "--fix-dangerously" ||
        arg === "--write",
    );
  }
  if (commandName === "biome") {
    const sub = args[0];
    return (
      (sub === "check" || sub === "lint") &&
      !args.some((arg) => arg === "--write" || arg === "--unsafe")
    );
  }
  if (commandName === "prettier") {
    return args.includes("--check") && !args.some((arg) => arg === "--write" || arg === "-w");
  }
  if (commandName === "vitest") {
    return (
      (args.includes("run") || args.includes("--run")) &&
      !args.some((arg) => arg === "-u" || arg === "--update" || arg.startsWith("--update="))
    );
  }
  if (commandName === "jest") {
    return !args.some((arg) => arg === "-u" || arg === "--updateSnapshot");
  }
  if (commandName === "cargo") {
    const sub = args[0];
    return (
      (sub === "check" ||
        sub === "test" ||
        sub === "clippy" ||
        sub === "metadata" ||
        sub === "tree") &&
      !args.includes("--fix")
    );
  }
  if (commandName === "pytest" || commandName === "mypy") {
    return true;
  }
  if (commandName === "ruff") {
    return args[0] === "check" && !args.includes("--fix");
  }
  if (commandName === "go") {
    const sub = args[0];
    return sub === "test" || sub === "vet" || sub === "list" || sub === "version";
  }
  if (commandName === "npx") {
    if (args.some((arg) => arg === "-y" || arg === "--yes")) return false;
    if (args[0] === "--no-install") {
      const inner = argTokens.slice(1);
      return inner.length > 0 && isReadOnlyPlanSegment(inner);
    }
    return false;
  }
  if (PACKAGE_MANAGERS.has(commandName)) {
    return isReadOnlyPackageManagerArgs(commandName, argTokens);
  }
  return READ_ONLY_PLAN_COMMANDS.has(commandName);
}

export function isReadOnlyPlanCommand(commandLine: string): boolean {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return false;
  const segments = splitAndTokenizePlanCommand(trimmed);
  if (segments === undefined || segments.length === 0) return false;
  return segments.every(isReadOnlyPlanSegment);
}

function isExplicitlyMutatingPlanSegment(tokens: ReadonlyArray<ParsedPlanToken>): boolean {
  const segment = stripLeadingEnvAndRedirects(tokens);
  if (segment.length === 0) return false;
  const rawCommand = segment[0]!.value;
  const commandName = rawCommand.includes("/") ? NodePath.posix.basename(rawCommand) : rawCommand;
  const args = segment.slice(1).map((token) => token.value);

  if (MUTATING_PLAN_COMMANDS.has(commandName)) {
    return true;
  }
  if (commandName === "find") {
    return args.some((arg) => UNSAFE_FIND_FLAGS.has(arg));
  }
  if (commandName === "sed" || commandName === "perl") {
    return args.some(
      (arg) =>
        arg === "-i" ||
        arg.startsWith("-i") ||
        arg === "--in-place" ||
        arg.startsWith("--in-place="),
    );
  }
  if (commandName === "awk") {
    return isExplicitlyMutatingAwkArgs(args);
  }
  if (commandName === "xargs") {
    const inner = extractXargsInnerTokens(segment.slice(1));
    return inner.length > 0 && isExplicitlyMutatingPlanSegment(inner);
  }
  if (commandName === "sysctl") {
    return args.some((arg) => arg === "-w" || arg.includes("="));
  }
  if (commandName === "git") {
    const parsed = parseGitSubcommand(args);
    if (!parsed.validGlobalFlags) return true;
    const sub = parsed.subcommand;
    if (sub === undefined) return false;
    if (GIT_MUTATING_SUBCOMMANDS.has(sub)) return true;
    if (sub === "branch" || sub === "tag" || sub === "remote") {
      return !isReadOnlyGitArgs(args);
    }
    return false;
  }
  if (MUTATING_PM_COMMANDS.has(commandName)) {
    let index = 0;
    while (index < args.length && args[index]!.startsWith("-")) {
      const flag = args[index]!;
      if (flag === "--filter" || flag === "-C" || flag === "--prefix" || flag === "--cwd") {
        index += 2;
      } else {
        index++;
      }
    }
    const sub = args[index];
    if (sub === undefined) return false;
    if (MUTATING_PM_SUBCOMMANDS.has(sub)) return true;
    if (commandName === "vp" && sub === "fmt" && !args.includes("--check")) return true;
    if (commandName === "cargo" && sub === "fix") return true;
    if (sub === "audit" && args.includes("fix")) return true;
    if (args.includes("--fix") || args.includes("--write")) return true;
  }
  if (commandName === "eslint" || commandName === "oxlint" || commandName === "ruff") {
    return args.some((arg) => arg === "--fix" || arg.startsWith("--fix="));
  }
  if (commandName === "biome" || commandName === "prettier") {
    return args.some((arg) => arg === "--write" || arg === "-w");
  }
  return false;
}

/**
 * True when a Plan-mode shell command fails conservative parsing, uses redirection/subshell syntax,
 * or invokes a known mutating command/subcommand; unrecognized read-only check scripts return false.
 */
export function isExplicitlyMutatingPlanCommand(commandLine: string): boolean {
  const trimmed = commandLine.trim();
  if (trimmed.length === 0) return true;
  const segments = splitAndTokenizePlanCommand(trimmed);
  if (segments === undefined || segments.length === 0) return true;
  return segments.some(isExplicitlyMutatingPlanSegment);
}

/** Reads never ask; an absent sandbox implies read-only in approval-required mode. */
function acpReadDisposition(runtimePolicy: AcpRuntimePolicy): "allow" | "deny" {
  switch (unknownRecord(runtimePolicy.sandboxPolicy)?.type) {
    case undefined:
    case "readOnly":
    case "workspaceWrite":
    case "dangerFullAccess":
    case "externalSandbox":
      return "allow";
    default:
      return "deny";
  }
}

/** True when the change names at least one path and every path is inside `cwd`, a sandbox writable root or one of the thread's other folders. */
function acpMutationStaysInWorkspace(
  runtimePolicy: AcpRuntimePolicy,
  sandboxPolicy: Record<string, unknown>,
  changedPaths: AcpChangedPaths,
): boolean {
  if (changedPaths === "unknown" || changedPaths.length === 0) return false;
  const cwd =
    typeof runtimePolicy.cwd === "string" && runtimePolicy.cwd.trim().length > 0
      ? (resolveAcpPermissionPath(runtimePolicy.cwd, process.cwd()) ?? null)
      : null;
  const roots: Array<string> = [];
  if (cwd !== null) {
    const canonicalCwd = acpCanonicalPathForContainment(cwd);
    if (canonicalCwd !== undefined) roots.push(canonicalCwd);
  }
  const writableRoots = [
    ...(Array.isArray(sandboxPolicy.writableRoots) ? sandboxPolicy.writableRoots : []),
    ...(runtimePolicy.workspace?.extraRoots ?? []),
  ];
  for (const writableRoot of writableRoots) {
    if (typeof writableRoot !== "string") continue;
    const resolved = resolveAcpPermissionPath(writableRoot, cwd);
    if (resolved === undefined) continue;
    const canonicalRoot = acpCanonicalPathForContainment(resolved);
    if (canonicalRoot !== undefined) roots.push(canonicalRoot);
  }
  if (roots.length === 0) return false;

  for (const changedPath of changedPaths) {
    const resolved = resolveAcpPermissionPath(changedPath, cwd);
    const canonicalPath =
      resolved === undefined ? undefined : acpCanonicalPathForContainment(resolved);
    if (
      canonicalPath === undefined ||
      !roots.some((root) => acpPathIsWithinRoot(canonicalPath, root))
    ) {
      return false;
    }
  }
  return true;
}

function acpOperationDisposition(
  runtimePolicy: AcpRuntimePolicy,
  operation: AcpPolicyOperation,
): AcpPermissionDisposition {
  const toolKind = operation.kind ?? "other";
  if (isAcpReadKind(toolKind)) {
    return acpReadDisposition(runtimePolicy);
  }
  if (runtimePolicy.interactionMode === "plan") {
    return "deny";
  }
  if (acpPolicyRequiresApproval(runtimePolicy)) {
    return "ask";
  }

  const sandboxPolicy = unknownRecord(runtimePolicy.sandboxPolicy);
  switch (sandboxPolicy?.type) {
    case "readOnly":
      return "deny";
    case "workspaceWrite":
      if (isAcpMutationKind(toolKind)) {
        return acpMutationStaysInWorkspace(
          runtimePolicy,
          sandboxPolicy ?? {},
          operation.changedPaths,
        )
          ? "allow"
          : "deny";
      }
      return "deny";
    case "dangerFullAccess":
    case "externalSandbox":
      return "allow";
    case undefined:
      if (runtimePolicy.runtimeMode === "approval-required") return "deny";
      if (
        runtimePolicy.runtimeMode === "auto-accept-edits" &&
        runtimePolicy.approvalPolicy === undefined
      ) {
        // Auto-accept covers file changes in the thread's own folders; the user decides the rest.
        return isAcpMutationKind(toolKind) &&
          acpMutationStaysInWorkspace(runtimePolicy, {}, operation.changedPaths)
          ? "allow"
          : "ask";
      }
      return "allow";
    default:
      return "deny";
  }
}

function isAcpMutationKind(toolKind: string): boolean {
  return toolKind === "edit" || toolKind === "delete" || toolKind === "move";
}

export function acpPermissionDisposition(
  runtimePolicy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  if (runtimePolicy.interactionMode === "plan" && request.toolCall.kind === "execute") {
    const commandLine = extractAcpPermissionCommandLine(request);
    if (commandLine !== undefined && isReadOnlyPlanCommand(commandLine)) {
      return acpReadDisposition(runtimePolicy);
    }
  }
  return acpOperationDisposition(runtimePolicy, {
    kind: request.toolCall.kind,
    changedPaths: acpChangedPathsOfToolCall(request.toolCall),
  });
}

export function acpMcpToolApprovalElicitationDisposition(
  runtimePolicy: AcpRuntimePolicy,
  request: EffectAcpSchema.CreateElicitationRequest,
  nativeRequestId?: string,
): "ask" | "allow" | undefined {
  if (
    request.mode !== "form" ||
    (unknownRecord(request._meta)?.codex_approval_kind !== "mcp_tool_call" &&
      nativeRequestId?.startsWith("mcp_tool_call_approval_") !== true)
  ) {
    return undefined;
  }
  // T3's authenticated MCP endpoint enforces scope; only explicit approval mode needs a user prompt.
  return acpPolicyRequiresApproval(runtimePolicy) ? "ask" : "allow";
}

export function acpClientExecuteDisposition(
  runtimePolicy: AcpRuntimePolicy,
): AcpPermissionDisposition {
  return acpOperationDisposition(runtimePolicy, { kind: "execute", changedPaths: [] });
}

export interface AcpApprovalGrantInput {
  /** The approved request's ACP tool kind, after ID-only requests take their tracked call's kind. */
  readonly toolKind: string;
  readonly scope: "session" | "turn";
  readonly turnKey: string;
}

export interface AcpClientPolicyGrants {
  readonly recordApproval: (input: AcpApprovalGrantInput) => void;
  readonly allowsExecute: (turnKey: string | null) => boolean;
}

/** ACP cannot link commands to terminals; approved execute requests grant execution for the turn or accepted session. */
export function makeAcpClientPolicyGrants(): AcpClientPolicyGrants {
  let sessionExecute = false;
  let turnExecute: string | null = null;
  return {
    recordApproval: (input) => {
      // Other kinds also show as command cards, but approving them must not open terminals.
      if (input.toolKind !== "execute") return;
      if (input.scope === "session") {
        sessionExecute = true;
      } else {
        turnExecute = input.turnKey;
      }
    },
    allowsExecute: (turnKey) => sessionExecute || (turnKey !== null && turnExecute === turnKey),
  };
}
