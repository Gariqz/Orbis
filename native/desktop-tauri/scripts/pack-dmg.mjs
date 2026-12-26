#!/usr/bin/env node
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const MACHO_MAGICS = new Set([
  0xcffaedfe, 0xfeedfacf, 0xcefaedfe, 0xfeedface, 0xcafebabe, 0xbebafeca,
]);

export function isMachOMagic(buffer) {
  if (!buffer || typeof buffer.length !== "number" || buffer.length < 4) {
    return false;
  }
  const magic = ((buffer[0] << 24) | (buffer[1] << 16) | (buffer[2] << 8) | buffer[3]) >>> 0;
  return MACHO_MAGICS.has(magic);
}

function readFirstFourBytes(filePath) {
  const buf = Buffer.allocUnsafe(4);
  const fd = NodeFS.openSync(filePath, "r");
  try {
    const bytesRead = NodeFS.readSync(fd, buf, 0, 4, 0);
    return bytesRead === 4 ? buf : null;
  } finally {
    NodeFS.closeSync(fd);
  }
}

export function findNestedMachOBinaries(appBundlePath) {
  const searchRoots = [
    NodePath.join(appBundlePath, "Contents", "Resources"),
    NodePath.join(appBundlePath, "Contents", "Frameworks"),
  ];
  const macOsDir = NodePath.resolve(appBundlePath, "Contents", "MacOS") + NodePath.sep;
  const results = [];

  function walk(dir) {
    if (!NodeFS.existsSync(dir)) return;
    const entries = NodeFS.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = NodePath.join(dir, entry.name);
      if (NodePath.resolve(fullPath).startsWith(macOsDir)) continue;
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const header = readFirstFourBytes(fullPath);
        if (header && isMachOMagic(header)) {
          results.push(fullPath);
        }
      }
    }
  }

  for (const root of searchRoots) {
    walk(root);
  }

  results.sort((a, b) => {
    const depthDiff = b.split(NodePath.sep).length - a.split(NodePath.sep).length;
    if (depthDiff !== 0) return depthDiff;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  return results;
}

function decodeXmlEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function parseHdiutilAttachPlist(plistXml) {
  if (typeof plistXml !== "string" || !plistXml.trim()) {
    throw new Error("Empty hdiutil attach plist output");
  }

  const dicts = [];
  const stack = [];
  let pendingKey = null;
  const tokenRegex =
    /<dict\b[^>]*>|<\/dict>|<key>([\s\S]*?)<\/key>|<string>([\s\S]*?)<\/string>|<array\b[^>]*>|<\/array>|<true\s*\/>|<false\s*\/>|<integer>[\s\S]*?<\/integer>|<real>[\s\S]*?<\/real>|<data>[\s\S]*?<\/data>|<date>[\s\S]*?<\/date>/g;

  let match;
  while ((match = tokenRegex.exec(plistXml)) !== null) {
    const token = match[0];
    if (token.startsWith("<dict")) {
      stack.push({});
      pendingKey = null;
    } else if (token === "</dict>") {
      const finished = stack.pop();
      if (finished) dicts.push(finished);
      pendingKey = null;
    } else if (match[1] !== undefined) {
      pendingKey = decodeXmlEntities(match[1].trim());
    } else if (match[2] !== undefined) {
      if (pendingKey !== null && stack.length > 0) {
        stack[stack.length - 1][pendingKey] = decodeXmlEntities(match[2]);
        pendingKey = null;
      }
    } else {
      pendingKey = null;
    }
  }

  const mounted = dicts.find((dict) => dict["mount-point"] && dict["dev-entry"]);
  const mountPoint =
    mounted?.["mount-point"] ?? dicts.find((dict) => dict["mount-point"])?.["mount-point"];
  const devEntry = mounted?.["dev-entry"] ?? dicts.find((dict) => dict["dev-entry"])?.["dev-entry"];

  if (!devEntry || !mountPoint) {
    throw new Error("Failed to parse dev-entry and mount-point from hdiutil attach plist");
  }

  return { devEntry, mountPoint };
}

function escapeAppleScriptString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildDmgFinderAppleScript({ volName, productName, bgFilename }) {
  const escapedVolName = escapeAppleScriptString(volName);
  const escapedProductName = escapeAppleScriptString(productName);
  const escapedBgFilename = escapeAppleScriptString(bgFilename);

  return [
    'tell application "Finder"',
    `  tell disk "${escapedVolName}"`,
    "    open",
    "    set current view of container window to icon view",
    "    set toolbar visible of container window to false",
    "    set statusbar visible of container window to false",
    "    set the bounds of container window to {200, 120, 840, 580}",
    "    set viewOptions to the icon view options of container window",
    "    set arrangement of viewOptions to not arranged",
    "    set icon size of viewOptions to 120",
    "    set text size of viewOptions to 12",
    `    set background picture of viewOptions to file ".background:${escapedBgFilename}"`,
    `    set position of item "${escapedProductName}.app" of container window to {166, 214}`,
    '    set position of item "Applications" of container window to {474, 214}',
    "    update without registering applications",
    "    delay 2",
    "    close",
    "    open",
    "    delay 1",
    "    close",
    "  end tell",
    "end tell",
  ].join("\n");
}

export function findWindowsBinaries(dir) {
  if (!dir || !NodeFS.existsSync(dir)) {
    return [];
  }
  const results = [];

  function walk(current) {
    const entries = NodeFS.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith(".exe") || lower.endsWith(".dll")) {
          results.push(fullPath);
        }
      }
    }
  }

  walk(dir);
  results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return results;
}

export function parseMinimumSystemVersion(plistXml) {
  if (typeof plistXml !== "string") return null;
  const match = plistXml.match(
    /<key>\s*LSMinimumSystemVersion\s*<\/key>\s*<string>\s*([^<\s]+)\s*<\/string>/,
  );
  return match ? decodeXmlEntities(match[1].trim()) : null;
}

export function compareDottedVersions(a, b) {
  const partsA = String(a)
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  const partsB = String(b)
    .split(".")
    .map((part) => Number.parseInt(part, 10));
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const numA = Number.isFinite(partsA[i]) ? partsA[i] : 0;
    const numB = Number.isFinite(partsB[i]) ? partsB[i] : 0;
    if (numA !== numB) return numA - numB;
  }
  return 0;
}

export function ensureBundledExecutablePermissions(appBundlePath) {
  const serverDir = NodePath.join(appBundlePath, "Contents", "Resources", "server");
  for (const name of ["node", "t3-resource-monitor"]) {
    const targetPath = NodePath.join(serverDir, name);
    if (!NodeFS.existsSync(targetPath)) continue;
    NodeFS.chmodSync(targetPath, 0o755);
    const mode = NodeFS.statSync(targetPath).mode & 0o777;
    if ((mode & 0o755) !== 0o755) {
      throw new Error(
        `Failed to ensure 0o755 permissions on bundled executable ${targetPath} (got 0o${mode.toString(8)})`,
      );
    }
  }
}

export function verifyMacOsMinimumSystemVersion(appBundlePath, minRequired = "13.5") {
  const infoPlistPath = NodePath.join(appBundlePath, "Contents", "Info.plist");
  if (!NodeFS.existsSync(infoPlistPath)) {
    throw new Error(`Missing bundle Info.plist: ${infoPlistPath}`);
  }
  const plistXml = NodeFS.readFileSync(infoPlistPath, "utf8");
  let actual = parseMinimumSystemVersion(plistXml);
  // oxlint-disable-next-line t3code/no-global-process-runtime -- standalone build script outside Effect runtime
  if (!actual && process.platform === "darwin" && NodeFS.existsSync("/usr/libexec/PlistBuddy")) {
    try {
      actual = NodeChildProcess.execFileSync(
        "/usr/libexec/PlistBuddy",
        ["-c", "Print :LSMinimumSystemVersion", infoPlistPath],
        { encoding: "utf8" },
      ).trim();
    } catch {
      actual = null;
    }
  }
  if (!actual) {
    throw new Error(
      `Missing LSMinimumSystemVersion in ${infoPlistPath} (expected >= ${minRequired})`,
    );
  }
  if (compareDottedVersions(actual, minRequired) < 0) {
    throw new Error(
      `Bundle LSMinimumSystemVersion (${actual}) in ${infoPlistPath} is below required ${minRequired}`,
    );
  }
  return actual;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function runCommand(cmd, args, options = {}) {
  return NodeChildProcess.execFileSync(cmd, args, {
    stdio: "inherit",
    ...options,
  });
}

function signBundleInsideOut(stagedApp, { identity, entitlementsPath, bundleId }) {
  const isDeveloperId = identity !== "-";
  if (isDeveloperId && !NodeFS.existsSync(entitlementsPath)) {
    throw new Error(`Missing macOS entitlements file: ${entitlementsPath}`);
  }

  const nestedBinaries = findNestedMachOBinaries(stagedApp);
  for (const binaryPath of nestedBinaries) {
    const args = isDeveloperId
      ? [
          "--force",
          "--options",
          "runtime",
          "--timestamp",
          "--entitlements",
          entitlementsPath,
          "--sign",
          identity,
          binaryPath,
        ]
      : ["--force", "--sign", "-", binaryPath];
    runCommand("/usr/bin/codesign", args);
  }

  const appArgs = isDeveloperId
    ? [
        "--force",
        "--options",
        "runtime",
        "--timestamp",
        "--entitlements",
        entitlementsPath,
        "--identifier",
        bundleId,
        "--sign",
        identity,
        stagedApp,
      ]
    : ["--force", "--sign", "-", "--identifier", bundleId, stagedApp];
  runCommand("/usr/bin/codesign", appArgs);

  const codeResourcesPath = NodePath.join(stagedApp, "Contents", "_CodeSignature", "CodeResources");
  if (!NodeFS.existsSync(codeResourcesPath) || NodeFS.statSync(codeResourcesPath).size <= 0) {
    throw new Error(`Code signature verification failed: missing or empty ${codeResourcesPath}`);
  }
  runCommand("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", stagedApp]);
}

function prepareDmgBackground(svgPath, workDir) {
  if (!NodeFS.existsSync(svgPath)) {
    throw new Error(`Missing DMG background SVG: ${svgPath}`);
  }

  const bg1x = NodePath.join(workDir, "bg.png");
  const bg2x = NodePath.join(workDir, "bg@2x.png");
  const bgTiff = NodePath.join(workDir, "background.tiff");

  runCommand("/usr/bin/sips", ["-s", "format", "png", "-z", "432", "640", svgPath, "--out", bg1x]);
  runCommand("/usr/bin/sips", ["-s", "format", "png", "-z", "864", "1280", svgPath, "--out", bg2x]);

  try {
    runCommand("/usr/bin/tiffutil", ["-cathidpicheck", bg1x, bg2x, "-out", bgTiff]);
    return { bgPath: bgTiff, bgFilename: "background.tiff" };
  } catch (error) {
    console.warn(
      `Warning: tiffutil -cathidpicheck failed, falling back to 1x PNG background (${error instanceof Error ? error.message : String(error)})`,
    );
    return { bgPath: bg1x, bgFilename: "bg.png" };
  }
}

function detachDmgWithRetries(devEntry) {
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      runCommand("/usr/bin/hdiutil", ["detach", devEntry]);
      return;
    } catch {
      if (attempt < maxAttempts) {
        sleepSync(1000);
      }
    }
  }
  runCommand("/usr/bin/hdiutil", ["detach", "-force", devEntry]);
}

function applyFinderLayout({ volName, productName, bgFilename, mountPoint }) {
  const appleScript = buildDmgFinderAppleScript({ volName, productName, bgFilename });
  const requireFinder = process.env.ORBIS_DMG_REQUIRE_FINDER !== "0";
  let finderApplied = false;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      runCommand("/usr/bin/osascript", ["-"], {
        input: appleScript,
        stdio: ["pipe", "inherit", "inherit"],
      });
      finderApplied = true;
      break;
    } catch (error) {
      if (attempt === 1) {
        console.warn("Finder AppleScript attempt 1 failed, retrying...");
        sleepSync(1000);
        continue;
      }
      if (!requireFinder) {
        console.warn(
          `Warning: Finder AppleScript layout failed (ORBIS_DMG_REQUIRE_FINDER=0): ${error instanceof Error ? error.message : String(error)}`,
        );
      } else {
        throw error;
      }
    }
  }

  if (finderApplied) {
    const dsStorePath = NodePath.join(mountPoint, ".DS_Store");
    let hasDsStore = false;
    for (let check = 0; check < 5; check += 1) {
      if (NodeFS.existsSync(dsStorePath)) {
        hasDsStore = true;
        break;
      }
      sleepSync(500);
    }
    if (!hasDsStore) {
      throw new Error(`Finder layout completed but ${dsStorePath} was not created`);
    }
  }
}

function notarizeAndStaple(dmgOut, workDir) {
  const apiKey = process.env.APPLE_API_KEY?.trim();
  const apiKeyId = process.env.APPLE_API_KEY_ID?.trim();
  const apiIssuer = process.env.APPLE_API_ISSUER?.trim();

  if (!apiKey || !apiKeyId || !apiIssuer) {
    return false;
  }

  let keyPath = apiKey;
  let tempKeyPath = null;
  if (!NodeFS.existsSync(apiKey)) {
    tempKeyPath = NodePath.join(workDir, "AuthKey.p8");
    NodeFS.writeFileSync(tempKeyPath, apiKey, { mode: 0o600 });
    keyPath = tempKeyPath;
  }

  try {
    runCommand("xcrun", [
      "notarytool",
      "submit",
      dmgOut,
      "--key",
      keyPath,
      "--key-id",
      apiKeyId,
      "--issuer",
      apiIssuer,
      "--wait",
    ]);
    runCommand("xcrun", ["stapler", "staple", dmgOut]);
    return true;
  } finally {
    if (tempKeyPath && NodeFS.existsSync(tempKeyPath)) {
      NodeFS.rmSync(tempKeyPath, { force: true });
    }
  }
}

export function pruneStaleReleaseDmgs(releaseDir, currentDmgPath, keepCount = 2) {
  try {
    if (!releaseDir || !NodeFS.existsSync(releaseDir)) {
      return [];
    }
    const dirStat = NodeFS.lstatSync(releaseDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return [];
    }

    const currentPaths = new Set();
    if (currentDmgPath) {
      currentPaths.add(NodePath.resolve(currentDmgPath));
      try {
        currentPaths.add(NodeFS.realpathSync(currentDmgPath));
      } catch {
        // Ignore if currentDmgPath does not resolve on disk
      }
    }

    const isCurrentDmg = (candidatePath) => {
      if (currentPaths.has(NodePath.resolve(candidatePath))) {
        return true;
      }
      try {
        return currentPaths.has(NodeFS.realpathSync(candidatePath));
      } catch {
        return false;
      }
    };

    const entries = NodeFS.readdirSync(releaseDir, { withFileTypes: true });
    const candidates = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile()) continue;
      if (!/^Orbis-.*\.dmg$/.test(entry.name)) continue;
      const fullPath = NodePath.join(releaseDir, entry.name);
      const stat = NodeFS.lstatSync(fullPath);
      candidates.push({ name: entry.name, fullPath, mtimeMs: stat.mtimeMs });
    }

    candidates.sort(
      (a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );

    const keep = Math.max(0, keepCount);
    const deleted = [];
    for (let i = keep; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      if (isCurrentDmg(candidate.fullPath)) continue;
      NodeFS.rmSync(candidate.fullPath, { force: true });
      deleted.push(candidate.name);
    }
    return deleted;
  } catch {
    return [];
  }
}

export function pruneStaleTauriBuildHashes(buildPkgDir, keepCount = 3) {
  try {
    if (!buildPkgDir || !NodeFS.existsSync(buildPkgDir)) {
      return [];
    }
    const dirStat = NodeFS.lstatSync(buildPkgDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return [];
    }

    const entries = NodeFS.readdirSync(buildPkgDir, { withFileTypes: true });
    const candidates = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const fullPath = NodePath.join(buildPkgDir, entry.name);
      const stat = NodeFS.lstatSync(fullPath);
      candidates.push({ name: entry.name, fullPath, mtimeMs: stat.mtimeMs });
    }

    candidates.sort(
      (a, b) => b.mtimeMs - a.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );

    const keep = Math.max(0, keepCount);
    const deleted = [];
    for (let i = keep; i < candidates.length; i += 1) {
      const candidate = candidates[i];
      NodeFS.rmSync(candidate.fullPath, { recursive: true, force: true });
      deleted.push(candidate.name);
    }
    return deleted;
  } catch {
    return [];
  }
}

export function main() {
  const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const tauriRoot = NodePath.resolve(__dirname, "..");
  const repoRoot = NodePath.resolve(tauriRoot, "../..");
  const tauriConfig = JSON.parse(
    NodeFS.readFileSync(NodePath.join(tauriRoot, "tauri.conf.json"), "utf8"),
  );
  const productName = tauriConfig.productName || "Orbis";
  const version = tauriConfig.version || "0.1.13";
  const bundleId = tauriConfig.identifier || "com.t3tools.t3code.tauri";
  const entitlementsPath = NodePath.join(tauriRoot, "entitlements.plist");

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

  const releaseDir = NodePath.join(repoRoot, "release");
  NodeFS.mkdirSync(releaseDir, { recursive: true });
  const dmgOut = NodePath.join(releaseDir, `Orbis-Rust-${version}-arm64.dmg`);
  const workDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-tauri-dmg-"));

  const identity =
    process.env.APPLE_SIGNING_IDENTITY?.trim() || process.env.CSC_NAME?.trim() || "-";
  const isDeveloperId = identity !== "-";
  const volName = `${productName} ${version} Installer`;

  try {
    const stagedApp = NodePath.join(workDir, `${productName}.app`);
    runCommand("/usr/bin/ditto", [appBundle, stagedApp]);
    runCommand("/usr/bin/xattr", ["-cr", stagedApp]);

    const serverDir = NodePath.join(stagedApp, "Contents", "Resources", "server");
    const serverEntry = NodePath.join(serverDir, "dist", "bin.mjs");
    if (!NodeFS.existsSync(serverEntry)) {
      throw new Error(`Missing staged server entrypoint inside app bundle: ${serverEntry}`);
    }

    const windowsBinaries = findWindowsBinaries(serverDir);
    if (windowsBinaries.length > 0) {
      throw new Error(
        `Unexpected Windows PE binaries found inside macOS server bundle:\n${windowsBinaries.join("\n")}`,
      );
    }

    ensureBundledExecutablePermissions(stagedApp);
    verifyMacOsMinimumSystemVersion(stagedApp, "13.5");

    signBundleInsideOut(stagedApp, { identity, entitlementsPath, bundleId });

    const svgPath = NodePath.join(
      repoRoot,
      "apps",
      "desktop",
      "resources",
      "dmg",
      "dmg-background-latest.svg",
    );
    const { bgPath, bgFilename } = prepareDmgBackground(svgPath, workDir);

    const dmgRoot = NodePath.join(workDir, "dmg-root");
    NodeFS.mkdirSync(dmgRoot, { recursive: true });
    runCommand("/usr/bin/ditto", [stagedApp, NodePath.join(dmgRoot, `${productName}.app`)]);
    NodeFS.symlinkSync("/Applications", NodePath.join(dmgRoot, "Applications"));

    const dmgBgDir = NodePath.join(dmgRoot, ".background");
    NodeFS.mkdirSync(dmgBgDir, { recursive: true });
    NodeFS.copyFileSync(bgPath, NodePath.join(dmgBgDir, bgFilename));

    const duOutput = NodeChildProcess.execFileSync("/usr/bin/du", ["-sk", dmgRoot], {
      encoding: "utf8",
    });
    const rootKb = Number.parseInt(duOutput.trim().split(/\s+/)[0], 10);
    if (!Number.isFinite(rootKb) || rootKb <= 0) {
      throw new Error(`Failed to measure dmgRoot size from du output: ${duOutput}`);
    }
    const sizeM = Math.ceil(rootKb / 1024) + 64;

    const rwDmg = NodePath.join(workDir, `${productName}-rw.dmg`);
    runCommand("/usr/bin/hdiutil", [
      "create",
      "-fs",
      "HFS+",
      "-fsargs",
      "-c c=64,a=16,e=16",
      "-volname",
      volName,
      "-srcfolder",
      dmgRoot,
      "-size",
      `${sizeM}m`,
      "-format",
      "UDRW",
      "-ov",
      rwDmg,
    ]);

    const attachPlist = NodeChildProcess.execFileSync(
      "/usr/bin/hdiutil",
      ["attach", "-readwrite", "-noverify", "-noautoopen", "-plist", rwDmg],
      { encoding: "utf8" },
    );
    const { devEntry, mountPoint } = parseHdiutilAttachPlist(attachPlist);

    try {
      runCommand("/usr/bin/chflags", ["hidden", NodePath.join(mountPoint, ".background")]);

      applyFinderLayout({ volName, productName, bgFilename, mountPoint });

      // macOS Finder strips .VolumeIcon.icns during update/open/close when flushing .DS_Store.
      const iconPath = NodePath.join(tauriRoot, "icons", "icon.icns");
      if (NodeFS.existsSync(iconPath)) {
        const volIconPath = NodePath.join(mountPoint, ".VolumeIcon.icns");
        NodeFS.copyFileSync(iconPath, volIconPath);
        if (NodeFS.existsSync("/usr/bin/SetFile")) {
          try {
            runCommand("/usr/bin/SetFile", ["-c", "icnC", volIconPath]);
            runCommand("/usr/bin/SetFile", ["-a", "C", mountPoint]);
          } catch (error) {
            console.warn(
              `Warning: SetFile failed for volume icon (${error instanceof Error ? error.message : String(error)})`,
            );
          }
        }
      }

      runCommand("/bin/sync", []);
      try {
        runCommand("/usr/sbin/bless", ["--folder", mountPoint]);
      } catch (error) {
        console.warn(
          `Warning: bless failed (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    } finally {
      detachDmgWithRetries(devEntry);
    }

    runCommand("/usr/bin/hdiutil", [
      "convert",
      rwDmg,
      "-format",
      "UDZO",
      "-imagekey",
      "zlib-level=9",
      "-ov",
      "-o",
      dmgOut,
    ]);

    if (isDeveloperId) {
      runCommand("/usr/bin/codesign", ["--force", "--sign", identity, "--timestamp", dmgOut]);
      notarizeAndStaple(dmgOut, workDir);
    }

    runCommand("/usr/bin/hdiutil", ["verify", dmgOut]);

    const prunedDmgs = pruneStaleReleaseDmgs(NodePath.dirname(dmgOut), dmgOut, 2);
    const prunedBuildHashes = pruneStaleTauriBuildHashes(
      NodePath.join(
        tauriRoot,
        "target",
        "aarch64-apple-darwin",
        "release",
        "build",
        "t3-code-tauri",
      ),
      3,
    );
    if (prunedDmgs.length > 0 || prunedBuildHashes.length > 0) {
      console.log(
        `Pruned ${prunedDmgs.length} stale DMG(s) and ${prunedBuildHashes.length} stale Cargo build hash dir(s)`,
      );
    }

    const stats = NodeFS.statSync(dmgOut);
    const sizeMb = (stats.size / (1024 * 1024)).toFixed(1);
    const signingMode = isDeveloperId ? `Developer ID (${identity})` : "ad-hoc (-)";
    console.log(`Created ${dmgOut} (${sizeMb} MiB, signing: ${signingMode})`);
  } finally {
    NodeFS.rmSync(workDir, { recursive: true, force: true });
  }
}

const isDirectExecution = (() => {
  if (!process.argv[1]) return false;
  try {
    return (
      NodeFS.realpathSync(process.argv[1]) ===
      NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))
    );
  } catch {
    return NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);
  }
})();

if (isDirectExecution) {
  main();
}
