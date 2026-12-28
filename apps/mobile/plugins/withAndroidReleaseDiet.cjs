"use strict";

const { withAppBuildGradle, withGradleProperties } = require("expo/config-plugins");

const DEFAULT_PRODUCTION_ABIS = "arm64-v8a";
const PACKAGING_EXCLUDES = ["META-INF/LICENSE*", "META-INF/NOTICE*", "META-INF/*.kotlin_module"];

function resolveTargetAndroidAbis(env = process.env) {
  return (
    env?.ORBIS_ANDROID_ABIS?.trim() ||
    env?.ORG_GRADLE_PROJECT_reactNativeArchitectures?.trim() ||
    (env?.APP_VARIANT === "production" ? DEFAULT_PRODUCTION_ABIS : "")
  );
}

function applyAndroidAbiProperty(properties, targetAbis) {
  if (!targetAbis) {
    return properties;
  }

  const nextProperties = properties.filter(
    (item) => !(item.type === "property" && item.key === "reactNativeArchitectures"),
  );
  nextProperties.push({
    type: "property",
    key: "reactNativeArchitectures",
    value: targetAbis,
  });
  return nextProperties;
}

function skipString(contents, startIndex, quote) {
  let i = startIndex + 1;
  while (i < contents.length) {
    if (contents[i] === "\\") {
      i += 2;
      continue;
    }
    if (contents[i] === quote) {
      return i + 1;
    }
    i += 1;
  }
  return contents.length;
}

function skipNonCode(contents, index) {
  if (contents.startsWith("//", index)) {
    const newline = contents.indexOf("\n", index + 2);
    return newline === -1 ? contents.length : newline + 1;
  }
  if (contents.startsWith("/*", index)) {
    const end = contents.indexOf("*/", index + 2);
    return end === -1 ? contents.length : end + 2;
  }
  if (contents[index] === '"' || contents[index] === "'") {
    return skipString(contents, index, contents[index]);
  }
  return index;
}

function findAndroidBlockRange(contents) {
  let i = 0;
  while (i < contents.length) {
    const skipped = skipNonCode(contents, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }

    if (contents.startsWith("android", i) && (i === 0 || !/[A-Za-z0-9_.]/.test(contents[i - 1]))) {
      let cursor = i + "android".length;
      if (!/[A-Za-z0-9_]/.test(contents[cursor] ?? "")) {
        while (cursor < contents.length && /\s/.test(contents[cursor])) {
          cursor += 1;
        }
        if (contents[cursor] === "{") {
          const openBraceIndex = cursor;
          let depth = 1;
          cursor += 1;
          while (cursor < contents.length && depth > 0) {
            const innerSkipped = skipNonCode(contents, cursor);
            if (innerSkipped !== cursor) {
              cursor = innerSkipped;
              continue;
            }
            if (contents[cursor] === "{") depth += 1;
            else if (contents[cursor] === "}") depth -= 1;
            if (depth === 0) {
              return { openBraceIndex, closeBraceIndex: cursor };
            }
            cursor += 1;
          }
          throw new Error(
            "withAndroidReleaseDiet: unterminated android { ... } block in app/build.gradle.",
          );
        }
      }
    }

    i += 1;
  }

  throw new Error(
    "withAndroidReleaseDiet: could not find android { ... } block in app/build.gradle.",
  );
}

function applyAndroidPackagingExcludes(contents) {
  const { openBraceIndex, closeBraceIndex } = findAndroidBlockRange(contents);
  const androidBlock = contents.slice(openBraceIndex + 1, closeBraceIndex);
  const missingExcludes = PACKAGING_EXCLUDES.filter((pattern) => !androidBlock.includes(pattern));

  if (missingExcludes.length === 0) {
    return contents;
  }

  const block = [
    "    packaging {",
    "        resources {",
    `            excludes += [${missingExcludes.map((pattern) => `"${pattern}"`).join(", ")}]`,
    "        }",
    "    }",
  ].join("\n");

  const lineStart = contents.lastIndexOf("\n", closeBraceIndex - 1) + 1;
  if (contents.slice(lineStart, closeBraceIndex).trim() === "") {
    return `${contents.slice(0, lineStart)}${block}\n${contents.slice(lineStart)}`;
  }
  return `${contents.slice(0, closeBraceIndex)}\n${block}\n${contents.slice(closeBraceIndex)}`;
}

function withAndroidReleaseDiet(config) {
  config = withGradleProperties(config, (nextConfig) => {
    const targetAbis = resolveTargetAndroidAbis(process.env);
    nextConfig.modResults = applyAndroidAbiProperty(nextConfig.modResults, targetAbis);
    return nextConfig;
  });

  return withAppBuildGradle(config, (nextConfig) => {
    if (nextConfig.modResults.language && nextConfig.modResults.language !== "groovy") {
      throw new Error("withAndroidReleaseDiet: app/build.gradle must use Groovy.");
    }
    nextConfig.modResults.contents = applyAndroidPackagingExcludes(nextConfig.modResults.contents);
    return nextConfig;
  });
}

module.exports = withAndroidReleaseDiet;
module.exports.DEFAULT_PRODUCTION_ABIS = DEFAULT_PRODUCTION_ABIS;
module.exports.PACKAGING_EXCLUDES = PACKAGING_EXCLUDES;
module.exports.resolveTargetAndroidAbis = resolveTargetAndroidAbis;
module.exports.applyAndroidAbiProperty = applyAndroidAbiProperty;
module.exports.applyAndroidPackagingExcludes = applyAndroidPackagingExcludes;
