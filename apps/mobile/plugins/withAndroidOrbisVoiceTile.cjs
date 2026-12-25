"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withStringsXml,
} = require("expo/config-plugins");

const SERVICE_NAME = ".OrbisVoiceTileService";
const SERVICE_CLASS_NAME = "OrbisVoiceTileService.kt";
const SHORTCUTS_XML_NAME = "orbis_shortcuts.xml";
const SHORTCUT_LABEL_RESOURCE = "orbis_voice_shortcut_label";
const SHORTCUT_LABEL_TEXT = "Orbis Voice";
const FOREGROUND_SERVICE_MICROPHONE_PERMISSION = "android.permission.FOREGROUND_SERVICE_MICROPHONE";
const BIND_QUICK_SETTINGS_TILE_PERMISSION = "android.permission.BIND_QUICK_SETTINGS_TILE";
const QS_TILE_ACTION = "android.service.quicksettings.action.QS_TILE";
const SHORTCUTS_META_NAME = "android.app.shortcuts";
const SHORTCUTS_META_RESOURCE = "@xml/orbis_shortcuts";
const DEFAULT_ANDROID_PACKAGE = "app.orbis.mobile";
const DEFAULT_DEEP_LINK_URL = "orbis://settings/life-capture";

function resolveDeepLinkUrl(config) {
  const rawScheme = Array.isArray(config?.scheme) ? config.scheme[0] : config?.scheme;
  const scheme = typeof rawScheme === "string" ? rawScheme.trim() : "";
  return scheme ? `${scheme}://settings/life-capture` : DEFAULT_DEEP_LINK_URL;
}

function buildOrbisVoiceTileServiceKt(
  androidPackage = DEFAULT_ANDROID_PACKAGE,
  deepLinkUrl = DEFAULT_DEEP_LINK_URL,
) {
  return `package ${androidPackage}

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.annotation.RequiresApi

@RequiresApi(Build.VERSION_CODES.N)
class OrbisVoiceTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.apply {
      state = Tile.STATE_INACTIVE
      label = "${SHORTCUT_LABEL_TEXT}"
      updateTile()
    }
  }

  override fun onClick() {
    super.onClick()
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("${deepLinkUrl}")).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      setPackage(packageName)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val pendingIntent = PendingIntent.getActivity(
        this,
        0,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      startActivityAndCollapse(pendingIntent)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }
}
`;
}

function buildOrbisShortcutsXml(deepLinkUrl = DEFAULT_DEEP_LINK_URL) {
  return `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
  <shortcut
    android:shortcutId="orbis_voice_capture"
    android:enabled="true"
    android:icon="@mipmap/ic_launcher"
    android:shortcutShortLabel="@string/${SHORTCUT_LABEL_RESOURCE}"
    android:shortcutLongLabel="@string/${SHORTCUT_LABEL_RESOURCE}">
    <intent
      android:action="android.intent.action.VIEW"
      android:data="${deepLinkUrl}" />
  </shortcut>
</shortcuts>
`;
}

function ensureUsesPermission(manifest, permissionName) {
  manifest["uses-permission"] ??= [];
  const existing = manifest["uses-permission"].find(
    (entry) => entry?.$?.["android:name"] === permissionName,
  );
  if (!existing) {
    manifest["uses-permission"].push({ $: { "android:name": permissionName } });
  }
}

function ensureTileService(application) {
  application.service ??= [];
  const serviceAttributes = {
    "android:name": SERVICE_NAME,
    "android:label": SHORTCUT_LABEL_TEXT,
    "android:icon": "@mipmap/ic_launcher",
    "android:exported": "true",
    "android:permission": BIND_QUICK_SETTINGS_TILE_PERMISSION,
  };
  const intentFilter = {
    action: [{ $: { "android:name": QS_TILE_ACTION } }],
  };
  const existing = application.service.find(
    (service) => service?.$?.["android:name"] === SERVICE_NAME,
  );
  if (existing) {
    existing.$ = { ...existing.$, ...serviceAttributes };
    existing["intent-filter"] = [intentFilter];
    return;
  }
  application.service.push({
    $: serviceAttributes,
    "intent-filter": [intentFilter],
  });
}

function ensureShortcutsMetaData(mainActivity) {
  mainActivity["meta-data"] ??= [];
  const existing = mainActivity["meta-data"].find(
    (entry) => entry?.$?.["android:name"] === SHORTCUTS_META_NAME,
  );
  if (existing) {
    existing.$["android:resource"] = SHORTCUTS_META_RESOURCE;
    return;
  }
  mainActivity["meta-data"].push({
    $: {
      "android:name": SHORTCUTS_META_NAME,
      "android:resource": SHORTCUTS_META_RESOURCE,
    },
  });
}

function applyAndroidManifestEdits(androidManifest) {
  const manifest = androidManifest.manifest;
  if (!manifest) {
    throw new Error("withAndroidOrbisVoiceTile: AndroidManifest.xml is missing <manifest>.");
  }
  const application = manifest.application?.[0];
  if (!application) {
    throw new Error("withAndroidOrbisVoiceTile: AndroidManifest.xml is missing <application>.");
  }
  const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(androidManifest);

  ensureUsesPermission(manifest, FOREGROUND_SERVICE_MICROPHONE_PERMISSION);
  ensureTileService(application);
  ensureShortcutsMetaData(mainActivity);

  return androidManifest;
}

function writeIfChanged(filePath, contents) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === contents) {
    return false;
  }
  fs.writeFileSync(filePath, contents, "utf8");
  return true;
}

function writeAndroidOrbisVoiceFiles(
  platformProjectRoot,
  androidPackage = DEFAULT_ANDROID_PACKAGE,
  deepLinkUrl = DEFAULT_DEEP_LINK_URL,
) {
  const packageSegments = androidPackage.split(".").filter(Boolean);
  const servicePath = path.join(
    platformProjectRoot,
    "app",
    "src",
    "main",
    "java",
    ...packageSegments,
    SERVICE_CLASS_NAME,
  );
  const shortcutsPath = path.join(
    platformProjectRoot,
    "app",
    "src",
    "main",
    "res",
    "xml",
    SHORTCUTS_XML_NAME,
  );

  const serviceWritten = writeIfChanged(
    servicePath,
    buildOrbisVoiceTileServiceKt(androidPackage, deepLinkUrl),
  );
  const shortcutsWritten = writeIfChanged(shortcutsPath, buildOrbisShortcutsXml(deepLinkUrl));

  return {
    servicePath,
    shortcutsPath,
    changed: serviceWritten || shortcutsWritten,
  };
}

function withAndroidOrbisVoiceTile(config) {
  config = withStringsXml(config, (nextConfig) => {
    nextConfig.modResults = AndroidConfig.Strings.setStringItem(
      [
        {
          $: { name: SHORTCUT_LABEL_RESOURCE, translatable: "false" },
          _: SHORTCUT_LABEL_TEXT,
        },
      ],
      nextConfig.modResults,
    );
    return nextConfig;
  });

  config = withAndroidManifest(config, (nextConfig) => {
    nextConfig.modResults = applyAndroidManifestEdits(nextConfig.modResults);
    return nextConfig;
  });

  return withDangerousMod(config, [
    "android",
    (nextConfig) => {
      const androidPackage = nextConfig.android?.package ?? DEFAULT_ANDROID_PACKAGE;
      writeAndroidOrbisVoiceFiles(
        nextConfig.modRequest.platformProjectRoot,
        androidPackage,
        resolveDeepLinkUrl(nextConfig),
      );
      return nextConfig;
    },
  ]);
}

module.exports = withAndroidOrbisVoiceTile;
module.exports.SERVICE_NAME = SERVICE_NAME;
module.exports.SERVICE_CLASS_NAME = SERVICE_CLASS_NAME;
module.exports.SHORTCUTS_XML_NAME = SHORTCUTS_XML_NAME;
module.exports.FOREGROUND_SERVICE_MICROPHONE_PERMISSION = FOREGROUND_SERVICE_MICROPHONE_PERMISSION;
module.exports.BIND_QUICK_SETTINGS_TILE_PERMISSION = BIND_QUICK_SETTINGS_TILE_PERMISSION;
module.exports.SHORTCUTS_META_NAME = SHORTCUTS_META_NAME;
module.exports.SHORTCUTS_META_RESOURCE = SHORTCUTS_META_RESOURCE;
module.exports.DEFAULT_DEEP_LINK_URL = DEFAULT_DEEP_LINK_URL;
module.exports.resolveDeepLinkUrl = resolveDeepLinkUrl;
module.exports.buildOrbisVoiceTileServiceKt = buildOrbisVoiceTileServiceKt;
module.exports.buildOrbisShortcutsXml = buildOrbisShortcutsXml;
module.exports.applyAndroidManifestEdits = applyAndroidManifestEdits;
module.exports.writeAndroidOrbisVoiceFiles = writeAndroidOrbisVoiceFiles;
