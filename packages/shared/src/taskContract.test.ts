import { AcceptanceCriterion, TaskContract } from "@t3tools/contracts";
import type { VerificationGateCommand } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyVerificationGateTier,
  orderVerificationGatesByTier,
  parseAcceptanceCriteria,
  parseTaskContractFromPlan,
  summarizeAcceptanceCriteria,
  updateAcceptanceCriterionStatus,
} from "./taskContract.ts";

const decodeAcceptanceCriterion = Schema.decodeUnknownSync(AcceptanceCriterion);
const decodeTaskContract = Schema.decodeUnknownSync(TaskContract);

describe("taskContract helpers", () => {
  describe("parseAcceptanceCriteria", () => {
    it("parses markdown checklist items with explicit and inferred tiers", () => {
      const markdown = [
        "# Wave 3 Plan",
        "",
        "- [ ] Run oxlint and tsgo typecheck",
        "- [x] [fast_lint] Format check passes",
        "2. [ ] Unit tests for task contract parser",
        "* [X] [full-build] Desktop DMG package succeeds",
        "  - [ ] Custom gate [targeted-test] passes cleanly",
        "",
        "```markdown",
        "- [ ] Ignored item inside fenced code block",
        "```",
        "",
        "- [ ]   ",
        "- [ ] [fast_lint]   ",
      ].join("\n");

      const criteria = parseAcceptanceCriteria(markdown);

      expect(criteria).toEqual([
        {
          id: "ac-1",
          text: "Run oxlint and tsgo typecheck",
          status: "pending",
          tier: "fast_lint",
        },
        {
          id: "ac-2",
          text: "Format check passes",
          status: "passed",
          tier: "fast_lint",
        },
        {
          id: "ac-3",
          text: "Unit tests for task contract parser",
          status: "pending",
          tier: "targeted_test",
        },
        {
          id: "ac-4",
          text: "Desktop DMG package succeeds",
          status: "passed",
          tier: "full_build",
        },
        {
          id: "ac-5",
          text: "Custom gate passes cleanly",
          status: "pending",
          tier: "targeted_test",
        },
      ]);

      for (const item of criteria) {
        expect(() => decodeAcceptanceCriterion(item)).not.toThrow();
      }
    });

    it("returns an empty array for empty or checklist-free markdown", () => {
      expect(parseAcceptanceCriteria("")).toEqual([]);
      expect(parseAcceptanceCriteria("   \n\n# Plan\nJust prose.\n")).toEqual([]);
    });
  });

  describe("parseTaskContractFromPlan", () => {
    it("builds a schema-valid TaskContract with heading title fallback", () => {
      const contract = parseTaskContractFromPlan(
        "# Acceptance Plan\n\n- [ ] [fast_lint] Lint passes\n- [x] Build app\n",
      );

      expect(contract).toEqual({
        id: "plan-contract",
        title: "Acceptance Plan",
        criteria: [
          { id: "ac-1", text: "Lint passes", status: "pending", tier: "fast_lint" },
          { id: "ac-2", text: "Build app", status: "passed", tier: "full_build" },
        ],
      });
      expect(() => decodeTaskContract(contract)).not.toThrow();
    });
  });

  describe("updateAcceptanceCriterionStatus & summarizeAcceptanceCriteria", () => {
    it("updates matching criterion deterministically and summarizes counts", () => {
      const initial = parseAcceptanceCriteria(
        "- [ ] [fast_lint] Lint\n- [ ] [targeted_test] Unit tests\n- [x] [full_build] Build\n",
      );

      expect(summarizeAcceptanceCriteria(initial)).toEqual({
        passed: 1,
        failed: 0,
        pending: 2,
        total: 3,
        allPassed: false,
      });

      const failed = updateAcceptanceCriterionStatus(
        initial,
        "ac-2",
        "failed",
        "  2 assertions failed  ",
      );
      expect(failed[1]).toEqual({
        id: "ac-2",
        text: "Unit tests",
        status: "failed",
        tier: "targeted_test",
        evidence: "2 assertions failed",
      });
      expect(initial[1]?.status).toBe("pending");

      const allPassed = updateAcceptanceCriterionStatus(
        updateAcceptanceCriterionStatus(failed, "ac-1", "passed"),
        "ac-2",
        "passed",
        "All tests green",
      );

      expect(summarizeAcceptanceCriteria(allPassed)).toEqual({
        passed: 3,
        failed: 0,
        pending: 0,
        total: 3,
        allPassed: true,
      });

      // No-op when ID is unknown or state is unchanged.
      expect(updateAcceptanceCriterionStatus(allPassed, "missing-id", "failed")).toBe(allPassed);
      expect(updateAcceptanceCriterionStatus(allPassed, "ac-1", "passed")).toBe(allPassed);
      expect(summarizeAcceptanceCriteria([])).toEqual({
        passed: 0,
        failed: 0,
        pending: 0,
        total: 0,
        allPassed: false,
      });
    });
  });

  describe("classifyVerificationGateTier & orderVerificationGatesByTier", () => {
    const gates: ReadonlyArray<VerificationGateCommand> = [
      { id: "build", label: "Build", command: "npm run build", enabled: true },
      {
        id: "http",
        label: "Health",
        command: "http://localhost:5733",
        enabled: true,
        kind: "http",
      },
      { id: "test", label: "Unit Tests", command: "vitest run", enabled: true },
      { id: "lint", label: "Lint", command: "vp lint", enabled: true },
      { id: "visual", label: "Visual", command: ".orbis/home.png", enabled: true, kind: "visual" },
      { id: "typecheck", label: "Typecheck", command: "tsc --noEmit", enabled: true },
      { id: "custom", label: "Custom script", command: "node verify.mjs", enabled: true },
    ];

    it("classifies shell, http, and visual gates into the expected tiers", () => {
      expect(gates.map((gate) => [gate.id, classifyVerificationGateTier(gate)])).toEqual([
        ["build", "full_build"],
        ["http", "full_build"],
        ["test", "targeted_test"],
        ["lint", "fast_lint"],
        ["visual", "full_build"],
        ["typecheck", "fast_lint"],
        ["custom", "targeted_test"],
      ]);
    });

    it("orders gates fast_lint -> targeted_test -> full_build stably and filters by requested tiers", () => {
      const ordered = orderVerificationGatesByTier(gates);
      expect(ordered.map((gate) => gate.id)).toEqual([
        "lint",
        "typecheck",
        "test",
        "custom",
        "build",
        "http",
        "visual",
      ]);

      const fastAndTestOnly = orderVerificationGatesByTier(gates, ["targeted_test", "fast_lint"]);
      expect(fastAndTestOnly.map((gate) => gate.id)).toEqual([
        "lint",
        "typecheck",
        "test",
        "custom",
      ]);

      expect(orderVerificationGatesByTier(gates, [])).toEqual([]);
    });
  });
});
