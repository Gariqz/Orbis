#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { selectCliRuntimeExternalDependencies } from "../../../scripts/lib/cli-external-packages.ts";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const tauriRoot = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(tauriRoot, "../..");

const VALID_TARGET_ARCHES = new Set(["x64", "arm64"]);
const PE_MACHINE_BY_ARCH = {
  x64: 0x8664,
  arm64: 0xaa64,
};
const VALID_MACHO_MAGICS = new Set([
  0xcffaedfe, 0xfeedfacf, 0xcefaedfe, 0xfeedface, 0xcafebabe, 0xbebafeca,
]);

const PRUNABLE_FILE_SUFFIXES = [".map", ".d.ts", ".d.mts", ".d.cts"];
const PRUNABLE_TEST_DIR_NAMES = new Set(["__tests__", "test", "tests"]);
const SPEECH_SUPPORTED_PLATFORMS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "linux-x64",
  "linux-arm64",
]);
const KNOWN_NON_RUNTIME_DIRS = [
  ["node-pty", "src"],
  ["node-pty", "typings"],
  ["node-pty", "scripts"],
  ["koffi", "doc"],
  ["koffi", "vendor"],
  ["zod", "src"],
  ["undici", "docs"],
  ["undici", "types"],
  ["playwright-core", "bin"],
  ["playwright-core", "lib", "tools"],
  ["playwright-core", "lib", "vite"],
  ["playwright-core", "types"],
  ["@cursor", "sdk", "dist", "bundled"],
  ["@cursor", "sdk", "dist", "cjs"],
];

const MANIFEST_PARITY_TARGETS = [
  { relativePath: "apps/web/package.json", kind: "json" },
  { relativePath: "packages/contracts/package.json", kind: "json" },
  { relativePath: "apps/desktop/package.json", kind: "json" },
  { relativePath: "apps/server/package.json", kind: "json" },
  { relativePath: "native/desktop-tauri/tauri.conf.json", kind: "json" },
  { relativePath: "native/desktop-tauri/Cargo.toml", kind: "cargo" },
];

function readCargoPackageVersion(cargoPath) {
  const cargoToml = NodeFS.readFileSync(cargoPath, "utf8");
  let inPackageSection = false;

  for (const rawLine of cargoToml.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }

    const sectionMatch = /^\[([^\]]+)\](?:\s*#.*)?$/.exec(trimmed);
    if (sectionMatch) {
      inPackageSection = sectionMatch[1].trim() === "package";
      continue;
    }

    if (!inPackageSection) {
      continue;
    }

    const versionMatch = /^version\s*=\s*["']([^"']+)["'](?:\s*#.*)?$/.exec(trimmed);
    if (versionMatch) {
      return versionMatch[1].trim();
    }
  }

  throw new Error(`Missing [package] version in ${cargoPath}`);
}

function readJsonManifestVersion(manifestPath) {
  const parsed = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
  if (typeof parsed.version !== "string" || parsed.version.trim().length === 0) {
    throw new Error(`Missing version string in ${manifestPath}`);
  }
  return parsed.version.trim();
}

export function verifyManifestVersionParity(targetRepoRoot = repoRoot) {
  const manifests = MANIFEST_PARITY_TARGETS.map(({ relativePath, kind }) => {
    const fullPath = NodePath.join(targetRepoRoot, relativePath);
    const version =
      kind === "cargo" ? readCargoPackageVersion(fullPath) : readJsonManifestVersion(fullPath);
    return { relativePath, version };
  });

  const uniqueVersions = new Set(manifests.map((entry) => entry.version));
  if (uniqueVersions.size !== 1) {
    const summary = manifests
      .map((entry) => `  - ${entry.relativePath}: ${entry.version}`)
      .join("\n");
    throw new Error(`Manifest version mismatch across release manifests:\n${summary}`);
  }

  return manifests[0].version;
}

export function defaultTargetArch(hostArch) {
  return hostArch === "x64" ? "x64" : "arm64";
}

export function parseCliArgs(argv, fallbackArch = "arm64") {
  let skipBuild = false;
  let devOnly = false;
  let bundleNodeFlag = false;
  let noBundleNodeFlag = false;
  let targetArch = fallbackArch;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--dev") {
      devOnly = true;
    } else if (arg === "--bundle-node") {
      bundleNodeFlag = true;
    } else if (arg === "--no-bundle-node") {
      noBundleNodeFlag = true;
    } else if (arg === "--target-arch") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error("Missing value for --target-arch (expected 'x64' or 'arm64').");
      }
      targetArch = next;
      i += 1;
    } else if (arg.startsWith("--target-arch=")) {
      targetArch = arg.slice("--target-arch=".length);
    }
  }

  if (!VALID_TARGET_ARCHES.has(targetArch)) {
    throw new Error(`Invalid --target-arch value '${targetArch}': expected 'x64' or 'arm64'.`);
  }

  return {
    skipBuild,
    devOnly,
    bundleNodeFlag,
    noBundleNodeFlag,
    targetArch,
  };
}

export function shouldBundleNode(
  platform,
  { bundleNodeFlag = false, noBundleNodeFlag = false } = {},
  envValue = process.env.ORBIS_BUNDLE_NODE,
) {
  return (
    !noBundleNodeFlag &&
    (bundleNodeFlag ||
      envValue === "1" ||
      ((platform === "win32" || platform === "darwin") && envValue !== "0"))
  );
}

export function rustTargetTriple(platform, targetArch) {
  if (platform === "win32") {
    return targetArch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  }
  if (platform === "darwin") {
    return targetArch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (platform === "linux") {
    return targetArch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  }
  return null;
}

export function readPeMachine(filePath) {
  const fd = NodeFS.openSync(filePath, "r");
  try {
    const dosHeader = Buffer.alloc(0x40);
    const dosBytesRead = NodeFS.readSync(fd, dosHeader, 0, dosHeader.length, 0);
    if (dosBytesRead < 0x40 || dosHeader.readUInt16LE(0) !== 0x5a4d) {
      throw new Error(`Not a valid PE binary (missing MZ header): ${filePath}`);
    }

    const peOffset = dosHeader.readUInt32LE(0x3c);
    const peHeader = Buffer.alloc(6);
    const peBytesRead = NodeFS.readSync(fd, peHeader, 0, peHeader.length, peOffset);
    if (peBytesRead < 6 || peHeader.readUInt32LE(0) !== 0x00004550) {
      throw new Error(`Not a valid PE binary (missing PE signature): ${filePath}`);
    }

    return peHeader.readUInt16LE(4);
  } finally {
    NodeFS.closeSync(fd);
  }
}

function readMachOMagic(filePath) {
  const fd = NodeFS.openSync(filePath, "r");
  try {
    const header = Buffer.alloc(4);
    const bytesRead = NodeFS.readSync(fd, header, 0, header.length, 0);
    if (bytesRead < 4) {
      throw new Error(`Not a valid Mach-O binary (file shorter than 4 bytes): ${filePath}`);
    }
    return header.readUInt32BE(0);
  } finally {
    NodeFS.closeSync(fd);
  }
}

export function assertNodeBinaryArch(nodePath, platform, targetArch) {
  if (!VALID_TARGET_ARCHES.has(targetArch)) {
    throw new Error(`Invalid targetArch '${targetArch}': expected 'x64' or 'arm64'.`);
  }

  if (platform === "win32") {
    const expectedMachine = PE_MACHINE_BY_ARCH[targetArch];
    const actualMachine = readPeMachine(nodePath);
    if (actualMachine !== expectedMachine) {
      throw new Error(
        `Staged Windows Node binary architecture mismatch at ${nodePath}: expected ${targetArch} (0x${expectedMachine.toString(16)}), got 0x${actualMachine.toString(16)}.`,
      );
    }
    return;
  }

  if (platform === "darwin") {
    const magic = readMachOMagic(nodePath);
    if (!VALID_MACHO_MAGICS.has(magic)) {
      throw new Error(
        `Staged macOS Node binary at ${nodePath} does not have a valid Mach-O magic header (got 0x${magic.toString(16).padStart(8, "0")}).`,
      );
    }
  }
}

function stripYamlScalarQuotesAndComment(rawValue) {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) return "";
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    const closingIndex = trimmed.indexOf(quote, 1);
    return closingIndex === -1 ? trimmed.slice(1) : trimmed.slice(1, closingIndex);
  }
  return trimmed.replace(/\s+#.*$/, "").trim();
}

function parseYamlKeyValueLine(rawLine) {
  const doubleQuoted = /^\s+"([^"]+)"\s*:\s*(.*)$/.exec(rawLine);
  if (doubleQuoted) {
    return [doubleQuoted[1], stripYamlScalarQuotesAndComment(doubleQuoted[2])];
  }
  const singleQuoted = /^\s+'([^']+)'\s*:\s*(.*)$/.exec(rawLine);
  if (singleQuoted) {
    return [singleQuoted[1], stripYamlScalarQuotesAndComment(singleQuoted[2])];
  }
  const unquoted = /^\s+([^:\s][^:]*?)\s*:\s*(.*)$/.exec(rawLine);
  if (unquoted) {
    return [unquoted[1].trim(), stripYamlScalarQuotesAndComment(unquoted[2])];
  }
  return null;
}

export function parseWorkspaceMetadata(yamlText) {
  const catalog = {};
  const overrides = {};
  const patchedDependencies = {};
  const sections = {
    catalog,
    overrides,
    patchedDependencies,
  };

  let activeSection = null;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }

    if (/^\S/.test(rawLine)) {
      const sectionMatch = /^([A-Za-z0-9_]+):\s*(?:#.*)?$/.exec(rawLine);
      activeSection =
        sectionMatch && Object.hasOwn(sections, sectionMatch[1]) ? sectionMatch[1] : null;
      continue;
    }

    if (activeSection === null) {
      continue;
    }

    const parsed = parseYamlKeyValueLine(rawLine);
    if (parsed && parsed[0] && parsed[1]) {
      sections[activeSection][parsed[0]] = parsed[1];
    }
  }

  return {
    catalog,
    overrides,
    patchedDependencies,
  };
}

export function resolveCatalogDependencies(dependencies, catalog, contextLabel = "workspace") {
  return Object.fromEntries(
    Object.entries(dependencies).map(([name, spec]) => {
      if (typeof spec !== "string" || !spec.startsWith("catalog:")) {
        return [name, spec];
      }

      const catalogKey = spec.slice("catalog:".length).trim();
      const selector = name.split(">").at(-1) ?? name;
      const versionIndex = selector.indexOf("@", 1);
      const packageName = versionIndex === -1 ? selector : selector.slice(0, versionIndex);
      const lookupKey = catalogKey.length > 0 ? catalogKey : packageName;
      const resolved = catalog[lookupKey];

      if (typeof resolved !== "string" || resolved.length === 0) {
        throw new Error(
          `Unable to resolve '${spec}' for ${contextLabel} entry '${name}' (expected '${lookupKey}' in root catalog).`,
        );
      }

      return [name, resolved];
    }),
  );
}

function getPatchedDependencyPackageName(patchKey) {
  const versionSeparator = patchKey.lastIndexOf("@");
  return versionSeparator > 0 ? patchKey.slice(0, versionSeparator) : patchKey;
}

export function createStagePatchedDependencies(patchedDependencies, dependencies) {
  return Object.fromEntries(
    Object.entries(patchedDependencies).filter(([patchKey]) =>
      Object.hasOwn(dependencies, getPatchedDependencyPackageName(patchKey)),
    ),
  );
}

export function formatStageWorkspaceYaml({
  platform,
  arch,
  allowBuilds,
  overrides = {},
  patchedDependencies = {},
}) {
  const lines = [
    "supportedArchitectures:",
    "  os:",
    `    - ${platform}`,
    "  cpu:",
    `    - ${arch}`,
    ...(platform === "linux" ? ["  libc:", "    - glibc"] : []),
    "nodeLinker: hoisted",
  ];

  const allowBuildEntries = Object.entries(allowBuilds);
  if (allowBuildEntries.length > 0) {
    lines.push("allowBuilds:");
    for (const [pkg, allowed] of allowBuildEntries) {
      lines.push(`  ${JSON.stringify(pkg)}: ${allowed}`);
    }
  }

  const overrideEntries = Object.entries(overrides);
  if (overrideEntries.length > 0) {
    lines.push("overrides:");
    for (const [selector, spec] of overrideEntries) {
      lines.push(`  ${JSON.stringify(selector)}: ${JSON.stringify(spec)}`);
    }
  }

  const patchEntries = Object.entries(patchedDependencies);
  if (patchEntries.length > 0) {
    lines.push("patchedDependencies:");
    for (const [patchKey, patchPath] of patchEntries) {
      lines.push(`  ${JSON.stringify(patchKey)}: ${JSON.stringify(patchPath)}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

function pruneConptyDirectory(conptyDir, platform, arch) {
  if (!NodeFS.existsSync(conptyDir)) return;
  if (platform !== "win32") {
    NodeFS.rmSync(conptyDir, { recursive: true, force: true });
    return;
  }

  const expectedWin10Dir = `win10-${arch}`;
  const stack = [conptyDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const fullPath = NodePath.join(current, entry.name);
      if (entry.name.startsWith("win10-")) {
        if (entry.name !== expectedWin10Dir) {
          NodeFS.rmSync(fullPath, { recursive: true, force: true });
        }
      } else {
        stack.push(fullPath);
      }
    }
  }
}

function pruneEmptyDirectoriesBottomUp(dir, isRoot = true) {
  if (!NodeFS.existsSync(dir)) return;
  const stat = NodeFS.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return;

  for (const name of NodeFS.readdirSync(dir)) {
    pruneEmptyDirectoriesBottomUp(NodePath.join(dir, name), false);
  }

  if (!isRoot && NodeFS.readdirSync(dir).length === 0) {
    NodeFS.rmdirSync(dir);
  }
}

function isPrunableMarkdownFile(fileName) {
  const lower = fileName.toLowerCase();
  return lower.endsWith(".md") && !lower.startsWith("license");
}

export function pruneNonRuntimeArtifacts(nodeModulesDir, { platform, arch }) {
  if (!NodeFS.existsSync(nodeModulesDir)) return;

  pruneConptyDirectory(
    NodePath.join(nodeModulesDir, "node-pty", "third_party", "conpty"),
    platform,
    arch,
  );

  for (const segments of KNOWN_NON_RUNTIME_DIRS) {
    NodeFS.rmSync(NodePath.join(nodeModulesDir, ...segments), { recursive: true, force: true });
  }

  const platformKey = `${platform}-${arch}`;
  const prebuildsDir = NodePath.join(nodeModulesDir, "node-pty", "prebuilds");
  if (NodeFS.existsSync(prebuildsDir)) {
    for (const entry of NodeFS.readdirSync(prebuildsDir, { withFileTypes: true })) {
      if (entry.name !== platformKey) {
        NodeFS.rmSync(NodePath.join(prebuildsDir, entry.name), { recursive: true, force: true });
      }
    }
  }

  const koffiBuildDir = NodePath.join(nodeModulesDir, "koffi", "build", "koffi");
  const koffiPlatformKey = `${platform}_${arch}`;
  if (NodeFS.existsSync(koffiBuildDir)) {
    for (const entry of NodeFS.readdirSync(koffiBuildDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== koffiPlatformKey) {
        NodeFS.rmSync(NodePath.join(koffiBuildDir, entry.name), { recursive: true, force: true });
      }
    }
  }

  const transcribeCppDir = NodePath.join(nodeModulesDir, "@transcribe-cpp");
  if (NodeFS.existsSync(transcribeCppDir)) {
    const platformPkgPattern = /(?:^|-)(darwin|win32|linux)-[^-]+$/;
    for (const entry of NodeFS.readdirSync(transcribeCppDir, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        platformPkgPattern.test(entry.name) &&
        entry.name !== platformKey &&
        !entry.name.endsWith(`-${platformKey}`)
      ) {
        NodeFS.rmSync(NodePath.join(transcribeCppDir, entry.name), {
          recursive: true,
          force: true,
        });
      }
    }
  }

  const stack = [nodeModulesDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        if (PRUNABLE_TEST_DIR_NAMES.has(entry.name)) {
          NodeFS.rmSync(fullPath, { recursive: true, force: true });
        } else {
          stack.push(fullPath);
        }
      } else if (
        entry.isFile() &&
        (PRUNABLE_FILE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix)) ||
          isPrunableMarkdownFile(entry.name))
      ) {
        NodeFS.rmSync(fullPath, { force: true });
      }
    }
  }

  pruneEmptyDirectoriesBottomUp(nodeModulesDir);
}

export function dereferenceSymlinks(rootDir) {
  if (!NodeFS.existsSync(rootDir)) return;

  const walk = (currentDir, isRoot) => {
    for (const name of NodeFS.readdirSync(currentDir)) {
      if (isRoot && (name === ".pnpm" || name === ".bin")) {
        continue;
      }

      const fullPath = NodePath.join(currentDir, name);
      const stat = NodeFS.lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        const resolvedTarget = NodeFS.realpathSync(fullPath);
        const targetStat = NodeFS.statSync(resolvedTarget);
        const tempPath = NodePath.join(
          currentDir,
          `.deref-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        );

        try {
          if (targetStat.isDirectory()) {
            NodeFS.cpSync(resolvedTarget, tempPath, { recursive: true, dereference: true });
          } else {
            NodeFS.copyFileSync(resolvedTarget, tempPath);
          }
          NodeFS.rmSync(fullPath, { recursive: true, force: true });
          NodeFS.renameSync(tempPath, fullPath);
        } catch (error) {
          NodeFS.rmSync(tempPath, { recursive: true, force: true });
          throw error;
        }

        if (targetStat.isDirectory()) {
          walk(fullPath, false);
        }
      } else if (stat.isDirectory()) {
        walk(fullPath, false);
      }
    }
  };

  walk(rootDir, true);
}

export function assertNoSymlinks(rootDir) {
  if (!NodeFS.existsSync(rootDir)) return;

  const symlinks = [];
  const rootStat = NodeFS.lstatSync(rootDir);
  if (rootStat.isSymbolicLink()) {
    symlinks.push(rootDir);
  } else if (rootStat.isDirectory()) {
    const stack = [rootDir];
    while (stack.length > 0) {
      const current = stack.pop();
      for (const name of NodeFS.readdirSync(current)) {
        const fullPath = NodePath.join(current, name);
        const stat = NodeFS.lstatSync(fullPath);
        if (stat.isSymbolicLink()) {
          symlinks.push(fullPath);
        } else if (stat.isDirectory()) {
          stack.push(fullPath);
        }
      }
    }
  }

  if (symlinks.length > 0) {
    throw new Error(`Remaining symlinks detected in ${rootDir}: ${symlinks.join(", ")}`);
  }
}

function normalizeWindowsPathEntry(entry) {
  const trimmed = entry.trim().replace(/^"|"$/g, "");
  const msysMatch = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(trimmed);
  if (msysMatch) {
    const drive = msysMatch[1].toUpperCase();
    const rest = (msysMatch[2] ?? "").replaceAll("/", "\\");
    return `${drive}:\\${rest}`;
  }
  return trimmed;
}

function resolveVpCommand(platform) {
  const explicit = process.env.VP_BIN?.trim();
  if (explicit) {
    return explicit;
  }

  if (platform === "win32") {
    const userProfile = process.env.USERPROFILE?.trim();
    const localAppData = process.env.LOCALAPPDATA?.trim();
    const candidates = [
      ...(userProfile
        ? [
            NodePath.join(userProfile, ".vite-plus", "bin", "vp.exe"),
            NodePath.join(userProfile, ".vite-plus", "bin", "vp.cmd"),
          ]
        : []),
      ...(localAppData ? [NodePath.join(localAppData, "vite-plus", "bin", "vp.exe")] : []),
    ];

    for (const candidate of candidates) {
      if (NodeFS.existsSync(candidate)) {
        return candidate;
      }
    }

    const pathEnv = process.env.PATH ?? "";
    for (const rawSegment of pathEnv.split(NodePath.delimiter)) {
      if (!rawSegment.trim()) continue;
      const dir = normalizeWindowsPathEntry(rawSegment);
      for (const binName of ["vp.exe", "vp.cmd"]) {
        const candidate = NodePath.join(dir, binName);
        if (NodeFS.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  return "vp";
}

function run(cmd, cmdArgs, platform, cwd = repoRoot, extraEnv = {}) {
  const resolvedCmd = cmd === "vp" ? resolveVpCommand(platform) : cmd;
  const lowerCmd = resolvedCmd.toLowerCase();
  const useShell =
    platform === "win32" &&
    (lowerCmd.endsWith(".cmd") ||
      lowerCmd.endsWith(".bat") ||
      (!resolvedCmd.includes("/") && !resolvedCmd.includes("\\")));
  NodeChildProcess.execFileSync(resolvedCmd, cmdArgs, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
    shell: useShell,
  });
}

function fffBinaryPackageName(targetPlatform, targetArch) {
  const map = {
    darwin: `@ff-labs/fff-bin-darwin-${targetArch}`,
    win32: `@ff-labs/fff-bin-win32-${targetArch}`,
    linux: `@ff-labs/fff-bin-linux-${targetArch}-gnu`,
  };
  return map[targetPlatform] ?? map.linux;
}

export function verifyStagedSpeechRuntime(stagedServerDir, nodeBinaryPath = process.execPath) {
  const nodeBin = nodeBinaryPath || process.execPath;
  const entryPath = NodePath.join(
    stagedServerDir,
    "node_modules",
    "transcribe-cpp",
    "dist",
    "index.js",
  );
  if (!NodeFS.existsSync(entryPath)) {
    throw new Error(
      `Staged speech runtime check failed: missing transcribe-cpp entry at ${entryPath}`,
    );
  }

  const entryUrl = NodeURL.pathToFileURL(NodePath.resolve(entryPath)).href;
  const probeScript = [
    "const mod = await import(process.argv[1]);",
    'if (typeof mod.getAvailableBackends !== "function") {',
    '  throw new Error("transcribe-cpp missing getAvailableBackends export");',
    "}",
    "const backends = mod.getAvailableBackends();",
    "if (!Array.isArray(backends)) {",
    "  throw new Error(`Expected getAvailableBackends() to return an array, got ${typeof backends}`);",
    "}",
  ].join("\n");

  const result = NodeChildProcess.spawnSync(
    nodeBin,
    ["--input-type=module", "-e", probeScript, entryUrl],
    {
      cwd: stagedServerDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (result.error) {
    throw new Error(
      `Staged speech runtime verification failed to spawn ${nodeBin}: ${result.error.message}`,
      { cause: result.error },
    );
  }
  if (result.status !== 0) {
    const details = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
    throw new Error(
      `Staged speech runtime verification failed (exit ${result.status ?? "unknown"})${details ? `:\n${details}` : ""}`,
    );
  }
}

function main() {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone build script outside Effect runtime
  const platform = process.platform;
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone build script outside Effect runtime
  const hostArch = process.arch;
  const fallbackArch = defaultTargetArch(hostArch);
  const { skipBuild, devOnly, bundleNodeFlag, noBundleNodeFlag, targetArch } = parseCliArgs(
    process.argv.slice(2),
    fallbackArch,
  );
  const bundleNode = shouldBundleNode(platform, { bundleNodeFlag, noBundleNodeFlag });

  verifyManifestVersionParity(repoRoot);

  if (!skipBuild) {
    if (!devOnly) {
      run("vp", ["run", "--filter", "@t3tools/web", "build"], platform, repoRoot, {
        T3CODE_WEB_SOURCEMAP: "0",
      });
    }
    run("vp", ["run", "--filter", "t3", "build:bundle"], platform);
  }

  const serverResourcesDir = NodePath.join(tauriRoot, "resources", "server");
  const serverDistDest = NodePath.join(serverResourcesDir, "dist");
  NodeFS.rmSync(serverResourcesDir, { recursive: true, force: true });
  NodeFS.mkdirSync(serverDistDest, { recursive: true });

  if (devOnly) {
    console.log("Dev mode (--dev): ensured apps/server bundle is built.");
    process.exit(0);
  }

  const serverDistSrc = NodePath.join(repoRoot, "apps", "server", "dist");
  for (const entry of NodeFS.readdirSync(serverDistSrc, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".map")) continue;
    NodeFS.copyFileSync(
      NodePath.join(serverDistSrc, entry.name),
      NodePath.join(serverDistDest, entry.name),
    );
  }

  const serverWasmSrc = NodePath.join(serverDistSrc, "wasm");
  const serverSimdWasmSrc = NodePath.join(serverWasmSrc, "simd.wasm");
  if (!NodeFS.existsSync(serverSimdWasmSrc)) {
    throw new Error(
      `Missing Baileys WASM asset at ${serverSimdWasmSrc}. Rebuild apps/server before staging Tauri resources.`,
    );
  }
  if (NodeFS.existsSync(serverWasmSrc)) {
    NodeFS.cpSync(serverWasmSrc, NodePath.join(serverDistDest, "wasm"), { recursive: true });
  }

  const monitorBinaryName =
    platform === "win32" ? "t3-resource-monitor.exe" : "t3-resource-monitor";
  const monitorTargetDir = NodePath.join(repoRoot, "native", "resource-monitor", "target");
  const targetTriple = rustTargetTriple(platform, targetArch);
  const monitorCandidates = [
    ...(targetTriple
      ? [NodePath.join(monitorTargetDir, targetTriple, "release", monitorBinaryName)]
      : []),
    NodePath.join(monitorTargetDir, "release", monitorBinaryName),
  ];
  const resourceMonitorSrc = monitorCandidates.find((candidate) => NodeFS.existsSync(candidate));
  if (resourceMonitorSrc) {
    const monitorDest = NodePath.join(serverResourcesDir, monitorBinaryName);
    NodeFS.copyFileSync(resourceMonitorSrc, monitorDest);
    if (platform !== "win32") {
      NodeFS.chmodSync(monitorDest, 0o755);
    }
  }

  const rootPkg = JSON.parse(NodeFS.readFileSync(NodePath.join(repoRoot, "package.json"), "utf8"));
  const serverPkg = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, "apps", "server", "package.json"), "utf8"),
  );
  const workspaceYaml = NodeFS.readFileSync(NodePath.join(repoRoot, "pnpm-workspace.yaml"), "utf8");
  const { catalog, overrides, patchedDependencies } = parseWorkspaceMetadata(workspaceYaml);

  const resolvedServerDeps = resolveCatalogDependencies(
    serverPkg.dependencies ?? {},
    catalog,
    "apps/server/package.json",
  );
  const resolvedOverrides = resolveCatalogDependencies(
    overrides,
    catalog,
    "pnpm-workspace.yaml overrides",
  );

  const fffNodeVersion = resolvedServerDeps["@ff-labs/fff-node"];
  const fffBinPackage = fffBinaryPackageName(platform, targetArch);
  const dependencies = {
    ...selectCliRuntimeExternalDependencies(resolvedServerDeps),
    ...(fffNodeVersion ? { [fffBinPackage]: fffNodeVersion } : {}),
  };
  const stagePatchedDependencies = createStagePatchedDependencies(
    patchedDependencies,
    dependencies,
  );

  NodeFS.writeFileSync(
    NodePath.join(serverResourcesDir, "package.json"),
    `${JSON.stringify(
      {
        name: "t3-runtime",
        version: serverPkg.version,
        private: true,
        packageManager: rootPkg.packageManager,
        dependencies,
      },
      null,
      2,
    )}\n`,
  );

  const allowBuilds = {
    koffi: false,
    "node-pty": true,
    "objc-js": false,
    bufferutil: false,
    "utf-8-validate": false,
  };
  NodeFS.writeFileSync(
    NodePath.join(serverResourcesDir, "pnpm-workspace.yaml"),
    formatStageWorkspaceYaml({
      platform,
      arch: targetArch,
      allowBuilds,
      overrides: resolvedOverrides,
      patchedDependencies: stagePatchedDependencies,
    }),
  );

  for (const [patchKey, patchRelPath] of Object.entries(stagePatchedDependencies)) {
    const srcPatch = NodePath.join(repoRoot, patchRelPath);
    if (!NodeFS.existsSync(srcPatch)) {
      throw new Error(`Missing patch file for ${patchKey}: ${srcPatch}`);
    }
    const destPatch = NodePath.join(serverResourcesDir, patchRelPath);
    NodeFS.mkdirSync(NodePath.dirname(destPatch), { recursive: true });
    NodeFS.copyFileSync(srcPatch, destPatch);
  }

  run("vp", ["install", "--prod"], platform, serverResourcesDir);

  const nodeModulesDir = NodePath.join(serverResourcesDir, "node_modules");
  dereferenceSymlinks(nodeModulesDir);

  for (const removePath of [
    "package.json",
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
    "patches",
    NodePath.join("node_modules", ".pnpm"),
    NodePath.join("node_modules", ".modules.yaml"),
    NodePath.join("node_modules", ".pnpm-workspace-state-v1.json"),
    NodePath.join("node_modules", ".bin"),
  ]) {
    NodeFS.rmSync(NodePath.join(serverResourcesDir, removePath), {
      recursive: true,
      force: true,
    });
  }

  pruneNonRuntimeArtifacts(nodeModulesDir, { platform, arch: targetArch });
  assertNoSymlinks(serverResourcesDir);

  let nodeBinaryPath = process.execPath;
  if (bundleNode) {
    const nodeSrc = process.execPath;
    if (!NodeFS.existsSync(nodeSrc)) {
      throw new Error(`Cannot bundle Node runtime: process.execPath missing at ${nodeSrc}`);
    }
    if (platform === "win32" && !NodePath.basename(nodeSrc).toLowerCase().endsWith(".exe")) {
      throw new Error(
        `Cannot bundle Node runtime on Windows: expected .exe binary, got ${nodeSrc}`,
      );
    }
    const nodeDest = NodePath.join(serverResourcesDir, platform === "win32" ? "node.exe" : "node");
    NodeFS.copyFileSync(nodeSrc, nodeDest);
    if (platform !== "win32") {
      NodeFS.chmodSync(nodeDest, 0o755);
    }
    try {
      assertNodeBinaryArch(nodeDest, platform, targetArch);
    } catch (error) {
      NodeFS.rmSync(nodeDest, { force: true });
      throw error;
    }
    nodeBinaryPath = nodeDest;
    const sizeMiB = (NodeFS.statSync(nodeDest).size / (1024 * 1024)).toFixed(1);
    console.log(`Bundled Node runtime (${sizeMiB} MiB) into ${nodeDest}`);
  }

  // transcribe-cpp only ships prebuilds for SPEECH_SUPPORTED_PLATFORMS (e.g. not win32-arm64).
  if (targetArch === hostArch && SPEECH_SUPPORTED_PLATFORMS.has(`${platform}-${targetArch}`)) {
    verifyStagedSpeechRuntime(serverResourcesDir, nodeBinaryPath);
  }

  console.log(`Staged Tauri server resources into ${serverResourcesDir}`);
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
if (isDirectExecution) {
  main();
}
