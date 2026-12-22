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
