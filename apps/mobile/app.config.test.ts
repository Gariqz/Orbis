import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => {
    const env: Record<string, string> = {};
    for (const key of [
      "APP_VARIANT",
      "ORBIS_EXPO_OWNER",
      "ORBIS_APPLE_TEAM_ID",
      "ORBIS_EAS_PROJECT_ID",
    ] as const) {
      const value = process.env[key];
      if (value !== undefined) {
        env[key] = value;
      }
    }
    return env;
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(
  variant: string | undefined,
  envOverrides: Record<string, string | undefined> = {},
) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  for (const [key, value] of Object.entries(envOverrides)) {
    vi.stubEnv(key, value);
  }
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "app.orbis.mobile", "Orbis", "orbis"],
  ["development", "app.orbis.mobile.dev", "Orbis Dev", "orbis-dev"],
  ["preview", "app.orbis.mobile.preview", "Orbis Preview", "orbis-preview"],
  ["production", "app.orbis.mobile", "Orbis", "orbis"],
])(
  "keeps the Orbis branding, schemes, and identifiers for APP_VARIANT=%j",
  async (value, identifier, appName, scheme) => {
    const config = await loadConfig(value);
    expect(config.name).toBe(appName);
    expect(config.scheme).toBe(scheme);
    expect(config.slug).toBe("orbis");
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.ios?.appleTeamId).toBeUndefined();
    expect(config.owner).toBeUndefined();
    expect(config.updates?.enabled).toBe(false);
    expect(config.updates?.url).toBeUndefined();
    expect((config.extra?.eas as { projectId?: string } | undefined)?.projectId).toBeUndefined();

    // Copied thread links open this app only while app.t3.codes lists it.
    const host = new URL(DEFAULT_HOSTED_APP_URL).host;
    expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
    const appIDs = appleAppSiteAssociation.applinks.details[0]?.appIDs ?? [];
    expect(appIDs.some((appId) => appId.endsWith(`.${identifier}`))).toBe(true);
    expect(config.android?.intentFilters?.[0]?.data).toEqual([
      { scheme: "https", host, pathPrefix: "/threads/" },
    ]);
    expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
  },
);

it("applies env-driven Expo owner, Apple Team ID, and EAS project configuration when set", async () => {
  const config = await loadConfig("production", {
    ORBIS_EXPO_OWNER: "orbis-org",
    ORBIS_APPLE_TEAM_ID: "ARK85ZXQ4Z",
    ORBIS_EAS_PROJECT_ID: "11111111-2222-3333-4444-555555555555",
  });
  expect(config.owner).toBe("orbis-org");
  expect(config.ios?.appleTeamId).toBe("ARK85ZXQ4Z");
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${config.ios?.bundleIdentifier}`,
  );
  expect(config.updates?.enabled).toBe(true);
  expect(config.updates?.url).toBe("https://u.expo.dev/11111111-2222-3333-4444-555555555555");
  expect((config.extra?.eas as { projectId?: string } | undefined)?.projectId).toBe(
    "11111111-2222-3333-4444-555555555555",
  );
});

it("configures expo-build-properties with an iOS 16.4 deployment target", async () => {
  const config = await loadConfig(undefined);
  const buildPropertiesPlugin = config.plugins?.find(
    (plugin): plugin is [string, { ios?: { deploymentTarget?: string } }] =>
      Array.isArray(plugin) && plugin[0] === "expo-build-properties",
  );
  expect(buildPropertiesPlugin?.[1]?.ios?.deploymentTarget).toBe("16.4");
});
