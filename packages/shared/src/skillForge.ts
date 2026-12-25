export interface ParsedAgentSkillMarkdown {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly version: number;
  readonly bodyMarkdown: string;
}

export type ParseAgentSkillMarkdownResult =
  | { readonly ok: true; readonly skill: ParsedAgentSkillMarkdown }
  | { readonly ok: false; readonly reason: string };

export interface SerializableAgentSkill {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly version: number;
  readonly bodyMarkdown: string;
}

export interface ProgressiveSkillCandidate {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly enabled: boolean;
}

export interface ProgressiveSkillSummary {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
}

const MAX_SKILL_SLUG_LENGTH = 64;
const LEARNED_REFINEMENTS_HEADING = "## Learned Refinements";

/** Converts a skill name into a safe lowercase `[a-z0-9-]+` slug capped at 64 characters. */
export function slugifySkillName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SKILL_SLUG_LENGTH)
    .replace(/-+$/g, "");
  return slug.length > 0 ? slug : "skill";
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") {
        return parsed;
      }
    } catch {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  // Strip unquoted trailing inline YAML comment when preceded by whitespace.
  const commentIndex = trimmed.search(/\s+#/);
  return (commentIndex >= 0 ? trimmed.slice(0, commentIndex) : trimmed).trim();
}

function serializeYamlScalar(value: string): string {
  const needsQuotes =
    value.length === 0 ||
    value.trim() !== value ||
    /[:#[\]{}&*!|>'"%@`\r\n\\]/.test(value) ||
    /^(true|false|null|yes|no|on|off|\d+(?:\.\d+)?)$/i.test(value);
  return needsQuotes ? JSON.stringify(value) : value;
}

function parseInlineYamlArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (inner.length === 0) {
    return [];
  }
  const items: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (quote === '"' && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ",") {
      const cleaned = unquoteYamlScalar(current).trim();
      if (cleaned.length > 0) {
        items.push(cleaned);
      }
      current = "";
      continue;
    }
    current += ch;
  }

  const tail = unquoteYamlScalar(current).trim();
  if (tail.length > 0) {
    items.push(tail);
  }
  return items;
}

function dedupeTriggers(triggers: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const trigger of triggers) {
    const trimmed = trigger.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/** Parses an `agentskills.io` markdown document with YAML frontmatter without external YAML dependencies. */
export function parseAgentSkillMarkdown(markdown: string): ParseAgentSkillMarkdownResult {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/^(?:\r?\n)+/, "");
  const openMatch = /^---\r?\n/.exec(normalized);
  if (!openMatch) {
    return { ok: false, reason: "Missing opening YAML frontmatter delimiter (---)." };
  }

  const rest = normalized.slice(openMatch[0].length);
  const closeMatch = /\r?\n---(?:\r?\n|$)/.exec(rest);
  if (!closeMatch) {
    return { ok: false, reason: "Missing closing YAML frontmatter delimiter (---)." };
  }

  const frontmatterRaw = rest.slice(0, closeMatch.index);
  const bodyRaw = rest.slice(closeMatch.index + closeMatch[0].length);

  let name = "";
  let slug = "";
  let description = "";
  let version = 1;
  const triggers: string[] = [];
  let activeListKey: "triggers" | null = null;

  for (const line of frontmatterRaw.split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0 || trimmedLine.startsWith("#")) {
      continue;
    }

    if (activeListKey === "triggers") {
      const listMatch = /^\s*-\s+(.+)$/.exec(line);
      if (listMatch) {
        const item = unquoteYamlScalar(listMatch[1] ?? "");
        if (item.length > 0) {
          triggers.push(item);
        }
        continue;
      }
    }

    const kvMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kvMatch) {
      activeListKey = null;
      continue;
    }

    const key = kvMatch[1]!.toLowerCase();
    const rawValue = kvMatch[2] ?? "";
    activeListKey = null;

    if (key === "name") {
      name = unquoteYamlScalar(rawValue).trim();
    } else if (key === "slug") {
      slug = unquoteYamlScalar(rawValue).trim();
    } else if (key === "description") {
      description = unquoteYamlScalar(rawValue).trim();
    } else if (key === "version") {
      const parsedVersion = Number.parseInt(unquoteYamlScalar(rawValue), 10);
      if (Number.isInteger(parsedVersion) && parsedVersion >= 1) {
        version = parsedVersion;
      }
    } else if (key === "triggers") {
      const valueTrimmed = rawValue.trim();
      if (valueTrimmed.length === 0) {
        activeListKey = "triggers";
      } else if (valueTrimmed.startsWith("[") && valueTrimmed.endsWith("]")) {
        triggers.push(...parseInlineYamlArray(valueTrimmed));
      } else {
        const scalar = unquoteYamlScalar(valueTrimmed).trim();
        if (scalar.length > 0) {
          triggers.push(scalar);
        }
      }
    }
  }

  if (name.length === 0) {
    return { ok: false, reason: "Skill frontmatter requires a non-empty 'name' field." };
  }

  return {
    ok: true,
    skill: {
      slug: slugifySkillName(slug.length > 0 ? slug : name),
      name,
      description,
      triggers: dedupeTriggers(triggers),
      version,
      bodyMarkdown: bodyRaw.replace(/^\r?\n+/, "").trimEnd(),
    },
  };
}

/** Serializes a skill into `agentskills.io` markdown with YAML frontmatter. */
export function serializeAgentSkillMarkdown(skill: SerializableAgentSkill): string {
  const normalizedTriggers = dedupeTriggers(skill.triggers);
  const safeVersion = Number.isInteger(skill.version) && skill.version >= 1 ? skill.version : 1;
  const safeSlug = slugifySkillName(skill.slug.trim().length > 0 ? skill.slug : skill.name);
  const lines = [
    "---",
    `name: ${serializeYamlScalar(skill.name.trim())}`,
    `slug: ${serializeYamlScalar(safeSlug)}`,
    `description: ${serializeYamlScalar(skill.description.trim())}`,
    `version: ${safeVersion}`,
    ...(normalizedTriggers.length === 0
      ? ["triggers: []"]
      : [
          "triggers:",
          ...normalizedTriggers.map((trigger) => `  - ${serializeYamlScalar(trigger)}`),
        ]),
    "---",
  ];
  const body = skill.bodyMarkdown.replace(/^\r?\n+/, "").trimEnd();
  return body.length > 0 ? `${lines.join("\n")}\n\n${body}\n` : `${lines.join("\n")}\n`;
}

function tokenizeSearchTerms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_+-]+/g)
    .filter((token) => token.length >= 2);
}

/** Selects up to `limit` enabled skills relevant to `query` for progressive disclosure. */
export function selectProgressiveSkills<T extends ProgressiveSkillCandidate>(
  query: string,
  skills: ReadonlyArray<T>,
  limit = 3,
): ReadonlyArray<T> {
  if (limit <= 0) {
    return [];
  }
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) {
    return [];
  }
  const queryTerms = Array.from(new Set(tokenizeSearchTerms(normalizedQuery)));

  const scored: Array<{ readonly skill: T; readonly score: number }> = [];
  for (const skill of skills) {
    if (!skill.enabled) continue;
    let score = 0;
    const slugLower = skill.slug.toLowerCase();
    const nameLower = skill.name.toLowerCase();
    const descLower = skill.description.toLowerCase();

    if (normalizedQuery.includes(slugLower)) {
      score += 8;
    }
    if (normalizedQuery.includes(nameLower)) {
      score += 8;
    }
    for (const trigger of skill.triggers) {
      const triggerLower = trigger.toLowerCase();
      if (triggerLower.length > 0 && normalizedQuery.includes(triggerLower)) {
        score += 10;
      }
    }

    for (const term of queryTerms) {
      if (skill.triggers.some((trigger) => trigger.toLowerCase().includes(term))) {
        score += 5;
      }
      if (slugLower.includes(term) || nameLower.includes(term)) {
        score += 4;
      }
      if (descLower.includes(term)) {
        score += 2;
      }
    }

    if (score > 0) {
      scored.push({ skill, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.skill.slug.localeCompare(b.skill.slug));
  return scored.slice(0, limit).map((entry) => entry.skill);
}

/** Formats selected skills with progressive disclosure (slug, name, and 1-line description only). */
export function formatProgressiveSkillsPrompt(
  selected: ReadonlyArray<ProgressiveSkillSummary>,
): string {
  if (selected.length === 0) {
    return "";
  }
  const lines = selected.map((skill) => {
    const oneLineDescription = skill.description.replace(/\s+/g, " ").trim();
    return oneLineDescription.length > 0
      ? `- ${skill.slug} (${skill.name}): ${oneLineDescription}`
      : `- ${skill.slug} (${skill.name})`;
  });
  return ["Relevant Orbis skills (request full skill body only when applying one):", ...lines].join(
    "\n",
  );
}

function normalizeRefinementLineText(line: string): string {
  return line
    .replace(/^\s*[-*]\s+/, "")
    .replace(/^\[[^\]]+\]\s+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Appends a correction note under `## Learned Refinements`, skipping duplicate entries. */
export function mergeSkillCorrection(
  existingBody: string,
  correctionNote: string,
  nowIso: string,
): string {
  const cleanNote = correctionNote.replace(/\s+/g, " ").trim();
  if (cleanNote.length === 0) {
    return existingBody;
  }

  const dateTag = nowIso.trim().slice(0, 10) || "note";
  const newBullet = `- [${dateTag}] ${cleanNote}`;
  const normalizedTarget = normalizeRefinementLineText(cleanNote);

  const trimmedBody = existingBody.trimEnd();
  if (trimmedBody.length === 0) {
    return `${LEARNED_REFINEMENTS_HEADING}\n${newBullet}\n`;
  }

  const lines = trimmedBody.split(/\r?\n/);
  const headingIndex = lines.findIndex(
    (line) => line.trim().toLowerCase() === LEARNED_REFINEMENTS_HEADING.toLowerCase(),
  );

  if (headingIndex === -1) {
    return `${trimmedBody}\n\n${LEARNED_REFINEMENTS_HEADING}\n${newBullet}\n`;
  }

  let sectionEnd = lines.length;
  for (let i = headingIndex + 1; i < lines.length; i++) {
    if (/^#{1,6}\s+/.test(lines[i] ?? "")) {
      sectionEnd = i;
      break;
    }
  }

  for (let i = headingIndex + 1; i < sectionEnd; i++) {
    if (normalizeRefinementLineText(lines[i] ?? "") === normalizedTarget) {
      return existingBody;
    }
  }

  let insertAt = sectionEnd;
  while (insertAt > headingIndex + 1 && (lines[insertAt - 1] ?? "").trim().length === 0) {
    insertAt--;
  }

  const updatedLines = [...lines.slice(0, insertAt), newBullet, ...lines.slice(insertAt)];
  return `${updatedLines.join("\n").trimEnd()}\n`;
}

/** Strips CR, LF, and NUL bytes from email header values to prevent SMTP header injection. */
export function sanitizeEmailHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim();
}

const SIMPLE_EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/** Validates a plain email address and rejects control characters or angle brackets. */
export function validateEmailAddress(addr: string): boolean {
  if (typeof addr !== "string" || addr.length === 0 || addr.length > 320) {
    return false;
  }
  if (/[\r\n\0\s<>]/.test(addr)) {
    return false;
  }
  const atIndex = addr.indexOf("@");
  if (atIndex <= 0 || atIndex !== addr.lastIndexOf("@")) {
    return false;
  }
  const local = addr.slice(0, atIndex);
  const domain = addr.slice(atIndex + 1);
  if (local.length > 64 || domain.length > 255) {
    return false;
  }
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return false;
  }
  if (!SIMPLE_EMAIL_PATTERN.test(addr)) {
    return false;
  }
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  return tld.length >= 2;
}
