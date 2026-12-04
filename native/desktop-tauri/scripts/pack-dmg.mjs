#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const tauriRoot = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(tauriRoot, "../..");
const tauriConfig = JSON.parse(
  NodeFS.readFileSync(NodePath.join(tauriRoot, "tauri.conf.json"), "utf8"),
);
const productName = tauriConfig.productName || "T3 Code Rust";
const version = tauriConfig.version || "0.1.13";

const appCandidates = [
  NodePath.join(
    tauriRoot,
    "target",
    "aarch64-apple-darwin",
    "release",
    "bundle",
    "macos",
    `${productName}.app`,
  ),
  NodePath.join(tauriRoot, "target", "release", "bundle", "macos", `${productName}.app`),
];

const appBundle = appCandidates.find((candidate) => NodeFS.existsSync(candidate));
if (!appBundle) {
  throw new Error(
    `Missing built app bundle for "${productName}.app". Checked:\n${appCandidates.join("\n")}`,
  );
}

const serverEntry = NodePath.join(appBundle, "Contents", "Resources", "server", "dist", "bin.mjs");
if (!NodeFS.existsSync(serverEntry)) {
  throw new Error(`Missing staged server entrypoint inside app bundle: ${serverEntry}`);
}

const releaseDir = NodePath.join(repoRoot, "release");
NodeFS.mkdirSync(releaseDir, { recursive: true });
const dmgOut = NodePath.join(releaseDir, `T3-Code-Rust-${version}-arm64.dmg`);
const stagingDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-tauri-dmg-"));

try {
  NodeChildProcess.execFileSync(
    "cp",
    ["-R", appBundle, NodePath.join(stagingDir, `${productName}.app`)],
    { stdio: "inherit" },
  );
  NodeFS.symlinkSync("/Applications", NodePath.join(stagingDir, "Applications"));
  NodeChildProcess.execFileSync(
    "/usr/bin/hdiutil",
    ["create", "-volname", productName, "-srcfolder", stagingDir, "-ov", "-format", "ULFO", dmgOut],
    { stdio: "inherit" },
  );
} finally {
  NodeFS.rmSync(stagingDir, { recursive: true, force: true });
}

const stats = NodeFS.statSync(dmgOut);
const sizeMb = (stats.size / (1024 * 1024)).toFixed(1);
console.log(`Created ${dmgOut} (${sizeMb} MiB)`);
