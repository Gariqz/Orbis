import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

const require = NodeModule.createRequire(import.meta.url);
const plugin = require("./withAndroidOrbisVoiceTile.cjs");

const {
  SERVICE_NAME,
  FOREGROUND_SERVICE_MICROPHONE_PERMISSION,
  BIND_QUICK_SETTINGS_TILE_PERMISSION,
  SHORTCUTS_META_NAME,
  SHORTCUTS_META_RESOURCE,
  buildOrbisVoiceTileServiceKt,
  buildOrbisShortcutsXml,
  applyAndroidManifestEdits,
  writeAndroidOrbisVoiceFiles,
} = plugin;

const tempDirs = [];

NodeTest.afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function createManifestFixture() {
  return {
    manifest: {
      $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
      "uses-permission": [{ $: { "android:name": "android.permission.RECORD_AUDIO" } }],
      application: [
        {
          $: { "android:name": ".MainApplication" },
          activity: [
            {
              $: { "android:name": ".MainActivity" },
              "intent-filter": [
                {
                  action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
                  category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

NodeTest.describe("withAndroidOrbisVoiceTile", () => {
  NodeTest.it(
    "generates OrbisVoiceTileService.kt and orbis_shortcuts.xml targeting life-capture deep link",
    () => {
      const kotlin = buildOrbisVoiceTileServiceKt("app.orbis.mobile.dev");
      NodeAssert.ok(kotlin.includes("package app.orbis.mobile.dev"));
      NodeAssert.ok(kotlin.includes("class OrbisVoiceTileService : TileService()"));
      NodeAssert.ok(kotlin.includes("orbis://settings/life-capture"));
      NodeAssert.ok(kotlin.includes("startActivityAndCollapse"));

      const xml = buildOrbisShortcutsXml();
      NodeAssert.ok(xml.includes("<shortcuts"));
      NodeAssert.ok(xml.includes('android:shortcutId="orbis_voice_capture"'));
      NodeAssert.ok(xml.includes('android:data="orbis://settings/life-capture"'));

      NodeAssert.equal(
        plugin.resolveDeepLinkUrl({ scheme: "orbis-dev" }),
        "orbis-dev://settings/life-capture",
      );
      NodeAssert.equal(plugin.resolveDeepLinkUrl({}), "orbis://settings/life-capture");
    },
  );

  NodeTest.it(
    "updates AndroidManifest.xml with permission, TileService, and shortcuts meta-data idempotently",
    () => {
      const manifest = createManifestFixture();

      applyAndroidManifestEdits(manifest);
      applyAndroidManifestEdits(manifest);

      const permissions = manifest.manifest["uses-permission"].filter(
        (entry) => entry?.$?.["android:name"] === FOREGROUND_SERVICE_MICROPHONE_PERMISSION,
      );
      NodeAssert.equal(permissions.length, 1);

      const services = manifest.manifest.application[0].service.filter(
        (entry) => entry?.$?.["android:name"] === SERVICE_NAME,
      );
      NodeAssert.equal(services.length, 1);
      NodeAssert.equal(services[0].$["android:permission"], BIND_QUICK_SETTINGS_TILE_PERMISSION);
      NodeAssert.equal(services[0].$["android:exported"], "true");
      NodeAssert.equal(
        services[0]["intent-filter"][0].action[0].$["android:name"],
        "android.service.quicksettings.action.QS_TILE",
      );

      const metaData = manifest.manifest.application[0].activity[0]["meta-data"].filter(
        (entry) => entry?.$?.["android:name"] === SHORTCUTS_META_NAME,
      );
      NodeAssert.equal(metaData.length, 1);
      NodeAssert.equal(metaData[0].$["android:resource"], SHORTCUTS_META_RESOURCE);
    },
  );

  NodeTest.it("writes Kotlin and XML files under android source tree idempotently", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "android-orbis-tile-"));
    tempDirs.push(root);

    const first = writeAndroidOrbisVoiceFiles(root, "app.orbis.mobile");
    NodeAssert.equal(first.changed, true);
    NodeAssert.equal(
      first.servicePath,
      NodePath.join(root, "app/src/main/java/app/orbis/mobile/OrbisVoiceTileService.kt"),
    );
    NodeAssert.equal(
      first.shortcutsPath,
      NodePath.join(root, "app/src/main/res/xml/orbis_shortcuts.xml"),
    );
    NodeAssert.ok(
      NodeFS.readFileSync(first.servicePath, "utf8").includes("class OrbisVoiceTileService"),
    );
    NodeAssert.ok(NodeFS.readFileSync(first.shortcutsPath, "utf8").includes("orbis_voice_capture"));

    const second = writeAndroidOrbisVoiceFiles(root, "app.orbis.mobile");
    NodeAssert.equal(second.changed, false);
  });
});
