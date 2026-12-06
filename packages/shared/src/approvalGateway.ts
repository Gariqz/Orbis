import {
  type ApprovalGatewayFormat,
  type ApprovalRiskLevel,
  MAX_APPROVAL_GATEWAY_URL_LENGTH,
} from "@t3tools/contracts/settings";

export interface ApprovalRiskAssessment {
  readonly level: ApprovalRiskLevel;
  readonly reasons: ReadonlyArray<string>;
}

const RISK_LEVEL_RANK: Readonly<Record<ApprovalRiskLevel, number>> = {
  low: 0,
  medium: 1,
  high: 2,
};

export function meetsApprovalRiskThreshold(
  actual: ApprovalRiskLevel,
  minimum: ApprovalRiskLevel,
): boolean {
  return RISK_LEVEL_RANK[actual] >= RISK_LEVEL_RANK[minimum];
}

interface RiskRule {
  readonly pattern: RegExp;
  readonly reason: string;
}

const HIGH_RISK_RULES: ReadonlyArray<RiskRule> = [
  {
    pattern: /\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)(?=\s|$)|rm\s+-r\s+-f(?=\s|$)/i,
    reason: "Recursive forced deletion (rm -rf)",
  },
  {
    pattern: /\bgit\s+reset\s+--hard(?=\s|$)/i,
    reason: "Hard git reset discards uncommitted changes",
  },
  {
    pattern: /\bgit\s+push\b[^\n;|&]*(?:\s(?:--force|-f))(?=\s|$|['"])/i,
    reason: "Force git push overwrites remote history",
  },
  {
    pattern: /\bmkfs(?:\.[a-z0-9]+)?(?=\s|$)/i,
    reason: "Filesystem formatting command (mkfs)",
  },
  {
    pattern: /\bdd\s+if=/i,
    reason: "Raw block/disk write command (dd if=)",
  },
  {
    pattern: /\bchmod\s+(?:-R\s+)?0?777(?=\s|$)/i,
    reason: "World-writable permissions (chmod 777)",
  },
  {
    pattern: /\bsudo\s+/i,
    reason: "Privilege escalation (sudo)",
  },
  {
    pattern: /\bterraform\s+apply\b/i,
    reason: "Infrastructure mutation (terraform apply)",
  },
  {
    pattern: /\bterraform\s+destroy\b/i,
    reason: "Infrastructure destruction (terraform destroy)",
  },
  {
    pattern: /\bkubectl\s+delete\b/i,
    reason: "Kubernetes resource deletion (kubectl delete)",
  },
  {
    pattern: /\bkubectl\s+apply\b/i,
    reason: "Kubernetes cluster mutation (kubectl apply)",
  },
  {
    pattern: /\bhelm\s+upgrade\b/i,
    reason: "Helm release deployment (helm upgrade)",
  },
  {
    pattern: /\bdocker\s+push\b/i,
    reason: "Container image publish (docker push)",
  },
  {
    pattern: /\bfly(?:ctl)?\s+deploy\b/i,
    reason: "Production deployment (fly deploy)",
  },
  {
    pattern: /\bvercel\b[^\n;|&]*\s--prod(?=\s|$)/i,
    reason: "Production deployment (vercel --prod)",
  },
  {
    pattern: /\bDROP\s+TABLE\b/i,
    reason: "Destructive SQL operation (DROP TABLE)",
  },
  {
    pattern: /\bTRUNCATE\s+TABLE\b/i,
    reason: "Destructive SQL operation (TRUNCATE TABLE)",
  },
  {
    pattern: /\bDELETE\s+FROM\b/i,
    reason: "Destructive SQL operation (DELETE FROM)",
  },
  {
    pattern: /\bgh\s+pr\s+merge\b/i,
    reason: "Pull request merge (gh pr merge)",
  },
  {
    pattern: /\bnpm\s+publish\b/i,
    reason: "Package publish (npm publish)",
  },
  {
    pattern: /\bcargo\s+publish\b/i,
    reason: "Crate publish (cargo publish)",
  },
  {
    pattern: /\bgh\s+release\s+create\b/i,
    reason: "GitHub release creation (gh release create)",
  },
];

const MEDIUM_RISK_RULES: ReadonlyArray<RiskRule> = [
  {
    pattern: /\b(?:npm\s+install|pnpm\s+add|yarn\s+add|pip\s+install|cargo\s+install)\b/i,
    reason: "Package installation",
  },
  {
    pattern: /\bgit\s+(?:push|commit|rebase|checkout)\b/i,
    reason: "Git repository write operation",
  },
  {
    pattern: /\b(?:mv|cp|chmod|rm)\s+/i,
    reason: "Filesystem write or deletion",
  },
  {
    pattern: /\bcurl\b[^\n;|&]*\s(?:-X|--request)\s*(?:POST|PUT|PATCH|DELETE)\b/i,
    reason: "Mutating HTTP request via curl",
  },
];

export function classifyApprovalRisk(input: {
  readonly command?: string | null | undefined;
  readonly detail?: string | null | undefined;
  readonly requestKind?: string | null | undefined;
  readonly pushHooks?: unknown;
}): ApprovalRiskAssessment {
  const highReasons: string[] = [];
  if (input.pushHooks) {
    highReasons.push("Repository push hooks execute custom scripts");
  }

  const text = [input.command, input.detail]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join("\n");

  if (text.length > 0) {
    for (const rule of HIGH_RISK_RULES) {
      if (rule.pattern.test(text)) {
        highReasons.push(rule.reason);
      }
    }
  }

  if (highReasons.length > 0) {
    return { level: "high", reasons: highReasons };
  }

  const mediumReasons: string[] = [];
  if (text.length > 0) {
    for (const rule of MEDIUM_RISK_RULES) {
      if (rule.pattern.test(text)) {
        mediumReasons.push(rule.reason);
      }
    }
  }

  if (mediumReasons.length > 0) {
    return { level: "medium", reasons: mediumReasons };
  }

  return { level: "low", reasons: [] };
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function validateApprovalGatewayUrl(
  rawUrl: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "Webhook URL is required." };
  }
  if (
    rawUrl.length > MAX_APPROVAL_GATEWAY_URL_LENGTH ||
    trimmed.length > MAX_APPROVAL_GATEWAY_URL_LENGTH
  ) {
    return {
      ok: false,
      reason: `Webhook URL must be at most ${MAX_APPROVAL_GATEWAY_URL_LENGTH} characters.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Webhook URL is not a valid URL." };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "Webhook URL must not contain embedded credentials." };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, url: parsed.toString() };
  }

  if (parsed.protocol === "http:") {
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return {
        ok: false,
        reason: "HTTP webhook URLs are only allowed for loopback hosts; use HTTPS.",
      };
    }
    return { ok: true, url: parsed.toString() };
  }

  return {
    ok: false,
    reason: `Unsupported URL protocol "${parsed.protocol}"; use HTTPS or loopback HTTP.`,
  };
}

export interface ApprovalGatewayPayload {
  readonly contentType: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export function formatApprovalGatewayPayload(input: {
  readonly format: ApprovalGatewayFormat;
  readonly title: string;
  readonly summary: string;
  readonly riskLevel: ApprovalRiskLevel;
  readonly threadId?: string | null | undefined;
  readonly requestId?: string | null | undefined;
  readonly occurredAt: string;
}): ApprovalGatewayPayload {
  switch (input.format) {
    case "generic-json": {
      const contentType = "application/json";
      return {
        contentType,
        headers: { "content-type": contentType },
        body: JSON.stringify({
          event: "approval_requested",
          title: input.title,
          summary: input.summary,
          riskLevel: input.riskLevel,
          threadId: input.threadId ?? null,
          requestId: input.requestId ?? null,
          occurredAt: input.occurredAt,
        }),
      };
    }

    case "ntfy": {
      const contentType = "text/plain; charset=utf-8";
      const priority =
        input.riskLevel === "high" ? "high" : input.riskLevel === "medium" ? "default" : "low";
      const tags = input.riskLevel === "high" ? "warning,orbis" : "bell,orbis";
      const lines = [input.summary];
      if (input.threadId) lines.push(`Thread: ${input.threadId}`);
      if (input.requestId) lines.push(`Request: ${input.requestId}`);
      return {
        contentType,
        headers: {
          "content-type": contentType,
          title: sanitizeHeaderValue(input.title),
          priority,
          tags,
        },
        body: lines.join("\n"),
      };
    }

    case "discord": {
      const contentType = "application/json";
      const color =
        input.riskLevel === "high" ? 0xef4444 : input.riskLevel === "medium" ? 0xf59e0b : 0x3b82f6;
      const fields = [
        { name: "Risk", value: input.riskLevel, inline: true },
        ...(input.threadId ? [{ name: "Thread", value: input.threadId, inline: true }] : []),
        ...(input.requestId ? [{ name: "Request", value: input.requestId, inline: true }] : []),
      ];
      return {
        contentType,
        headers: { "content-type": contentType },
        body: JSON.stringify({
          content: `[${input.riskLevel.toUpperCase()}] ${input.title}`,
          embeds: [
            {
              title: input.title,
              description: input.summary,
              color,
              timestamp: input.occurredAt,
              fields,
            },
          ],
        }),
      };
    }

    case "slack": {
      const contentType = "application/json";
      const meta = [
        `Risk: *${input.riskLevel}*`,
        ...(input.threadId ? [`Thread: \`${input.threadId}\``] : []),
        ...(input.requestId ? [`Request: \`${input.requestId}\``] : []),
      ].join(" · ");
      return {
        contentType,
        headers: { "content-type": contentType },
        body: JSON.stringify({
          text: `[${input.riskLevel.toUpperCase()}] ${input.title}\n${input.summary}`,
          blocks: [
            {
              type: "header",
              text: { type: "plain_text", text: input.title },
            },
            {
              type: "section",
              text: { type: "mrkdwn", text: input.summary },
            },
            {
              type: "context",
              elements: [{ type: "mrkdwn", text: meta }],
            },
          ],
        }),
      };
    }
  }
}
