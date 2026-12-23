import type { PrivacyFirewallConfig, PrivacyZone } from "@t3tools/contracts";

export interface ContactPrivacyEvaluationInput {
  readonly senderId?: string | null;
  readonly chatId?: string | null;
  readonly senderName?: string | null;
  readonly groupName?: string | null;
  readonly config: PrivacyFirewallConfig;
  readonly nowMs?: number;
}

export interface ContactPrivacyEvaluationResult {
  readonly zone: PrivacyZone;
  readonly allowed: boolean;
  readonly reason: string;
}

export interface ScrubSensitiveContentOptions {
  readonly strict?: boolean;
}

export interface ScrubSensitiveContentResult {
  readonly scrubbedText: string;
  readonly redactedCategories: ReadonlyArray<string>;
  readonly hadRedactions: boolean;
}

export function normalizePrivacyContactIdentifier(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";

  const lower = trimmed.toLowerCase();
  if (lower.endsWith("@g.us")) {
    return lower.replace(/:\d+@g\.us$/, "@g.us");
  }
  if (lower.endsWith("@lid")) {
    return lower.replace(/:\d+@lid$/, "@lid");
  }
  if (lower.endsWith("@s.whatsapp.net") || lower.endsWith("@c.us")) {
    const withoutJid = lower.replace(/@(?:s\.whatsapp\.net|c\.us)$/, "").replace(/:\d+$/, "");
    const digits = withoutJid.replace(/[^0-9]/g, "");
    return digits.length > 0 ? digits : withoutJid;
  }

  if (!/[a-z]/i.test(lower)) {
    const digits = lower.replace(/:\d+$/, "").replace(/[^0-9]/g, "");
    if (digits.length > 0) {
      return digits;
    }
  }

  return lower;
}

export function isPrivacyFirewallPaused(
  config: Pick<PrivacyFirewallConfig, "paused" | "pausedUntil">,
  nowMs?: number,
): boolean {
  if (!config.paused) {
    return false;
  }
  const untilRaw = config.pausedUntil?.trim() ?? "";
  if (untilRaw.length === 0) {
    return true;
  }
  const untilMs = Date.parse(untilRaw);
  if (!Number.isFinite(untilMs)) {
    return true;
  }
  // Pure synchronous helper runs outside Effect, so no Clock service is available.
  // @effect-diagnostics-next-line globalDate:off
  return (nowMs ?? Date.now()) < untilMs;
}

function buildCandidateIdentifierSet(
  values: ReadonlyArray<string | null | undefined>,
): ReadonlySet<string> {
  const candidates = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    const trimmedLower = value.trim().toLowerCase();
    if (trimmedLower.length > 0) {
      candidates.add(trimmedLower);
    }
    const normalized = normalizePrivacyContactIdentifier(value);
    if (normalized.length > 0) {
      candidates.add(normalized);
    }
  }
  return candidates;
}

function matchesContactList(
  entries: ReadonlyArray<string>,
  candidates: ReadonlySet<string>,
): boolean {
  if (candidates.size === 0 || entries.length === 0) {
    return false;
  }
  for (const entry of entries) {
    const trimmedLower = entry.trim().toLowerCase();
    if (trimmedLower.length > 0 && candidates.has(trimmedLower)) {
      return true;
    }
    const normalized = normalizePrivacyContactIdentifier(entry);
    if (normalized.length > 0 && candidates.has(normalized)) {
      return true;
    }
  }
  return false;
}

export function evaluateContactPrivacyZone(
  input: ContactPrivacyEvaluationInput,
): ContactPrivacyEvaluationResult {
  if (isPrivacyFirewallPaused(input.config, input.nowMs)) {
    return {
      zone: "never_read",
      allowed: false,
      reason: "Privacy firewall ingestion is paused.",
    };
  }

  const candidates = buildCandidateIdentifierSet([
    input.senderId,
    input.chatId,
    input.senderName,
    input.groupName,
  ]);

  // Never-read always overrides work allowlists, even when both lists contain the contact or group.
  if (matchesContactList(input.config.neverReadContacts, candidates)) {
    return {
      zone: "never_read",
      allowed: false,
      reason: "Blocked by Never-Read private contact/family zone.",
    };
  }

  if (
    input.config.captureWorkWhatsAppContext === true &&
    matchesContactList(input.config.workAllowlist, candidates)
  ) {
    return {
      zone: "work_allowlist",
      allowed: true,
      reason: "Allowed by opt-in work allowlist.",
    };
  }

  return {
    zone: "work_allowlist",
    allowed: false,
    reason: "Not in opt-in work allowlist.",
  };
}

function luhnCheck(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) {
    return false;
  }
  let sum = 0;
  let shouldDouble = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

const PEM_PRIVATE_KEY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const BEARER_TOKEN_PATTERN = /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{12,}/gi;
const API_KEY_TOKEN_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;
const PASSWORD_KV_PATTERN =
  /(\b(?:kata[ \t]+sandi|password|passwd|sandi|pwd)\b[ \t]*(?:[:=][ \t]*|[ \t]+(?:(?:is|adalah)[ \t]+)?))(?!\[REDACTED:)("[^"\r\n]+"|'[^'\r\n]+'|\S+)/gi;
const NPWP_FORMATTED_PATTERN = /\b\d{2}\.\d{3}\.\d{3}\.\d-\d{3}\.\d{3}\b/g;
const NPWP_LABELED_PATTERN = /(\bnpwp\b[^\r\n0-9]{0,20})((?:\d[ .-]?){14,15}\d)(?![0-9])/gi;
const KTP_NIK_LABELED_PATTERN =
  /(\b(?:no\.?[ \t]*ktp|nik|ktp)\b[^\r\n0-9]{0,20})((?:\d[ -]?){15}\d)(?![0-9])/gi;
const CARD_NUMBER_CANDIDATE_PATTERN = /(?<![0-9+])(\d(?:[ -]?\d){12,18})(?![0-9])/g;
const BANK_ACCOUNT_NUMERIC_PATTERN =
  /(\b(?:no\.?[ \t]*rek(?:ening)?|rekening|rek|bca|mandiri|bni|bri|bsi|cimb|iban|swift)\b[^\r\n0-9A-Za-z]{0,20}(?:(?:no\.?|nomor|acc(?:ount)?|#|:|-)[ \t]*)*)((?:\d[ -]?){7,15}\d)(?![0-9])(?![ \t]*(?:rb|ribu|jt|juta|miliar|idr|usd)\b)/gi;
const BANK_ACCOUNT_IBAN_PATTERN =
  /(\biban\b[ \t:=]*)([A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{2,4}){3,7})(?![A-Z0-9])/gi;
const KTP_NIK_STANDALONE_PATTERN = /(?<![0-9+])\b((?:1[1-9]|[2-8]\d|9[0-4])\d{14})\b(?![0-9])/g;
const OTP_AFTER_CUE_PATTERN =
  /(\b(?:kode[ \t]+verifikasi|verification[ \t]+code|auth[ \t]+code|kode[ \t]+otp|kode[ \t]+masuk|otp|2fa)\b[^\r\n0-9]{0,30}?)(\b\d{4,8}\b)/gi;
const OTP_BEFORE_CUE_PATTERN =
  /(\b\d{4,8}\b)([^\r\n0-9]{1,30}\b(?:kode[ \t]+verifikasi|verification[ \t]+code|auth[ \t]+code|kode[ \t]+otp|kode[ \t]+masuk|otp|2fa)\b)/gi;
const PIN_AFTER_CUE_PATTERN =
  /(\b(?:atm[ \t]+pin|m-?pin|passcode|pin)\b[^\r\n0-9]{0,30}?)(\b\d{4,6}\b)/gi;
const PIN_BEFORE_CUE_PATTERN =
  /(\b\d{4,6}\b)([^\r\n0-9]{1,25}\b(?:atm[ \t]+pin|m-?pin|passcode|pin)\b)/gi;
const MEDICAL_ID_PATTERN =
  /(\b(?:rekam[ \t]+medis|no\.?[ \t]*rm|patient[ \t]+id)\b[ \t]*(?:[:=#-][ \t]*|[ \t]+))(?!\[REDACTED:)([A-Za-z0-9._/-]{3,40})/gi;
const MEDICAL_DETAIL_PATTERN =
  /(\b(?:diagnosis|hasil[ \t]+lab)\b[ \t]*:[ \t]*)(?!\[REDACTED:)([^\r\n.;]{2,120})/gi;

export function scrubSensitiveContent(
  text: string,
  options?: ScrubSensitiveContentOptions,
): ScrubSensitiveContentResult {
  if (text.length === 0) {
    return { scrubbedText: "", redactedCategories: [], hadRedactions: false };
  }

  const strict = options?.strict !== false;
  const categories = new Set<string>();
  let scrubbed = text;

  const replaceLiteral = (pattern: RegExp, category: string): void => {
    scrubbed = scrubbed.replace(pattern, () => {
      categories.add(category);
      return `[REDACTED:${category}]`;
    });
  };

  const replaceSecondGroup = (pattern: RegExp, category: string): void => {
    scrubbed = scrubbed.replace(pattern, (_match, prefix: string) => {
      categories.add(category);
      return `${prefix}[REDACTED:${category}]`;
    });
  };

  const replaceFirstGroup = (pattern: RegExp, category: string): void => {
    scrubbed = scrubbed.replace(pattern, (_match, _secret: string, suffix: string) => {
      categories.add(category);
      return `[REDACTED:${category}]${suffix}`;
    });
  };

  replaceLiteral(PEM_PRIVATE_KEY_PATTERN, "API_SECRET");
  replaceLiteral(BEARER_TOKEN_PATTERN, "API_SECRET");
  replaceLiteral(API_KEY_TOKEN_PATTERN, "API_SECRET");
  replaceSecondGroup(PASSWORD_KV_PATTERN, "PASSWORD");
  replaceLiteral(NPWP_FORMATTED_PATTERN, "NPWP");
  replaceSecondGroup(NPWP_LABELED_PATTERN, "NPWP");
  replaceSecondGroup(KTP_NIK_LABELED_PATTERN, "KTP_NIK");

  scrubbed = scrubbed.replace(CARD_NUMBER_CANDIDATE_PATTERN, (match) => {
    const digits = match.replace(/[ -]/g, "");
    if (digits.startsWith("0")) {
      return match;
    }
    // Avoid misclassifying ungrouped Indonesian 628... mobile numbers that pass Luhn by coincidence.
    if (digits.length === 13 && digits.startsWith("628") && !/[ -]/.test(match)) {
      return match;
    }
    if (!luhnCheck(digits)) {
      return match;
    }
    categories.add("CARD_NUMBER");
    return "[REDACTED:CARD_NUMBER]";
  });

  replaceSecondGroup(BANK_ACCOUNT_NUMERIC_PATTERN, "BANK_ACCOUNT");
  replaceSecondGroup(BANK_ACCOUNT_IBAN_PATTERN, "BANK_ACCOUNT");

  if (strict) {
    replaceLiteral(KTP_NIK_STANDALONE_PATTERN, "KTP_NIK");
  }

  replaceSecondGroup(OTP_AFTER_CUE_PATTERN, "OTP");
  replaceFirstGroup(OTP_BEFORE_CUE_PATTERN, "OTP");
  replaceSecondGroup(PIN_AFTER_CUE_PATTERN, "PIN");
  replaceFirstGroup(PIN_BEFORE_CUE_PATTERN, "PIN");

  if (strict) {
    replaceSecondGroup(MEDICAL_ID_PATTERN, "MEDICAL_PRIVATE");
    replaceSecondGroup(MEDICAL_DETAIL_PATTERN, "MEDICAL_PRIVATE");
  }

  const redactedCategories = Array.from(categories);
  return {
    scrubbedText: scrubbed,
    redactedCategories,
    hadRedactions: redactedCategories.length > 0,
  };
}

export function maskUrlQuerySecrets(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return "";
  }
  try {
    const parsed = new URL(trimmed);
    const username = parsed.username;
    const password = parsed.password.length > 0 ? "***" : "";
    const auth =
      username.length > 0 || password.length > 0
        ? `${username}${password ? `:${password}` : ""}@`
        : "";
    const base = `${parsed.protocol}//${auth}${parsed.host}${parsed.pathname}`;
    const keys = Array.from(parsed.searchParams.keys());
    if (keys.length === 0) {
      return `${base}${parsed.hash}`;
    }
    const maskedQuery = keys.map((key) => `${encodeURIComponent(key)}=***`).join("&");
    return `${base}?${maskedQuery}${parsed.hash}`;
  } catch {
    return trimmed
      .replace(/(:\/\/[^/:@\s]+):[^/@\s]+@/g, "$1:***@")
      .replace(/([?&][^=&#\s]+)=([^&#\s]*)/g, "$1=***");
  }
}
