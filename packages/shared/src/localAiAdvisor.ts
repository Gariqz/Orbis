import { redactMemorySecrets } from "./selfImprovingMemory.ts";

export interface LocalModelRecommendation {
  readonly modelTag: string;
  readonly displayName: string;
  readonly approxSizeLabel: string;
  readonly minRamGiB: number;
  readonly recommended: boolean;
  readonly reason: string;
}

export interface RedactedTraceInput {
  readonly title: string;
  readonly status: string;
  readonly branch?: string | undefined;
  readonly model?: string | undefined;
  readonly provider?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly tokens?: number | undefined;
  readonly diffSummary?: string | undefined;
  readonly verificationSummary?: string | undefined;
  readonly notes?: string | undefined;
  readonly createdAt?: string | undefined;
}

const DEFAULT_FALLBACK_RAM_GIB = 8;

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const BEARER_PATTERN = /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]{6,}/gi;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/**
 * Recommends local Ollama coding models sized to the host's available system RAM.
 * Non-finite or non-positive RAM inputs are clamped to a safe 8 GiB baseline.
 */
export function recommendLocalCodingModels(
  totalRamGiB: number,
): ReadonlyArray<LocalModelRecommendation> {
  const effectiveRamGiB =
    Number.isFinite(totalRamGiB) && totalRamGiB > 0 ? totalRamGiB : DEFAULT_FALLBACK_RAM_GIB;

  if (effectiveRamGiB <= 10) {
    return [
      {
        modelTag: "qwen2.5-coder:3b",
        displayName: "Qwen 2.5 Coder 3B",
        approxSizeLabel: "~1.9 GB",
        minRamGiB: 4,
        recommended: true,
        reason: "Best coding accuracy and speed fit for systems with up to 10 GiB RAM.",
      },
      {
        modelTag: "llama3.2:3b",
        displayName: "Llama 3.2 3B",
        approxSizeLabel: "~2.0 GB",
        minRamGiB: 4,
        recommended: false,
        reason: "Lightweight general-purpose fallback for short summaries and chat.",
      },
    ];
  }

  if (effectiveRamGiB <= 20) {
    return [
      {
        modelTag: "qwen2.5-coder:7b",
        displayName: "Qwen 2.5 Coder 7B",
        approxSizeLabel: "~4.7 GB",
        minRamGiB: 11,
        recommended: true,
        reason: "Strong code editing, title generation, and tool-use quality for 11-20 GiB RAM.",
      },
      {
        modelTag: "deepseek-r1:8b",
        displayName: "DeepSeek R1 8B",
        approxSizeLabel: "~4.9 GB",
        minRamGiB: 11,
        recommended: false,
        reason: "Reasoning-oriented alternative when deeper step-by-step planning is useful.",
      },
    ];
  }

  if (effectiveRamGiB <= 40) {
    return [
      {
        modelTag: "qwen2.5-coder:14b",
        displayName: "Qwen 2.5 Coder 14B",
        approxSizeLabel: "~9.0 GB",
        minRamGiB: 21,
        recommended: true,
        reason: "High-precision multi-file coding and refactoring model for 21-40 GiB RAM.",
      },
      {
        modelTag: "qwen2.5-coder:7b",
        displayName: "Qwen 2.5 Coder 7B",
        approxSizeLabel: "~4.7 GB",
        minRamGiB: 11,
        recommended: false,
        reason: "Lower-memory option for faster throughput alongside heavy local workloads.",
      },
    ];
  }

  return [
    {
      modelTag: "qwen2.5-coder:32b",
      displayName: "Qwen 2.5 Coder 32B",
      approxSizeLabel: "~19.9 GB",
      minRamGiB: 41,
      recommended: true,
      reason: "Frontier-class local coding and review quality for workstations above 40 GiB RAM.",
    },
    {
      modelTag: "qwen2.5-coder:14b",
      displayName: "Qwen 2.5 Coder 14B",
      approxSizeLabel: "~9.0 GB",
      minRamGiB: 21,
      recommended: false,
      reason: "Faster mid-size model when reserving memory for containers or large builds.",
    },
  ];
}

/**
 * Deterministically scrubs API keys, GitHub tokens, Bearer tokens, JWTs, emails, and embedded
 * credentials from trace export text.
 */
export function redactTraceText(text: string): string {
  if (text.length === 0) {
    return text;
  }
  return redactMemorySecrets(text)
    .replace(JWT_PATTERN, "[REDACTED]")
    .replace(BEARER_PATTERN, "Bearer [REDACTED]")
    .replace(EMAIL_PATTERN, "[REDACTED_EMAIL]");
}

function buildRedactedTraceFields(input: RedactedTraceInput) {
  return {
    title: redactTraceText(input.title),
    status: redactTraceText(input.status),
    ...(input.createdAt !== undefined ? { createdAt: redactTraceText(input.createdAt) } : {}),
    ...(input.branch !== undefined ? { branch: redactTraceText(input.branch) } : {}),
    ...(input.provider !== undefined ? { provider: redactTraceText(input.provider) } : {}),
    ...(input.model !== undefined ? { model: redactTraceText(input.model) } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    ...(input.tokens !== undefined ? { tokens: input.tokens } : {}),
    ...(input.diffSummary !== undefined ? { diffSummary: redactTraceText(input.diffSummary) } : {}),
    ...(input.verificationSummary !== undefined
      ? { verificationSummary: redactTraceText(input.verificationSummary) }
      : {}),
    ...(input.notes !== undefined ? { notes: redactTraceText(input.notes) } : {}),
  };
}

/**
 * Formats a redacted Markdown execution trace suitable for sharing or bug reports.
 */
export function buildRedactedTraceMarkdown(input: RedactedTraceInput): string {
  const trace = buildRedactedTraceFields(input);
  const metadataLines = [`- Status: ${trace.status}`];
  if (trace.createdAt !== undefined) metadataLines.push(`- Created: ${trace.createdAt}`);
  if (trace.branch !== undefined) metadataLines.push(`- Branch: ${trace.branch}`);
  if (trace.provider !== undefined) metadataLines.push(`- Provider: ${trace.provider}`);
  if (trace.model !== undefined) metadataLines.push(`- Model: ${trace.model}`);
  if (trace.durationMs !== undefined) metadataLines.push(`- Duration: ${trace.durationMs} ms`);
  if (trace.tokens !== undefined) metadataLines.push(`- Tokens: ${trace.tokens}`);

  const sections = [`# ${trace.title}`, "", ...metadataLines];
  if (trace.diffSummary !== undefined) {
    sections.push("", "## Diff Summary", "", trace.diffSummary);
  }
  if (trace.verificationSummary !== undefined) {
    sections.push("", "## Verification Summary", "", trace.verificationSummary);
  }
  if (trace.notes !== undefined) {
    sections.push("", "## Notes", "", trace.notes);
  }
  return sections.join("\n");
}

/**
 * Formats a redacted JSON execution trace suitable for structured diagnostics.
 */
export function buildRedactedTraceJson(input: RedactedTraceInput): string {
  return JSON.stringify(buildRedactedTraceFields(input), null, 2);
}
