import { describe, expect, it } from "vite-plus/test";

import {
  formatProgressiveSkillsPrompt,
  mergeSkillCorrection,
  parseAgentSkillMarkdown,
  sanitizeEmailHeaderValue,
  selectProgressiveSkills,
  serializeAgentSkillMarkdown,
  slugifySkillName,
  validateEmailAddress,
} from "./skillForge.ts";

describe("slugifySkillName", () => {
  it("normalizes mixed text into lowercase kebab-case capped at 64 characters", () => {
    expect(slugifySkillName("Orbis Release Checklist!")).toBe("orbis-release-checklist");
    expect(slugifySkillName("  ---Deploy & Verify 2026---  ")).toBe("deploy-verify-2026");
    expect(slugifySkillName("!!!")).toBe("skill");

    const veryLong = "a".repeat(30) + " " + "b".repeat(40);
    const slug = slugifySkillName(veryLong);
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug.endsWith("-")).toBe(false);
    expect(slug).toMatch(/^[a-z0-9-]+$/);
  });
});

describe("parseAgentSkillMarkdown and serializeAgentSkillMarkdown", () => {
  it("parses agentskills.io frontmatter with inline trigger arrays", () => {
    const markdown = [
      "---",
      "name: PR Verification Gate",
      "description: Run targeted checks before opening a PR.",
      "version: 2",
      'triggers: [open pr, "check:changed", typecheck]',
      "---",
      "",
      "# PR Verification",
      "",
      "Run `vp run check:changed` first.",
      "",
    ].join("\n");

    const parsed = parseAgentSkillMarkdown(markdown);
    expect(parsed).toEqual({
      ok: true,
      skill: {
        slug: "pr-verification-gate",
        name: "PR Verification Gate",
        description: "Run targeted checks before opening a PR.",
        triggers: ["open pr", "check:changed", "typecheck"],
        version: 2,
        bodyMarkdown: "# PR Verification\n\nRun `vp run check:changed` first.",
      },
    });
  });

  it("parses block-list triggers and round-trips special characters cleanly", () => {
    const input = {
      slug: "orbis-email-triage",
      name: "Orbis: Email Triage",
      description: 'Summarize inbox items: keep "drafts" gated.',
      triggers: ["email digest", "reply: draft", "imap"],
      version: 3,
      bodyMarkdown: "## Steps\n\n1. Fetch headers\n2. Create draft",
    };

    const serialized = serializeAgentSkillMarkdown(input);
    const reparsed = parseAgentSkillMarkdown(serialized);
    expect(reparsed).toEqual({
      ok: true,
      skill: input,
    });
  });

  it("parses block YAML list syntax directly", () => {
    const markdown = [
      "---",
      "name: Deploy Helper",
      "slug: deploy-helper",
      "description: Safe deploy steps",
      "triggers:",
      "  - deploy prod",
      "  - release build",
      "---",
      "Always verify healthcheck.",
    ].join("\n");

    const parsed = parseAgentSkillMarkdown(markdown);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.skill.triggers).toEqual(["deploy prod", "release build"]);
      expect(parsed.skill.version).toBe(1);
    }
  });

  it("rejects markdown missing frontmatter delimiters or required name", () => {
    expect(parseAgentSkillMarkdown("# Just markdown").ok).toBe(false);
    expect(parseAgentSkillMarkdown("---\nname: Only opening").ok).toBe(false);
    expect(parseAgentSkillMarkdown("---\ndescription: No name\n---\nBody").ok).toBe(false);
  });
});

describe("selectProgressiveSkills and formatProgressiveSkillsPrompt", () => {
  const skills = [
    {
      slug: "sqlite-migrations",
      name: "SQLite Migrations",
      description: "Write forward-only Effect SQL migrations.\nNever edit old ones.",
      triggers: ["migration", "sqlite table"],
      enabled: true,
    },
    {
      slug: "disabled-skill",
      name: "Disabled Migration Helper",
      description: "Should never be selected when disabled.",
      triggers: ["migration"],
      enabled: false,
    },
    {
      slug: "rpc-contracts",
      name: "RPC Contracts",
      description: "Register WS_METHODS and permissions.",
      triggers: ["ws_methods", "rpc"],
      enabled: true,
    },
    {
      slug: "email-drafts",
      name: "Email Drafts",
      description: "Draft email replies safely.",
      triggers: ["email", "smtp"],
      enabled: true,
    },
    {
      slug: "release-notes",
      name: "Release Notes",
      description: "Summarize changelog entries.",
      triggers: ["changelog"],
      enabled: true,
    },
  ];

  it("selects only enabled matching skills capped at limit", () => {
    const selected = selectProgressiveSkills("Add a sqlite table migration and rpc", skills, 2);
    expect(selected.map((s) => s.slug)).toEqual(["sqlite-migrations", "rpc-contracts"]);

    expect(selectProgressiveSkills("   ", skills)).toEqual([]);
    expect(selectProgressiveSkills("unrelated banana topic", skills)).toEqual([]);
  });

  it("formats token-light 1-line summaries without full body or triggers", () => {
    const prompt = formatProgressiveSkillsPrompt([skills[0]!, skills[2]!]);
    expect(prompt).toContain(
      "- sqlite-migrations (SQLite Migrations): Write forward-only Effect SQL migrations. Never edit old ones.",
    );
    expect(prompt).toContain(
      "- rpc-contracts (RPC Contracts): Register WS_METHODS and permissions.",
    );
    expect(formatProgressiveSkillsPrompt([])).toBe("");
  });
});

describe("mergeSkillCorrection", () => {
  it("appends refinements under ## Learned Refinements and avoids duplicates", () => {
    const initial = "# My Skill\n\nFollow these steps.";
    const once = mergeSkillCorrection(
      initial,
      "Always check typecheck before handoff.",
      "2026-12-25T09:00:00.000Z",
    );
    expect(once).toBe(
      "# My Skill\n\nFollow these steps.\n\n## Learned Refinements\n- [2026-12-25] Always check typecheck before handoff.\n",
    );

    const duplicateDifferentDay = mergeSkillCorrection(
      once,
      "  Always check typecheck   before handoff. ",
      "2026-12-26T12:00:00.000Z",
    );
    expect(duplicateDifferentDay).toBe(once);

    const twice = mergeSkillCorrection(
      once,
      "Avoid em dashes in UI copy.",
      "2026-12-26T12:00:00.000Z",
    );
    expect(twice).toContain("- [2026-12-25] Always check typecheck before handoff.");
    expect(twice).toContain("- [2026-12-26] Avoid em dashes in UI copy.");
  });

  it("inserts before a following heading when ## Learned Refinements is in the middle", () => {
    const body = [
      "# Skill",
      "",
      "## Learned Refinements",
      "- [2026-12-24] Existing rule",
      "",
      "## Examples",
      "Example usage.",
    ].join("\n");

    const updated = mergeSkillCorrection(body, "New rule", "2026-12-25T00:00:00.000Z");
    expect(updated).toBe(
      [
        "# Skill",
        "",
        "## Learned Refinements",
        "- [2026-12-24] Existing rule",
        "- [2026-12-25] New rule",
        "",
        "## Examples",
        "Example usage.",
        "",
      ].join("\n"),
    );
  });
});

describe("email header sanitization and address validation", () => {
  it("strips CR, LF, and NUL bytes from header values", () => {
    expect(sanitizeEmailHeaderValue("Re: Project\r\nBcc: evil@example.com\0")).toBe(
      "Re: Project Bcc: evil@example.com",
    );
    expect(sanitizeEmailHeaderValue("  Normal Subject  ")).toBe("Normal Subject");
  });

  it("validates email addresses strictly", () => {
    expect(validateEmailAddress("alice@example.com")).toBe(true);
    expect(validateEmailAddress("first.last+tag@sub.example.co.id")).toBe(true);

    expect(validateEmailAddress("")).toBe(false);
    expect(validateEmailAddress("alice@localhost")).toBe(false);
    expect(validateEmailAddress("alice@example.c")).toBe(false);
    expect(validateEmailAddress("alice\r\n@example.com")).toBe(false);
    expect(validateEmailAddress("Alice <alice@example.com>")).toBe(false);
    expect(validateEmailAddress("a..b@example.com")).toBe(false);
    expect(validateEmailAddress(".alice@example.com")).toBe(false);
  });
});
