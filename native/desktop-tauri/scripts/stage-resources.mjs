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

function run(cmd, cmdArgs, cwd = repoRoot, extraEnv = {}) {
  NodeChildProcess.execFileSync(cmd, cmdArgs, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
    shell: platform === "win32",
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

const platformKey = `${platform}-${arch}`;
const prebuildsDir = NodePath.join(serverResourcesDir, "node_modules", "node-pty", "prebuilds");
if (NodeFS.existsSync(prebuildsDir)) {
  for (const entry of NodeFS.readdirSync(prebuildsDir)) {
    if (entry !== platformKey) {
      NodeFS.rmSync(NodePath.join(prebuildsDir, entry), { recursive: true, force: true });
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

console.log(`Staged Tauri server resources into ${serverResourcesDir}`);
