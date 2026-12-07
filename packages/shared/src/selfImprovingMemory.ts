import type {
  MemoryProposal,
  MemoryProposalConfidence,
  MemoryProposalKind,
  MemorySnippet,
} from "@t3tools/contracts";

import { sanitizeObsidianProjectFolderName } from "./projectMemory.ts";

export interface MemoryMarkdownChunk {
  readonly filePath: string;
  readonly relativePath: string;
  readonly sectionTitle: string;
  readonly text: string;
  readonly updatedAt: string;
}

export interface TranscriptMemoryMessage {
  readonly role: "user" | "assistant" | string;
  readonly text: string;
}

const DEFAULT_MAX_RETRIEVED_CHARS = 2400;
const DEFAULT_MAX_SNIPPETS = 5;
const MAX_SNIPPET_EXCERPT_CHARS = 600;
const MAX_PROPOSALS_PER_RUN = 6;
const DEDUP_JACCARD_THRESHOLD = 0.72;
const MAX_PROPOSAL_BODY_CHARS = 400;

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "your",
  "have",
  "will",
  "what",
  "when",
  "where",
  "how",
  "why",
  "are",
  "was",
  "were",
  "been",
  "can",
  "could",
  "should",
  "would",
  "about",
  "dari",
  "yang",
  "dan",
  "untuk",
  "ini",
  "itu",
  "saya",
  "aku",
  "bro",
  "kamu",
  "bisa",
  "ada",
  "buat",
  "dengan",
  "pada",
  "atau",
  "juga",
  "sudah",
  "belum",
  "mau",
  "akan",
  "tidak",
  "bukan",
  "kalau",
  "jadi",
  "biar",
  "aja",
  "dong",
  "sih",
  "nih",
]);

const PREFERENCE_CUE_RE =
  /\b(always|never|prefer|don't ever|selalu|jangan pernah|biasakan|pakai bahasa|gunakan bahasa)\b/i;
const PITFALL_CUE_RE =
  /\b(instead of|root cause|fixed by|pitfall|gotcha|watch out|ternyata|jangan lagi|bug was|kena error)\b/i;
const DECISION_CUE_RE =
  /\b(?:decided to|we chose|use effect|keputusan|sepakat pakai|pakai arsitektur)\b|\b(?:decision|architecture):/i;

const HIGH_CONFIDENCE_DECISION_RE =
  /\b(?:use effect|keputusan|sepakat pakai)\b|\b(?:decision|architecture):/i;
const HIGH_CONFIDENCE_PITFALL_RE = /\b(root cause|fixed by|pitfall|gotcha|bug was)\b/i;

const SECTION_HEADING_BY_KIND: Readonly<Record<MemoryProposalKind, string>> = {
  preference: "## Learned Preferences",
  decision: "## Architectural Decisions",
  pitfall: "## Pitfalls & Lessons",
  journal: "## Session Journal",
};

/**
 * Redacts common API keys, tokens, PEM private keys, and key/value credentials before persisting
 * memory notes or proposals into an Obsidian vault.
 */
export function redactMemorySecrets(text: string): string {
  if (text.length === 0) {
    return text;
  }

  return text
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
      "[REDACTED]",
    )
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]")
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{16,}/g, "[REDACTED]")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]")
    .replace(/\bxox[baprs]-[0-9A-Za-z-]{10,}/g, "[REDACTED]")
    .replace(/\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/g, "[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "[REDACTED]")
    .replace(
      /(\b(?:password|secret|token|api_key|apikey|cookie|x-amz-signature)\s*[:=]\s*)(['"]?)([^\s'"&\n]{6,})\2/gi,
      (_match, prefix: string, _quote: string, value: string) =>
        value === "[REDACTED]" ? `${prefix}[REDACTED]` : `${prefix}[REDACTED]`,
    );
}

/**
 * Splits a Markdown note into searchable heading-scoped chunks after stripping leading YAML frontmatter.
 */
export function chunkMarkdownByHeadings(
  filePath: string,
  relativePath: string,
  content: string,
  updatedAt: string,
): ReadonlyArray<MemoryMarkdownChunk> {
  const withoutFrontmatter = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const lines = withoutFrontmatter.split(/\r?\n/);

  const chunks: MemoryMarkdownChunk[] = [];
  let currentTitle = "Overview";
  let currentLines: string[] = [];
  let inFence = false;
  let fenceMarker = "";

  const flush = () => {
    const trimmed = currentLines.join("\n").trim();
    if (trimmed.length === 0) {
      return;
    }
    chunks.push({
      filePath,
      relativePath,
      sectionTitle: currentTitle,
      text: trimmed,
      updatedAt,
    });
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      if (!inFence) {
        inFence = true;
        fenceMarker = marker[0] ?? "`";
      } else if (marker.startsWith(fenceMarker)) {
        inFence = false;
        fenceMarker = "";
      }
      currentLines.push(line);
      continue;
    }

    if (!inFence) {
      const headingMatch = line.match(/^#{2,3}\s+(.+?)\s*$/);
      if (headingMatch) {
        flush();
        currentTitle = headingMatch[1]?.trim() || "Overview";
        currentLines = [];
        continue;
      }
    }

    currentLines.push(line);
  }

  flush();
  return chunks;
}

function tokenizeWords(text: string): string[] {
  const matches = text.toLowerCase().match(/[\p{L}\p{N}]+/gu);
  return matches ?? [];
}

function tokenizeQuery(query: string): string[] {
  const words = tokenizeWords(query).filter((word) => word.length >= 2);
  const filtered = words.filter((word) => !STOP_WORDS.has(word));
  const source = filtered.length > 0 ? filtered : words;
  return Array.from(new Set(source));
}

function truncateExcerpt(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  if (maxChars <= 3) {
    return collapsed.slice(0, Math.max(0, maxChars));
  }
  const budget = maxChars - 3;
  const slice = collapsed.slice(0, budget);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(budget * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}...`;
}

function computeRecencyBoost(updatedAt: string, referenceMs: number): number {
  const timestamp = Date.parse(updatedAt);
  if (!Number.isFinite(timestamp) || !Number.isFinite(referenceMs)) {
    return 0;
  }
  const ageDays = Math.max(0, (referenceMs - timestamp) / 86_400_000);
  return 0.1 / (1 + ageDays / 7);
}

/**
 * Scores Markdown chunks against a query and project context, returning the highest-ranked
 * snippets that fit within `maxSnippets` and `maxChars` of formatted context.
 */
export function scoreAndSelectMemorySnippets(
  chunks: ReadonlyArray<MemoryMarkdownChunk>,
  input: {
    readonly query: string;
    readonly projectName?: string | undefined;
    readonly maxChars?: number | undefined;
    readonly maxSnippets?: number | undefined;
    readonly nowMs?: number | undefined;
  },
): ReadonlyArray<MemorySnippet> {
  const queryTokens = tokenizeQuery(input.query);
  if (queryTokens.length === 0 || chunks.length === 0) {
    return [];
  }

  const maxChars = input.maxChars ?? DEFAULT_MAX_RETRIEVED_CHARS;
  const maxSnippets = input.maxSnippets ?? DEFAULT_MAX_SNIPPETS;
  if (maxChars <= 0 || maxSnippets <= 0) {
    return [];
  }

  let referenceMs = input.nowMs;
  if (referenceMs === undefined) {
    let maxTimestamp = Number.NEGATIVE_INFINITY;
    for (const chunk of chunks) {
      const parsed = Date.parse(chunk.updatedAt);
      if (Number.isFinite(parsed) && parsed > maxTimestamp) {
        maxTimestamp = parsed;
      }
    }
    referenceMs = Number.isFinite(maxTimestamp) ? maxTimestamp : 0;
  }

  const sanitizedProject = input.projectName
    ? sanitizeObsidianProjectFolderName(input.projectName).toLowerCase()
    : null;
  const projectPrefix = sanitizedProject ? `projects/${sanitizedProject}/` : null;

  const scored: MemorySnippet[] = [];

  for (const chunk of chunks) {
    const normalizedRelPath = chunk.relativePath.replace(/\\/g, "/");
    const relLower = normalizedRelPath.toLowerCase();
    const headingTokens = new Set(tokenizeWords(`${chunk.sectionTitle} ${normalizedRelPath}`));
    const bodyTokens = new Set(tokenizeWords(chunk.text));

    let matchedTerms = 0;
    let headingMatches = 0;
    for (const token of queryTokens) {
      const inHeading = headingTokens.has(token);
      if (inHeading) {
        headingMatches += 1;
      }
      if (inHeading || bodyTokens.has(token)) {
        matchedTerms += 1;
      }
    }

    if (matchedTerms === 0) {
      continue;
    }

    const overlapRatio = matchedTerms / queryTokens.length;
    const headingBoost = 0.35 * (headingMatches / queryTokens.length);
    let projectBoost = 0;
    if (projectPrefix !== null && relLower.startsWith(projectPrefix)) {
      projectBoost = 0.35;
    } else if (
      // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches Obsidian vault filename convention.
      relLower === "user — preferences.md" ||
      relLower === "user - preferences.md"
    ) {
      projectBoost = 0.25;
    }
    const recencyBoost = computeRecencyBoost(chunk.updatedAt, referenceMs);

    const score = Number((overlapRatio + headingBoost + projectBoost + recencyBoost).toFixed(4));
    if (score <= 0) {
      continue;
    }

    scored.push({
      filePath: chunk.filePath,
      relativePath: normalizedRelPath,
      sectionTitle: chunk.sectionTitle,
      excerpt: truncateExcerpt(chunk.text, MAX_SNIPPET_EXCERPT_CHARS),
      score,
      updatedAt: chunk.updatedAt,
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    const pathCmp = a.relativePath.localeCompare(b.relativePath);
    if (pathCmp !== 0) return pathCmp;
    return a.sectionTitle.localeCompare(b.sectionTitle);
  });

  const selected: MemorySnippet[] = [];
  for (const candidate of scored) {
    if (selected.length >= maxSnippets) {
      break;
    }
    const next = [...selected, candidate];
    if (formatRetrievedMemoryContext(next).length <= maxChars) {
      selected.push(candidate);
      continue;
    }
    if (selected.length === 0) {
      // Allow at least one shortened snippet when maxChars is tighter than MAX_SNIPPET_EXCERPT_CHARS.
      const overhead = formatRetrievedMemoryContext([{ ...candidate, excerpt: "" }]).length;
      const availableForExcerpt = maxChars - overhead;
      if (availableForExcerpt >= 24) {
        selected.push({
          ...candidate,
          excerpt: truncateExcerpt(candidate.excerpt, availableForExcerpt),
        });
      }
    }
    break;
  }

  return selected;
}

/**
 * Formats selected memory snippets into an inject-ready `<recalled_obsidian_memory>` context block.
 */
export function formatRetrievedMemoryContext(snippets: ReadonlyArray<MemorySnippet>): string {
  if (snippets.length === 0) {
    return "";
  }
  const lines = snippets.map(
    // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches Obsidian memory context format.
    (snippet) => `- [${snippet.relativePath} — ${snippet.sectionTitle}]: ${snippet.excerpt}`,
  );
  return `<recalled_obsidian_memory>\n${lines.join("\n")}\n</recalled_obsidian_memory>`;
}

/**
 * Computes normalized token-set Jaccard similarity in `[0, 1]` for memory deduplication.
 */
export function computeTokenJaccard(a: string, b: string): number {
  const tokensA = new Set(tokenizeWords(a));
  const tokensB = new Set(tokenizeWords(b));
  if (tokensA.size === 0 || tokensB.size === 0) {
    return 0;
  }

  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection += 1;
    }
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function deriveProposalTitle(text: string, fallback: string): string {
  const cleaned = text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^[-*#>\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) {
    return fallback;
  }
  const words = cleaned.split(" ").slice(0, 8).join(" ");
  if (words.length <= 64) {
    return words.replace(/[.,:;!?]+$/, "") || fallback;
  }
  return `${words.slice(0, 61).trimEnd()}...`;
}

function extractCueStatements(text: string): ReadonlyArray<string> {
  const lines = text
    .split(/\r?\n+/)
    .map((line) => line.replace(/^[-*]\s+/, "").trim())
    .filter((line) => line.length > 0);

  const statements: string[] = [];
  for (const line of lines) {
    const sentences = line
      .split(/(?<=[.!?])\s+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    for (const sentence of sentences) {
      statements.push(truncateExcerpt(sentence, MAX_PROPOSAL_BODY_CHARS));
    }
  }
  return statements;
}

function stripEntryMetadata(text: string): string {
  return text
    .replace(/<!--\s*orbis-memory[\s\S]*?-->/g, "")
    .replace(/^[-*]\s+\*\*[^*]+\*\*\s*\(\d{4}-\d{2}-\d{2}\):\s*/m, "")
    .replace(/^[-*]\s+/m, "")
    .replace(/\s+/g, " ")
    .trim();
}

function buildExistingDedupTexts(existingCorpus: ReadonlyArray<string>): ReadonlyArray<string> {
  const items: string[] = [];
  for (const entry of existingCorpus) {
    const trimmed = entry.trim();
    if (trimmed.length === 0) continue;
    items.push(stripEntryMetadata(trimmed));
    for (const line of trimmed.split(/\r?\n/)) {
      const cleaned = stripEntryMetadata(line);
      if (cleaned.length > 0) {
        items.push(cleaned);
      }
    }
  }
  return items;
}

/**
 * Deterministically extracts high-signal preference, pitfall, decision, and session-journal
 * memory proposals from a thread transcript while redacting secrets and deduplicating entries.
 */
export function extractMemoryCandidatesFromTranscript(
  messages: ReadonlyArray<TranscriptMemoryMessage>,
  input: {
    readonly projectName: string;
    readonly threadId: string;
    readonly dateIso: string;
    readonly redactSecrets?: boolean | undefined;
    readonly existingCorpus?: ReadonlyArray<string> | undefined;
  },
): ReadonlyArray<MemoryProposal> {
  const shouldRedact = input.redactSecrets !== false;
  const normalizedMessages = messages
    .map((message) => {
      const trimmed = message.text.trim();
      const safeText = shouldRedact ? redactMemorySecrets(trimmed) : trimmed;
      return { role: message.role, text: safeText };
    })
    .filter((message) => message.text.length > 0);

  if (normalizedMessages.length === 0) {
    return [];
  }

  const projectFolder = sanitizeObsidianProjectFolderName(input.projectName);
  const dateYmd = input.dateIso.slice(0, 10);
  const existingTexts = buildExistingDedupTexts(input.existingCorpus ?? []);

  const candidates: MemoryProposal[] = [];
  const seenIds = new Set<string>();

  const isDuplicate = (content: string, id: string): boolean => {
    if (seenIds.has(id)) {
      return true;
    }
    for (const existing of existingTexts) {
      if (computeTokenJaccard(content, existing) >= DEDUP_JACCARD_THRESHOLD) {
        return true;
      }
    }
    for (const emitted of candidates) {
      if (computeTokenJaccard(content, emitted.content) >= DEDUP_JACCARD_THRESHOLD) {
        return true;
      }
    }
    return false;
  };

  const pushProposal = (proposalInput: {
    readonly kind: MemoryProposalKind;
    readonly title: string;
    readonly content: string;
    readonly targetFile: string;
    readonly confidence: MemoryProposalConfidence;
    readonly idSeed?: string;
  }) => {
    if (candidates.length >= MAX_PROPOSALS_PER_RUN) {
      return;
    }
    const content = proposalInput.content.trim();
    if (content.length === 0) {
      return;
    }
    const id = `mem-${fnv1aHex(
      proposalInput.idSeed ??
        `${proposalInput.kind}:${proposalInput.targetFile}:${content.toLowerCase()}`,
    )}`;
    if (isDuplicate(content, id)) {
      return;
    }
    seenIds.add(id);
    candidates.push({
      id,
      kind: proposalInput.kind,
      title: proposalInput.title,
      content,
      targetFile: proposalInput.targetFile,
      sourceThreadId: input.threadId,
      createdAt: input.dateIso,
      confidence: proposalInput.confidence,
    });
  };

  for (const message of normalizedMessages) {
    if (candidates.length >= MAX_PROPOSALS_PER_RUN - 1 && normalizedMessages.length >= 2) {
      // Reserve 1 slot for the session journal digest when >= 2 messages exist.
      break;
    }

    const statements = extractCueStatements(message.text);
    for (const statement of statements) {
      if (candidates.length >= MAX_PROPOSALS_PER_RUN - 1 && normalizedMessages.length >= 2) {
        break;
      }

      if (message.role === "user" && PREFERENCE_CUE_RE.test(statement)) {
        pushProposal({
          kind: "preference",
          title: deriveProposalTitle(statement, "User Preference"),
          content: statement,
          // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches Obsidian vault filename convention.
          targetFile: "User — Preferences.md",
          confidence: "high",
        });
        continue;
      }

      if (PITFALL_CUE_RE.test(statement)) {
        pushProposal({
          kind: "pitfall",
          title: deriveProposalTitle(statement, "Pitfall & Lesson"),
          content: statement,
          targetFile: `Projects/${projectFolder}/Pitfalls.md`,
          confidence: HIGH_CONFIDENCE_PITFALL_RE.test(statement) ? "high" : "medium",
        });
        continue;
      }

      if (DECISION_CUE_RE.test(statement)) {
        pushProposal({
          kind: "decision",
          title: deriveProposalTitle(statement, "Architectural Decision"),
          content: statement,
          targetFile: `Projects/${projectFolder}/Decisions.md`,
          confidence: HIGH_CONFIDENCE_DECISION_RE.test(statement) ? "high" : "medium",
        });
      }
    }
  }

  if (normalizedMessages.length >= 2) {
    const firstUser =
      normalizedMessages.find((message) => message.role === "user") ?? normalizedMessages[0];
    const lastAssistant =
      [...normalizedMessages].reverse().find((message) => message.role === "assistant") ??
      normalizedMessages[normalizedMessages.length - 1];

    if (firstUser && lastAssistant && firstUser !== lastAssistant) {
      const ask = truncateExcerpt(firstUser.text, 180);
      const outcome = truncateExcerpt(lastAssistant.text, 220);
      const digest = `Ask: ${ask} | Outcome: ${outcome}`;
      pushProposal({
        kind: "journal",
        title: `Session Digest (${dateYmd})`,
        content: digest,
        targetFile: `Projects/${projectFolder}/Journal/${dateYmd}.md`,
        confidence: "medium",
        idSeed: `journal:${input.threadId}:${dateYmd}`,
      });
    }
  }

  return candidates;
}

function defaultFileHeadingForTarget(targetFile: string): string {
  const parts = targetFile.replace(/\\/g, "/").split("/");
  const fileName = parts[parts.length - 1] ?? "Memory";
  const stem = fileName.replace(/\.md$/i, "").trim();
  return `# ${stem || "Memory"}`;
}

function formatMemoryBullet(proposal: MemoryProposal, dateIso: string): string {
  const dateYmd = dateIso.slice(0, 10);
  const cleanTitle = proposal.title.trim() || "Memory Note";
  const cleanBody = proposal.content.replace(/\s+/g, " ").trim();
  const threadTag = proposal.sourceThreadId ?? "none";
  return `- **${cleanTitle}** (${dateYmd}): ${cleanBody}\n  <!-- orbis-memory id:${proposal.id} thread:${threadTag} updated:${dateIso} -->`;
}

function parseBulletTitle(block: string): string | null {
  const match = block.match(/^[-*]\s+\*\*(.+?)\*\*\s*(?:\(\d{4}-\d{2}-\d{2}\))?:/);
  return match?.[1]?.trim().toLowerCase() ?? null;
}

function parseBulletMemoryId(block: string): string | null {
  const match = block.match(/<!--\s*orbis-memory\b[^>]*\bid:([^\s>]+)/);
  return match?.[1]?.trim() ?? null;
}

function groupSectionLinesIntoBlocks(sectionLines: ReadonlyArray<string>): string[] {
  const blocks: string[] = [];
  let current: string[] = [];

  const flush = () => {
    const joined = current.join("\n").trim();
    if (joined.length > 0) {
      blocks.push(joined);
    }
    current = [];
  };

  for (const line of sectionLines) {
    if (/^[-*]\s+/.test(line)) {
      flush();
      current.push(line);
      continue;
    }
    if (current.length > 0) {
      if (line.trim().length === 0) {
        flush();
      } else {
        current.push(line);
      }
      continue;
    }
    if (line.trim().length > 0) {
      blocks.push(line.trim());
    }
  }

  flush();
  return blocks;
}

/**
 * Inserts or updates a memory proposal inside the target Markdown file's kind-specific section,
 * replacing matching or near-duplicate entries in place.
 */
export function upsertMemoryMarkdownSection(
  existingContent: string,
  proposal: MemoryProposal,
  dateIso: string,
): string {
  const sectionHeading = SECTION_HEADING_BY_KIND[proposal.kind];
  const formattedEntry = formatMemoryBullet(proposal, dateIso);
  const normalizedExisting = existingContent.replace(/\r\n/g, "\n").trim();

  if (normalizedExisting.length === 0) {
    return `${defaultFileHeadingForTarget(proposal.targetFile)}\n\n${sectionHeading}\n\n${formattedEntry}\n`;
  }

  const lines = normalizedExisting.split("\n");
  const sectionIndex = lines.findIndex((line) => line.trim() === sectionHeading);

  if (sectionIndex === -1) {
    return `${normalizedExisting}\n\n${sectionHeading}\n\n${formattedEntry}\n`;
  }

  let sectionEnd = lines.length;
  for (let i = sectionIndex + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i]?.trim() ?? "")) {
      sectionEnd = i;
      break;
    }
  }

  const beforeSection = lines.slice(0, sectionIndex + 1);
  const sectionBodyLines = lines.slice(sectionIndex + 1, sectionEnd);
  const afterSection = lines.slice(sectionEnd);

  const blocks = groupSectionLinesIntoBlocks(sectionBodyLines);
  const proposalTitleLower = (proposal.title.trim() || "Memory Note").toLowerCase();
  const proposalBodyNormalized = proposal.content.replace(/\s+/g, " ").trim();

  let replaced = false;
  const nextBlocks = blocks.map((block) => {
    if (replaced || !/^[-*]\s+/.test(block)) {
      return block;
    }
    const existingId = parseBulletMemoryId(block);
    const existingTitle = parseBulletTitle(block);
    const stripped = stripEntryMetadata(block);
    const matches =
      existingId === proposal.id ||
      (existingTitle !== null && existingTitle === proposalTitleLower) ||
      computeTokenJaccard(stripped, proposalBodyNormalized) >= DEDUP_JACCARD_THRESHOLD;

    if (matches) {
      replaced = true;
      return formattedEntry;
    }
    return block;
  });

  if (!replaced) {
    nextBlocks.push(formattedEntry);
  }

  const parts = [
    beforeSection.join("\n").trimEnd(),
    "",
    nextBlocks.join("\n\n"),
    ...(afterSection.length > 0 ? ["", afterSection.join("\n").trimStart()] : []),
  ];

  return `${parts.join("\n").trimEnd()}\n`;
}
