import type {
  AutomationFlowConditionOperator,
  AutomationFlowDraft,
  AutomationFlowMessagingChannel,
  AutomationFlowMessagingTriggerChannel,
  AutomationFlowStep,
  AutomationFlowTrigger,
} from "@t3tools/contracts";

import { isBlockedPrivateOrMetadataUrl, isCloudMetadataUrl } from "./autonomyPolicy.ts";
import { parseUrl } from "./url.ts";

export interface AutomationFlowTemplateContext {
  readonly trigger: Record<string, unknown>;
  readonly steps: Record<string, unknown>;
}

export interface AutomationFlowStarterTemplate extends AutomationFlowDraft {
  readonly id: string;
  readonly category: string;
}

export type AutomationHttpUrlValidationResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly reason: string };

export type FolderWatchPathValidationResult =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly reason: string };

const MAX_FLOW_REGEX_LENGTH = 120;
const MAX_FLOW_REGEX_INPUT_LENGTH = 2000;

const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

const NESTED_GROUP_QUANTIFIER_PATTERN =
  /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,?\d*\})(?:[^()\\]|\\.)*\)\s*(?:[+*?]|\{\d+,?\d*\})/;
const ALTERNATION_GROUP_QUANTIFIER_PATTERN =
  /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*(?:[+*?]|\{\d+,?\d*\})/;
const MULTI_LEVEL_GROUP_QUANTIFIER_PATTERN = /\([^()]*\([^()]*\)[^()]*\)\s*(?:[+*?]|\{\d+,?\d*\})/;
const ADJACENT_QUANTIFIER_PATTERN = /(?:[+*]|\{\d+,?\d*\})\s*[+*]/;
const BACKREFERENCE_PATTERN = /\\[1-9]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function resolveDottedPath(root: Record<string, unknown>, path: string): unknown {
  const segments = path.split(".").filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return undefined;
  }

  let current: unknown = root;
  for (const segment of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
      return undefined;
    }
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(segment)) {
        return undefined;
      }
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (!isRecord(current) || !Object.hasOwn(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function stringifyTemplateValue(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function resolveContextExpression(
  expression: string,
  context: AutomationFlowTemplateContext,
): unknown {
  const trimmed = expression.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (
    trimmed === "trigger" ||
    trimmed.startsWith("trigger.") ||
    trimmed === "steps" ||
    trimmed.startsWith("steps.")
  ) {
    return resolveDottedPath({ trigger: context.trigger, steps: context.steps }, trimmed);
  }
  return undefined;
}

export function interpolateFlowTemplate(
  template: string,
  context: AutomationFlowTemplateContext,
): string {
  return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, rawPath: string) => {
    const resolved = resolveContextExpression(rawPath, context);
    return stringifyTemplateValue(resolved);
  });
}

function isSafeConditionRegex(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > MAX_FLOW_REGEX_LENGTH) {
    return false;
  }
  if (
    NESTED_GROUP_QUANTIFIER_PATTERN.test(pattern) ||
    ALTERNATION_GROUP_QUANTIFIER_PATTERN.test(pattern) ||
    MULTI_LEVEL_GROUP_QUANTIFIER_PATTERN.test(pattern) ||
    ADJACENT_QUANTIFIER_PATTERN.test(pattern) ||
    BACKREFERENCE_PATTERN.test(pattern)
  ) {
    return false;
  }
  return true;
}

function resolveConditionTarget(field: string, context: AutomationFlowTemplateContext): unknown {
  const trimmed = field.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const singleTemplateMatch = /^\{\{\s*([^}]+?)\s*\}\}$/.exec(trimmed);
  if (singleTemplateMatch !== null) {
    return resolveContextExpression(singleTemplateMatch[1]!, context);
  }
  if (
    trimmed === "trigger" ||
    trimmed.startsWith("trigger.") ||
    trimmed === "steps" ||
    trimmed.startsWith("steps.")
  ) {
    return resolveContextExpression(trimmed, context);
  }
  if (trimmed.includes("{{")) {
    return interpolateFlowTemplate(trimmed, context);
  }
  return resolveDottedPath(context.trigger, trimmed);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function evaluateFlowCondition(
  condition: {
    readonly field: string;
    readonly operator: AutomationFlowConditionOperator;
    readonly value: string;
  },
  context: AutomationFlowTemplateContext,
): boolean {
  const rawValue = resolveConditionTarget(condition.field, context);

  switch (condition.operator) {
    case "exists":
      return (
        rawValue !== undefined &&
        rawValue !== null &&
        (typeof rawValue !== "string" || rawValue.trim().length > 0)
      );
    case "equals":
      return stringifyTemplateValue(rawValue) === condition.value;
    case "contains": {
      const needle = condition.value.toLowerCase();
      if (needle.length === 0) {
        return false;
      }
      return stringifyTemplateValue(rawValue).toLowerCase().includes(needle);
    }
    case "not_contains": {
      const needle = condition.value.toLowerCase();
      if (needle.length === 0) {
        return true;
      }
      return !stringifyTemplateValue(rawValue).toLowerCase().includes(needle);
    }
    case "gt": {
      const actual = toFiniteNumber(rawValue);
      const expected = toFiniteNumber(condition.value);
      return actual !== null && expected !== null && actual > expected;
    }
    case "lt": {
      const actual = toFiniteNumber(rawValue);
      const expected = toFiniteNumber(condition.value);
      return actual !== null && expected !== null && actual < expected;
    }
    case "regex": {
      if (!isSafeConditionRegex(condition.value)) {
        return false;
      }
      const boundedText = stringifyTemplateValue(rawValue).slice(0, MAX_FLOW_REGEX_INPUT_LENGTH);
      try {
        const regex = new RegExp(condition.value, "i");
        return regex.test(boundedText);
      } catch {
        return false;
      }
    }
  }
}

export function validateAutomationHttpUrl(
  rawUrl: string,
  options?: { readonly allowLocalhost?: boolean },
): AutomationHttpUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "URL is required." };
  }

  const parsed = parseUrl(trimmed);
  if (parsed === null) {
    return { ok: false, reason: "URL is invalid." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "Only http and https URLs are allowed." };
  }

  if (isCloudMetadataUrl(trimmed)) {
    return { ok: false, reason: "Cloud metadata URLs are blocked." };
  }

  const allowLocalhost = options?.allowLocalhost === true;
  if (isBlockedPrivateOrMetadataUrl(trimmed, allowLocalhost)) {
    return {
      ok: false,
      reason: allowLocalhost
        ? "Private network URLs are blocked."
        : "Private network and localhost URLs are blocked unless allowLocalhost is enabled.",
    };
  }

  return { ok: true, url: parsed };
}

const BLOCKED_SYSTEM_ROOT_PREFIXES = [
  "/system",
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/var",
  "/proc",
  "/sys",
  "/dev",
  "/private/etc",
  "/private/var",
  "c:/windows",
  "c:/program files",
  "c:/program files (x86)",
] as const;

function normalizePosixLikeSegments(pathWithForwardSlashes: string): string {
  const driveMatch = /^([a-zA-Z]:)(\/.*)?$/.exec(pathWithForwardSlashes);
  const drivePrefix = driveMatch ? driveMatch[1]! : "";
  const rest = driveMatch ? (driveMatch[2] ?? "/") : pathWithForwardSlashes;
  const isAbsolute = rest.startsWith("/");
  const parts = rest.split("/");
  const stack: string[] = [];

  for (const part of parts) {
    if (part.length === 0 || part === ".") {
      continue;
    }
    if (part === "..") {
      if (stack.length > 0 && stack.at(-1) !== "..") {
        if (!(stack.length === 1 && stack[0] === "~")) {
          stack.pop();
        }
      } else if (!isAbsolute) {
        stack.push("..");
      }
      continue;
    }
    stack.push(part);
  }

  if (drivePrefix.length > 0) {
    return stack.length === 0 ? `${drivePrefix}/` : `${drivePrefix}/${stack.join("/")}`;
  }
  if (isAbsolute) {
    return stack.length === 0 ? "/" : `/${stack.join("/")}`;
  }
  return stack.join("/");
}

export function validateFolderWatchPath(folderPath: string): FolderWatchPathValidationResult {
  const trimmed = folderPath.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "Folder path cannot be empty." };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, reason: "Folder path contains invalid characters." };
  }

  const forward = trimmed.replaceAll("\\", "/");
  if (/^[a-zA-Z]:$/.test(forward)) {
    return { ok: false, reason: "Root drive paths cannot be watched." };
  }

  const normalized = normalizePosixLikeSegments(forward);
  if (normalized.length === 0) {
    return { ok: false, reason: "Folder path cannot be empty." };
  }

  if (normalized === "/" || /^[a-zA-Z]:\/$/.test(normalized)) {
    return { ok: false, reason: "Filesystem root paths cannot be watched." };
  }

  const lower = normalized.toLowerCase();
  for (const blocked of BLOCKED_SYSTEM_ROOT_PREFIXES) {
    if (lower === blocked || lower.startsWith(`${blocked}/`)) {
      return {
        ok: false,
        reason: `System directory '${blocked}' cannot be watched for safety reasons.`,
      };
    }
  }

  return { ok: true, normalized };
}

function detectMessagingChannel(lower: string): AutomationFlowMessagingChannel | null {
  if (/\b(whatsapp|wa)\b/.test(lower)) {
    return "whatsapp";
  }
  if (/\b(telegram|tele)\b/.test(lower)) {
    return "telegram";
  }
  if (/\bdiscord\b/.test(lower)) {
    return "discord";
  }
  if (/\bslack\b/.test(lower)) {
    return "slack";
  }
  return null;
}

function extractFirstUrl(text: string): string | null {
  const match = /https?:\/\/[^\s"'<>]+/i.exec(text);
  return match ? match[0].replace(/[.,;!?)]+$/, "") : null;
}

function extractQuotedText(text: string): string | null {
  const match = /["']([^"']{1,80})["']/.exec(text);
  return match ? match[1]!.trim() : null;
}

function parseScheduleCron(lower: string): string {
  const timeMatch = /\b(?:jam|pukul|at)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i.exec(lower);
  if (timeMatch !== null) {
    let hour = Number(timeMatch[1]);
    const minute = timeMatch[2] ? Number(timeMatch[2]) : 0;
    const meridiem = timeMatch[3]?.toLowerCase();
    if (meridiem === "pm" && hour < 12) {
      hour += 12;
    } else if (meridiem === "am" && hour === 12) {
      hour = 0;
    }
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return `${minute} ${hour} * * *`;
    }
  }
  if (/\b(every hour|hourly|setiap jam|tiap jam)\b/.test(lower)) {
    return "0 * * * *";
  }
  if (/\b(weekly|mingguan|senin|monday)\b/.test(lower)) {
    return "0 9 * * 1";
  }
  if (/\b(evening|night|malam|sore)\b/.test(lower)) {
    return "0 20 * * *";
  }
  if (/\b(morning|pagi)\b/.test(lower)) {
    return "0 8 * * *";
  }
  return "0 9 * * *";
}

function buildFlowNameFromPrompt(prompt: string, fallback: string): string {
  const cleaned = prompt
    .replace(/\s+/g, " ")
    .replace(/[\u2014\u2013]/g, "-")
    .trim();
  if (cleaned.length === 0) {
    return fallback;
  }
  if (cleaned.length <= 64) {
    return cleaned;
  }
  return `${cleaned.slice(0, 61).trimEnd()}...`;
}

function slugifyIdentifier(input: string, fallback: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug.length > 0 ? slug : fallback;
}

export function compileNaturalLanguageFlowFallback(prompt: string): AutomationFlowDraft {
  const normalizedPrompt = prompt.replace(/\s+/g, " ").trim();
  const lower = normalizedPrompt.toLowerCase();
  const isIndonesian =
    /\b(setiap|tiap|pagi|malam|jam|pukul|rapat|catat|catatan|kirim|kalau|jika|pesan|unduhan|pantau|faktur|struk|persetujuan|konfirmasi|setujui)\b/.test(
      lower,
    );

  const detectedChannel = detectMessagingChannel(lower);
  const extractedUrl = extractFirstUrl(normalizedPrompt);
  const quoted = extractQuotedText(normalizedPrompt);

  const hasCalendarSignal = /\b(calendar|kalender|meeting|rapat|pre-meeting|dossier)\b/.test(lower);
  const hasGitSignal =
    /\b(pull request|pr|github|gitlab|ci fail|ci gagal|build fail|issue assigned|merged)\b/.test(
      lower,
    );
  const hasFolderSignal =
    /\b(folder|directory|direktori|downloads|unduhan|watch|pantau folder|pdf|invoice|faktur|struk|receipt)\b/.test(
      lower,
    );
  const hasWebhookSignal = /\b(webhook|hook|callback)\b/.test(lower);
  const hasScheduleSignal =
    /\b(schedule|jadwal|cron|daily|harian|setiap hari|tiap hari|morning|pagi|malam|evening|night|hourly|setiap jam|tiap jam|weekly|mingguan|jam \d{1,2}|pukul \d{1,2}|at \d{1,2})\b/.test(
      lower,
    );
  const hasMessagingTriggerSignal =
    detectedChannel !== null &&
    /\b(when|kalau|jika|apabila|incoming|masuk|pesan|message|chat|lead|klien|client|reply|balas|from|dari)\b/.test(
      lower,
    );

  let trigger: AutomationFlowTrigger;
  if (hasCalendarSignal) {
    const minutesMatch = /(\d+)\s*(?:menit|min|minutes?)/i.exec(lower);
    const rawMinutes = minutesMatch ? Number(minutesMatch[1]) : 15;
    const minutesBefore = Math.min(180, Math.max(1, Number.isFinite(rawMinutes) ? rawMinutes : 15));
    trigger = {
      kind: "calendar_pre_meeting",
      minutesBefore,
      ...(quoted ? { titleContains: quoted } : {}),
    };
  } else if (hasGitSignal) {
    const eventKind = /\b(fail|fails|failed|failing|failure|gagal|error|broken)\b/.test(lower)
      ? "pr_failed"
      : /\b(merge|merges|merged|merging)\b/.test(lower)
        ? "pr_merged"
        : /\b(issue)\b/.test(lower)
          ? "issue_assigned"
          : "pr_opened";
    trigger = {
      kind: "git_event",
      eventKind,
      projectId: null,
    };
  } else if (hasFolderSignal) {
    const wantsPdf = /\b(pdf|invoice|faktur|struk|receipt)\b/.test(lower);
    trigger = {
      kind: "folder_watch",
      folderPath: "~/Downloads",
      ...(wantsPdf ? { fileExtensions: [".pdf"] } : {}),
      debounceMs: 2000,
    };
  } else if (hasWebhookSignal && !/\b(send|kirim|post to)\b/.test(lower)) {
    trigger = {
      kind: "webhook",
      hookId: slugifyIdentifier(normalizedPrompt, "orbis-webhook"),
    };
  } else if (
    hasMessagingTriggerSignal ||
    (detectedChannel !== null && !hasScheduleSignal && extractedUrl === null)
  ) {
    const channel: AutomationFlowMessagingTriggerChannel = detectedChannel ?? "any";
    trigger = {
      kind: "messaging",
      channel,
      ...(quoted ? { keywordContains: quoted } : {}),
    };
  } else if (hasScheduleSignal) {
    trigger = {
      kind: "schedule",
      cronExpression: parseScheduleCron(lower),
      ...(isIndonesian ? { timeZone: "Asia/Jakarta" } : {}),
    };
  } else if (hasWebhookSignal) {
    trigger = {
      kind: "webhook",
      hookId: slugifyIdentifier(normalizedPrompt, "orbis-webhook"),
    };
  } else {
    trigger = {
      kind: "schedule",
      cronExpression: "0 9 * * *",
      ...(isIndonesian ? { timeZone: "Asia/Jakarta" } : {}),
    };
  }

  const steps: AutomationFlowStep[] = [];
  let stepCounter = 1;
  const nextStepId = (suffix: string): string => `step_${stepCounter++}_${suffix}`;

  const wantsBrowserMonitor =
    extractedUrl !== null ||
    /\b(website|web|page|halaman|price|harga|monitor|pantau web|cek web|scrape|selector)\b/.test(
      lower,
    );
  let primaryContextStepId: string | null = null;

  if (wantsBrowserMonitor && !/\b(api|webhook|http request|post to)\b/.test(lower)) {
    const browserId = nextStepId("browser");
    primaryContextStepId = browserId;
    steps.push({
      id: browserId,
      label: "Inspect Target Webpage",
      kind: "browser_task",
      urlTemplate: extractedUrl ?? "https://example.com",
      action: /\bscreenshot\b/.test(lower)
        ? "screenshot"
        : /\bselector\b/.test(lower)
          ? "check_selector"
          : "extract_text",
    });
  }

  if (/\b(http|api|post to|fetch|webhook)\b/.test(lower) && trigger.kind !== "webhook") {
    const httpId = nextStepId("http");
    primaryContextStepId ??= httpId;
    steps.push({
      id: httpId,
      label: "Call External Endpoint",
      kind: "http_request",
      method: /\b(post|kirim|send)\b/.test(lower) ? "POST" : "GET",
      urlTemplate: extractedUrl ?? "https://api.example.com/webhook",
      timeoutMs: 10_000,
      allowLocalhost: false,
    });
  }

  if (
    /\b(jika|kalau|apabila|if|filter|contains|mengandung|lebih dari|less than|greater than)\b/.test(
      lower,
    )
  ) {
    const condField =
      primaryContextStepId !== null
        ? `steps.${primaryContextStepId}.output`
        : trigger.kind === "folder_watch"
          ? "trigger.fileName"
          : "trigger.text";
    steps.push({
      id: nextStepId("condition"),
      label: "Evaluate Condition",
      kind: "condition",
      field: condField,
      operator: quoted ? "contains" : "exists",
      value: quoted ?? "",
    });
  }

  const wantsObsidian =
    /\b(obsidian|vault|note|notes|catatan|catat|simpan ke|jurnal|journal|ledger)\b/.test(lower);
  const aiStepId = nextStepId("ai");
  const contextRef =
    primaryContextStepId !== null ? `{{steps.${primaryContextStepId}.output}}` : "{{trigger}}";
  steps.push({
    id: aiStepId,
    label: "Orbis AI Analysis",
    kind: "ai_agent",
    promptTemplate:
      normalizedPrompt.length > 0
        ? `Execute this Orbis automation instruction: ${normalizedPrompt}\nContext: ${contextRef}`
        : `Summarize incoming automation context: ${contextRef}`,
    projectId: null,
    useObsidianMemory: wantsObsidian || trigger.kind === "calendar_pre_meeting",
  });

  if (wantsObsidian) {
    steps.push({
      id: nextStepId("obsidian"),
      label: "Save to Obsidian Vault",
      kind: "obsidian_note",
      mode: /\b(cari|search|lookup)\b/.test(lower)
        ? "search"
        : /\b(buat|create|new note)\b/.test(lower)
          ? "create"
          : "append",
      notePath:
        trigger.kind === "folder_watch"
          ? "Finance/Invoices.md"
          : trigger.kind === "messaging"
            ? "CRM/Inbox Notes.md"
            : "Orbis/Automations.md",
      contentTemplate: `{{steps.${aiStepId}.output}}`,
    });
  }

  if (/\b(shell|command|terminal|bash|script|jalankan perintah)\b/.test(lower)) {
    steps.push({
      id: nextStepId("shell"),
      label: "Run Shell Command",
      kind: "shell_cmd",
      commandTemplate: "echo 'Orbis automation step'",
      timeoutMs: 30_000,
      requireApproval: true,
    });
  }

  const wantsApproval =
    /\b(approval|approve|konfirmasi|setujui|persetujuan|izin|tanya dulu|confirm)\b/.test(lower);
  if (wantsApproval) {
    steps.push({
      id: nextStepId("approval"),
      label: "Human Approval Gate",
      kind: "approval_gate",
      promptTemplate: `Approve Orbis automation action?\n{{steps.${aiStepId}.output}}`,
      timeoutMinutes: 60,
      notifyChannel: detectedChannel ?? null,
    });
  }

  const wantsSendMessage =
    detectedChannel !== null &&
    (/\b(kirim|send|notify|notifikasi|alert|ringkas|summary|brief|reply|balas|digest|report|laporan)\b/.test(
      lower,
    ) ||
      trigger.kind !== "messaging");

  if (wantsSendMessage || /\b(notify|notifikasi|alert|kirim pesan|send message)\b/.test(lower)) {
    steps.push({
      id: nextStepId("notify"),
      label: "Send Notification",
      kind: "send_message",
      channel: detectedChannel ?? "whatsapp",
      target: trigger.kind === "messaging" ? "{{trigger.sender}}" : "me",
      messageTemplate: `{{steps.${aiStepId}.output}}`,
    });
  }

  const fallbackName = isIndonesian ? "Alur Otomasi Orbis" : "Orbis Automation Flow";
  const name = buildFlowNameFromPrompt(normalizedPrompt, fallbackName);
  const description =
    normalizedPrompt.length > 0
      ? `Orbis flow compiled from prompt: ${normalizedPrompt.replace(/[\u2014\u2013]/g, "-")}`
      : "Orbis deterministic automation flow";

  return {
    name,
    description,
    trigger,
    steps,
  };
}

export const STARTER_AUTOMATION_FLOWS: ReadonlyArray<AutomationFlowStarterTemplate> = [
  {
    id: "morning-executive-brief",
    category: "Productivity",
    name: "Morning Executive Brief",
    description:
      "Compile weekday calendar agenda, open tasks, and Obsidian context into a concise morning brief delivered via WhatsApp.",
    trigger: {
      kind: "schedule",
      cronExpression: "0 7 * * 1-5",
      timeZone: "Asia/Jakarta",
    },
    steps: [
      {
        id: "step_brief",
        label: "Generate Executive Brief",
        kind: "ai_agent",
        promptTemplate:
          "Prepare an executive morning brief covering today's schedule, top priorities, and urgent follow-ups.",
        projectId: null,
        useObsidianMemory: true,
      },
      {
        id: "step_archive",
        label: "Log Brief to Obsidian",
        kind: "obsidian_note",
        mode: "append",
        notePath: "Daily Briefs/{{trigger.date}}.md",
        contentTemplate: "## Morning Executive Brief\n{{steps.step_brief.output}}",
      },
      {
        id: "step_deliver",
        label: "Send Brief to WhatsApp",
        kind: "send_message",
        channel: "whatsapp",
        target: "me",
        messageTemplate: "{{steps.step_brief.output}}",
      },
    ],
  },
  {
    id: "wa-lead-capture-obsidian",
    category: "Messaging & CRM",
    name: "WhatsApp Lead Capture to Obsidian",
    description:
      "Capture incoming WhatsApp pricing or sales inquiries, save structured lead notes in Obsidian, and reply after approval.",
    trigger: {
      kind: "messaging",
      channel: "whatsapp",
      keywordContains: "harga",
    },
    steps: [
      {
        id: "step_has_text",
        label: "Verify Message Text",
        kind: "condition",
        field: "trigger.text",
        operator: "exists",
        value: "",
      },
      {
        id: "step_extract",
        label: "Extract Lead Details",
        kind: "ai_agent",
        promptTemplate:
          "Extract sender name, inquiry topic, budget cues, and next step from WhatsApp message: {{trigger.text}}",
        projectId: null,
        useObsidianMemory: true,
      },
      {
        id: "step_save_lead",
        label: "Append Lead to Obsidian CRM",
        kind: "obsidian_note",
        mode: "append",
        notePath: "CRM/Leads.md",
        contentTemplate:
          "- {{trigger.senderName}} ({{trigger.sender}}): {{steps.step_extract.output}}",
      },
      {
        id: "step_approve_reply",
        label: "Approve Initial Reply",
        kind: "approval_gate",
        promptTemplate: "Send initial WhatsApp lead response to {{trigger.senderName}}?",
        timeoutMinutes: 60,
        notifyChannel: "whatsapp",
      },
      {
        id: "step_send_reply",
        label: "Send WhatsApp Reply",
        kind: "send_message",
        channel: "whatsapp",
        target: "{{trigger.sender}}",
        messageTemplate:
          "Halo {{trigger.senderName}}, terima kasih sudah menghubungi. Detail permintaan Anda sudah kami catat dan tim kami akan segera menindaklanjuti.",
      },
    ],
  },
  {
    id: "downloads-invoice-parser",
    category: "Finance",
    name: "Downloads Invoice Auto-Parser",
    description:
      "Watch the Downloads folder for incoming PDF invoices or receipts, parse key totals with AI, and log them to Obsidian.",
    trigger: {
      kind: "folder_watch",
      folderPath: "~/Downloads",
      fileExtensions: [".pdf"],
      debounceMs: 2000,
    },
    steps: [
      {
        id: "step_match_invoice",
        label: "Filter Invoice Filenames",
        kind: "condition",
        field: "trigger.fileName",
        operator: "regex",
        value: "(invoice|faktur|receipt|struk|tagihan)",
      },
      {
        id: "step_parse",
        label: "Parse Invoice Fields",
        kind: "ai_agent",
        promptTemplate:
          "Extract vendor, invoice number, date, currency, and total amount from file {{trigger.filePath}}.",
        projectId: null,
        useObsidianMemory: true,
      },
      {
        id: "step_log_invoice",
        label: "Append to Finance Ledger",
        kind: "obsidian_note",
        mode: "append",
        notePath: "Finance/Invoices.md",
        contentTemplate: "## {{trigger.fileName}}\n{{steps.step_parse.output}}",
      },
    ],
  },
  {
    id: "pre-meeting-dossier",
    category: "Calendar",
    name: "Pre-Meeting Dossier",
    description:
      "Gather prior Obsidian notes 15 minutes before scheduled meetings and deliver a focused briefing card.",
    trigger: {
      kind: "calendar_pre_meeting",
      minutesBefore: 15,
    },
    steps: [
      {
        id: "step_search_notes",
        label: "Search Related Obsidian Notes",
        kind: "obsidian_note",
        mode: "search",
        notePath: "Meetings",
        contentTemplate: "{{trigger.title}} {{trigger.attendees}}",
      },
      {
        id: "step_dossier",
        label: "Synthesize Meeting Dossier",
        kind: "ai_agent",
        promptTemplate:
          "Create a concise pre-meeting dossier for '{{trigger.title}}' with attendees {{trigger.attendees}} using context: {{steps.step_search_notes.output}}",
        projectId: null,
        useObsidianMemory: true,
      },
      {
        id: "step_notify_dossier",
        label: "Deliver Dossier",
        kind: "send_message",
        channel: "whatsapp",
        target: "me",
        messageTemplate: "Pre-Meeting Dossier ({{trigger.title}}):\n{{steps.step_dossier.output}}",
      },
    ],
  },
  {
    id: "pr-failure-auto-diagnose",
    category: "Engineering",
    name: "PR Failure Auto-Diagnose",
    description:
      "Diagnose failing pull request checks automatically, request human sign-off, and post actionable guidance to Slack.",
    trigger: {
      kind: "git_event",
      eventKind: "pr_failed",
      projectId: null,
    },
    steps: [
      {
        id: "step_check_pr",
        label: "Verify PR Payload",
        kind: "condition",
        field: "trigger.prTitle",
        operator: "exists",
        value: "",
      },
      {
        id: "step_diagnose",
        label: "Analyze CI Failure",
        kind: "ai_agent",
        promptTemplate:
          "Analyze the CI failure on PR '{{trigger.prTitle}}' (branch {{trigger.branch}}) and propose a minimal root-cause fix.",
        projectId: null,
        useObsidianMemory: false,
      },
      {
        id: "step_approval",
        label: "Approve Engineering Alert",
        kind: "approval_gate",
        promptTemplate: "Post CI failure diagnosis for PR '{{trigger.prTitle}}' to Slack?",
        timeoutMinutes: 120,
        notifyChannel: "slack",
      },
      {
        id: "step_post_slack",
        label: "Post Diagnosis to Slack",
        kind: "send_message",
        channel: "slack",
        target: "#engineering",
        messageTemplate:
          "PR Failure Diagnosis ({{trigger.prTitle}}):\n{{steps.step_diagnose.output}}",
      },
    ],
  },
  {
    id: "website-change-monitor",
    category: "Monitoring",
    name: "Website Change / Price Monitor",
    description:
      "Check a public webpage every 6 hours for pricing or promo changes and alert via Telegram when a match is found.",
    trigger: {
      kind: "schedule",
      cronExpression: "0 */6 * * *",
    },
    steps: [
      {
        id: "step_fetch",
        label: "Extract Webpage Text",
        kind: "browser_task",
        urlTemplate: "https://example.com/pricing",
        action: "extract_text",
        selector: "main",
      },
      {
        id: "step_filter",
        label: "Detect Promo or Price Keyword",
        kind: "condition",
        field: "steps.step_fetch.output",
        operator: "contains",
        value: "discount",
      },
      {
        id: "step_summarize",
        label: "Summarize Page Changes",
        kind: "ai_agent",
        promptTemplate:
          "Summarize pricing or discount changes observed on the monitored page: {{steps.step_fetch.output}}",
        projectId: null,
        useObsidianMemory: false,
      },
      {
        id: "step_alert",
        label: "Send Telegram Alert",
        kind: "send_message",
        channel: "telegram",
        target: "me",
        messageTemplate: "Website Monitor Alert:\n{{steps.step_summarize.output}}",
      },
    ],
  },
  {
    id: "daily-expense-digest",
    category: "Finance",
    name: "Daily Expense Digest",
    description:
      "Aggregate daily expenses from Obsidian Finance notes every night and deliver a categorized spending summary.",
    trigger: {
      kind: "schedule",
      cronExpression: "0 21 * * *",
      timeZone: "Asia/Jakarta",
    },
    steps: [
      {
        id: "step_lookup",
        label: "Search Expense Entries",
        kind: "obsidian_note",
        mode: "search",
        notePath: "Finance",
        contentTemplate: "expense {{trigger.date}}",
      },
      {
        id: "step_digest",
        label: "Calculate Daily Digest",
        kind: "ai_agent",
        promptTemplate:
          "Summarize and categorize today's expenses from these entries: {{steps.step_lookup.output}}",
        projectId: null,
        useObsidianMemory: true,
      },
      {
        id: "step_record",
        label: "Append Daily Digest Note",
        kind: "obsidian_note",
        mode: "append",
        notePath: "Finance/Daily Digest.md",
        contentTemplate: "### {{trigger.date}}\n{{steps.step_digest.output}}",
      },
      {
        id: "step_send",
        label: "Send Expense Summary",
        kind: "send_message",
        channel: "whatsapp",
        target: "me",
        messageTemplate: "Daily Expense Digest:\n{{steps.step_digest.output}}",
      },
    ],
  },
  {
    id: "away-mode-concierge",
    category: "Messaging & CRM",
    name: "Away-Mode Concierge Trigger",
    description:
      "Draft polite concierge responses for incoming messages while away, holding behind an approval gate before delivery.",
    trigger: {
      kind: "messaging",
      channel: "any",
    },
    steps: [
      {
        id: "step_skip_bulk",
        label: "Ignore Automated Unsubscribe Messages",
        kind: "condition",
        field: "trigger.text",
        operator: "not_contains",
        value: "unsubscribe",
      },
      {
        id: "step_draft_reply",
        label: "Draft Concierge Response",
        kind: "ai_agent",
        promptTemplate:
          "Draft a concise, polite concierge response in the sender's language for message: {{trigger.text}}",
        projectId: null,
        useObsidianMemory: true,
      },
      {
        id: "step_gate",
        label: "Require Owner Approval",
        kind: "approval_gate",
        promptTemplate: "Approve concierge reply to {{trigger.senderName}}?",
        timeoutMinutes: 30,
        notifyChannel: "whatsapp",
      },
      {
        id: "step_dispatch",
        label: "Send Concierge Reply",
        kind: "send_message",
        channel: "whatsapp",
        target: "{{trigger.sender}}",
        messageTemplate: "{{steps.step_draft_reply.output}}",
      },
    ],
  },
];
