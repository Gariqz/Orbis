import { describe, expect, it } from "vite-plus/test";

import { buildAiDiffAuditPrompt, MAX_AI_DIFF_AUDIT_FILES } from "./aiDiffAudit.logic";

describe("buildAiDiffAuditPrompt", () => {
  it("delegates to both @reviewer and @security for full audits", () => {
    const prompt = buildAiDiffAuditPrompt({
      files: ["apps/web/src/App.tsx", "apps/server/src/index.ts"],
      additions: 42,
      deletions: 7,
      commitSha: "abc1234",
      focus: "full",
    });

    expect(prompt).toContain("@reviewer");
    expect(prompt).toContain("@security");
    expect(prompt.toLowerCase()).toContain("read-only");
    expect(prompt).toContain("commit abc1234");
    expect(prompt).toContain("+42 / -7");
    expect(prompt).toContain("- apps/web/src/App.tsx");
    expect(prompt).toContain("- apps/server/src/index.ts");
  });

  it("delegates only @security for security focus and only @reviewer for review focus", () => {
    const securityPrompt = buildAiDiffAuditPrompt({
      files: ["src/auth.ts"],
      focus: "security",
    });
    expect(securityPrompt).toContain("@security");
    expect(securityPrompt).not.toContain("@reviewer");

    const reviewPrompt = buildAiDiffAuditPrompt({
      files: ["src/auth.ts"],
      focus: "review",
    });
    expect(reviewPrompt).toContain("@reviewer");
    expect(reviewPrompt).not.toContain("@security");
  });

  it("caps listed files at 40 and appends a +N more note when exceeded", () => {
    const files = Array.from({ length: MAX_AI_DIFF_AUDIT_FILES + 5 }, (_, idx) => `src/f${idx}.ts`);
    const prompt = buildAiDiffAuditPrompt({
      files,
      focus: "full",
    });

    expect(prompt).toContain(`- src/f${MAX_AI_DIFF_AUDIT_FILES - 1}.ts`);
    expect(prompt).not.toContain(`- src/f${MAX_AI_DIFF_AUDIT_FILES}.ts`);
    expect(prompt).toContain("+5 more");
  });

  it("handles empty or duplicate file inputs cleanly", () => {
    const duplicatePrompt = buildAiDiffAuditPrompt({
      files: ["src/a.ts", "  ", "src/a.ts", "src/b.ts"],
      focus: "review",
    });
    expect(duplicatePrompt.match(/- src\/a\.ts/g)).toHaveLength(1);
    expect(duplicatePrompt).toContain("- src/b.ts");

    const emptyPrompt = buildAiDiffAuditPrompt({
      files: [],
      commitSha: null,
      focus: "full",
    });
    expect(emptyPrompt).toContain("inspect the active diff");
    expect(emptyPrompt).not.toContain("Scope:");
  });
});
