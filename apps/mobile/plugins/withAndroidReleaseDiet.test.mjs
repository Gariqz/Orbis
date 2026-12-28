import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const require = NodeModule.createRequire(import.meta.url);
const { compileModsAsync } = require("expo/config-plugins");
const withAndroidReleaseDiet = require("./withAndroidReleaseDiet.cjs");

const {
  PACKAGING_EXCLUDES,
  resolveTargetAndroidAbis,
  applyAndroidAbiProperty,
  applyAndroidPackagingExcludes,
} = withAndroidReleaseDiet;

const templateAppBuildGradle = NodeChildProcess.execFileSync(
  "tar",
  [
    "-xOf",
    NodePath.join(NodePath.dirname(require.resolve("expo/package.json")), "template.tgz"),
    "package/android/app/build.gradle",
  ],
  { encoding: "utf8" },
);

const tempDirs = [];

NodeTest.afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

NodeTest.describe("withAndroidReleaseDiet", () => {
  NodeTest.it("defaults target ABIs to arm64-v8a in production and empty otherwise", () => {
    NodeAssert.equal(resolveTargetAndroidAbis({ APP_VARIANT: "production" }), "arm64-v8a");
    NodeAssert.equal(resolveTargetAndroidAbis({ APP_VARIANT: "development" }), "");
    NodeAssert.equal(resolveTargetAndroidAbis({ APP_VARIANT: "preview" }), "");
    NodeAssert.equal(resolveTargetAndroidAbis({}), "");
  });

  NodeTest.it(
    "prefers ORBIS_ANDROID_ABIS over ORG_GRADLE_PROJECT_reactNativeArchitectures and APP_VARIANT",
    () => {
      NodeAssert.equal(
        resolveTargetAndroidAbis({
          APP_VARIANT: "development",
          ORG_GRADLE_PROJECT_reactNativeArchitectures: "armeabi-v7a,arm64-v8a",
          ORBIS_ANDROID_ABIS: "arm64-v8a,x86_64",
        }),
        "arm64-v8a,x86_64",
      );
      NodeAssert.equal(
        resolveTargetAndroidAbis({
          APP_VARIANT: "production",
          ORG_GRADLE_PROJECT_reactNativeArchitectures: "armeabi-v7a,arm64-v8a",
        }),
        "armeabi-v7a,arm64-v8a",
      );
      NodeAssert.equal(
        resolveTargetAndroidAbis({
          APP_VARIANT: "production",
          ORBIS_ANDROID_ABIS: "   ",
          ORG_GRADLE_PROJECT_reactNativeArchitectures: "armeabi-v7a",
        }),
        "armeabi-v7a",
      );
    },
  );

  NodeTest.it("replaces existing reactNativeArchitectures properties without duplicates", () => {
    const initial = [
      { type: "property", key: "org.gradle.jvmargs", value: "-Xmx4096m" },
      {
        type: "property",
        key: "reactNativeArchitectures",
        value: "armeabi-v7a,arm64-v8a,x86,x86_64",
      },
      { type: "property", key: "reactNativeArchitectures", value: "x86" },
    ];

    const updated = applyAndroidAbiProperty(initial, "arm64-v8a");
    const abiEntries = updated.filter(
      (entry) => entry.type === "property" && entry.key === "reactNativeArchitectures",
    );

    NodeAssert.deepEqual(abiEntries, [
      { type: "property", key: "reactNativeArchitectures", value: "arm64-v8a" },
    ]);
    NodeAssert.equal(
      updated.some((entry) => entry.key === "org.gradle.jvmargs" && entry.value === "-Xmx4096m"),
      true,
    );

    const unchanged = applyAndroidAbiProperty(updated, "");
    NodeAssert.deepEqual(unchanged, updated);
  });

  NodeTest.it("inserts packaging excludes inside android { ... } idempotently", () => {
    const once = applyAndroidPackagingExcludes(templateAppBuildGradle);
    const twice = applyAndroidPackagingExcludes(once);

    for (const pattern of PACKAGING_EXCLUDES) {
      NodeAssert.ok(once.includes(`"${pattern}"`), `expected ${pattern} in app/build.gradle`);
    }
    NodeAssert.equal(once.match(/packaging \{/g)?.length, 1);
    NodeAssert.equal(twice, once);
  });

  NodeTest.it("ignores commented android blocks and throws when android block is missing", () => {
    const withComment = `// android { }\nandroid {\n    compileSdk 35\n}\n`;
    const updated = applyAndroidPackagingExcludes(withComment);
    NodeAssert.ok(
      updated.includes(
        'excludes += ["META-INF/LICENSE*", "META-INF/NOTICE*", "META-INF/*.kotlin_module"]',
      ),
    );
    NodeAssert.equal(applyAndroidPackagingExcludes(updated), updated);

    NodeAssert.throws(
      () => applyAndroidPackagingExcludes("dependencies { implementation 'foo' }\n"),
      /could not find android/,
    );
  });

  NodeTest.it("wires gradle.properties and app/build.gradle through Expo config mods", async () => {
    const projectRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "android-release-diet-"));
    tempDirs.push(projectRoot);

    const gradlePropertiesPath = NodePath.join(projectRoot, "android/gradle.properties");
    const appBuildGradlePath = NodePath.join(projectRoot, "android/app/build.gradle");
    NodeFS.mkdirSync(NodePath.dirname(appBuildGradlePath), { recursive: true });
    NodeFS.writeFileSync(
      gradlePropertiesPath,
      "org.gradle.jvmargs=-Xmx2048m\nreactNativeArchitectures=armeabi-v7a,arm64-v8a,x86,x86_64\n",
    );
    NodeFS.writeFileSync(appBuildGradlePath, templateAppBuildGradle);

    const prevVariant = process.env.APP_VARIANT;
    const prevOrbisAbis = process.env.ORBIS_ANDROID_ABIS;
    const prevRnArch = process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures;
    process.env.APP_VARIANT = "production";
    delete process.env.ORBIS_ANDROID_ABIS;
    delete process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures;

    try {
      await compileModsAsync(withAndroidReleaseDiet({ name: "Orbis", slug: "orbis" }), {
        projectRoot,
        platforms: ["android"],
      });
      await compileModsAsync(withAndroidReleaseDiet({ name: "Orbis", slug: "orbis" }), {
        projectRoot,
        platforms: ["android"],
      });
    } finally {
      if (prevVariant === undefined) delete process.env.APP_VARIANT;
      else process.env.APP_VARIANT = prevVariant;
      if (prevOrbisAbis === undefined) delete process.env.ORBIS_ANDROID_ABIS;
      else process.env.ORBIS_ANDROID_ABIS = prevOrbisAbis;
      if (prevRnArch === undefined) delete process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures;
      else process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures = prevRnArch;
    }

    const gradleProperties = NodeFS.readFileSync(gradlePropertiesPath, "utf8");
    const abiLines = gradleProperties
      .split("\n")
      .filter((line) => line.startsWith("reactNativeArchitectures="));
    NodeAssert.deepEqual(abiLines, ["reactNativeArchitectures=arm64-v8a"]);

    const buildGradle = NodeFS.readFileSync(appBuildGradlePath, "utf8");
    NodeAssert.equal(buildGradle.match(/packaging \{/g)?.length, 1);
    for (const pattern of PACKAGING_EXCLUDES) {
      NodeAssert.ok(buildGradle.includes(`"${pattern}"`));
    }
  });
});
