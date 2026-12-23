import {
  DEFAULT_AUTONOMY_POLICY,
  DEFAULT_OS_CONTROL,
  type AutonomyPolicyConfig,
  type OsControlConfig,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyOsControlRiskTier,
  evaluateAutonomyCommand,
  evaluateOsControlAction,
  isBlockedPrivateOrMetadataUrl,
  isCloudMetadataUrl,
  isPathInsideRootReal,
  isResolvedPathInsideRoot,
  isSensitiveOsTarget,
  isVoiceStopPhrase,
} from "./autonomyPolicy.ts";

function makePolicy(overrides: Partial<AutonomyPolicyConfig> = {}): AutonomyPolicyConfig {
  return {
    ...DEFAULT_AUTONOMY_POLICY,
    enabled: true,
    ...overrides,
  };
}

describe("evaluateAutonomyCommand", () => {
  it("always returns allow when policy is disabled", () => {
    const policy = makePolicy({
      enabled: false,
      denyCommandPatterns: ["rm\\s+-rf"],
      askCommandPatterns: ["git\\s+push"],
    });
    expect(evaluateAutonomyCommand("rm -rf /", policy)).toEqual({
      decision: "allow",
      matchedPattern: null,
    });
  });

  it("enforces deny over ask over allow", () => {
    const policy = makePolicy({
      denyCommandPatterns: ["rm\\s+-rf"],
      askCommandPatterns: ["rm\\s+", "git\\s+push"],
    });

    expect(evaluateAutonomyCommand("rm -rf ./dist", policy)).toEqual({
      decision: "deny",
      matchedPattern: "rm\\s+-rf",
    });
    expect(evaluateAutonomyCommand("rm temp.txt", policy)).toEqual({
      decision: "ask",
      matchedPattern: "rm\\s+",
    });
    expect(evaluateAutonomyCommand("pnpm test", policy)).toEqual({
      decision: "allow",
      matchedPattern: null,
    });
  });

  it("ignores invalid regex patterns without throwing", () => {
    const policy = makePolicy({
      denyCommandPatterns: ["[unclosed", "sudo\\s+"],
      askCommandPatterns: ["(broken", "curl\\s+"],
    });

    expect(evaluateAutonomyCommand("sudo apt update", policy)).toEqual({
      decision: "deny",
      matchedPattern: "sudo\\s+",
    });
    expect(evaluateAutonomyCommand("curl https://example.com", policy)).toEqual({
      decision: "ask",
      matchedPattern: "curl\\s+",
    });
    expect(evaluateAutonomyCommand("echo ok", policy)).toEqual({
      decision: "allow",
      matchedPattern: null,
    });
  });
});

describe("isBlockedPrivateOrMetadataUrl", () => {
  it("always blocks cloud metadata and RFC1918 private LAN addresses even with allowLoopback=true", () => {
    expect(isBlockedPrivateOrMetadataUrl("http://169.254.169.254/latest/meta-data/")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://169.254.169.254/latest/meta-data/", true)).toBe(
      true,
    );
    expect(
      isBlockedPrivateOrMetadataUrl("http://metadata.google.internal/computeMetadata/v1/"),
    ).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://[::ffff:169.254.169.254]/")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://10.0.0.1:8080/health")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://172.16.0.5/api")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://172.31.255.254/api")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://192.168.1.1/admin")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://[fc00::1]/")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://[fd12:3456::1]/")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://[fe80::1]/")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://0.0.0.0:3000/")).toBe(true);
  });

  it("allows loopback only when allowLoopback is true", () => {
    expect(isBlockedPrivateOrMetadataUrl("http://127.0.0.1:5733/health")).toBe(false);
    expect(isBlockedPrivateOrMetadataUrl("http://localhost:5733/health")).toBe(false);
    expect(isBlockedPrivateOrMetadataUrl("http://[::1]:5733/health")).toBe(false);

    expect(isBlockedPrivateOrMetadataUrl("http://127.0.0.1:5733/health", false)).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://localhost:5733/health", false)).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("http://[::1]:5733/health", false)).toBe(true);
  });

  it("allows public URLs and rejects malformed or non-HTTP URLs", () => {
    expect(isBlockedPrivateOrMetadataUrl("https://example.com/health")).toBe(false);
    expect(isBlockedPrivateOrMetadataUrl("http://172.32.0.1/public")).toBe(false);
    expect(isBlockedPrivateOrMetadataUrl("file:///etc/passwd")).toBe(true);
    expect(isBlockedPrivateOrMetadataUrl("not-a-url")).toBe(true);
  });

  it("identifies cloud metadata URLs explicitly", () => {
    expect(isCloudMetadataUrl("http://169.254.169.254/latest/meta-data")).toBe(true);
    expect(isCloudMetadataUrl("http://metadata.google.internal/")).toBe(true);
    expect(isCloudMetadataUrl("http://[fd00:ec2::254]/latest/meta-data")).toBe(true);
    expect(isCloudMetadataUrl("http://localhost:5733")).toBe(false);
  });
});

describe("isPathInsideRootReal & isResolvedPathInsideRoot", () => {
  it("verifies resolved containment and rejects root-equal when allowEqual is false", () => {
    expect(isResolvedPathInsideRoot("/repo/a/b.png", "/repo")).toBe(true);
    expect(isResolvedPathInsideRoot("/repo", "/repo")).toBe(true);
    expect(isResolvedPathInsideRoot("/repo", "/repo", { allowEqual: false })).toBe(false);
    expect(isResolvedPathInsideRoot("/repo-other/b.png", "/repo")).toBe(false);
    expect(isResolvedPathInsideRoot("/etc/passwd", "/repo")).toBe(false);
  });

  it("resolves real paths via provided realpath resolver and fails closed on errors", async () => {
    const symlinks = new Map<string, string>([
      ["/workspace", "/private/workspace"],
      ["/workspace/escaped.png", "/etc/passwd"],
      ["/workspace/valid.png", "/private/workspace/valid.png"],
    ]);

    const resolver = async (candidate: string) => {
      const resolved = symlinks.get(candidate);
      if (!resolved) {
        throw new Error(`ENOENT: ${candidate}`);
      }
      return resolved;
    };

    expect(await isPathInsideRootReal("/workspace/valid.png", "/workspace", resolver)).toBe(true);
    expect(await isPathInsideRootReal("/workspace/escaped.png", "/workspace", resolver)).toBe(
      false,
    );
    expect(await isPathInsideRootReal("/workspace/missing.png", "/workspace", resolver)).toBe(
      false,
    );
  });
});

function makeOsPolicy(overrides: Partial<OsControlConfig> = {}): OsControlConfig {
  return {
    ...DEFAULT_OS_CONTROL,
    enabled: true,
    ...overrides,
  };
}

describe("isSensitiveOsTarget", () => {
  it("blocks password managers, security panes, banking/crypto targets, and extraBlockedApps", () => {
    expect(isSensitiveOsTarget({ appName: "1Password" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "Bitwarden" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "KeePassXC" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "LastPass" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "Dashlane" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "Keychain Access" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "Passwords" })).toBe(true);

    expect(
      isSensitiveOsTarget({ appName: "System Settings", windowTitle: "Privacy & Security" }),
    ).toBe(true);
    expect(
      isSensitiveOsTarget({ appName: "System Preferences", windowTitle: "Security & Privacy" }),
    ).toBe(true);
    expect(isSensitiveOsTarget({ appName: "System Settings", windowTitle: "Appearance" })).toBe(
      false,
    );

    expect(isSensitiveOsTarget({ url: "https://klikbca.com" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "BRImo" })).toBe(true);
    expect(isSensitiveOsTarget({ url: "https://ibank.bni.co.id" })).toBe(true);
    expect(isSensitiveOsTarget({ url: "https://bankmandiri.co.id" })).toBe(true);
    expect(isSensitiveOsTarget({ url: "https://www.paypal.com/checkout" })).toBe(true);
    expect(isSensitiveOsTarget({ url: "https://dashboard.stripe.com" })).toBe(true);
    expect(isSensitiveOsTarget({ windowTitle: "MetaMask Extension" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "Phantom" })).toBe(true);
    expect(isSensitiveOsTarget({ appName: "Ledger Live" })).toBe(true);
    expect(isSensitiveOsTarget({ url: "https://www.coinbase.com" })).toBe(true);
    expect(isSensitiveOsTarget({ url: "https://www.binance.com" })).toBe(true);

    expect(
      isSensitiveOsTarget({ appName: "Corporate HR", extraBlockedApps: ["corporate hr"] }),
    ).toBe(true);
    expect(isSensitiveOsTarget({ appName: "Safari", windowTitle: "Webcam Test" })).toBe(false);
    expect(isSensitiveOsTarget({ appName: "Notes", windowTitle: "Brightness Notes" })).toBe(false);
  });
});

describe("classifyOsControlRiskTier", () => {
  it("classifies actions into read, focus_open, and mutate tiers", () => {
    expect(classifyOsControlRiskTier("get_frontmost_app")).toBe("read");
    expect(classifyOsControlRiskTier("list_windows")).toBe("read");
    expect(classifyOsControlRiskTier("inspect_ui_tree")).toBe("read");
    expect(classifyOsControlRiskTier("capture_screenshot")).toBe("read");

    expect(classifyOsControlRiskTier("open_app")).toBe("focus_open");
    expect(classifyOsControlRiskTier("open_url")).toBe("focus_open");
    expect(classifyOsControlRiskTier("browse_web")).toBe("focus_open");
    expect(classifyOsControlRiskTier("focus_window")).toBe("focus_open");
    expect(classifyOsControlRiskTier("scroll")).toBe("focus_open");

    expect(classifyOsControlRiskTier("close_app")).toBe("mutate");
    expect(classifyOsControlRiskTier("click")).toBe("mutate");
    expect(classifyOsControlRiskTier("type_text")).toBe("mutate");
    expect(classifyOsControlRiskTier("press_key")).toBe("mutate");
    expect(classifyOsControlRiskTier("run_shortcut")).toBe("mutate");
    expect(classifyOsControlRiskTier("lock_screen")).toBe("mutate");
    expect(classifyOsControlRiskTier("sleep_device")).toBe("mutate");
    expect(classifyOsControlRiskTier("shutdown_device")).toBe("mutate");
    expect(classifyOsControlRiskTier("restart_device")).toBe("mutate");
  });
});

describe("evaluateOsControlAction", () => {
  it("denies all actions when OS control is disabled", () => {
    expect(
      evaluateOsControlAction({
        action: "get_frontmost_app",
        policy: DEFAULT_OS_CONTROL,
      }),
    ).toMatchObject({ decision: "deny", riskTier: "read" });
  });

  it("denies secure fields, sensitive targets, disabled screen capture, and disabled remote triggers", () => {
    const policy = makeOsPolicy();

    expect(
      evaluateOsControlAction({
        action: "type_text",
        targetApp: "Safari",
        isSecureField: true,
        policy,
      }),
    ).toMatchObject({ decision: "deny", riskTier: "mutate" });

    expect(
      evaluateOsControlAction({
        action: "click",
        targetApp: "1Password",
        policy,
      }),
    ).toMatchObject({ decision: "deny", riskTier: "mutate" });

    expect(
      evaluateOsControlAction({
        action: "capture_screenshot",
        policy,
      }),
    ).toMatchObject({ decision: "deny", riskTier: "read" });

    expect(
      evaluateOsControlAction({
        action: "capture_screenshot",
        policy: makeOsPolicy({ allowScreenCapture: true }),
      }),
    ).toMatchObject({ decision: "allow", riskTier: "read" });

    expect(
      evaluateOsControlAction({
        action: "open_app",
        targetApp: "Notes",
        isRemote: true,
        policy,
      }),
    ).toMatchObject({ decision: "deny", riskTier: "focus_open" });

    expect(
      evaluateOsControlAction({
        action: "open_app",
        targetApp: "Notes",
        isRemote: true,
        policy: makeOsPolicy({ allowRemoteTrigger: true }),
      }),
    ).toMatchObject({ decision: "allow", riskTier: "focus_open" });
  });

  it("denies open_url for non-http/https schemes and allows http/https", () => {
    const policy = makeOsPolicy();
    for (const url of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "data:text/html,hi",
      "not-a-url",
      "",
    ]) {
      expect(
        evaluateOsControlAction({
          action: "open_url",
          url,
          policy,
        }),
      ).toMatchObject({ decision: "deny", riskTier: "focus_open" });
    }

    expect(
      evaluateOsControlAction({
        action: "open_url",
        url: "https://example.com",
        policy,
      }),
    ).toMatchObject({ decision: "allow", riskTier: "focus_open" });
  });

  it("enforces SSRF protection on open_url while keeping loopback allowed", () => {
    const policy = makeOsPolicy();
    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "http://10.0.0.1/admin",
    ]) {
      expect(
        evaluateOsControlAction({
          action: "open_url",
          url,
          policy,
        }),
      ).toMatchObject({ decision: "deny", riskTier: "focus_open" });
    }

    for (const url of ["http://127.0.0.1:3000", "https://example.com"]) {
      expect(
        evaluateOsControlAction({
          action: "open_url",
          url,
          policy,
        }),
      ).toMatchObject({ decision: "allow", riskTier: "focus_open" });
    }
  });

  it("allows only public non-sensitive http/https URLs for browse_web", () => {
    const policy = makeOsPolicy();
    for (const url of [
      "http://127.0.0.1:3000",
      "http://localhost:8080",
      "http://[::1]:3000",
      "http://10.0.0.1/internal",
      "http://169.254.169.254/latest/meta-data/",
      "https://klikbca.com/login",
      "file:///etc/passwd",
    ]) {
      expect(
        evaluateOsControlAction({
          action: "browse_web",
          url,
          policy,
        }),
      ).toMatchObject({ decision: "deny", riskTier: "focus_open" });
    }

    expect(
      evaluateOsControlAction({
        action: "browse_web",
        url: "https://example.com",
        policy,
      }),
    ).toMatchObject({ decision: "allow", riskTier: "focus_open" });
  });

  it("blocks close_app for Orbis and critical OS processes while allowing normal apps", () => {
    const askPolicy = makeOsPolicy({ autoApproveSafeMutations: false });
    const autoPolicy = makeOsPolicy({ autoApproveSafeMutations: true });

    for (const targetApp of ["Orbis", "Orbis.app", "Finder", "explorer.exe", "T3 Code"]) {
      expect(
        evaluateOsControlAction({
          action: "close_app",
          targetApp,
          policy: autoPolicy,
        }),
      ).toMatchObject({ decision: "deny", riskTier: "mutate" });
    }

    expect(
      evaluateOsControlAction({
        action: "close_app",
        targetApp: "Notes",
        policy: askPolicy,
      }),
    ).toMatchObject({ decision: "ask", riskTier: "mutate" });

    expect(
      evaluateOsControlAction({
        action: "close_app",
        targetApp: "Safari",
        policy: autoPolicy,
      }),
    ).toMatchObject({ decision: "allow", riskTier: "mutate" });
  });

  it("requires allowPowerActions and explicit confirmPowerAction for device power actions", () => {
    const powerActions = [
      "lock_screen",
      "sleep_device",
      "shutdown_device",
      "restart_device",
    ] as const;

    for (const action of powerActions) {
      expect(
        evaluateOsControlAction({
          action,
          confirmPowerAction: true,
          policy: makeOsPolicy({ allowPowerActions: false, autoApproveSafeMutations: true }),
        }),
      ).toMatchObject({ decision: "deny", riskTier: "mutate" });

      expect(
        evaluateOsControlAction({
          action,
          policy: makeOsPolicy({ allowPowerActions: true, autoApproveSafeMutations: true }),
        }),
      ).toMatchObject({ decision: "ask", riskTier: "mutate" });

      expect(
        evaluateOsControlAction({
          action,
          confirmPowerAction: true,
          policy: makeOsPolicy({ allowPowerActions: true, autoApproveSafeMutations: false }),
        }),
      ).toMatchObject({ decision: "allow", riskTier: "mutate" });

      expect(
        evaluateOsControlAction({
          action,
          confirmPowerAction: true,
          isRemote: true,
          policy: makeOsPolicy({ allowPowerActions: true, allowRemoteTrigger: false }),
        }),
      ).toMatchObject({ decision: "deny", riskTier: "mutate" });
    }
  });

  it("asks for mutations by default and auto-approves only local non-terminal mutations when enabled", () => {
    expect(
      evaluateOsControlAction({
        action: "click",
        targetApp: "Notes",
        policy: makeOsPolicy({ autoApproveSafeMutations: false }),
      }),
    ).toMatchObject({ decision: "ask", riskTier: "mutate" });

    expect(
      evaluateOsControlAction({
        action: "click",
        targetApp: "Notes",
        policy: makeOsPolicy({ autoApproveSafeMutations: true }),
      }),
    ).toMatchObject({ decision: "allow", riskTier: "mutate" });

    expect(
      evaluateOsControlAction({
        action: "type_text",
        targetApp: "Notes",
        isRemote: true,
        policy: makeOsPolicy({ allowRemoteTrigger: true, autoApproveSafeMutations: true }),
      }),
    ).toMatchObject({ decision: "ask", riskTier: "mutate" });

    for (const terminalApp of [
      "Terminal",
      "iTerm2",
      "Warp",
      "Alacritty",
      "kitty",
      "PowerShell",
      "cmd.exe",
      "bash",
      "zsh",
      "Windows Terminal",
    ]) {
      expect(
        evaluateOsControlAction({
          action: "type_text",
          targetApp: terminalApp,
          policy: makeOsPolicy({ autoApproveSafeMutations: true }),
        }),
      ).toMatchObject({ decision: "ask", riskTier: "mutate" });
    }
  });
});

describe("isVoiceStopPhrase", () => {
  it("detects clean short ID and EN stop utterances", () => {
    for (const phrase of [
      "stop",
      "stop!",
      "  STOP!! ",
      "berhenti",
      "berhenti!",
      "batal",
      "batalkan",
      "cancel",
      "abort",
      "hentikan",
      "stop orbis",
      "orbis stop",
      "Orbis, stop!",
      "orbis berhenti",
    ]) {
      expect(isVoiceStopPhrase(phrase)).toBe(true);
    }
  });

  it("rejects normal sentences containing stop words", () => {
    for (const phrase of [
      "",
      "   ",
      "please stop the background server",
      "jangan berhenti sebelum semua test lulus",
      "can you cancel the calendar event at 3pm",
      "abort mission only if the build fails",
      "saya mau batalkan pesanan kemarin",
    ]) {
      expect(isVoiceStopPhrase(phrase)).toBe(false);
    }
  });
});
