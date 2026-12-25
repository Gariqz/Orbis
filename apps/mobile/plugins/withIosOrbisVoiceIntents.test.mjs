import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const require = NodeModule.createRequire(import.meta.url);
const plugin = require("./withIosOrbisVoiceIntents.cjs");

const {
  SWIFT_FILE_NAME,
  buildOrbisVoiceIntentsSwift,
  applyMicrophoneUsageDescription,
  resolveIosAppTargetName,
  writeOrbisVoiceIntentsSwift,
  addSwiftSourceToXcodeProject,
} = plugin;

const tempDirs = [];

NodeTest.afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

NodeTest.describe("withIosOrbisVoiceIntents", () => {
  NodeTest.it(
    "generates OrbisVoiceIntents.swift with AppIntents, deep link, and bilingual Siri phrases",
    () => {
      const swift = buildOrbisVoiceIntentsSwift();
      NodeAssert.ok(swift.includes("import AppIntents"));
      NodeAssert.ok(swift.includes("struct OrbisQuickCaptureIntent: AppIntent"));
      NodeAssert.ok(swift.includes("static var openAppWhenRun: Bool = true"));
      NodeAssert.ok(swift.includes("orbis://settings/life-capture"));
      NodeAssert.ok(swift.includes("struct OrbisVoiceShortcuts: AppShortcutsProvider"));
      NodeAssert.ok(swift.includes("Catat di Orbis"));
      NodeAssert.ok(swift.includes("Note in Orbis"));
      NodeAssert.ok(swift.includes("Tanya Orbis"));
      NodeAssert.ok(swift.includes("Ask Orbis"));

      NodeAssert.equal(
        plugin.resolveDeepLinkUrl({ scheme: "orbis-dev" }),
        "orbis-dev://settings/life-capture",
      );
      NodeAssert.equal(plugin.resolveDeepLinkUrl({}), "orbis://settings/life-capture");
    },
  );

  NodeTest.it(
    "sets NSMicrophoneUsageDescription idempotently without overwriting an existing custom value",
    () => {
      const initial = applyMicrophoneUsageDescription({});
      NodeAssert.ok(
        typeof initial.NSMicrophoneUsageDescription === "string" &&
          initial.NSMicrophoneUsageDescription.length > 0,
      );

      const custom = applyMicrophoneUsageDescription({
        NSMicrophoneUsageDescription: "Custom mic prompt",
      });
      NodeAssert.equal(custom.NSMicrophoneUsageDescription, "Custom mic prompt");

      const blank = applyMicrophoneUsageDescription({ NSMicrophoneUsageDescription: "   " });
      NodeAssert.equal(blank.NSMicrophoneUsageDescription, initial.NSMicrophoneUsageDescription);
    },
  );

  NodeTest.it("writes OrbisVoiceIntents.swift into the iOS target folder idempotently", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ios-orbis-intents-"));
    tempDirs.push(root);
    const appDir = NodePath.join(root, "Orbis");
    NodeFS.mkdirSync(appDir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(appDir, "AppDelegate.swift"), "// stub\n");

    NodeAssert.equal(resolveIosAppTargetName(root, "Orbis"), "Orbis");

    const first = writeOrbisVoiceIntentsSwift(root, "Orbis");
    NodeAssert.equal(first.changed, true);
    NodeAssert.equal(first.filePath, NodePath.join(appDir, SWIFT_FILE_NAME));
    NodeAssert.ok(NodeFS.readFileSync(first.filePath, "utf8").includes("OrbisQuickCaptureIntent"));

    const second = writeOrbisVoiceIntentsSwift(root, "Orbis");
    NodeAssert.equal(second.changed, false);
  });

  NodeTest.it("skips adding OrbisVoiceIntents.swift to Xcode project when already linked", () => {
    const fakeProject = {
      hash: {
        project: {
          objects: {
            PBXFileReference: {
              1234: { path: "Orbis/OrbisVoiceIntents.swift", name: "OrbisVoiceIntents.swift" },
              "1234_comment": "OrbisVoiceIntents.swift",
            },
          },
        },
      },
    };
    NodeAssert.equal(
      addSwiftSourceToXcodeProject(fakeProject, "Orbis/OrbisVoiceIntents.swift", "Orbis"),
      false,
    );
  });
});
