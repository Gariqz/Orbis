#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { selectCliRuntimeExternalDependencies } from "../../../scripts/lib/cli-external-packages.ts";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const tauriRoot = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(tauriRoot, "../..");
const args = new Set(process.argv.slice(2));
const skipBuild = args.has("--skip-build");
const devOnly = args.has("--dev");

// oxlint-disable-next-line t3code/no-global-process-runtime -- standalone build script outside Effect runtime
const platform = process.platform;
// oxlint-disable-next-line t3code/no-global-process-runtime -- standalone build script outside Effect runtime
const arch = process.arch === "x64" ? "x64" : "arm64";
const bundleNode =
  args.has("--bundle-node") || (platform === "win32" && process.env.ORBIS_BUNDLE_NODE !== "0");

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

function resolveVpCommand() {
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

function run(cmd, cmdArgs, cwd = repoRoot, extraEnv = {}) {
  const resolvedCmd = cmd === "vp" ? resolveVpCommand() : cmd;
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

function parseSimpleCatalogFromWorkspaceYaml(yamlText) {
  const catalog = {};
  let inCatalog = false;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    if (/^catalog:\s*$/.test(rawLine)) {
      inCatalog = true;
      continue;
    }
    if (inCatalog) {
      if (/^\S/.test(rawLine) && rawLine.trim() !== "") {
        inCatalog = false;
        continue;
      }
      const match = /^\s+["']?([^"':]+)["']?:\s*["']?([^"'#\s]+)["']?/.exec(rawLine);
      if (match?.[1] && match[2]) {
        catalog[match[1]] = match[2];
      }
    }
  }
  return catalog;
}

if (!skipBuild) {
  if (!devOnly) {
    run("vp", ["run", "--filter", "@t3tools/web", "build"], repoRoot, {
      T3CODE_WEB_SOURCEMAP: "0",
    });
  }
  run("vp", ["run", "--filter", "t3", "build:bundle"]);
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

const monitorBinaryName = platform === "win32" ? "t3-resource-monitor.exe" : "t3-resource-monitor";
const monitorTargetDir = NodePath.join(repoRoot, "native", "resource-monitor", "target");
const monitorCandidates = [
  NodePath.join(monitorTargetDir, "release", monitorBinaryName),
  ...(platform === "win32"
    ? [
        NodePath.join(
          monitorTargetDir,
          arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc",
          "release",
          monitorBinaryName,
        ),
      ]
    : []),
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
const catalog = parseSimpleCatalogFromWorkspaceYaml(workspaceYaml);

const resolvedServerDeps = Object.fromEntries(
  Object.entries(serverPkg.dependencies ?? {}).map(([name, version]) => [
    name,
    version === "catalog:" ? (catalog[name] ?? version) : version,
  ]),
);

const fffNodeVersion = resolvedServerDeps["@ff-labs/fff-node"];
const fffBinPackage = fffBinaryPackageName(platform, arch);
const dependencies = {
  ...selectCliRuntimeExternalDependencies(resolvedServerDeps),
  ...(fffNodeVersion ? { [fffBinPackage]: fffNodeVersion } : {}),
};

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

NodeFS.writeFileSync(
  NodePath.join(serverResourcesDir, "pnpm-workspace.yaml"),
  [
    "supportedArchitectures:",
    "  os:",
    `    - ${platform}`,
    "  cpu:",
    `    - ${arch}`,
    "nodeLinker: hoisted",
    "allowBuilds:",
    "  koffi: false",
    "  node-pty: true",
    "  objc-js: false",
    "  bufferutil: false",
    "  utf-8-validate: false",
    "",
  ].join("\n"),
);

run("vp", ["install", "--prod"], serverResourcesDir);

const PRUNABLE_FILE_SUFFIXES = [".map", ".d.ts", ".d.mts", ".d.cts"];

function pruneNodeModulesArtifacts(rootDir) {
  if (!NodeFS.existsSync(rootDir)) return;
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (
        entry.isFile() &&
        PRUNABLE_FILE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))
      ) {
        NodeFS.rmSync(fullPath, { force: true });
      }
    }
  }
}

const nodeModulesDir = NodePath.join(serverResourcesDir, "node_modules");
pruneNodeModulesArtifacts(nodeModulesDir);

const platformKey = `${platform}-${arch}`;
const prebuildsDir = NodePath.join(nodeModulesDir, "node-pty", "prebuilds");
if (NodeFS.existsSync(prebuildsDir)) {
  for (const entry of NodeFS.readdirSync(prebuildsDir)) {
    if (entry !== platformKey) {
      NodeFS.rmSync(NodePath.join(prebuildsDir, entry), { recursive: true, force: true });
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

for (const removePath of [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  NodePath.join("node_modules", ".pnpm"),
  NodePath.join("node_modules", ".modules.yaml"),
  NodePath.join("node_modules", ".pnpm-workspace-state-v1.json"),
  NodePath.join("node_modules", ".bin"),
]) {
  NodeFS.rmSync(NodePath.join(serverResourcesDir, removePath), { recursive: true, force: true });
}

if (bundleNode) {
  const nodeSrc = process.execPath;
  if (!NodeFS.existsSync(nodeSrc)) {
    throw new Error(`Cannot bundle Node runtime: process.execPath missing at ${nodeSrc}`);
  }
  if (platform === "win32" && !NodePath.basename(nodeSrc).toLowerCase().endsWith(".exe")) {
    throw new Error(`Cannot bundle Node runtime on Windows: expected .exe binary, got ${nodeSrc}`);
  }
  const nodeDest = NodePath.join(serverResourcesDir, platform === "win32" ? "node.exe" : "node");
  NodeFS.copyFileSync(nodeSrc, nodeDest);
  if (platform !== "win32") {
    NodeFS.chmodSync(nodeDest, 0o755);
  }
  const sizeMiB = (NodeFS.statSync(nodeDest).size / (1024 * 1024)).toFixed(1);
  console.log(`Bundled Node runtime (${sizeMiB} MiB) into ${nodeDest}`);
}

console.log(`Staged Tauri server resources into ${serverResourcesDir}`);
