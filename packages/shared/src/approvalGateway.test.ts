import { describe, expect, it } from "vite-plus/test";

import {
  classifyApprovalRisk,
  formatApprovalGatewayPayload,
  meetsApprovalRiskThreshold,
  validateApprovalGatewayUrl,
} from "./approvalGateway.ts";

describe("meetsApprovalRiskThreshold", () => {
  it("compares low < medium < high thresholds accurately", () => {
    expect(meetsApprovalRiskThreshold("low", "low")).toBe(true);
    expect(meetsApprovalRiskThreshold("low", "medium")).toBe(false);
    expect(meetsApprovalRiskThreshold("low", "high")).toBe(false);

    expect(meetsApprovalRiskThreshold("medium", "low")).toBe(true);
    expect(meetsApprovalRiskThreshold("medium", "medium")).toBe(true);
    expect(meetsApprovalRiskThreshold("medium", "high")).toBe(false);

    expect(meetsApprovalRiskThreshold("high", "low")).toBe(true);
    expect(meetsApprovalRiskThreshold("high", "medium")).toBe(true);
    expect(meetsApprovalRiskThreshold("high", "high")).toBe(true);
  });
});

describe("classifyApprovalRisk", () => {
  it("flags destructive shell, infra, DB, publish, privilege, and pushHooks as high risk", () => {
    const highCommands = [
      "rm -rf /tmp/build",
      "git reset --hard HEAD~1",
      "git push --force origin main",
      "git push -f origin feature",
      "mkfs.ext4 /dev/sdb1",
      "dd if=/dev/zero of=/dev/sdb",
      "chmod 777 /var/www",
      "sudo systemctl restart nginx",
      "terraform apply -auto-approve",
      "terraform destroy",
      "kubectl delete pod api-0",
      "kubectl apply -f deploy.yaml",
      "helm upgrade my-app ./chart",
      "docker push ghcr.io/org/app:latest",
      "fly deploy --app prod-api",
      "vercel --prod",
      "DROP TABLE users;",
      "TRUNCATE TABLE audit_logs;",
      "DELETE FROM sessions WHERE expired = true;",
      "gh pr merge 42 --squash",
      "npm publish --access public",
      "cargo publish",
      "gh release create v1.0.0",
    ];

    for (const command of highCommands) {
      const result = classifyApprovalRisk({ command });
      expect(result.level, `expected high risk for "${command}"`).toBe("high");
      expect(result.reasons.length).toBeGreaterThan(0);
    }

    const pushHooksResult = classifyApprovalRisk({
      detail: "Push branch",
      pushHooks: [{ hookName: "pre-push", command: "npm test" }],
    });
    expect(pushHooksResult.level).toBe("high");
    expect(pushHooksResult.reasons.length).toBeGreaterThan(0);
  });

  it("flags installs, git writes, file writes/deletions, and mutating curl as medium risk", () => {
    const mediumDetails = [
      "npm install lodash",
      "pnpm add effect",
      "yarn add vitest",
      "pip install requests",
      "cargo install ripgrep",
      "git push origin feat/test",
      "git commit -m 'wip'",
      "git rebase main",
      "git checkout -b fix/bug",
      "mv a.txt b.txt",
      "cp config.json config.bak.json",
      "chmod +x script.sh",
      "rm old.log",
      "curl -X POST https://api.example.com/items",
      "curl -X PUT https://api.example.com/items/1",
      "curl -X PATCH https://api.example.com/items/1",
      "curl -X DELETE https://api.example.com/items/1",
    ];

    for (const detail of mediumDetails) {
      const result = classifyApprovalRisk({ detail });
      expect(result.level, `expected medium risk for "${detail}"`).toBe("medium");
      expect(result.reasons.length).toBeGreaterThan(0);
    }
  });

  it("classifies benign read-only commands as low risk", () => {
    expect(classifyApprovalRisk({ command: "ls -la" })).toEqual({ level: "low", reasons: [] });
    expect(classifyApprovalRisk({ detail: "git status && git diff" })).toEqual({
      level: "low",
      reasons: [],
    });
    expect(classifyApprovalRisk({ command: "curl https://example.com" })).toEqual({
      level: "low",
      reasons: [],
    });
    expect(classifyApprovalRisk({})).toEqual({ level: "low", reasons: [] });
  });
});

describe("validateApprovalGatewayUrl", () => {
  it("accepts https URLs and loopback http URLs", () => {
    expect(validateApprovalGatewayUrl("https://ntfy.sh/orbis-approvals")).toEqual({
      ok: true,
      url: "https://ntfy.sh/orbis-approvals",
    });
    expect(validateApprovalGatewayUrl("http://localhost:8080/hook")).toEqual({
      ok: true,
      url: "http://localhost:8080/hook",
    });
    expect(validateApprovalGatewayUrl("http://127.0.0.1:9000/webhook")).toEqual({
      ok: true,
      url: "http://127.0.0.1:9000/webhook",
    });
    expect(validateApprovalGatewayUrl("http://[::1]:8787/hook")).toEqual({
      ok: true,
      url: "http://[::1]:8787/hook",
    });
  });

  it("rejects empty strings, overly long URLs, embedded credentials, non-loopback http, and other protocols", () => {
    expect(validateApprovalGatewayUrl("").ok).toBe(false);
    expect(validateApprovalGatewayUrl("   ").ok).toBe(false);
    expect(validateApprovalGatewayUrl(`https://example.com/${"a".repeat(1000)}`).ok).toBe(false);
    expect(validateApprovalGatewayUrl("https://user:pass@example.com/hook").ok).toBe(false);
    expect(validateApprovalGatewayUrl("http://example.com/hook").ok).toBe(false);
    expect(validateApprovalGatewayUrl("ftp://example.com/hook").ok).toBe(false);
    expect(validateApprovalGatewayUrl("javascript:alert(1)").ok).toBe(false);
  });
});

describe("formatApprovalGatewayPayload", () => {
  const baseInput = {
    title: "Approval needed",
    summary: "Run terraform apply",
    riskLevel: "high" as const,
    threadId: "thread-1",
    requestId: "req-1",
    occurredAt: "2026-12-06T04:00:00.000Z",
  };

  it("formats generic-json payload", () => {
    const payload = formatApprovalGatewayPayload({ ...baseInput, format: "generic-json" });
    expect(payload.contentType).toBe("application/json");
    expect(payload.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(payload.body)).toEqual({
      event: "approval_requested",
      title: "Approval needed",
      summary: "Run terraform apply",
      riskLevel: "high",
      threadId: "thread-1",
      requestId: "req-1",
      occurredAt: "2026-12-06T04:00:00.000Z",
    });
  });

  it("formats ntfy payload with headers and plain text body", () => {
    const payload = formatApprovalGatewayPayload({ ...baseInput, format: "ntfy" });
    expect(payload.contentType).toBe("text/plain; charset=utf-8");
    expect(payload.headers.title).toBe("Approval needed");
    expect(payload.headers.priority).toBe("high");
    expect(payload.body).toContain("Run terraform apply");
    expect(payload.body).toContain("thread-1");
  });

  it("formats discord payload with embeds", () => {
    const payload = formatApprovalGatewayPayload({ ...baseInput, format: "discord" });
    expect(payload.contentType).toBe("application/json");
    const parsed = JSON.parse(payload.body) as {
      content: string;
      embeds: Array<{ title: string; description: string }>;
    };
    expect(parsed.content).toContain("HIGH");
    expect(parsed.embeds[0]?.title).toBe("Approval needed");
    expect(parsed.embeds[0]?.description).toBe("Run terraform apply");
  });

  it("formats slack payload with text and blocks", () => {
    const payload = formatApprovalGatewayPayload({ ...baseInput, format: "slack" });
    expect(payload.contentType).toBe("application/json");
    const parsed = JSON.parse(payload.body) as {
      text: string;
      blocks: Array<{ type: string }>;
    };
    expect(parsed.text).toContain("Approval needed");
    expect(parsed.blocks.length).toBeGreaterThanOrEqual(2);
  });
});
