import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  buildDmgFinderAppleScript,
  findNestedMachOBinaries,
  findWindowsBinaries,
  isMachOMagic,
  parseHdiutilAttachPlist,
  pruneStaleReleaseDmgs,
  pruneStaleTauriBuildHashes,
} from "./pack-dmg.mjs";

NodeTest.test(
  "isMachOMagic detects 64-bit, 32-bit, and fat Mach-O headers and rejects non-Mach-O buffers",
  () => {
    NodeAssert.equal(isMachOMagic(Buffer.from([0xcf, 0xfa, 0xed, 0xfe])), true);
    NodeAssert.equal(isMachOMagic(Buffer.from([0xfe, 0xed, 0xfa, 0xcf])), true);
    NodeAssert.equal(isMachOMagic(Buffer.from([0xce, 0xfa, 0xed, 0xfe])), true);
    NodeAssert.equal(isMachOMagic(Buffer.from([0xfe, 0xed, 0xfa, 0xce])), true);
    NodeAssert.equal(isMachOMagic(Buffer.from([0xca, 0xfe, 0xba, 0xbe])), true);
    NodeAssert.equal(isMachOMagic(Buffer.from([0xbe, 0xba, 0xfe, 0xca])), true);

    NodeAssert.equal(isMachOMagic(Buffer.from([0x4d, 0x5a, 0x90, 0x00])), false);
    NodeAssert.equal(isMachOMagic(Buffer.alloc(0)), false);
    NodeAssert.equal(isMachOMagic(Buffer.from([0xcf, 0xfa, 0xed])), false);
    NodeAssert.equal(isMachOMagic(null), false);
  },
);

NodeTest.test("parseHdiutilAttachPlist extracts dev-entry and mount-point with spaces", () => {
  const samplePlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>system-entities</key>
  <array>
    <dict>
      <key>content-hint</key>
      <string>GUID_partition_scheme</string>
      <key>dev-entry</key>
      <string>/dev/disk8</string>
      <key>potentially-mountable</key>
      <false/>
    </dict>
    <dict>
      <key>content-hint</key>
      <string>Apple_HFS</string>
      <key>dev-entry</key>
      <string>/dev/disk8s1</string>
      <key>mount-point</key>
      <string>/Volumes/Orbis 0.1.17 Installer</string>
      <key>potentially-mountable</key>
      <true/>
      <key>volume-kind</key>
      <string>hfs</string>
    </dict>
  </array>
</dict>
</plist>`;

  const parsed = parseHdiutilAttachPlist(samplePlist);
  NodeAssert.deepEqual(parsed, {
    devEntry: "/dev/disk8s1",
    mountPoint: "/Volumes/Orbis 0.1.17 Installer",
  });
});

NodeTest.test(
  "buildDmgFinderAppleScript formats layout coordinates, icon options, and escapes quotes/backslashes",
  () => {
    const script = buildDmgFinderAppleScript({
      volName: 'Orbis "0.1.17" \\ Installer',
      productName: "Orbis",
      bgFilename: "background.tiff",
    });

    NodeAssert.match(script, /tell disk "Orbis \\"0\.1\.17\\" \\\\ Installer"/);
    NodeAssert.match(script, /set the bounds of container window to \{200, 120, 840, 580\}/);
    NodeAssert.match(script, /set icon size of viewOptions to 120/);
    NodeAssert.match(script, /set text size of viewOptions to 12/);
    NodeAssert.match(
      script,
      /set background picture of viewOptions to file "\.background:background\.tiff"/,
    );
    NodeAssert.match(
      script,
      /set position of item "Orbis\.app" of container window to \{166, 214\}/,
    );
    NodeAssert.match(
      script,
      /set position of item "Applications" of container window to \{474, 214\}/,
    );
  },
);

NodeTest.test(
  "findWindowsBinaries detects nested .exe and .dll files and returns empty for clean directories",
  () => {
    const tempRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pack-dmg-win-test-"));
    try {
      const cleanDir = NodePath.join(tempRoot, "clean");
      NodeFS.mkdirSync(NodePath.join(cleanDir, "nested"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(cleanDir, "bin.mjs"), "console.log('ok');");
      NodeFS.writeFileSync(
        NodePath.join(cleanDir, "nested", "lib.node"),
        Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
      );
      NodeAssert.deepEqual(findWindowsBinaries(cleanDir), []);

      const dirtyDir = NodePath.join(tempRoot, "dirty");
      NodeFS.mkdirSync(NodePath.join(dirtyDir, "a", "b"), { recursive: true });
      const exePath = NodePath.join(dirtyDir, "a", "helper.exe");
      const dllPath = NodePath.join(dirtyDir, "a", "b", "native.DLL");
      NodeFS.writeFileSync(exePath, "MZ");
      NodeFS.writeFileSync(dllPath, "MZ");
      NodeFS.writeFileSync(NodePath.join(dirtyDir, "readme.txt"), "text");

      NodeAssert.deepEqual(findWindowsBinaries(dirtyDir), [dllPath, exePath].sort());
    } finally {
      NodeFS.rmSync(tempRoot, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "findNestedMachOBinaries excludes Contents/MacOS and sorts deepest path first",
  () => {
    const tempRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pack-dmg-macho-test-"));
    try {
      const appDir = NodePath.join(tempRoot, "Orbis.app");
      const macOsBin = NodePath.join(appDir, "Contents", "MacOS", "Orbis");
      const shallowRes = NodePath.join(appDir, "Contents", "Resources", "a.node");
      const deepRes = NodePath.join(appDir, "Contents", "Resources", "sub", "deep", "b.dylib");
      const fwBin = NodePath.join(
        appDir,
        "Contents",
        "Frameworks",
        "Helper.framework",
        "Versions",
        "A",
        "Helper",
      );
      const textFile = NodePath.join(appDir, "Contents", "Resources", "sub", "deep", "notes.txt");

      for (const p of [macOsBin, shallowRes, deepRes, fwBin, textFile]) {
        NodeFS.mkdirSync(NodePath.dirname(p), { recursive: true });
      }
      const machoHeader = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00]);
      NodeFS.writeFileSync(macOsBin, machoHeader);
      NodeFS.writeFileSync(shallowRes, machoHeader);
      NodeFS.writeFileSync(deepRes, machoHeader);
      NodeFS.writeFileSync(fwBin, machoHeader);
      NodeFS.writeFileSync(textFile, "plain text");

      const found = findNestedMachOBinaries(appDir);
      NodeAssert.deepEqual(found, [fwBin, deepRes, shallowRes]);
    } finally {
      NodeFS.rmSync(tempRoot, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "pruneStaleReleaseDmgs keeps newest keepCount DMGs, preserves currentDmgPath, and skips symlinks/non-matching files",
  () => {
    NodeAssert.deepEqual(
      pruneStaleReleaseDmgs("/nonexistent-pack-dmg-release-dir", "/nonexistent/Orbis-1.dmg", 2),
      [],
    );

    const tempRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "pack-dmg-prune-dmg-test-"));
    try {
      const releaseDir = NodePath.join(tempRoot, "release");
      NodeFS.mkdirSync(releaseDir, { recursive: true });

      const oldest = NodePath.join(releaseDir, "Orbis-Rust-0.1.10-arm64.dmg");
      const older = NodePath.join(releaseDir, "Orbis-Rust-0.1.11-arm64.dmg");
      const newer = NodePath.join(releaseDir, "Orbis-Rust-0.1.12-arm64.dmg");
      const current = NodePath.join(releaseDir, "Orbis-Rust-0.1.13-arm64.dmg");
      const nonMatching = NodePath.join(releaseDir, "OtherApp-0.1.0.dmg");
      const sumsFile = NodePath.join(releaseDir, "SHA256SUMS.txt");
      const dmgNamedDir = NodePath.join(releaseDir, "Orbis-Dir.dmg");
      const dmgSymlink = NodePath.join(releaseDir, "Orbis-Link.dmg");

      for (const filePath of [oldest, older, newer, current, nonMatching, sumsFile]) {
        NodeFS.writeFileSync(filePath, "data");
      }
      NodeFS.mkdirSync(dmgNamedDir);
      NodeFS.symlinkSync(nonMatching, dmgSymlink);

      NodeFS.utimesSync(oldest, 1000, 1000);
      NodeFS.utimesSync(older, 2000, 2000);
      NodeFS.utimesSync(newer, 3000, 3000);
      // Even if currentDmgPath has an older mtime than 2 other DMGs, it must never be deleted.
      NodeFS.utimesSync(current, 1500, 1500);

      const deleted = pruneStaleReleaseDmgs(releaseDir, current, 2);
      NodeAssert.deepEqual(deleted, ["Orbis-Rust-0.1.10-arm64.dmg"]);

      NodeAssert.equal(NodeFS.existsSync(oldest), false);
      NodeAssert.equal(NodeFS.existsSync(current), true);
      NodeAssert.equal(NodeFS.existsSync(newer), true);
      NodeAssert.equal(NodeFS.existsSync(older), true);
      NodeAssert.equal(NodeFS.existsSync(nonMatching), true);
      NodeAssert.equal(NodeFS.existsSync(sumsFile), true);
      NodeAssert.equal(NodeFS.existsSync(dmgNamedDir), true);
      NodeAssert.equal(NodeFS.lstatSync(dmgSymlink).isSymbolicLink(), true);
    } finally {
      NodeFS.rmSync(tempRoot, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "pruneStaleTauriBuildHashes keeps newest keepCount subdirs and skips symlinks and regular files",
  () => {
    NodeAssert.deepEqual(pruneStaleTauriBuildHashes("/nonexistent-pack-dmg-build-pkg-dir", 3), []);

    const tempRoot = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "pack-dmg-prune-hash-test-"),
    );
    try {
      const buildPkgDir = NodePath.join(tempRoot, "t3-code-tauri");
      NodeFS.mkdirSync(buildPkgDir, { recursive: true });

      const hashNames = ["hash-1", "hash-2", "hash-3", "hash-4", "hash-5"];
      hashNames.forEach((name, idx) => {
        const dirPath = NodePath.join(buildPkgDir, name);
        NodeFS.mkdirSync(dirPath, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(dirPath, "output"), "ok");
        const ts = 1000 + idx * 100;
        NodeFS.utimesSync(dirPath, ts, ts);
      });

      const regularFile = NodePath.join(buildPkgDir, ".cargo-lock");
      NodeFS.writeFileSync(regularFile, "lock");
      const symTarget = NodePath.join(tempRoot, "external-dir");
      NodeFS.mkdirSync(symTarget, { recursive: true });
      const dirSymlink = NodePath.join(buildPkgDir, "hash-symlink");
      NodeFS.symlinkSync(symTarget, dirSymlink);

      const deleted = pruneStaleTauriBuildHashes(buildPkgDir, 3);
      NodeAssert.deepEqual(deleted, ["hash-2", "hash-1"]);

      NodeAssert.equal(NodeFS.existsSync(NodePath.join(buildPkgDir, "hash-1")), false);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(buildPkgDir, "hash-2")), false);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(buildPkgDir, "hash-3")), true);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(buildPkgDir, "hash-4")), true);
      NodeAssert.equal(NodeFS.existsSync(NodePath.join(buildPkgDir, "hash-5")), true);
      NodeAssert.equal(NodeFS.existsSync(regularFile), true);
      NodeAssert.equal(NodeFS.lstatSync(dirSymlink).isSymbolicLink(), true);
      NodeAssert.equal(NodeFS.existsSync(symTarget), true);
    } finally {
      NodeFS.rmSync(tempRoot, { recursive: true, force: true });
    }
  },
);
