import {
  DEFAULT_VERIFICATION_GATES,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { parseGoalAutopilotDirective } from "./goalAutopilot.ts";
import {
  buildPrAutopilotPrompt,
  PR_AUTOPILOT_SCHEDULED_PRESET,
  summarizePrAutopilotReadiness,
} from "./prAutopilot.ts";

describe("summarizePrAutopilotReadiness", () => {
  it("classifies failing and pending checks case-insensitively using conclusion then state", () => {
    const summary = summarizePrAutopilotReadiness({
      checks: [
        { name: "lint", conclusion: "FAILURE", state: "COMPLETED" },
        { name: "unit", conclusion: "failed" },
        { name: "e2e", conclusion: "Error" },
        { name: "timeout-job", conclusion: "TIMED_OUT" },
        { name: "approval", conclusion: "action_required" },
        { name: "aborted", state: "CANCELLED", conclusion: null },
        { name: "build", state: "pending" },
        { name: "deploy-preview", state: "QUEUED", conclusion: "" },
        { name: "typecheck", state: "in_progress" },
        { name: "wait-gate", state: "WAITING" },
        { name: "required-status", state: "expected" },
        { name: "format", conclusion: "success", state: "completed" },
        { name: "docs", conclusion: "neutral", state: "completed" },
      ],
      unresolvedThreads: [{ path: "src/app.ts", line: 12, body: "Fix null check" }],
      mergeability: "mergeable",
    });

    expect(summary).toEqual({
      failingChecks: 6,
      pendingChecks: 5,
      unresolvedThreads: 1,
      mergeable: true,
      recommendedMode: "fix-ci",
    });
  });

  it("prioritizes fix-ci over triage-reviews over merge-readiness", () => {
    expect(
      summarizePrAutopilotReadiness({
        checks: [{ name: "test", conclusion: "failure" }],
        unresolvedThreads: [{ body: "Please rename" }],
      }).recommendedMode,
    ).toBe("fix-ci");

    expect(
      summarizePrAutopilotReadiness({
        checks: [
          { name: "test", conclusion: "success" },
          { name: "build", state: "in_progress" },
        ],
        unresolvedThreads: [{ body: "Please rename" }],
      }).recommendedMode,
    ).toBe("triage-reviews");

    expect(
      summarizePrAutopilotReadiness({
        checks: [{ name: "test", conclusion: "success" }],
        unresolvedThreads: [],
      }).recommendedMode,
    ).toBe("merge-readiness");
  });

  it("maps mergeability strings to boolean or null", () => {
    expect(
      summarizePrAutopilotReadiness({
        checks: [],
        unresolvedThreads: [],
        mergeability: "mergeable",
      }).mergeable,
    ).toBe(true);
    expect(
      summarizePrAutopilotReadiness({ checks: [], unresolvedThreads: [], mergeability: "clean" })
        .mergeable,
    ).toBe(true);
    expect(
      summarizePrAutopilotReadiness({
        checks: [],
        unresolvedThreads: [],
        mergeability: "conflicting",
      }).mergeable,
    ).toBe(false);
    expect(
      summarizePrAutopilotReadiness({ checks: [], unresolvedThreads: [], mergeability: "dirty" })
        .mergeable,
    ).toBe(false);
    expect(
      summarizePrAutopilotReadiness({ checks: [], unresolvedThreads: [], mergeability: "blocked" })
        .mergeable,
    ).toBe(false);
    expect(
      summarizePrAutopilotReadiness({ checks: [], unresolvedThreads: [], mergeability: "unknown" })
        .mergeable,
    ).toBeNull();
    expect(
      summarizePrAutopilotReadiness({ checks: [], unresolvedThreads: [] }).mergeable,
    ).toBeNull();
  });
});

describe("buildPrAutopilotPrompt", () => {
  const activeGates: VerificationGatesConfig = {
    ...DEFAULT_VERIFICATION_GATES,
    enabled: true,
    maxAutoFixRetries: 2,
    commands: [
      { id: "typecheck", label: "Typecheck", command: "vp run typecheck", enabled: true },
      { id: "lint", label: "Lint", command: "vp lint", enabled: false },
    ],
  };

  it("builds tailored prompts for fix-ci, triage-reviews, and merge-readiness with explicit guardrails", () => {
    const modes = [
      { mode: "fix-ci" as const, expectedPhrase: "failing CI checks" },
      { mode: "triage-reviews" as const, expectedPhrase: "open review comments" },
      { mode: "merge-readiness" as const, expectedPhrase: "full merge readiness" },
    ];

    for (const { mode, expectedPhrase } of modes) {
      const prompt = buildPrAutopilotPrompt({
        mode,
        number: 42,
        title: "Harden PR sync",
        url: "https://github.com/acme/repo/pull/42",
        headBranch: "feat/pr-sync",
        baseBranch: "main",
        failingChecks: [{ name: "ci/typecheck", conclusion: "failure" }],
        unresolvedThreads: [
          {
            path: "src/sync.ts",
            line: 88,
            author: "reviewer",
            body: "Handle empty response cleanly.",
          },
        ],
        verificationGates: activeGates,
      });

      expect(prompt).toContain(`<pr_autopilot mode="${mode}">`);
      expect(prompt).toContain("#42 Harden PR sync");
      expect(prompt).toContain("https://github.com/acme/repo/pull/42");
      expect(prompt).toContain("feat/pr-sync -> main");
      expect(prompt).toContain(expectedPhrase);
      expect(prompt).toContain("ci/typecheck (failure)");
      expect(prompt).toContain("src/sync.ts:88 (@reviewer): Handle empty response cleanly.");
      expect(prompt).toContain("vp run typecheck");
      expect(prompt).not.toContain("vp lint");
      expect(prompt).toContain("git push --force");
      expect(prompt).toContain("Never merge or close the PR automatically");
      expect(prompt).toContain("Never push destructive changes without explicit user approval");
      expect(prompt.trimEnd().endsWith("</pr_autopilot>")).toBe(true);
      expect(prompt.indexOf("Safety guardrails:")).toBeGreaterThan(
        prompt.indexOf("Verification gates:"),
      );
      expect(prompt).not.toContain("—");
    }
  });

  it("bounds failing checks to 12 and unresolved threads to 10 with safe truncation", () => {
    const failingChecks = Array.from({ length: 15 }, (_, index) => ({
      name: `check-${index + 1}`,
      conclusion: "failure",
    }));
    const longBody = `${"🚀".repeat(250)} trailing detail`;
    const unresolvedThreads = Array.from({ length: 13 }, (_, index) => ({
      path: `src/file-${index + 1}.ts`,
      line: index + 10,
      author: `user${index + 1}`,
      body: index === 0 ? longBody : `Comment body ${index + 1}`,
    }));

    const prompt = buildPrAutopilotPrompt({
      mode: "fix-ci",
      number: 99,
      url: "https://github.com/acme/repo/pull/99",
      failingChecks,
      unresolvedThreads,
    });

    expect(prompt).toContain("Failing checks (15):");
    expect(prompt).toContain("- check-12 (failure)");
    expect(prompt).not.toContain("- check-13 (failure)");
    expect(prompt).toContain("...and 3 more failing checks.");

    expect(prompt).toContain("Unresolved review threads (13):");
    expect(prompt).toContain("src/file-10.ts:19 (@user10)");
    expect(prompt).not.toContain("src/file-11.ts:20");
    expect(prompt).toContain("...and 3 more unresolved threads.");
    expect(prompt).toContain("🚀...");
    expect(prompt).not.toContain("trailing detail");
    // Ensure surrogate pairs were not split (no lone surrogate code units)
    expect(prompt).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });

  it("omits verification gates when disabled", () => {
    const prompt = buildPrAutopilotPrompt({
      mode: "merge-readiness",
      number: 7,
      url: "https://github.com/acme/repo/pull/7",
      verificationGates: { ...activeGates, enabled: false },
    });

    expect(prompt).not.toContain("Verification gates:");
    expect(prompt).not.toContain("vp run typecheck");
  });
});

describe("PR_AUTOPILOT_SCHEDULED_PRESET", () => {
  it("exposes a valid worktree-recommended /goal preset without em dashes", () => {
    expect(PR_AUTOPILOT_SCHEDULED_PRESET.id).toBe("pr-ci-autopilot");
    expect(PR_AUTOPILOT_SCHEDULED_PRESET.title).toBe("PR CI & Review Triage");
    expect(PR_AUTOPILOT_SCHEDULED_PRESET.recommendedWorktree).toBe(true);
    expect(PR_AUTOPILOT_SCHEDULED_PRESET.description.trim().length).toBeGreaterThan(0);
    expect(PR_AUTOPILOT_SCHEDULED_PRESET.prompt).not.toContain("—");
    expect(PR_AUTOPILOT_SCHEDULED_PRESET.title).not.toContain("—");
    expect(PR_AUTOPILOT_SCHEDULED_PRESET.description).not.toContain("—");
    expect(parseGoalAutopilotDirective(PR_AUTOPILOT_SCHEDULED_PRESET.prompt)).not.toBeNull();
  });
});
