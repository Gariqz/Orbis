// @effect-diagnostics nodeBuiltinImport:off -- Uses temp directories and realpath checks in unit tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  buildBubblewrapArgs,
  buildMacSeatbeltProfile,
  resolveOsSandboxInvocation,
  scrubHostEnvForAgent,
} from "./osSandbox.ts";

describe("scrubHostEnvForAgent", () => {
  it("keeps baseline POSIX/Windows keys and strips secrets by default", () => {
    const env: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      HOME: "/Users/alice",
      USER: "alice",
      TMPDIR: "/tmp",
      TEMP: "C:\\Temp",
      TMP: "C:\\Temp",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      LC_CTYPE: "UTF-8",
      NODE_ENV: "production",
      TERM: "xterm-256color",
      SystemRoot: "C:\\Windows",
      comspec: "C:\\Windows\\System32\\cmd.exe",
      Pathext: ".COM;.EXE",
      AppData: "C:\\Users\\alice\\AppData\\Roaming",
      LocalAppData: "C:\\Users\\alice\\AppData\\Local",
      UserProfile: "C:\\Users\\alice",
      T3CODE_AUTH_TOKEN: "secret-1",
      ORBIS_MASTER_KEY: "secret-2",
      AWS_SECRET_ACCESS_KEY: "aws-secret",
      GOOGLE_APPLICATION_CREDENTIALS: "/path/to/gcp.json",
      GH_TOKEN: "ghp_abc",
      GITHUB_TOKEN: "ghp_def",
      SSH_AUTH_SOCK: "/tmp/ssh.sock",
      OPENAI_API_KEY: "sk-123",
      STRIPE_SECRET: "whsec-123",
      CUSTOM_TOKEN: "tok-123",
      DB_PASSWORD: "pw-123",
      UNRELATED_CUSTOM_VAR: "nope",
      UNDEFINED_VAR: undefined,
    };

    const scrubbed = scrubHostEnvForAgent(env);

    expect(scrubbed).toEqual({
      PATH: "/usr/bin:/bin",
      HOME: "/Users/alice",
      USER: "alice",
      TMPDIR: "/tmp",
      TEMP: "C:\\Temp",
      TMP: "C:\\Temp",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
      LC_CTYPE: "UTF-8",
      NODE_ENV: "production",
      TERM: "xterm-256color",
      SystemRoot: "C:\\Windows",
      comspec: "C:\\Windows\\System32\\cmd.exe",
      Pathext: ".COM;.EXE",
      AppData: "C:\\Users\\alice\\AppData\\Roaming",
      LocalAppData: "C:\\Users\\alice\\AppData\\Local",
      UserProfile: "C:\\Users\\alice",
    });
  });

  it("permits explicitly allowlisted secret keys", () => {
    const scrubbed = scrubHostEnvForAgent(
      {
        PATH: "/usr/bin",
        GITHUB_TOKEN: "ghp_allowed",
        AWS_ACCESS_KEY_ID: "akia_blocked",
        CUSTOM_FLAG: "yes",
      },
      ["GITHUB_TOKEN", "CUSTOM_FLAG"],
    );

    expect(scrubbed).toEqual({
      PATH: "/usr/bin",
      GITHUB_TOKEN: "ghp_allowed",
      CUSTOM_FLAG: "yes",
    });
  });
});

describe("buildMacSeatbeltProfile", () => {
  it("canonicalizes workspaceDir, escapes SBPL literals, denies sensitive dotfiles, and toggles network", () => {
    const tempBase = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "orbis-sb-test-"));
    try {
      const realBase = NodeFS.realpathSync(tempBase);
      const weirdDir = NodePath.join(realBase, 'proj"one\\two');
      NodeFS.mkdirSync(weirdDir, { recursive: true });
      const symlinkDir = NodePath.join(realBase, "link-proj");
      NodeFS.symlinkSync(weirdDir, symlinkDir);

      const profileRestricted = buildMacSeatbeltProfile({
        workspaceDir: symlinkDir,
        homeDir: "/Users/alice",
        extraReadDenied: ["/Users/alice/.kube"],
        allowNetwork: false,
      });

      const expectedEscaped = weirdDir.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      expect(profileRestricted).toContain("(version 1)");
      expect(profileRestricted).toContain("(deny default)");
      expect(profileRestricted).toContain("(allow process-exec)");
      expect(profileRestricted).toContain("(allow process-fork)");
      expect(profileRestricted).toContain("(allow signal (target self))");
      expect(profileRestricted).toContain("(allow sysctl-read)");
      expect(profileRestricted).toContain("(allow mach-lookup)");
      expect(profileRestricted).toContain("(allow file-read-metadata)");
      expect(profileRestricted).toContain(`(subpath "${expectedEscaped}")`);
      expect(profileRestricted).toContain('(subpath "/Users/alice/.ssh")');
      expect(profileRestricted).toContain('(subpath "/Users/alice/.aws")');
      expect(profileRestricted).toContain('(subpath "/Users/alice/.gnupg")');
      expect(profileRestricted).toContain('(subpath "/Users/alice/.config/gh")');
      expect(profileRestricted).toContain('(subpath "/Users/alice/.kube")');
      expect(profileRestricted).toContain('(literal "/dev/null")');
      expect(profileRestricted).toContain('(literal "/dev/zero")');
      expect(profileRestricted).toContain("(deny network-outbound)");
      expect(profileRestricted).not.toContain("(allow network*)");

      const profileWithNetwork = buildMacSeatbeltProfile({
        workspaceDir: `${symlinkDir}\r\n\0`,
        homeDir: "/Users/alice",
        allowNetwork: true,
      });
      expect(profileWithNetwork).toContain("(allow network*)");
      expect(profileWithNetwork).not.toContain("\0");
    } finally {
      NodeFS.rmSync(tempBase, { recursive: true, force: true });
    }
  });
});

describe("buildBubblewrapArgs", () => {
  it("constructs expected bwrap flags with optional --unshare-net", () => {
    const argsWithNet = buildBubblewrapArgs({
      workspaceDir: "/repo/work",
      homeDir: "/home/alice",
      allowNetwork: true,
      command: ["/bin/sh", "-c", "npm test"],
    });
    expect(argsWithNet).toEqual([
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      "--tmpfs",
      "/home/alice",
      "--bind",
      "/repo/work",
      "/repo/work",
      "--die-with-parent",
      "--",
      "/bin/sh",
      "-c",
      "npm test",
    ]);

    const argsOffline = buildBubblewrapArgs({
      workspaceDir: "/repo/work",
      homeDir: "/home/alice",
      allowNetwork: false,
      command: ["node", "-v"],
    });
    expect(argsOffline).toContain("--unshare-net");
    expect(argsOffline.slice(-3)).toEqual(["--", "node", "-v"]);
  });
});

describe("resolveOsSandboxInvocation", () => {
  it("passes through for unrestricted mode, win32, unsupported platforms, or missing sandbox binaries", () => {
    expect(
      resolveOsSandboxInvocation({
        command: "/bin/sh",
        args: ["-c", "echo hi"],
        workspaceDir: "/repo/work",
        sandboxMode: "unrestricted",
        platform: "darwin",
        isBinaryAvailable: () => true,
      }),
    ).toEqual({
      command: "/bin/sh",
      args: ["-c", "echo hi"],
      sandboxed: false,
    });

    expect(
      resolveOsSandboxInvocation({
        command: "cmd.exe",
        args: ["/c", "echo hi"],
        workspaceDir: "C:\\repo",
        sandboxMode: "workspace-write",
        platform: "win32",
        isBinaryAvailable: () => true,
      }),
    ).toEqual({
      command: "cmd.exe",
      args: ["/c", "echo hi"],
      sandboxed: false,
    });

    expect(
      resolveOsSandboxInvocation({
        command: "/bin/sh",
        args: ["-c", "echo hi"],
        workspaceDir: "/repo/work",
        sandboxMode: "workspace-write",
        platform: "freebsd",
        isBinaryAvailable: () => true,
      }),
    ).toEqual({
      command: "/bin/sh",
      args: ["-c", "echo hi"],
      sandboxed: false,
    });

    expect(
      resolveOsSandboxInvocation({
        command: "/bin/sh",
        args: ["-c", "echo hi"],
        workspaceDir: "/repo/work",
        sandboxMode: "workspace-write",
        platform: "linux",
        isBinaryAvailable: () => false,
      }),
    ).toEqual({
      command: "/bin/sh",
      args: ["-c", "echo hi"],
      sandboxed: false,
    });
  });

  it("wraps darwin commands with sandbox-exec and linux commands with bwrap", () => {
    let writtenProfile = "";
    const macResult = resolveOsSandboxInvocation({
      command: "/bin/sh",
      args: ["-c", "echo mac"],
      workspaceDir: "/repo/work",
      homeDir: "/Users/alice",
      platform: "darwin",
      allowNetwork: false,
      isBinaryAvailable: (bin) => bin === "sandbox-exec",
      writeProfileFile: (content) => {
        writtenProfile = content;
        return "/tmp/test-profile.sb";
      },
    });

    expect(macResult).toEqual({
      command: "sandbox-exec",
      args: ["-f", "/tmp/test-profile.sb", "/bin/sh", "-c", "echo mac"],
      sandboxed: true,
      cleanupProfilePath: "/tmp/test-profile.sb",
    });
    expect(writtenProfile).toContain("(deny network-outbound)");

    const linuxResult = resolveOsSandboxInvocation({
      command: "/bin/sh",
      args: ["-c", "echo linux"],
      workspaceDir: "/repo/work",
      homeDir: "/home/alice",
      platform: "linux",
      allowNetwork: false,
      isBinaryAvailable: (bin) => bin === "bwrap",
    });

    expect(linuxResult.sandboxed).toBe(true);
    expect(linuxResult.command).toBe("bwrap");
    expect(linuxResult.cleanupProfilePath).toBeUndefined();
    expect(linuxResult.args).toContain("--unshare-net");
    expect(linuxResult.args.slice(-4)).toEqual(["--", "/bin/sh", "-c", "echo linux"]);
  });
});
