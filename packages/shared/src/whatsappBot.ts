import type {
  WhatsAppAutoReplyConfig,
  WhatsAppContactRule,
  WhatsAppFaqRule,
  WhatsAppPersonaPreset,
} from "@t3tools/contracts";

export type ResolvedWhatsAppAutoReplyMode = "off" | "draft-approval" | "auto-reply";

export interface WhatsAppAwayScheduleInput {
  readonly enabled: boolean;
  readonly startHour: number;
  readonly endHour: number;
}

export interface WhatsAppContactIdentity {
  readonly jid: string;
  readonly phone?: string | null;
  readonly name?: string | null;
}

export interface WhatsAppFaqMatchResult {
  readonly rule: WhatsAppFaqRule;
  readonly replyText: string;
}

export interface WhatsAppEscalationResult {
  readonly escalate: boolean;
  readonly matchedKeyword?: string;
}

export interface WhatsAppIncomingBubble {
  readonly text: string;
  readonly createdAt?: string;
  readonly messageType?: string;
}

const MAX_FAQ_REGEX_PATTERN_LENGTH = 120;
const MAX_FAQ_REGEX_INPUT_LENGTH = 500;
const MIN_PHONE_DIGITS_MATCH = 6;

const NESTED_GROUP_QUANTIFIER_PATTERN =
  /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,?\d*\})(?:[^()\\]|\\.)*\)\s*(?:[+*?]|\{\d+,?\d*\})/;
const ALTERNATION_GROUP_QUANTIFIER_PATTERN =
  /\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)\s*(?:[+*?]|\{\d+,?\d*\})/;
const ADJACENT_QUANTIFIER_PATTERN = /(?:[+*]|\{\d+,?\d*\})\s*[+*]/;
const BACKREFERENCE_PATTERN = /\\[1-9]/;

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

function stripJidDomain(jid: string): string {
  const atIndex = jid.indexOf("@");
  const userPart = atIndex >= 0 ? jid.slice(0, atIndex) : jid;
  const deviceIndex = userPart.indexOf(":");
  return deviceIndex >= 0 ? userPart.slice(0, deviceIndex) : userPart;
}

function matchesNormalizedDigits(targetDigits: string, patternDigits: string): boolean {
  if (
    patternDigits.length < MIN_PHONE_DIGITS_MATCH ||
    targetDigits.length < MIN_PHONE_DIGITS_MATCH
  ) {
    return false;
  }
  if (targetDigits.includes(patternDigits)) {
    return true;
  }
  if (patternDigits.startsWith("0") && targetDigits.endsWith(patternDigits.slice(1))) {
    return true;
  }
  if (targetDigits.startsWith("0") && patternDigits.endsWith(targetDigits.slice(1))) {
    return true;
  }
  return false;
}

function doesContactMatchRule(contact: WhatsAppContactIdentity, contactMatch: string): boolean {
  const query = contactMatch.trim().toLowerCase();
  if (query.length === 0) {
    return false;
  }

  const jidLower = contact.jid.trim().toLowerCase();
  const phoneLower = (contact.phone ?? "").trim().toLowerCase();
  const nameLower = (contact.name ?? "").trim().toLowerCase();

  if (
    jidLower.includes(query) ||
    (phoneLower.length > 0 && phoneLower.includes(query)) ||
    (nameLower.length > 0 && nameLower.includes(query))
  ) {
    return true;
  }

  const queryDigits = digitsOnly(query);
  if (queryDigits.length < MIN_PHONE_DIGITS_MATCH) {
    return false;
  }

  const jidDigits = digitsOnly(stripJidDomain(contact.jid));
  const phoneDigits = digitsOnly(contact.phone ?? "");
  return (
    matchesNormalizedDigits(jidDigits, queryDigits) ||
    matchesNormalizedDigits(phoneDigits, queryDigits)
  );
}

function isSafeRegexPattern(pattern: string): boolean {
  if (pattern.length === 0 || pattern.length > MAX_FAQ_REGEX_PATTERN_LENGTH) {
    return false;
  }
  if (
    NESTED_GROUP_QUANTIFIER_PATTERN.test(pattern) ||
    ALTERNATION_GROUP_QUANTIFIER_PATTERN.test(pattern) ||
    ADJACENT_QUANTIFIER_PATTERN.test(pattern) ||
    BACKREFERENCE_PATTERN.test(pattern)
  ) {
    return false;
  }
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isWithinAwayHours(schedule: WhatsAppAwayScheduleInput, nowDate: Date): boolean {
  if (!schedule.enabled) {
    return false;
  }
  const hour = nowDate.getHours();
  if (schedule.startHour === schedule.endHour) {
    return true;
  }
  if (schedule.startHour < schedule.endHour) {
    return hour >= schedule.startHour && hour < schedule.endHour;
  }
  return hour >= schedule.startHour || hour < schedule.endHour;
}

export function findMatchingWhatsAppContactRule(
  contactRules: ReadonlyArray<WhatsAppContactRule>,
  contact: WhatsAppContactIdentity,
): WhatsAppContactRule | null {
  for (const rule of contactRules) {
    if (doesContactMatchRule(contact, rule.contactMatch)) {
      return rule;
    }
  }
  return null;
}

export function resolveEffectiveContactMode(
  config: Pick<
    WhatsAppAutoReplyConfig,
    "enabled" | "defaultMode" | "allowGroups" | "awaySchedule" | "contactRules"
  >,
  contact: WhatsAppContactIdentity,
  isGroup: boolean,
  isCalendarBusy: boolean,
  nowDate: Date,
): ResolvedWhatsAppAutoReplyMode {
  if (!config.enabled) {
    return "off";
  }
  if (isGroup && !config.allowGroups) {
    return "off";
  }

  const matchedRule = findMatchingWhatsAppContactRule(config.contactRules, contact);
  const mode = matchedRule?.mode ?? config.defaultMode;

  if (mode === "off") {
    return "off";
  }
  if (mode === "away-only") {
    const isAwayBySchedule = isWithinAwayHours(config.awaySchedule, nowDate);
    const isAwayByCalendar = config.awaySchedule.respectCalendarBusy && isCalendarBusy;
    return isAwayBySchedule || isAwayByCalendar ? "auto-reply" : "off";
  }
  return mode;
}

export function matchFaqFastRule(
  text: string,
  faqRules: ReadonlyArray<WhatsAppFaqRule>,
): WhatsAppFaqMatchResult | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  const boundedInput = trimmed.slice(0, MAX_FAQ_REGEX_INPUT_LENGTH);

  for (const rule of faqRules) {
    if (!rule.enabled) {
      continue;
    }
    for (const rawKeyword of rule.keywords) {
      const keyword = rawKeyword.trim();
      if (keyword.length === 0) {
        continue;
      }
      if (rule.matchMode === "exact") {
        if (lower === keyword.toLowerCase()) {
          return { rule, replyText: rule.replyText };
        }
        continue;
      }
      if (rule.matchMode === "contains") {
        if (lower.includes(keyword.toLowerCase())) {
          return { rule, replyText: rule.replyText };
        }
        continue;
      }
      if (!isSafeRegexPattern(keyword)) {
        continue;
      }
      try {
        const regex = new RegExp(keyword, "i");
        if (regex.test(boundedInput)) {
          return { rule, replyText: rule.replyText };
        }
      } catch {
        continue;
      }
    }
  }
  return null;
}

export function detectEscalationRisk(
  text: string,
  escalationKeywords: readonly string[],
): WhatsAppEscalationResult {
  const trimmed = text.trim();
  if (trimmed.length === 0 || escalationKeywords.length === 0) {
    return { escalate: false };
  }
  const lower = trimmed.toLowerCase();

  for (const rawKeyword of escalationKeywords) {
    const keyword = rawKeyword.trim();
    if (keyword.length === 0) {
      continue;
    }
    const kwLower = keyword.toLowerCase();
    const isSimpleWord = /^[a-z0-9]+$/i.test(kwLower);
    if (!isSimpleWord) {
      if (lower.includes(kwLower)) {
        return { escalate: true, matchedKeyword: rawKeyword };
      }
      continue;
    }

    // Short alphanumeric terms (like "otp" or "pin") require word boundaries so common
    // words like "pintu" or "shopping" do not trigger false escalations.
    const boundaryPattern = new RegExp(
      `(?:^|[^a-z0-9])${escapeRegExp(kwLower)}(?:$|[^a-z0-9])`,
      "i",
    );
    if (boundaryPattern.test(lower)) {
      return { escalate: true, matchedKeyword: rawKeyword };
    }
    if (kwLower.length >= 5 && lower.includes(kwLower)) {
      return { escalate: true, matchedKeyword: rawKeyword };
    }
  }

  return { escalate: false };
}

export function coalesceIncomingMessages(messages: ReadonlyArray<WhatsAppIncomingBubble>): string {
  const lines: string[] = [];
  for (const message of messages) {
    const trimmed = message.text.trim();
    if (trimmed.length === 0) {
      continue;
    }
    lines.push(trimmed);
  }
  return lines.join("\n");
}

export function buildPersonaSystemPrompt(
  preset: WhatsAppPersonaPreset,
  customPrompt: string,
  contactName: string,
): string {
  const targetContact = contactName.trim().length > 0 ? contactName.trim() : "this contact";
  const customTrimmed = customPrompt.trim();

  const sharedRules = [
    `You are Orbis, replying on WhatsApp to ${targetContact}.`,
    "Reply naturally in the same language the sender uses (Indonesian or English).",
    "Keep messages concise, clear, and polite for WhatsApp chat.",
    "Never invent commitments, prices, passwords, OTPs, or payment details.",
  ].join(" ");

  let presetDirective = "";
  switch (preset) {
    case "personal-assistant":
      presetDirective =
        "Act as a helpful personal assistant managing messages on behalf of the owner. Answer clearly or offer to pass along details if a personal decision is required.";
      break;
    case "customer-support":
      presetDirective =
        "Act as a calm, solution-oriented customer support assistant. Acknowledge the question, give clear next steps, and ask one concise clarifying question when details are missing.";
      break;
    case "out-of-office":
      presetDirective =
        "Act as an out-of-office responder. Politely let the sender know the owner is currently unavailable, confirm their message was received, and note that they will follow up once available.";
      break;
    case "lead-capture":
      presetDirective =
        "Act as a friendly lead-capture assistant. Welcome the inquiry and politely collect key context such as name, goal, and preferred timeline without making binding promises.";
      break;
    case "custom":
      presetDirective =
        customTrimmed.length > 0
          ? customTrimmed
          : "Act as a helpful, concise WhatsApp assistant representing the owner.";
      break;
  }

  if (preset !== "custom" && customTrimmed.length > 0) {
    return `${sharedRules} ${presetDirective} Additional instructions: ${customTrimmed}`;
  }
  return `${sharedRules} ${presetDirective}`;
}
