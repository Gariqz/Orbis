import { DEFAULT_PROJECT_MEMORY, type ProjectMemoryConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildObsidianSessionSyncPrompt,
  buildProjectMemoryInjectionPrefix,
  resolveObsidianProjectDir,
  sanitizeObsidianProjectFolderName,
} from "./projectMemory.ts";

describe("sanitizeObsidianProjectFolderName", () => {
  it("keeps clean project names intact and trims outer whitespace", () => {
    expect(sanitizeObsidianProjectFolderName("t3code")).toBe("t3code");
    expect(sanitizeObsidianProjectFolderName("  My Project  ")).toBe("My Project");
  });

  it("replaces unsafe path characters and prevents dot traversal", () => {
    expect(sanitizeObsidianProjectFolderName("org/repo:beta*?")).toBe("org-repo-beta");
    expect(sanitizeObsidianProjectFolderName("../secret\\folder")).toBe("secret-folder");
    expect(sanitizeObsidianProjectFolderName("...")).toBe("Project");
    expect(sanitizeObsidianProjectFolderName("   ")).toBe("Project");
  });
});

describe("resolveObsidianProjectDir", () => {
  it("returns null for empty or whitespace-only vault paths", () => {
    expect(resolveObsidianProjectDir("", "t3code")).toBeNull();
    expect(resolveObsidianProjectDir("   ", "t3code")).toBeNull();
  });

  it("handles POSIX paths with or without trailing slashes", () => {
    expect(resolveObsidianProjectDir("/Users/me/Obsidian Vault", "t3code")).toBe(
      "/Users/me/Obsidian Vault/Projects/t3code",
    );
    expect(resolveObsidianProjectDir("/Users/me/Obsidian Vault///", "org/repo")).toBe(
      "/Users/me/Obsidian Vault/Projects/org-repo",
    );
    expect(resolveObsidianProjectDir("/", "t3code")).toBe("/Projects/t3code");
  });

  it("handles Windows backslash paths and trailing backslashes", () => {
    expect(resolveObsidianProjectDir("C:\\Users\\me\\Vault\\", "t3code")).toBe(
      "C:\\Users\\me\\Vault\\Projects\\t3code",
    );
    expect(resolveObsidianProjectDir("C:\\", "t3code")).toBe("C:\\Projects\\t3code");
  });
});

describe("buildProjectMemoryInjectionPrefix", () => {
  it("returns null when project memory is disabled", () => {
    expect(
      buildProjectMemoryInjectionPrefix({
        config: DEFAULT_PROJECT_MEMORY,
        projectName: "t3code",
      }),
    ).toBeNull();
  });

  it("returns null when enabled but both instructionFiles and vaultPath are empty", () => {
    const emptyConfig: ProjectMemoryConfig = {
      enabled: true,
      autoInjectOnNewThread: true,
      obsidianVaultPath: "   ",
      instructionFiles: [],
    };
    expect(
      buildProjectMemoryInjectionPrefix({
        config: emptyConfig,
        projectName: "t3code",
      }),
    ).toBeNull();
  });

  it("builds a compact context block referencing instruction files, Obsidian notes, and the secrets rule", () => {
    const config: ProjectMemoryConfig = {
      enabled: true,
      autoInjectOnNewThread: true,
      obsidianVaultPath: "/Users/me/Obsidian Vault/",
      instructionFiles: ["AGENTS.md", "CLAUDE.md"],
    };

    const prefix = buildProjectMemoryInjectionPrefix({
      config,
      projectName: "t3code",
    });

    expect(prefix).not.toBeNull();
    expect(prefix).toContain("<project_memory_context>");
    expect(prefix).toContain("</project_memory_context>");
    expect(prefix).toContain("AGENTS.md, CLAUDE.md");
    expect(prefix).toContain("/Users/me/Obsidian Vault/Projects/t3code");
    expect(prefix).toContain("Overview.md");
    expect(prefix).toContain("Current Work.md");
    expect(prefix).toContain("Decisions.md");
    expect(prefix?.toLowerCase()).toContain("never write secrets");
  });
});

describe("buildObsidianSessionSyncPrompt", () => {
  it("includes target directory, thread title, note names, and secret-safety instruction", () => {
    const config: ProjectMemoryConfig = {
      enabled: true,
      autoInjectOnNewThread: false,
      obsidianVaultPath: "/Users/me/Obsidian Vault/",
      instructionFiles: ["AGENTS.md"],
    };

    const prompt = buildObsidianSessionSyncPrompt({
      config,
      projectName: "org/t3code",
      threadTitle: "Implement Feature 5",
    });

    expect(prompt).toContain("org-t3code");
    expect(prompt).toContain("Implement Feature 5");
    expect(prompt).toContain("/Users/me/Obsidian Vault/Projects/org-t3code");
    expect(prompt).toContain("Overview.md");
    expect(prompt).toContain("Current Work.md");
    expect(prompt).toContain("Decisions.md");
    expect(prompt).toContain("AGENTS.md");
    expect(prompt.toLowerCase()).toContain("never write secrets");
  });

  it("handles missing vault path and missing thread title cleanly", () => {
    const prompt = buildObsidianSessionSyncPrompt({
      config: DEFAULT_PROJECT_MEMORY,
      projectName: "t3code",
      threadTitle: null,
    });

    expect(prompt).toContain("Projects/t3code");
    expect(prompt).toContain("Current Work.md");
    expect(prompt).not.toContain("session:");
  });
});
