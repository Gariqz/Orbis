// @effect-diagnostics nodeBuiltinImport:off -- OS sandbox helper performs synchronous binary/realpath checks and temp Seatbelt profile creation outside Effect services.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export type OsSandboxMode = "workspace-write" | "unrestricted";

const POSIX_BASELINE_ENV_KEYS: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "NODE_ENV",
  "TERM",
]);

const WINDOWS_BASELINE_ENV_KEYS_UPPER: ReadonlySet<string> = new Set([
  "PATH",
  "TEMP",
  "TMP",
  "SYSTEMROOT",
  "COMSPEC",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
]);

const EXPLICIT_STRIP_EXACT_UPPER: ReadonlySet<string> = new Set([
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "SSH_AUTH_SOCK",
]);

const EXPLICIT_STRIP_PREFIXES_UPPER: ReadonlyArray<string> = ["T3CODE_", "ORBIS_", "AWS_"];

const EXPLICIT_STRIP_SUFFIXES_UPPER: ReadonlyArray<string> = [
  "_API_KEY",
  "_SECRET",
  "_TOKEN",
  "_PASSWORD",
];

function isExplicitlyStrippedEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (EXPLICIT_STRIP_EXACT_UPPER.has(upper)) {
    return true;
  }
  if (EXPLICIT_STRIP_PREFIXES_UPPER.some((prefix) => upper.startsWith(prefix))) {
    return true;
  }
  return EXPLICIT_STRIP_SUFFIXES_UPPER.some((suffix) => upper.endsWith(suffix));
}

function isBaselineAllowedEnvKey(key: string): boolean {
  if (POSIX_BASELINE_ENV_KEYS.has(key) || key.startsWith("LC_")) {
    return true;
  }
  return WINDOWS_BASELINE_ENV_KEYS_UPPER.has(key.toUpperCase());
}

/** Filters host environment variables using a default-deny allowlist before spawning agent/verification commands. */
export function scrubHostEnvForAgent(
  env: NodeJS.ProcessEnv,
  allowKeys?: ReadonlyArray<string>,
): Record<string, string> {
  const allowSet = new Set(allowKeys ?? []);
  const scrubbed: Record<string, string> = {};

  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string") {
      continue;
    }
    if (allowSet.has(key)) {
      scrubbed[key] = value;
      continue;
    }
    if (isExplicitlyStrippedEnvKey(key)) {
      continue;
    }
    if (isBaselineAllowedEnvKey(key)) {
      scrubbed[key] = value;
    }
  }

  return scrubbed;
}

function canonicalizePath(targetPath: string): string {
  const resolved = NodePath.resolve(targetPath);
  try {
    return NodeFS.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function escapeSbplString(value: string): string {
  return value
    .replace(/[\r\n\0]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

function uniqueNonEmptyStrings(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: Array<string> = [];
  for (const value of values) {
    if (value.length === 0 || seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

export interface MacSeatbeltProfileInput {
  readonly workspaceDir: string;
  readonly homeDir?: string | undefined;
  readonly extraReadDenied?: ReadonlyArray<string> | undefined;
  readonly allowNetwork?: boolean | undefined;
}

/** Builds a macOS Seatbelt (.sb) profile confining writes to workspaceDir + /tmp and blocking sensitive home dotfiles. */
export function buildMacSeatbeltProfile(input: MacSeatbeltProfileInput): string {
  const canonicalWorkspace = canonicalizePath(input.workspaceDir);
  const canonicalHome = canonicalizePath(input.homeDir ?? NodeOS.homedir());
  const execDir = canonicalizePath(NodePath.dirname(process.execPath));

  const readAllowedSubpaths = uniqueNonEmptyStrings([
    "/usr",
    "/bin",
    "/sbin",
    "/lib",
    "/System",
    "/Library",
    "/Applications",
    "/opt",
    "/etc",
    "/private/etc",
    "/var",
    "/private/var",
    "/dev",
    "/tmp",
    "/private/tmp",
    execDir,
    canonicalWorkspace,
  ]);

  const readDeniedSubpaths = uniqueNonEmptyStrings([
    canonicalizePath(NodePath.join(canonicalHome, ".ssh")),
    canonicalizePath(NodePath.join(canonicalHome, ".aws")),
    canonicalizePath(NodePath.join(canonicalHome, ".gnupg")),
    canonicalizePath(NodePath.join(canonicalHome, ".config", "gh")),
    ...(input.extraReadDenied ?? []).map((entry) => canonicalizePath(entry)),
  ]);

  const lines: Array<string> = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow signal (target self))",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow file-read-metadata)",
    "(allow file-read*",
    '  (literal "/")',
    ...readAllowedSubpaths.map((subpath) => `  (subpath "${escapeSbplString(subpath)}")`),
    ")",
    "(allow file-write*",
    `  (subpath "${escapeSbplString(canonicalWorkspace)}")`,
    '  (subpath "/tmp")',
    '  (subpath "/private/tmp")',
    '  (literal "/dev/null")',
    '  (literal "/dev/zero")',
    ")",
    "(deny file-read*",
    ...readDeniedSubpaths.map((subpath) => `  (subpath "${escapeSbplString(subpath)}")`),
    ")",
    input.allowNetwork === false ? "(deny network-outbound)" : "(allow network*)",
  ];

  return `${lines.join("\n")}\n`;
}

export interface BubblewrapArgsInput {
  readonly workspaceDir: string;
  readonly homeDir?: string | undefined;
  readonly allowNetwork?: boolean | undefined;
  readonly command: ReadonlyArray<string>;
}

/** Builds Linux bubblewrap (`bwrap`) CLI arguments confining writes to workspaceDir and hiding home dotfiles. */
export function buildBubblewrapArgs(input: BubblewrapArgsInput): ReadonlyArray<string> {
  const canonicalWorkspace = canonicalizePath(input.workspaceDir);
  const canonicalHome = canonicalizePath(input.homeDir ?? NodeOS.homedir());

  return [
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    canonicalHome,
    "--bind",
    canonicalWorkspace,
    canonicalWorkspace,
    "--die-with-parent",
    ...(input.allowNetwork === false ? ["--unshare-net"] : []),
    "--",
    ...input.command,
  ];
}

function defaultIsBinaryAvailable(binaryName: string): boolean {
  if (binaryName === "sandbox-exec" && NodeFS.existsSync("/usr/bin/sandbox-exec")) {
    return true;
  }
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(NodePath.delimiter)) {
    if (!dir) continue;
    const candidate = NodePath.join(dir, binaryName);
    try {
      NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
      return true;
    } catch {
      // Try next PATH entry.
    }
  }
  return false;
}

function defaultWriteProfileFile(profileContents: string): string {
  const fileName = `orbis-sandbox-${process.pid}-${NodeCrypto.randomUUID()}.sb`;
  const filePath = NodePath.join(NodeOS.tmpdir(), fileName);
  NodeFS.writeFileSync(filePath, profileContents, { encoding: "utf8", mode: 0o600 });
  return filePath;
}

export interface OsSandboxInvocationInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly workspaceDir: string;
  readonly sandboxMode?: OsSandboxMode | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly homeDir?: string | undefined;
  readonly extraReadDenied?: ReadonlyArray<string> | undefined;
  readonly allowNetwork?: boolean | undefined;
  readonly isBinaryAvailable?: ((binaryName: string) => boolean) | undefined;
  readonly writeProfileFile?: ((profileContents: string) => string) | undefined;
}

export interface OsSandboxInvocation {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly sandboxed: boolean;
  readonly cleanupProfilePath?: string | undefined;
}

/** Wraps a command in macOS `sandbox-exec` or Linux `bwrap` when workspace-write sandboxing is active and available. */
export function resolveOsSandboxInvocation(input: OsSandboxInvocationInput): OsSandboxInvocation {
  const sandboxMode = input.sandboxMode ?? "workspace-write";
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Default platform fallback when caller does not inject it.
  const platform = input.platform ?? process.platform;
  const passthrough: OsSandboxInvocation = {
    command: input.command,
    args: [...input.args],
    sandboxed: false,
  };

  if (sandboxMode === "unrestricted" || platform === "win32") {
    return passthrough;
  }

  const isBinaryAvailable = input.isBinaryAvailable ?? defaultIsBinaryAvailable;

  if (platform === "darwin") {
    if (!isBinaryAvailable("sandbox-exec")) {
      return passthrough;
    }
    const profile = buildMacSeatbeltProfile({
      workspaceDir: input.workspaceDir,
      homeDir: input.homeDir,
      extraReadDenied: input.extraReadDenied,
      allowNetwork: input.allowNetwork,
    });
    const writeProfileFile = input.writeProfileFile ?? defaultWriteProfileFile;
    const profilePath = writeProfileFile(profile);
    return {
      command: "sandbox-exec",
      args: ["-f", profilePath, input.command, ...input.args],
      sandboxed: true,
      cleanupProfilePath: profilePath,
    };
  }

  if (platform === "linux") {
    if (!isBinaryAvailable("bwrap")) {
      return passthrough;
    }
    return {
      command: "bwrap",
      args: buildBubblewrapArgs({
        workspaceDir: input.workspaceDir,
        homeDir: input.homeDir,
        allowNetwork: input.allowNetwork,
        command: [input.command, ...input.args],
      }),
      sandboxed: true,
    };
  }

  return passthrough;
}
