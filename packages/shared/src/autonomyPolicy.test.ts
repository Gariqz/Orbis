import { DEFAULT_AUTONOMY_POLICY, type AutonomyPolicyConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  evaluateAutonomyCommand,
  isBlockedPrivateOrMetadataUrl,
  isCloudMetadataUrl,
  isPathInsideRootReal,
  isResolvedPathInsideRoot,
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
