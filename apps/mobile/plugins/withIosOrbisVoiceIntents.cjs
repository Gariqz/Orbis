"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  IOSConfig,
  withDangerousMod,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

const SWIFT_FILE_NAME = "OrbisVoiceIntents.swift";
const DEFAULT_DEEP_LINK_URL = "orbis://settings/life-capture";
const DEFAULT_MICROPHONE_USAGE_DESCRIPTION =
  "Allow Orbis to use your microphone for hands-free voice capture.";

function resolveDeepLinkUrl(config) {
  const rawScheme = Array.isArray(config?.scheme) ? config.scheme[0] : config?.scheme;
  const scheme = typeof rawScheme === "string" ? rawScheme.trim() : "";
  return scheme ? `${scheme}://settings/life-capture` : DEFAULT_DEEP_LINK_URL;
}

function buildOrbisVoiceIntentsSwift(deepLinkUrl = DEFAULT_DEEP_LINK_URL) {
  return `import AppIntents
import Foundation
#if canImport(UIKit)
import UIKit
#endif

@available(iOS 16.0, *)
struct OrbisQuickCaptureIntent: AppIntent {
  static var title: LocalizedStringResource = "Quick Capture in Orbis"
  static var description = IntentDescription("Opens Orbis directly to hands-free voice capture.")
  static var openAppWhenRun: Bool = true

  @MainActor
  func perform() async throws -> some IntentResult {
    #if canImport(UIKit)
    if let url = URL(string: "${deepLinkUrl}") {
      await UIApplication.shared.open(url)
    }
    #endif
    return .result()
  }
}

@available(iOS 16.0, *)
struct OrbisVoiceShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: OrbisQuickCaptureIntent(),
      phrases: [
        "Catat di Orbis in \\(.applicationName)",
        "Note in Orbis in \\(.applicationName)",
        "Tanya Orbis in \\(.applicationName)",
        "Ask Orbis in \\(.applicationName)",
      ],
      shortTitle: "Orbis Capture",
      systemImageName: "mic.fill"
    )
  }
}
`;
}

function applyMicrophoneUsageDescription(
  infoPlist,
  description = DEFAULT_MICROPHONE_USAGE_DESCRIPTION,
) {
  const next = { ...infoPlist };
  if (
    typeof next.NSMicrophoneUsageDescription !== "string" ||
    next.NSMicrophoneUsageDescription.trim().length === 0
  ) {
    next.NSMicrophoneUsageDescription = description;
  }
  return next;
}

function resolveIosAppTargetName(platformProjectRoot, appName) {
  if (fs.existsSync(platformProjectRoot)) {
    const entries = fs.readdirSync(platformProjectRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (
        entry.name === "Pods" ||
        entry.name === "build" ||
        entry.name === "ExpoWidgetsTarget" ||
        entry.name === "expo-sharing-extension" ||
        entry.name.endsWith(".xcodeproj") ||
        entry.name.endsWith(".xcworkspace")
      ) {
        continue;
      }
      const candidateDir = path.join(platformProjectRoot, entry.name);
      if (
        fs.existsSync(path.join(candidateDir, "AppDelegate.swift")) ||
        fs.existsSync(path.join(candidateDir, "AppDelegate.mm")) ||
        fs.existsSync(path.join(candidateDir, "Info.plist"))
      ) {
        return entry.name;
      }
    }
  }
  const sanitized = IOSConfig.XcodeUtils.sanitizedName(appName || "Orbis");
  return sanitized || "Orbis";
}

function writeOrbisVoiceIntentsSwift(
  platformProjectRoot,
  appName,
  contents = buildOrbisVoiceIntentsSwift(),
) {
  const targetName = resolveIosAppTargetName(platformProjectRoot, appName);
  const targetDir = path.join(platformProjectRoot, targetName);
  fs.mkdirSync(targetDir, { recursive: true });
  const filePath = path.join(targetDir, SWIFT_FILE_NAME);
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === contents) {
    return { filePath, targetName, changed: false };
  }
  fs.writeFileSync(filePath, contents, "utf8");
  return { filePath, targetName, changed: true };
}

function addSwiftSourceToXcodeProject(project, relativeSwiftPath, groupName) {
  const objects = project?.hash?.project?.objects;
  const fileRefs = objects?.PBXFileReference ?? {};
  const alreadyLinked = Object.entries(fileRefs).some(
    ([key, value]) =>
      !key.endsWith("_comment") &&
      value &&
      (value.name === SWIFT_FILE_NAME ||
        value.path === SWIFT_FILE_NAME ||
        value.path === relativeSwiftPath),
  );
  if (alreadyLinked) {
    return false;
  }
  IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
    filepath: relativeSwiftPath,
    groupName,
    project,
  });
  return true;
}

function withIosOrbisVoiceIntents(config) {
  config = withInfoPlist(config, (nextConfig) => {
    nextConfig.modResults = applyMicrophoneUsageDescription(nextConfig.modResults);
    return nextConfig;
  });

  config = withDangerousMod(config, [
    "ios",
    (nextConfig) => {
      writeOrbisVoiceIntentsSwift(
        nextConfig.modRequest.platformProjectRoot,
        nextConfig.name,
        buildOrbisVoiceIntentsSwift(resolveDeepLinkUrl(nextConfig)),
      );
      return nextConfig;
    },
  ]);

  return withXcodeProject(config, (nextConfig) => {
    const targetName = resolveIosAppTargetName(
      nextConfig.modRequest.platformProjectRoot,
      nextConfig.name,
    );
    addSwiftSourceToXcodeProject(
      nextConfig.modResults,
      path.posix.join(targetName, SWIFT_FILE_NAME),
      targetName,
    );
    return nextConfig;
  });
}

module.exports = withIosOrbisVoiceIntents;
module.exports.SWIFT_FILE_NAME = SWIFT_FILE_NAME;
module.exports.DEFAULT_DEEP_LINK_URL = DEFAULT_DEEP_LINK_URL;
module.exports.resolveDeepLinkUrl = resolveDeepLinkUrl;
module.exports.DEFAULT_MICROPHONE_USAGE_DESCRIPTION = DEFAULT_MICROPHONE_USAGE_DESCRIPTION;
module.exports.buildOrbisVoiceIntentsSwift = buildOrbisVoiceIntentsSwift;
module.exports.applyMicrophoneUsageDescription = applyMicrophoneUsageDescription;
module.exports.resolveIosAppTargetName = resolveIosAppTargetName;
module.exports.writeOrbisVoiceIntentsSwift = writeOrbisVoiceIntentsSwift;
module.exports.addSwiftSourceToXcodeProject = addSwiftSourceToXcodeProject;
