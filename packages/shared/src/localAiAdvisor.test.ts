import { describe, expect, it } from "vite-plus/test";

import {
  buildRedactedTraceJson,
  buildRedactedTraceMarkdown,
  recommendLocalCodingModels,
  redactTraceText,
} from "./localAiAdvisor.ts";

describe("recommendLocalCodingModels", () => {
  it("recommends 3B models for <= 10 GiB RAM", () => {
    for (const ram of [4, 8, 10]) {
      const recs = recommendLocalCodingModels(ram);
      expect(recs.map((item) => item.modelTag)).toEqual(["qwen2.5-coder:3b", "llama3.2:3b"]);
      expect(recs[0]?.recommended).toBe(true);
      expect(recs[1]?.recommended).toBe(false);
    }
  });

  it("recommends 7B/8B models for 11..20 GiB RAM", () => {
    for (const ram of [11, 16, 20]) {
      const recs = recommendLocalCodingModels(ram);
      expect(recs.map((item) => item.modelTag)).toEqual(["qwen2.5-coder:7b", "deepseek-r1:8b"]);
      expect(recs[0]?.recommended).toBe(true);
      expect(recs[1]?.recommended).toBe(false);
    }
  });

  it("recommends 14B/7B models for 21..40 GiB RAM", () => {
    for (const ram of [21, 32, 40]) {
      const recs = recommendLocalCodingModels(ram);
      expect(recs.map((item) => item.modelTag)).toEqual(["qwen2.5-coder:14b", "qwen2.5-coder:7b"]);
      expect(recs[0]?.recommended).toBe(true);
      expect(recs[1]?.recommended).toBe(false);
    }
  });

  it("recommends 32B/14B models for > 40 GiB RAM", () => {
    for (const ram of [41, 64, 128]) {
      const recs = recommendLocalCodingModels(ram);
      expect(recs.map((item) => item.modelTag)).toEqual(["qwen2.5-coder:32b", "qwen2.5-coder:14b"]);
      expect(recs[0]?.recommended).toBe(true);
      expect(recs[1]?.recommended).toBe(false);
    }
  });

  it("clamps invalid, NaN, Infinity, and non-positive RAM inputs to 8 GiB", () => {
    const baseline = recommendLocalCodingModels(8);
    for (const invalid of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -16,
    ]) {
      expect(recommendLocalCodingModels(invalid)).toEqual(baseline);
    }
  });
});

describe("redactTraceText and trace exports", () => {
  const sampleSecrets = {
    openAiKey: "sk-proj1234567890abcdef1234",
    googleKey: "AIzaSyA1234567890bcdefghijklmnop",
    awsKey: "AKIAIOSFODNN7EXAMPLE",
    ghClassic: "ghp_1234567890abcdef1234567890",
    ghFine: "github_pat_1234567890abcdef1234567890",
    bearer: "Bearer super_secret_token_9999",
    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.signature_abc_123",
    syntheticJwt: "eyJheader123.payload456.sig789",
    email: "developer.alice+work@example.com",
  };

  it("scrubs API keys, GitHub PATs, Bearer tokens, JWTs, and emails", () => {
    const input = [
      `openai=${sampleSecrets.openAiKey}`,
      `google=${sampleSecrets.googleKey}`,
      `aws=${sampleSecrets.awsKey}`,
      `gh=${sampleSecrets.ghClassic}`,
      `pat=${sampleSecrets.ghFine}`,
      `auth=${sampleSecrets.bearer}`,
      `jwt1=${sampleSecrets.jwt}`,
      `jwt2=${sampleSecrets.syntheticJwt}`,
      `author=${sampleSecrets.email}`,
    ].join("\n");

    const redacted = redactTraceText(input);

    for (const secret of Object.values(sampleSecrets)) {
      expect(redacted).not.toContain(secret);
    }
    expect(redacted).not.toContain("super_secret_token_9999");
    expect(redacted).toContain("[REDACTED]");
    expect(redacted).toContain("[REDACTED_EMAIL]");
  });

  it("redacts secrets across both Markdown and JSON trace exports", () => {
    const traceInput = {
      title: `Fix auth for ${sampleSecrets.email}`,
      status: "completed",
      branch: `feat/${sampleSecrets.ghClassic}`,
      provider: "ollama",
      model: "qwen2.5-coder:7b",
      durationMs: 1240,
      tokens: 512,
      diffSummary: `Removed leaked key ${sampleSecrets.openAiKey} and ${sampleSecrets.awsKey}`,
      verificationSummary: `Tested with ${sampleSecrets.googleKey} and ${sampleSecrets.bearer}`,
      notes: `PAT ${sampleSecrets.ghFine} and JWT ${sampleSecrets.jwt} from ${sampleSecrets.email}`,
      createdAt: "2026-12-27T12:00:00Z",
    };

    const markdown = buildRedactedTraceMarkdown(traceInput);
    const jsonText = buildRedactedTraceJson(traceInput);

    for (const secret of Object.values(sampleSecrets)) {
      expect(markdown).not.toContain(secret);
      expect(jsonText).not.toContain(secret);
    }

    expect(markdown).toContain("# Fix auth for [REDACTED_EMAIL]");
    expect(markdown).toContain("- Status: completed");
    expect(markdown).toContain("- Duration: 1240 ms");
    expect(markdown).toContain("- Tokens: 512");
    expect(markdown).toContain("## Diff Summary");
    expect(markdown).toContain("## Verification Summary");
    expect(markdown).toContain("## Notes");

    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    expect(parsed.title).toBe("Fix auth for [REDACTED_EMAIL]");
    expect(parsed.status).toBe("completed");
    expect(parsed.provider).toBe("ollama");
    expect(parsed.model).toBe("qwen2.5-coder:7b");
    expect(parsed.durationMs).toBe(1240);
    expect(parsed.tokens).toBe(512);
    expect(parsed.createdAt).toBe("2026-12-27T12:00:00Z");
  });
});
