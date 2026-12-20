// @effect-diagnostics nodeBuiltinImport:off -- Offline Vitest harness reads local cases.ndjson synchronously without an Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { gradeCases, parseCasesNdjson } from "./grader.ts";

describe("harness-autopilot offline evals", () => {
  const casesPath = NodePath.join(import.meta.dirname, "cases.ndjson");
  const cases = parseCasesNdjson(NodeFS.readFileSync(casesPath, "utf8"));

  it("includes at least 12 offline evaluation cases", () => {
    expect(cases.length).toBeGreaterThanOrEqual(12);
  });

  it("passes 100% of harness autopilot cases deterministically offline", () => {
    const report = gradeCases(cases);
    expect(report.failures).toEqual([]);
    expect(report.passed).toBe(report.total);
    expect(report.total).toBe(cases.length);
  });
});
