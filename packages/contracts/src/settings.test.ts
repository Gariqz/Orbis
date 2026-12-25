import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { type CommandId, ProjectId } from "./baseSchemas.ts";
import { DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID } from "./orbisVoice.ts";
import { DEFAULT_WHATSAPP_AUTO_REPLY } from "./whatsappBot.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  AgentRoleConfigs,
  CalendarConfig,
  ClientSettingsSchema,
  ClientSettingsPatch,
  ClientServerSettingsPatch,
  ClaudeSettings,
  EmailGatewayConfig,
  DEFAULT_AGENT_ROLES,
  DEFAULT_CALENDAR_CONFIG,
  DEFAULT_EMAIL_GATEWAY,
  DEFAULT_LIFE_CAPTURE,
  DEFAULT_MESSAGING_GATEWAYS,
  DEFAULT_ORBIS_VOICE,
  DEFAULT_OS_CONTROL,
  DEFAULT_PRIVACY_FIREWALL,
  DEFAULT_PROACTIVE_PREDICTIONS,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  idleCompactionPatch,
  ImageGenerationConfig,
  LifeCaptureConfig,
  MessagingGatewayTtsConfig,
  OrbisVoiceConfig,
  OsControlConfig,
  PrivacyFirewallConfig,
  ProactivePredictionsConfig,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  requiredScopesForProjectMutation,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  secretSettingsFields,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeAgentRoleConfigs = Schema.decodeUnknownSync(AgentRoleConfigs);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);
const decodeMessagingGatewayTtsConfig = Schema.decodeSync(MessagingGatewayTtsConfig);

it("drops theme defaults from a client's settings patch", () => {
  expect(
    decodeClientServerSettingsPatch({
      newWorktreesStartFromOrigin: false,
      defaultTheme: "grove",
      defaultThemeSetAt: "2026-11-13T00:00:00.000Z",
      defaultAppearance: "dark",
      defaultAppearanceSetAt: "2026-11-13T00:00:00.000Z",
    }),
  ).toEqual({ newWorktreesStartFromOrigin: false });
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("accepts partial custom patches but requires complete stored project rules", () => {
    expect(
      decodeServerSettingsPatch({
        worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } },
      }),
    ).toEqual({ worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } });
    expect(() =>
      decodeServerSettings({
        projectSettingsOverrides: {
          project: { worktreeCleanup: { mode: "custom", rules: { worktreeAfterDays: 8 } } },
        },
      }),
    ).toThrow();
    expect(
      decodeServerSettings({
        projectSettingsOverrides: {
          project: {
            worktreeCleanup: {
              mode: "custom",
              rules: {
                worktreeAfterDays: null,
                worktreeOnMerge: false,
                worktreeOnDelete: false,
                worktreeUnchanged: false,
              },
            },
          },
        },
      }).projectSettingsOverrides[ProjectId.make("project")]?.worktreeCleanup,
    ).toMatchObject({
      mode: "custom",
      rules: { worktreeSettledAfterDays: null, worktreeKeepWhen: "uncommitted-changes" },
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ClientSettings terminal close confirmation", () => {
  it("keeps confirmation enabled for settings without a saved preference", () => {
    expect(decodeClientSettings({}).confirmTerminalClose).toBe(true);
  });
});

describe("ServerSettings usage price overrides", () => {
  const prices = { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 };

  it("rejects empty model IDs and incomplete input/output pricing", () => {
    for (const usagePriceOverrides of [
      { " ": prices },
      { "example-model": { inputCostPerMillionTokens: 2 } },
      { "example-model": { outputCostPerMillionTokens: 8 } },
    ]) {
      expect(() => decodeServerSettingsPatch({ usagePriceOverrides })).toThrow();
    }
  });

  it("ignores an invalid model filter without dropping the other settings", () => {
    const valid = { include: [{ provider: "newer-provider", model: "orbit-1" }] };
    expect(decodeServerSettings({ usageModelFilter: valid }).usageModelFilter).toEqual(valid);
    const settings = decodeServerSettings({
      usageModelFilter: { exclude: [{ model: "" }] },
      usageModelAliases: { "drift-9": "orbit-1" },
    });
    expect(settings.usageModelFilter).toBeUndefined();
    expect(settings.usageModelAliases).toEqual({ "drift-9": "orbit-1" });
  });
});

it("drops a hand-edited non-string hidden tag and keeps the rest of the settings", () => {
  const settings = decodeServerSettings({
    hiddenThreadTags: ["private", 123],
    hideTaggedThreads: true,
  });
  expect(settings.hiddenThreadTags).toEqual(["private"]);
  expect(settings.hideTaggedThreads).toBe(true);
});

describe("ServerSettings secret providers", () => {
  const onePassword = (account: string) => ({
    kind: "one_password",
    label: "Personal",
    config: { account },
  });

  it("keeps an unknown kind or a longer label from invalidating the rest of the settings", () => {
    const openbao = { kind: "openbao", label: "V".repeat(65), config: { address: "https://x" } };
    const decoded = decodeServerSettings({
      worktreesDirectory: "/work",
      secretProviders: { vault: openbao, personal: onePassword("my.1password.com") },
    });
    expect(decoded.worktreesDirectory).toBe("/work");
    expect(encodeServerSettings(decoded).secretProviders).toEqual({
      vault: openbao,
      personal: onePassword("my.1password.com"),
    });
  });

  it("accepts slug ids and null removals but no id that is not a slug", () => {
    expect(
      decodeServerSettingsPatch({
        secretProviders: { "1password": onePassword("my.1password.com"), work: null },
      }).secretProviders,
    ).toEqual({ "1password": onePassword("my.1password.com"), work: null });
    for (const id of ["", "My Vault", "a/b", "-vault"]) {
      expect(() =>
        decodeServerSettingsPatch({ secretProviders: { [id]: onePassword("my.1password.com") } }),
      ).toThrow();
    }
    expect(() =>
      decodeServerSettingsPatch({
        secretProviders: { work: { ...onePassword("my.1password.com"), label: "V".repeat(65) } },
      }),
    ).toThrow();
  });

  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("reads the mode from the legacy switch, in either form servers saved it", () => {
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: true }))).toBe(
      "beforeCacheExpires",
    );
    expect(globalIdleCompaction(decodeServerSettings({ compactIdleThreads: "off" }))).toBe("off");
    expect(globalIdleCompaction(decodeServerSettings({}))).toBe("onReturn");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });

  it("patches the field the server reads", () => {
    expect(
      idleCompactionPatch({ compactIdleThreads: false, idleCompaction: "onReturn" }, "off"),
    ).toEqual({
      idleCompaction: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: "onReturn" }, "off")).toEqual({
      compactIdleThreads: "off",
    });
    expect(idleCompactionPatch({ compactIdleThreads: false }, "beforeCacheExpires")).toEqual({
      compactIdleThreads: true,
    });
  });
});

describe("ClientSettings notifications", () => {
  it("requires opt-in when existing settings omit notification preferences", () => {
    expect(decodeClientSettings({}).notificationMode).toBe("off");
    expect(decodeClientSettings({}).inAppNotificationsEnabled).toBe(false);
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("inAppNotificationsEnabled");
    expect(decodeClientSettingsPatch({})).not.toHaveProperty("notificationMode");
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });

  it("keeps the retired Grok ACP driver disabled even when explicitly enabled", () => {
    expect(
      resolveProviderInstanceEnabled({
        driver: ProviderDriverKind.make("grok"),
        enabled: true,
        config: { enabled: true },
      }),
    ).toBe(false);
  });
});

describe("ServerSettings worktree defaults", () => {
  it("defaults the thread env mode to inherit and keeps stored values", () => {
    expect(decodeServerSettings({}).defaultThreadEnvMode).toBeNull();
    expect(decodeServerSettings({ defaultThreadEnvMode: "worktree" }).defaultThreadEnvMode).toBe(
      "worktree",
    );
    expect(
      decodeServerSettings({ defaultThreadEnvMode: "remote" }).defaultThreadEnvMode,
    ).toBeNull();
    expect(
      decodeServerSettingsPatch({ defaultThreadEnvMode: null }).defaultThreadEnvMode,
    ).toBeNull();
  });

  it("keeps an inherited thread env mode off the wire for older clients", () => {
    const encode = Schema.encodeSync(ServerSettings);
    expect("defaultThreadEnvMode" in encode(decodeServerSettings({}))).toBe(false);
    expect(
      encode(decodeServerSettings({ defaultThreadEnvMode: "worktree" })).defaultThreadEnvMode,
    ).toBe("worktree");
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    { legacy: " \t\n ", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

describe("ServerSettings environment icon", () => {
  it("decodes a kind from a newer server as null instead of failing the snapshot", () => {
    expect(decodeServerSettings({ environmentIcon: "toaster" }).environmentIcon).toBeNull();
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

// `deviceHosts` as it was decoded before Expo hosts existed: an SSH host needs a target.
const decodeOlderDeviceHostSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    deviceHosts: Schema.Array(Schema.Struct({ id: Schema.String, target: Schema.String })),
  }),
);

it("keeps Expo hosts out of the SSH host list servers and clients before Expo hosts decode", () => {
  const settings = decodeDeviceHostSettings({
    deviceHosts: [{ id: "mini", label: "Mac mini", target: "user@mini" }],
    easDeviceHosts: [{ kind: "eas", id: "eas", label: "Expo Simulators" }],
  });
  const wire = encodeServerSettings(settings);
  expect(decodeOlderDeviceHostSettings(wire).deviceHosts).toEqual([
    { id: "mini", target: "user@mini" },
  ]);
  expect(settings.easDeviceHosts.map((host) => host.id)).toEqual(["eas"]);
});

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("voice settings", () => {
  it("does not import voice consent from ordinary device preferences", () => {
    const imported = {
      voiceTranscriptionEnvironmentId: "env-1",
      voiceTranscriptionDestination: { kind: "environment", environmentId: "env-1" },
      speechPostProcessingEnabled: true,
    };
    expect(decodeClientSettings({}).speechSilenceFiltering).toBe(true);
    expect(decodeClientSettings({}).speechStreaming).toBe(true);
    expect(decodeClientSettings({ speechStreaming: false }).speechStreaming).toBe(false);
    expect(decodeClientSettingsPatch({ speechStreaming: false })).toEqual({
      speechStreaming: false,
    });
    expect(decodeClientSettingsPatch({ speechSilenceFiltering: false })).toEqual({
      speechSilenceFiltering: false,
    });
    for (const key of Object.keys(imported)) {
      expect(decodeClientSettings(imported)).not.toHaveProperty(key);
      expect(decodeClientSettingsPatch(imported)).not.toHaveProperty(key);
    }
  });

  it("keeps the correction cue personal and project vocabulary on the environment", () => {
    expect(decodeClientSettings({}).speechCorrectionWord).toBe("");
    expect(() => decodeClientSettingsPatch({ speechCorrectionWord: "x".repeat(51) })).toThrow();
    expect(DEFAULT_SERVER_SETTINGS.speechProjectCustomWords).toEqual([]);
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).toContain("speechProjectCustomWords");
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

describe("default agent roles", () => {
  it("provides the 10-role specialist roster by default while respecting explicit clearing", () => {
    expect(DEFAULT_AGENT_ROLES.map((role) => role.id)).toEqual([
      "architect",
      "coder",
      "debugger",
      "ui-ux",
      "security",
      "game-dev",
      "researcher",
      "reviewer",
      "tester",
      "docs-writer",
    ]);
    expect(decodeAgentRoleConfigs(DEFAULT_AGENT_ROLES)).toHaveLength(10);
    expect(DEFAULT_SERVER_SETTINGS.agentRoles).toEqual(DEFAULT_AGENT_ROLES);
    expect(decodeServerSettings({}).agentRoles).toEqual(DEFAULT_AGENT_ROLES);
    expect(decodeServerSettings({ agentRoles: [] }).agentRoles).toEqual([]);
  });
});

describe("custom image backdrop settings", () => {
  it("supports custom-image backdrop style and bounded blur strength", () => {
    expect(decodeClientSettings({}).macosBackdropBlur).toBe(20);
    expect(
      decodeClientSettings({ macosBackdropStyle: "custom-image", macosBackdropBlur: 32 }),
    ).toMatchObject({
      macosBackdropStyle: "custom-image",
      macosBackdropBlur: 32,
    });
    expect(decodeClientSettingsPatch({ macosBackdropBlur: 0 })).toEqual({ macosBackdropBlur: 0 });
    expect(() => decodeClientSettingsPatch({ macosBackdropBlur: 49 })).toThrow();
    expect(() => decodeClientSettingsPatch({ macosBackdropBlur: -1 })).toThrow();
  });
});

describe("harness upgrade settings defaults", () => {
  it("decodes defaults for planBuildModelPair, verificationGates, quotaFailover, and projectMemory", () => {
    const decoded = decodeServerSettings({});
    expect(decoded.planBuildModelPair).toEqual({
      enabled: false,
      planModel: null,
      buildModel: null,
    });
    expect(decoded.verificationGates).toEqual({
      enabled: false,
      autoRunAfterBuild: false,
      maxAutoFixRetries: 2,
      commands: [],
    });
    expect(decoded.quotaFailover).toEqual({
      enabled: false,
      autoResumeOnFailover: false,
      chain: [],
    });
    expect(decoded.projectMemory).toEqual({
      enabled: false,
      autoInjectOnNewThread: false,
      obsidianVaultPath: "",
      instructionFiles: ["AGENTS.md", "CLAUDE.md"],
    });
    expect(decoded.messagingGateways).toEqual({
      enabled: false,
      defaultProjectId: null,
      requireApprovalForRemoteTools: true,
      streamingProgress: false,
      progressMode: "silent",
      voiceReplyMode: "mirror",
      voiceTranscriptionMode: "auto",
      tts: { engine: "auto", language: "auto", voiceId: "" },
      imageGeneration: {
        provider: "auto",
        cloudflareAccountId: "",
        cloudflareApiToken: "",
        geminiApiKey: "",
        openaiApiKey: "",
        allowKeylessPollinations: false,
        localEndpointOrBin: "",
      },
      channelBindings: [],
      telegram: { enabled: false, botToken: "", allowedChatIds: [] },
      discord: { enabled: false, botToken: "", allowedChannelIds: [], allowedUserIds: [] },
      slack: {
        enabled: false,
        botToken: "",
        appToken: "",
        allowedChannelIds: [],
        allowedUserIds: [],
      },
      whatsapp: {
        enabled: false,
        selfChatOnly: true,
        allowedPhoneNumbers: [],
        autoReply: DEFAULT_WHATSAPP_AUTO_REPLY,
      },
    });
    expect(DEFAULT_MESSAGING_GATEWAYS).toEqual(decoded.messagingGateways);
    expect(decodeMessagingGatewayTtsConfig({})).toEqual({
      engine: "auto",
      language: "auto",
      voiceId: "",
    });
    expect(secretSettingsFields(ImageGenerationConfig)).toEqual([
      "cloudflareApiToken",
      "geminiApiKey",
      "openaiApiKey",
    ]);
  });
});

describe("lifeCapture settings", () => {
  it("decodes defaults for empty settings and accepts custom overrides", () => {
    const decoded = decodeServerSettings({});
    expect(decoded.lifeCapture).toEqual({
      enabled: true,
      defaultCurrency: "IDR",
      timeZone: "",
      autoCreateReminders: true,
      gatewayFastPath: true,
      confidenceThreshold: 0.7,
      dailyDigestEnabled: false,
    });
    expect(DEFAULT_LIFE_CAPTURE).toEqual(decoded.lifeCapture);
    expect(secretSettingsFields(LifeCaptureConfig)).toEqual([]);

    const custom = decodeServerSettings({
      lifeCapture: {
        enabled: false,
        defaultCurrency: "USD",
        timeZone: "Asia/Jakarta",
        autoCreateReminders: false,
        gatewayFastPath: false,
        confidenceThreshold: 0.85,
        dailyDigestEnabled: true,
      },
    });
    expect(custom.lifeCapture).toEqual({
      enabled: false,
      defaultCurrency: "USD",
      timeZone: "Asia/Jakarta",
      autoCreateReminders: false,
      gatewayFastPath: false,
      confidenceThreshold: 0.85,
      dailyDigestEnabled: true,
    });

    expect(() =>
      decodeServerSettingsPatch({ lifeCapture: { confidenceThreshold: 1.5 } }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({ lifeCapture: { defaultCurrency: "TOOLONGCURRENCY" } }),
    ).toThrow();
  });
});

describe("cloudSpeechCredentials", () => {
  it("defaults groq to empty string and accepts custom credentials", () => {
    expect(decodeServerSettings({}).cloudSpeechCredentials).toEqual({
      openai: "",
      xai: "",
      openrouter: "",
      groq: "",
    });
    expect(DEFAULT_SERVER_SETTINGS.cloudSpeechCredentials.groq).toBe("");

    const custom = decodeServerSettings({
      cloudSpeechCredentials: { groq: "gsk_test_fixture" },
    });
    expect(custom.cloudSpeechCredentials).toEqual({
      openai: "",
      xai: "",
      openrouter: "",
      groq: "gsk_test_fixture",
    });

    expect(
      decodeServerSettingsPatch({ cloudSpeechCredentials: { groq: "gsk_patch_fixture" } })
        .cloudSpeechCredentials,
    ).toEqual({ groq: "gsk_patch_fixture" });
  });
});

describe("osControl settings", () => {
  it("defaults all OS control flags OFF with safe defaults", () => {
    const decoded = decodeServerSettings({});
    expect(decoded.osControl).toEqual({
      enabled: false,
      allowScreenCapture: false,
      allowRemoteTrigger: false,
      autoApproveSafeMutations: false,
      allowPowerActions: false,
      maxStepsPerRun: 15,
      blockedApps: [
        "1Password",
        "Bitwarden",
        "KeePass",
        "KeePassXC",
        "LastPass",
        "Dashlane",
        "Keychain Access",
        "Passwords",
      ],
      visionEndpoint: "",
    });
    expect(DEFAULT_OS_CONTROL).toEqual(decoded.osControl);
    expect(secretSettingsFields(OsControlConfig)).toEqual([]);
  });

  it("validates maxStepsPerRun bounds, blockedApps length, and accepts valid patches", () => {
    expect(
      decodeServerSettingsPatch({
        osControl: {
          enabled: true,
          allowScreenCapture: true,
          allowRemoteTrigger: false,
          autoApproveSafeMutations: false,
          maxStepsPerRun: 30,
          blockedApps: ["CustomVault"],
          visionEndpoint: "http://127.0.0.1:8080/v1",
        },
      }).osControl,
    ).toEqual({
      enabled: true,
      allowScreenCapture: true,
      allowRemoteTrigger: false,
      autoApproveSafeMutations: false,
      allowPowerActions: false,
      maxStepsPerRun: 30,
      blockedApps: ["CustomVault"],
      visionEndpoint: "http://127.0.0.1:8080/v1",
    });

    expect(() => decodeServerSettingsPatch({ osControl: { maxStepsPerRun: 0 } })).toThrow();
    expect(() => decodeServerSettingsPatch({ osControl: { maxStepsPerRun: 31 } })).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        osControl: {
          blockedApps: Array.from({ length: 65 }, (_, index) => `App${index}`),
        },
      }),
    ).toThrow();
  });
});

describe("privacyFirewall, calendar, and proactivePredictions settings", () => {
  it("decodes backward-compatible defaults for empty settings", () => {
    const decoded = decodeServerSettings({});
    expect(decoded.osControl.allowPowerActions).toBe(false);
    expect(decoded.privacyFirewall).toEqual({
      enabled: true,
      paused: false,
      pausedUntil: null,
      strictPiiScrubbing: true,
      neverReadContacts: [],
      workAllowlist: [],
      captureWorkWhatsAppContext: false,
    });
    expect(DEFAULT_PRIVACY_FIREWALL).toEqual(decoded.privacyFirewall);
    expect(secretSettingsFields(PrivacyFirewallConfig)).toEqual([]);

    expect(decoded.calendar).toEqual({
      enabled: false,
      feeds: [],
      preMeetingBriefMinutes: 10,
      syncIntervalMinutes: 15,
    });
    expect(DEFAULT_CALENDAR_CONFIG).toEqual(decoded.calendar);
    expect(secretSettingsFields(CalendarConfig)).toEqual([]);

    expect(decoded.proactivePredictions).toEqual({
      enabled: true,
      quietHoursStart: "22:00",
      quietHoursEnd: "07:00",
      maxNudgesPerDay: 5,
      spendingSpikeMultiplier: 1.5,
    });
    expect(DEFAULT_PROACTIVE_PREDICTIONS).toEqual(decoded.proactivePredictions);
    expect(secretSettingsFields(ProactivePredictionsConfig)).toEqual([]);
  });

  it("validates bounds and patches for privacyFirewall, calendar, and proactivePredictions", () => {
    const patched = decodeServerSettingsPatch({
      osControl: { allowPowerActions: true },
      privacyFirewall: {
        enabled: true,
        paused: true,
        pausedUntil: "2026-12-23T15:00:00.000Z",
        neverReadContacts: ["+6281234567890", "Family Group"],
        workAllowlist: ["120363000123456@g.us"],
        captureWorkWhatsAppContext: true,
      },
      calendar: {
        enabled: true,
        feeds: [
          {
            id: "work-ics",
            name: "Work Calendar",
            url: "https://calendar.example.com/feed.ics",
            enabled: true,
          },
        ],
        preMeetingBriefMinutes: 15,
        syncIntervalMinutes: 30,
      },
      proactivePredictions: {
        enabled: true,
        quietHoursStart: "23:00",
        quietHoursEnd: "06:30",
        maxNudgesPerDay: 8,
        spendingSpikeMultiplier: 2.0,
      },
    });

    expect(patched.osControl?.allowPowerActions).toBe(true);
    expect(patched.privacyFirewall?.captureWorkWhatsAppContext).toBe(true);
    expect(patched.calendar?.feeds).toHaveLength(1);
    expect(patched.proactivePredictions?.spendingSpikeMultiplier).toBe(2.0);

    expect(() => decodeServerSettingsPatch({ calendar: { preMeetingBriefMinutes: 4 } })).toThrow();
    expect(() => decodeServerSettingsPatch({ calendar: { syncIntervalMinutes: 121 } })).toThrow();
    expect(() =>
      decodeServerSettingsPatch({ proactivePredictions: { quietHoursStart: "25:00" } }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({ proactivePredictions: { spendingSpikeMultiplier: 1.1 } }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({ proactivePredictions: { maxNudgesPerDay: 25 } }),
    ).toThrow();
  });
});

describe("orbisVoice settings", () => {
  it("decodes backward-compatible defaults for empty and legacy settings", () => {
    expect(DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID).toBe("handy-computer/Qwen3-ASR-0.6B-gguf");
    const decoded = decodeServerSettings({});
    expect(decoded.orbisVoice).toEqual({
      enabled: true,
      mode: "auto",
      wakeWord: "Orbis",
      language: "auto",
      autoSpeakReplies: true,
      bargeInEnabled: true,
      subtitlesEnabled: true,
      alwaysOnWakeWord: false,
      backgroundReaction: "hud-pill",
      followUpWindowSeconds: 6,
      preferredLocalWakeModelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
      reuseProviderCredentials: true,
    });
    expect(DEFAULT_ORBIS_VOICE).toEqual(decoded.orbisVoice);
    expect(secretSettingsFields(OrbisVoiceConfig)).toEqual([]);

    const legacy = decodeServerSettings({
      orbisVoice: {
        enabled: true,
        mode: "fast_free",
        wakeWord: "Orbis",
        language: "id",
        autoSpeakReplies: true,
        bargeInEnabled: false,
        subtitlesEnabled: true,
      },
    });
    expect(legacy.orbisVoice).toEqual({
      enabled: true,
      mode: "fast_free",
      wakeWord: "Orbis",
      language: "id",
      autoSpeakReplies: true,
      bargeInEnabled: false,
      subtitlesEnabled: true,
      alwaysOnWakeWord: false,
      backgroundReaction: "hud-pill",
      followUpWindowSeconds: 6,
      preferredLocalWakeModelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
      reuseProviderCredentials: true,
    });
  });

  it("validates patches, bounds, and round-trip decoding for orbisVoice", () => {
    const patched = decodeServerSettingsPatch({
      orbisVoice: {
        enabled: false,
        mode: "gemini_live",
        wakeWord: "  Orbis Live  ",
        language: "id",
        autoSpeakReplies: false,
        bargeInEnabled: false,
        subtitlesEnabled: false,
        alwaysOnWakeWord: true,
        backgroundReaction: "open-orb",
        followUpWindowSeconds: 10,
        preferredLocalWakeModelId: "  custom/whisper-small-gguf  ",
        reuseProviderCredentials: false,
      },
    });
    expect(patched.orbisVoice).toEqual({
      enabled: false,
      mode: "gemini_live",
      wakeWord: "Orbis Live",
      language: "id",
      autoSpeakReplies: false,
      bargeInEnabled: false,
      subtitlesEnabled: false,
      alwaysOnWakeWord: true,
      backgroundReaction: "open-orb",
      followUpWindowSeconds: 10,
      preferredLocalWakeModelId: "custom/whisper-small-gguf",
      reuseProviderCredentials: false,
    });

    const roundTripped = decodeServerSettings(
      encodeServerSettings(decodeServerSettings({ orbisVoice: patched.orbisVoice })),
    );
    expect(roundTripped.orbisVoice).toEqual(patched.orbisVoice);

    expect(() =>
      decodeServerSettingsPatch({
        orbisVoice: {
          ...DEFAULT_ORBIS_VOICE,
          wakeWord: "a".repeat(41),
        },
      }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        orbisVoice: {
          ...DEFAULT_ORBIS_VOICE,
          followUpWindowSeconds: -1,
        },
      }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        orbisVoice: {
          ...DEFAULT_ORBIS_VOICE,
          followUpWindowSeconds: 16,
        },
      }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        orbisVoice: {
          ...DEFAULT_ORBIS_VOICE,
          backgroundReaction: "invalid-reaction",
        },
      }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        orbisVoice: {
          ...DEFAULT_ORBIS_VOICE,
          preferredLocalWakeModelId: "   ",
        },
      }),
    ).toThrow();
  });
});

describe("emailGateway settings", () => {
  it("defaults emailGateway OFF with lazy IMAP/SMTP defaults and secret-masked password", () => {
    const decoded = decodeServerSettings({});
    expect(decoded.emailGateway).toEqual({
      enabled: false,
      imapHost: "",
      imapPort: 993,
      smtpHost: "",
      smtpPort: 465,
      username: "",
      password: "",
      mailbox: "INBOX",
      maxDigestEmails: 15,
      requireApprovalBeforeSend: true,
    });
    expect(DEFAULT_EMAIL_GATEWAY).toEqual(decoded.emailGateway);
    expect(DEFAULT_SERVER_SETTINGS.emailGateway).toEqual(DEFAULT_EMAIL_GATEWAY);
    expect(secretSettingsFields(EmailGatewayConfig)).toEqual(["password"]);
  });

  it("validates port and digest bounds and supports secret references", () => {
    const secretRef = { provider: "personal", reference: "op://Private/Email/password" };
    const patched = decodeServerSettingsPatch({
      emailGateway: {
        enabled: true,
        imapHost: "  imap.example.com  ",
        imapPort: 993,
        smtpHost: "smtp.example.com",
        smtpPort: 587,
        username: "user@example.com",
        password: secretRef,
        mailbox: "Work/Inbox",
        maxDigestEmails: 25,
        requireApprovalBeforeSend: true,
      },
    });
    expect(patched.emailGateway).toEqual({
      enabled: true,
      imapHost: "imap.example.com",
      imapPort: 993,
      smtpHost: "smtp.example.com",
      smtpPort: 587,
      username: "user@example.com",
      password: secretRef,
      mailbox: "Work/Inbox",
      maxDigestEmails: 25,
      requireApprovalBeforeSend: true,
    });

    expect(() =>
      decodeServerSettingsPatch({ emailGateway: { ...DEFAULT_EMAIL_GATEWAY, imapPort: 0 } }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({ emailGateway: { ...DEFAULT_EMAIL_GATEWAY, smtpPort: 70000 } }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        emailGateway: { ...DEFAULT_EMAIL_GATEWAY, maxDigestEmails: 51 },
      }),
    ).toThrow();
    expect(() =>
      decodeServerSettingsPatch({ emailGateway: { ...DEFAULT_EMAIL_GATEWAY, mailbox: "   " } }),
    ).toThrow();
  });
});
