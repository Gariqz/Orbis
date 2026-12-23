export type LifeCaptureKindValue =
  | "expense"
  | "income"
  | "schedule"
  | "job_update"
  | "idea"
  | "decision"
  | "journal"
  | "unsorted";

export type LifeCaptureKind = LifeCaptureKindValue;

export interface LearnedLifeCaptureRule {
  readonly id: string;
  readonly pattern: string;
  readonly targetKind: LifeCaptureKindValue;
  readonly targetProjectName?: string | null;
  readonly targetCategory?: string | null;
}

export interface ParsedMoneyAmount {
  readonly amount: number;
  readonly currency: string;
  readonly matchedText: string;
}

export interface LifeCaptureClassificationInput {
  readonly text: string;
  readonly nowMs: number;
  readonly defaultCurrency?: string;
  readonly timeZone?: string;
  readonly knownProjects?: ReadonlyArray<string>;
  readonly learnedRules?: ReadonlyArray<LearnedLifeCaptureRule>;
}

export interface LifeCaptureClassificationResult {
  readonly kind: LifeCaptureKindValue;
  readonly title: string;
  readonly amount: number | null;
  readonly currency: string | null;
  readonly category: string | null;
  readonly projectName: string | null;
  readonly dueAt: string | null;
  readonly confidence: number;
  readonly isLikelyPersonalCapture: boolean;
  readonly matchedRuleId?: string;
}

export interface ObsidianLifeCaptureEntry {
  readonly id: string;
  readonly kind: LifeCaptureKindValue;
  readonly title: string;
  readonly amount?: number | null;
  readonly currency?: string | null;
  readonly category?: string | null;
  readonly projectName?: string | null;
  readonly dueAt?: string | null;
  readonly createdAt?: string | null;
}

const CURRENCY_SYMBOL_TO_CODE: Readonly<Record<string, string>> = {
  rp: "IDR",
  idr: "IDR",
  $: "USD",
  us$: "USD",
  usd: "USD",
  "€": "EUR",
  eur: "EUR",
  sgd: "SGD",
  s$: "SGD",
};

const MULTIPLIER_FACTORS: Readonly<Record<string, number>> = {
  k: 1_000,
  rb: 1_000,
  ribu: 1_000,
  jt: 1_000_000,
  juta: 1_000_000,
};

function parseLocalizedNumber(raw: string): number | null {
  const cleaned = raw.trim();
  if (cleaned.length === 0) return null;

  const hasDot = cleaned.includes(".");
  const hasComma = cleaned.includes(",");

  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf(".");
    const lastComma = cleaned.lastIndexOf(",");
    const decimalIndex = Math.max(lastDot, lastComma);
    const integerPart = cleaned.slice(0, decimalIndex).replace(/[.,]/g, "");
    const fractionPart = cleaned.slice(decimalIndex + 1);
    if (!/^\d+$/.test(integerPart) || !/^\d+$/.test(fractionPart)) return null;
    const value = Number(`${integerPart}.${fractionPart}`);
    return Number.isFinite(value) ? value : null;
  }

  if (hasDot) {
    const parts = cleaned.split(".");
    if (parts.length > 2) {
      if (parts.slice(1).every((part) => /^\d{3}$/.test(part)) && /^\d{1,3}$/.test(parts[0]!)) {
        const value = Number(parts.join(""));
        return Number.isFinite(value) ? value : null;
      }
      return null;
    }
    const [whole, frac] = parts as [string, string];
    if (!/^\d+$/.test(whole) || !/^\d+$/.test(frac)) return null;
    // Treat 3 trailing digits with a non-zero leading group (e.g. 150.000) as thousands.
    if (frac.length === 3 && /^[1-9]\d{0,2}$/.test(whole)) {
      const value = Number(`${whole}${frac}`);
      return Number.isFinite(value) ? value : null;
    }
    const value = Number(`${whole}.${frac}`);
    return Number.isFinite(value) ? value : null;
  }

  if (hasComma) {
    const parts = cleaned.split(",");
    if (parts.length > 2) {
      if (parts.slice(1).every((part) => /^\d{3}$/.test(part)) && /^\d{1,3}$/.test(parts[0]!)) {
        const value = Number(parts.join(""));
        return Number.isFinite(value) ? value : null;
      }
      return null;
    }
    const [whole, frac] = parts as [string, string];
    if (!/^\d+$/.test(whole) || !/^\d+$/.test(frac)) return null;
    if (frac.length === 3 && /^[1-9]\d{0,2}$/.test(whole)) {
      const value = Number(`${whole}${frac}`);
      return Number.isFinite(value) ? value : null;
    }
    const value = Number(`${whole}.${frac}`);
    return Number.isFinite(value) ? value : null;
  }

  if (!/^\d+$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

const PREFIXED_MONEY_PATTERN =
  /(?:^|[\s(])((S\$|US\$|Rp|IDR|USD|EUR|SGD|\$|€)\s*(\d+(?:[.,]\d+)*)(?:\s*(juta|ribu|jt|rb|k))?)(?=$|[\s),.!?;])/i;
const MULTIPLIER_MONEY_PATTERN =
  /(?:^|[\s(])((\d+(?:[.,]\d+)*)\s*(juta|ribu|jt|rb|k))(?=$|[\s),.!?;])/i;
const SUFFIX_CURRENCY_MONEY_PATTERN =
  /(?:^|[\s(])((\d+(?:[.,]\d+)*)\s*(IDR|USD|EUR|SGD))(?=$|[\s),.!?;])/i;
const GROUPED_THOUSANDS_PATTERN =
  /(?:^|[\s(])([1-9]\d{0,2}(?:(?:\.\d{3})+|(?:,\d{3})+))(?=$|[\s),.!?;])/;

export function parseMoneyAmount(text: string, defaultCurrency = "IDR"): ParsedMoneyAmount | null {
  const normalizedDefault = defaultCurrency.trim().toUpperCase() || "IDR";

  const prefixed = PREFIXED_MONEY_PATTERN.exec(text);
  if (prefixed !== null) {
    const matchedText = prefixed[1]!.trim();
    const symbolKey = prefixed[2]!.toLowerCase();
    const rawNum = prefixed[3]!;
    const multKey = prefixed[4]?.toLowerCase();
    const base = parseLocalizedNumber(rawNum);
    const factor = multKey ? (MULTIPLIER_FACTORS[multKey] ?? 1) : 1;
    const currency = CURRENCY_SYMBOL_TO_CODE[symbolKey] ?? normalizedDefault;
    if (base !== null && base > 0) {
      return {
        amount: Math.round(base * factor * 100) / 100,
        currency,
        matchedText,
      };
    }
  }

  const withMultiplier = MULTIPLIER_MONEY_PATTERN.exec(text);
  if (withMultiplier !== null) {
    const matchedText = withMultiplier[1]!.trim();
    const rawNum = withMultiplier[2]!;
    const multKey = withMultiplier[3]!.toLowerCase();
    const base = parseLocalizedNumber(rawNum);
    const factor = MULTIPLIER_FACTORS[multKey];
    if (base !== null && base > 0 && factor !== undefined) {
      return {
        amount: Math.round(base * factor * 100) / 100,
        currency: normalizedDefault,
        matchedText,
      };
    }
  }

  const withSuffixCurrency = SUFFIX_CURRENCY_MONEY_PATTERN.exec(text);
  if (withSuffixCurrency !== null) {
    const matchedText = withSuffixCurrency[1]!.trim();
    const rawNum = withSuffixCurrency[2]!;
    const currency = withSuffixCurrency[3]!.toUpperCase();
    const base = parseLocalizedNumber(rawNum);
    if (base !== null && base > 0) {
      return {
        amount: Math.round(base * 100) / 100,
        currency,
        matchedText,
      };
    }
  }

  const grouped = GROUPED_THOUSANDS_PATTERN.exec(text);
  if (grouped !== null) {
    const prefixContext = text.slice(0, grouped.index).toLowerCase();
    if (!/\b(?:jam|pukul|pkl|ver|version|no|id)\s*$/.test(prefixContext)) {
      const matchedText = grouped[1]!.trim();
      const base = parseLocalizedNumber(matchedText);
      if (base !== null && base > 0) {
        return {
          amount: Math.round(base * 100) / 100,
          currency: normalizedDefault,
          matchedText,
        };
      }
    }
  }

  return null;
}

interface ZonedDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function resolveTimeZone(timeZone?: string): string {
  const candidate = timeZone?.trim() ?? "";
  if (candidate.length > 0) {
    try {
      const check = new Intl.DateTimeFormat("en-US", { timeZone: candidate });
      return check.resolvedOptions().timeZone || candidate;
    } catch {
      // Fall back to host timezone when an invalid zone string is supplied.
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function getZonedDateParts(epochMs: number, timeZone: string): ZonedDateParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(epochMs);
  const map = new Map<string, number>();
  for (const part of parts) {
    if (part.type !== "literal") {
      map.set(part.type, Number.parseInt(part.value, 10));
    }
  }
  return {
    year: map.get("year") ?? 1970,
    month: map.get("month") ?? 1,
    day: map.get("day") ?? 1,
    hour: map.get("hour") ?? 0,
    minute: map.get("minute") ?? 0,
    second: map.get("second") ?? 0,
  };
}

function zonedWallClockToEpochMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  const firstParts = getZonedDateParts(targetUtc, timeZone);
  const firstAsUtc = Date.UTC(
    firstParts.year,
    firstParts.month - 1,
    firstParts.day,
    firstParts.hour,
    firstParts.minute,
    firstParts.second,
    0,
  );
  let candidateMs = targetUtc - (firstAsUtc - targetUtc);

  const secondParts = getZonedDateParts(candidateMs, timeZone);
  const secondAsUtc = Date.UTC(
    secondParts.year,
    secondParts.month - 1,
    secondParts.day,
    secondParts.hour,
    secondParts.minute,
    secondParts.second,
    0,
  );
  const delta = secondAsUtc - targetUtc;
  if (delta !== 0) {
    candidateMs -= delta;
  }
  return candidateMs;
}

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

function formatIsoInTimeZone(epochMs: number, timeZone: string): string {
  const parts = getZonedDateParts(epochMs, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    0,
  );
  const offsetMinutes = Math.round((asUtc - epochMs) / 60_000);
  const datePart = `${String(parts.year).padStart(4, "0")}-${padTwo(parts.month)}-${padTwo(parts.day)}`;
  const timePart = `${padTwo(parts.hour)}:${padTwo(parts.minute)}:${padTwo(parts.second)}`;
  if (offsetMinutes === 0) {
    return `${datePart}T${timePart}Z`;
  }
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absMinutes = Math.abs(offsetMinutes);
  const offH = padTwo(Math.floor(absMinutes / 60));
  const offM = padTwo(absMinutes % 60);
  return `${datePart}T${timePart}${sign}${offH}:${offM}`;
}

function daysFromCivil(year: number, month: number, day: number): number {
  const y = year - (month <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(daysSinceEpoch: number): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
} {
  const shifted = daysSinceEpoch + 719468;
  const era = Math.floor((shifted >= 0 ? shifted : shifted - 146096) / 146097);
  const doe = shifted - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return { year: y + (m <= 2 ? 1 : 0), month: m, day: d };
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { readonly year: number; readonly month: number; readonly day: number } {
  return civilFromDays(daysFromCivil(year, month, day) + deltaDays);
}

function weekdayFromCivil(year: number, month: number, day: number): number {
  return (((daysFromCivil(year, month, day) + 4) % 7) + 7) % 7;
}

const WEEKDAY_MAP: Readonly<Record<string, number>> = {
  minggu: 0,
  ahad: 0,
  sunday: 0,
  senin: 1,
  monday: 1,
  selasa: 2,
  tuesday: 2,
  rabu: 3,
  wednesday: 3,
  kamis: 4,
  thursday: 4,
  jumat: 5,
  "jum'at": 5,
  friday: 5,
  sabtu: 6,
  saturday: 6,
};

const EXPLICIT_ISO_DATE_PATTERN = /\b(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/;
const RELATIVE_DAY_PATTERN = /\b(hari\s+ini|today|besok|tomorrow|lusa|day\s+after\s+tomorrow)\b/i;
const WEEKDAY_PATTERN =
  /\b(?:(next)\s+)?(minggu|ahad|senin|selasa|rabu|kamis|jum'at|jumat|sabtu|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+(depan))?\b/i;

const ID_TIME_PATTERN =
  /\b(?:jam|pukul|pkl)\s+([01]?\d|2[0-3])(?:[:.]([0-5]\d))?(?:\s*(pagi|siang|sore|malam|malem))?\b/i;
const EN_MERIDIEM_TIME_PATTERN = /\b(?:at\s+)?(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i;
const STANDALONE_COLON_TIME_PATTERN = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;

function applyDayPartAdjustment(hour: number, modifier?: string): number {
  if (!modifier) return hour;
  const mod = modifier.toLowerCase();
  if (mod === "am") {
    return hour === 12 ? 0 : hour;
  }
  if (mod === "pm") {
    return hour < 12 ? hour + 12 : hour;
  }
  if (mod === "pagi") {
    return hour === 12 ? 0 : hour;
  }
  if (mod === "siang") {
    return hour >= 1 && hour <= 4 ? hour + 12 : hour;
  }
  if (mod === "sore") {
    return hour >= 1 && hour <= 7 ? hour + 12 : hour;
  }
  if (mod === "malam" || mod === "malem") {
    if (hour === 12) return 0;
    return hour >= 1 && hour <= 11 ? hour + 12 : hour;
  }
  return hour;
}

function parseTimeParts(text: string): { readonly hour: number; readonly minute: number } | null {
  const idMatch = ID_TIME_PATTERN.exec(text);
  if (idMatch !== null) {
    const rawHour = Number.parseInt(idMatch[1]!, 10);
    const minute = idMatch[2] ? Number.parseInt(idMatch[2], 10) : 0;
    const hour = applyDayPartAdjustment(rawHour, idMatch[3]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute };
    }
  }

  const enMatch = EN_MERIDIEM_TIME_PATTERN.exec(text);
  if (enMatch !== null) {
    const rawHour = Number.parseInt(enMatch[1]!, 10);
    const minute = enMatch[2] ? Number.parseInt(enMatch[2], 10) : 0;
    const hour = applyDayPartAdjustment(rawHour, enMatch[3]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute };
    }
  }

  const colonMatch = STANDALONE_COLON_TIME_PATTERN.exec(text);
  if (colonMatch !== null) {
    const hour = Number.parseInt(colonMatch[1]!, 10);
    const minute = Number.parseInt(colonMatch[2]!, 10);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      return { hour, minute };
    }
  }

  return null;
}

export function parseIndonesianAndEnglishDateTime(
  text: string,
  nowMs: number,
  timeZone?: string,
): string | null {
  const tz = resolveTimeZone(timeZone);
  const nowParts = getZonedDateParts(nowMs, tz);
  const parsedTime = parseTimeParts(text);

  const explicitDateMatch = EXPLICIT_ISO_DATE_PATTERN.exec(text);
  if (explicitDateMatch !== null) {
    const year = Number.parseInt(explicitDateMatch[1]!, 10);
    const month = Number.parseInt(explicitDateMatch[2]!, 10);
    const day = Number.parseInt(explicitDateMatch[3]!, 10);
    const hour = parsedTime?.hour ?? 9;
    const minute = parsedTime?.minute ?? 0;
    const epochMs = zonedWallClockToEpochMs(year, month, day, hour, minute, 0, tz);
    return formatIsoInTimeZone(epochMs, tz);
  }

  const relMatch = RELATIVE_DAY_PATTERN.exec(text);
  if (relMatch !== null) {
    const cue = relMatch[1]!.toLowerCase().replace(/\s+/g, " ");
    const deltaDays =
      cue === "hari ini" || cue === "today" ? 0 : cue === "besok" || cue === "tomorrow" ? 1 : 2;
    const targetDate = addCalendarDays(nowParts.year, nowParts.month, nowParts.day, deltaDays);
    const hour = parsedTime?.hour ?? 9;
    const minute = parsedTime?.minute ?? 0;
    const epochMs = zonedWallClockToEpochMs(
      targetDate.year,
      targetDate.month,
      targetDate.day,
      hour,
      minute,
      0,
      tz,
    );
    return formatIsoInTimeZone(epochMs, tz);
  }

  const weekdayMatch = WEEKDAY_PATTERN.exec(text);
  if (weekdayMatch !== null) {
    const targetWeekday = WEEKDAY_MAP[weekdayMatch[2]!.toLowerCase()];
    if (targetWeekday !== undefined) {
      const currentWeekday = weekdayFromCivil(nowParts.year, nowParts.month, nowParts.day);
      let deltaDays = (targetWeekday - currentWeekday + 7) % 7;
      const hasNext = Boolean(weekdayMatch[1] || weekdayMatch[3]);
      const hour = parsedTime?.hour ?? 9;
      const minute = parsedTime?.minute ?? 0;
      if (deltaDays === 0) {
        const candidateToday = zonedWallClockToEpochMs(
          nowParts.year,
          nowParts.month,
          nowParts.day,
          hour,
          minute,
          0,
          tz,
        );
        if (hasNext || candidateToday <= nowMs) {
          deltaDays = 7;
        }
      }
      const targetDate = addCalendarDays(nowParts.year, nowParts.month, nowParts.day, deltaDays);
      const epochMs = zonedWallClockToEpochMs(
        targetDate.year,
        targetDate.month,
        targetDate.day,
        hour,
        minute,
        0,
        tz,
      );
      return formatIsoInTimeZone(epochMs, tz);
    }
  }

  if (parsedTime !== null) {
    let targetDate = { year: nowParts.year, month: nowParts.month, day: nowParts.day };
    let epochMs = zonedWallClockToEpochMs(
      targetDate.year,
      targetDate.month,
      targetDate.day,
      parsedTime.hour,
      parsedTime.minute,
      0,
      tz,
    );
    if (epochMs <= nowMs) {
      targetDate = addCalendarDays(targetDate.year, targetDate.month, targetDate.day, 1);
      epochMs = zonedWallClockToEpochMs(
        targetDate.year,
        targetDate.month,
        targetDate.day,
        parsedTime.hour,
        parsedTime.minute,
        0,
        tz,
      );
    }
    return formatIsoInTimeZone(epochMs, tz);
  }

  return null;
}

const GENERIC_PROJECT_STOPWORDS = new Set([
  "app",
  "apps",
  "project",
  "projek",
  "proyek",
  "the",
  "web",
  "mobile",
  "server",
  "api",
  "pt",
  "cv",
  "mi",
  "sd",
  "smp",
  "sma",
]);

function normalizeFuzzyTokens(raw: string): ReadonlyArray<string> {
  const nfkd = raw.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const withoutApostrophes = nfkd.replace(/['’`ʼʻ]/g, "");
  const lower = withoutApostrophes.toLowerCase();
  return lower.split(/[^a-z0-9]+/).filter((token) => token.length > 0);
}

function collapseRepeatedChars(value: string): string {
  return value.replace(/(.)\1+/g, "$1");
}

interface ProjectCandidate {
  readonly projectName: string;
  readonly key: string;
  readonly isFull: boolean;
}

function buildProjectCandidates(
  knownProjects: ReadonlyArray<string>,
): ReadonlyArray<ProjectCandidate> {
  const candidates: Array<ProjectCandidate> = [];
  for (const projectName of knownProjects) {
    const tokens = normalizeFuzzyTokens(projectName);
    if (tokens.length === 0) continue;
    const fullKey = tokens.join("");
    candidates.push({ projectName, key: fullKey, isFull: true });

    if (tokens.length > 1) {
      const meaningfulTokens = tokens.filter((token) => !GENERIC_PROJECT_STOPWORDS.has(token));
      if (meaningfulTokens.length > 0) {
        const suffixKey = meaningfulTokens.join("");
        if (suffixKey !== fullKey && suffixKey.length >= 4) {
          candidates.push({ projectName, key: suffixKey, isFull: false });
        }
      }
      for (const token of meaningfulTokens) {
        if (token.length >= 5) {
          candidates.push({ projectName, key: token, isFull: false });
        }
      }
    }
  }
  return candidates;
}

export function matchKnownProject(
  text: string,
  knownProjects: ReadonlyArray<string>,
): string | null {
  if (knownProjects.length === 0) return null;
  const textTokens = normalizeFuzzyTokens(text);
  if (textTokens.length === 0) return null;

  const windowSet = new Set<string>();
  const maxWindow = Math.min(textTokens.length, 5);
  for (let start = 0; start < textTokens.length; start += 1) {
    let combined = "";
    for (let len = 1; len <= maxWindow && start + len <= textTokens.length; len += 1) {
      combined += textTokens[start + len - 1]!;
      windowSet.add(combined);
    }
  }

  const collapsedWindowSet = new Set<string>();
  for (const w of windowSet) {
    if (w.length >= 5) {
      collapsedWindowSet.add(collapseRepeatedChars(w));
    }
  }

  const candidates = buildProjectCandidates(knownProjects);
  let bestMatch: { readonly projectName: string; readonly score: number } | null = null;

  for (const candidate of candidates) {
    let score = 0;
    if (windowSet.has(candidate.key)) {
      score = candidate.key.length * 10 + (candidate.isFull ? 5 : 0);
    } else if (
      candidate.key.length >= 5 &&
      collapsedWindowSet.has(collapseRepeatedChars(candidate.key))
    ) {
      score = candidate.key.length * 9 + (candidate.isFull ? 5 : 0);
    }
    if (score > 0 && (bestMatch === null || score > bestMatch.score)) {
      bestMatch = { projectName: candidate.projectName, score };
    }
  }

  return bestMatch?.projectName ?? null;
}

const LEADING_COMMAND_OR_MENTION_PATTERN = /^\s*(?:\/|@[A-Za-z0-9_-]+)/;
const CODE_FENCE_OR_TRACE_PATTERN =
  /```|\b(?:TypeError|SyntaxError|ReferenceError|RangeError|ENOENT|ECONNREFUSED|EADDRINUSE)\b|Traceback \(most recent call last\)|\bat\s+[\w.<>]+\s+\(/;
const CODE_FILE_OR_PATH_PATTERN =
  /(?:^|[\s(`"'])(?:[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|rs|py|go|java|kt|swift|json|yaml|yml|toml|sql|css|scss|html|sh|zsh|md)|(?:src|apps|packages|lib|dist|tests?)\/[\w./-]+)(?=$|[\s)`"',:;!?])/;
const CODING_INSTRUCTION_PATTERN =
  /\b(?:fix\s+(?:bug|bugs|error|errors|typescript|ts|type|types|test|tests|lint|build)|refactor|run\s+tests?|unit\s+tests?|typecheck|oxlint|vitest|playwright|stack\s*trace|jelasin\s+cara\s+kerja|explain\s+how|cek\s+log\s+server|debug\s+(?:this|the|error|bug|server)|compile\s+error|middleware|endpoint|pull\s+request|git\s+(?:diff|status|commit|push|rebase)|codebase|repository)\b/i;

const EXPLICIT_CAPTURE_CUE_PATTERN =
  /\b(?:catat|catatin|simpan|simpanin|track|ingetin|ingatkan|barusan\s+beli|barusan\s+bayar|pemasukan|pengeluaran|gajian|jadwal|meeting\s+besok|ide\s+baru|refleksi)\b/i;
const EXPLICIT_LOG_CAPTURE_PATTERN =
  /^\s*log\s+(?:expense|income|pengeluaran|pemasukan|ide|idea|meeting|transaksi|kerjaan|decision|journal)\b/i;

const INCOME_STRONG_PATTERN =
  /\b(?:pemasukan|gajian|gaji|invoice\s+cair|dibayar|transfer\s+masuk|uang\s+masuk|refund|received|salary|client\s+paid|dapat\s+bayaran|komisi|bonus)\b/i;
const INCOME_WEAK_PATTERN = /\b(?:masuk|terima|dp|cair|income|bayaran)\b/i;

const EXPENSE_PATTERN =
  /\b(?:beli|bayar|keluar|pengeluaran|makan|kopi|ngopi|minum|bensin|bbm|grab|gojek|goride|gocar|gofood|grabfood|ongkir|spent|paid|bought|transfer\s+keluar|tagihan|listrik|pln|internet|wifi|cicilan|sewa|kos|jajan|parkir|tol|langganan|subscription|sarapan|lunch|dinner|belanja|obat|dokter|hosting|domain)\b/i;

const SCHEDULE_STRONG_PATTERN =
  /\b(?:ingetin|ingatkan|remind|jadwal|meeting|rapat|appointment|deadline|interview)\b/i;
const SCHEDULE_SOFT_PATTERN =
  /\b(?:ketemu|call|zoom|gmeet|janji|besok\s+jam|lusa\s+jam|schedule|standup|demo|acara)\b/i;

const IDEA_PATTERN =
  /\b(?:ide\s+baru|ide|kepikiran|gimana\s+kalau|gimana\s+kalo|next\s+feature|brainstorm|idea|konsep)\b/i;
const DECISION_PATTERN =
  /\b(?:putusin|memutuskan|keputusan|sepakat|fixed\s+pakai|fix\s+pakai|decided|decision|deal\s+pakai|akhirnya\s+pilih)\b/i;
const JOB_UPDATE_PATTERN =
  /\b(?:progress|progres|selesai|kelar|deploy|deployed|kerjaan|klien|client|task|milestone|update|shipped|rilis|deliver)\b/i;
const JOURNAL_PATTERN =
  /\b(?:hari\s+ini\s+capek|capek\s+banget|bersyukur|alhamdulillah|refleksi|catatan\s+harian|journal|diary|mood|grateful|reflection)\b/i;

function inferExpenseCategory(text: string): string {
  const lower = text.toLowerCase();
  if (
    /\b(?:makan|kopi|ngopi|minum|jajan|snack|sarapan|lunch|dinner|breakfast|cafe|resto|gofood|grabfood|shopeefood|nasi|mie|teh|boba)\b/.test(
      lower,
    )
  ) {
    return "food_drink";
  }
  if (
    /\b(?:bensin|bbm|pertamax|pertalite|grab|gojek|goride|gocar|maxim|indrive|parkir|tol|ongkir|tiket|kereta|pesawat|ojol|transport|taxi|uber)\b/.test(
      lower,
    )
  ) {
    return "transport";
  }
  if (
    /\b(?:tagihan|listrik|pln|air|pdam|internet|wifi|indihome|biznet|pulsa|kuota|cicilan|sewa|kos|kontrakan|pajak|bpjs|asuransi|bill|rent|electricity)\b/.test(
      lower,
    )
  ) {
    return "bills";
  }
  if (
    /\b(?:obat|apotek|dokter|klinik|rs|rumah\s+sakit|vitamin|gym|fitness|health|medical|doctor)\b/.test(
      lower,
    )
  ) {
    return "health";
  }
  if (
    /\b(?:langganan|subscription|domain|hosting|vps|server|vercel|openai|anthropic|claude|cursor|figma|notion|github|software|saas|license)\b/.test(
      lower,
    )
  ) {
    return "work_tools";
  }
  if (
    /\b(?:belanja|shopee|tokopedia|lazada|blibli|baju|sepatu|tas|shopping|bought|beli)\b/.test(
      lower,
    )
  ) {
    return "shopping";
  }
  return "other";
}

function inferIncomeCategory(text: string, projectName: string | null): string {
  const lower = text.toLowerCase();
  if (/\b(?:gajian|gaji|salary|bonus|thr)\b/.test(lower)) {
    return "salary";
  }
  if (
    projectName !== null ||
    /\b(?:dp|invoice|cair|client\s+paid|klien|client|komisi|bayaran|project)\b/.test(lower)
  ) {
    return "client_payment";
  }
  return "other";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchLearnedRule(
  text: string,
  rules: ReadonlyArray<LearnedLifeCaptureRule>,
): LearnedLifeCaptureRule | null {
  const sorted = rules
    .map((rule) => ({ rule, pattern: rule.pattern.trim() }))
    .filter((entry) => entry.pattern.length > 0)
    .sort((a, b) => b.pattern.length - a.pattern.length);

  const lowerText = text.toLowerCase();
  for (const { rule, pattern } of sorted) {
    const startsWithWord = /^\w/.test(pattern);
    const endsWithWord = /\w$/.test(pattern);
    if (startsWithWord || endsWithWord) {
      const prefix = startsWithWord ? "\\b" : "";
      const suffix = endsWithWord ? "\\b" : "";
      const regex = new RegExp(`${prefix}${escapeRegExp(pattern)}${suffix}`, "i");
      if (regex.test(text)) {
        return rule;
      }
    } else if (lowerText.includes(pattern.toLowerCase())) {
      return rule;
    }
  }
  return null;
}

function buildCleanTitle(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  const stripped = collapsed
    .replace(
      /^(?:tolong\s+)?(?:catat(?:in)?|simpan(?:in)?|inget(?:in)?|ingat(?:kan)?|remind(?:\s+me)?(?:\s+to)?)\s*[:,-]?\s*/i,
      "",
    )
    .trim();
  const chosen = stripped.length > 0 ? stripped : collapsed;
  if (chosen.length === 0) return "Untitled";
  return chosen.charAt(0).toUpperCase() + chosen.slice(1);
}

function hasCodingOrCommandSignal(text: string): boolean {
  if (LEADING_COMMAND_OR_MENTION_PATTERN.test(text)) return true;
  if (CODE_FENCE_OR_TRACE_PATTERN.test(text)) return true;
  if (CODE_FILE_OR_PATH_PATTERN.test(text)) return true;
  if (CODING_INSTRUCTION_PATTERN.test(text)) return true;
  return false;
}

export function classifyLifeCaptureHeuristically(
  input: LifeCaptureClassificationInput,
): LifeCaptureClassificationResult {
  const text = input.text.trim();
  const defaultCurrency = input.defaultCurrency ?? "IDR";
  const money = parseMoneyAmount(text, defaultCurrency);
  const dueAt = parseIndonesianAndEnglishDateTime(text, input.nowMs, input.timeZone);
  const projectName = input.knownProjects ? matchKnownProject(text, input.knownProjects) : null;
  const title = buildCleanTitle(text);

  const codingBlocked = hasCodingOrCommandSignal(text);
  const hasClearCaptureCue =
    EXPLICIT_CAPTURE_CUE_PATTERN.test(text) || EXPLICIT_LOG_CAPTURE_PATTERN.test(text);

  const learnedRule =
    input.learnedRules && input.learnedRules.length > 0
      ? matchLearnedRule(text, input.learnedRules)
      : null;

  if (learnedRule !== null) {
    const kind = learnedRule.targetKind;
    const resolvedProject = learnedRule.targetProjectName ?? projectName;
    const category =
      learnedRule.targetCategory ??
      (kind === "expense"
        ? inferExpenseCategory(text)
        : kind === "income"
          ? inferIncomeCategory(text, resolvedProject)
          : null);
    const confidence = 0.9;
    const hasStrongReminder = SCHEDULE_STRONG_PATTERN.test(text);
    const isLikelyPersonalCapture =
      !codingBlocked &&
      (hasClearCaptureCue ||
        ((kind === "expense" || kind === "income") && money !== null) ||
        (kind === "schedule" && (dueAt !== null || hasStrongReminder)));
    return {
      kind,
      title,
      amount: money?.amount ?? null,
      currency: money?.currency ?? null,
      category,
      projectName: resolvedProject,
      dueAt,
      confidence,
      isLikelyPersonalCapture,
      matchedRuleId: learnedRule.id,
    };
  }

  let kind: LifeCaptureKindValue = "unsorted";
  let category: string | null = null;
  let confidence = hasClearCaptureCue ? 0.58 : 0.4;

  const hasIncomeSignal =
    INCOME_STRONG_PATTERN.test(text) || (INCOME_WEAK_PATTERN.test(text) && money !== null);
  const hasExpenseSignal = EXPENSE_PATTERN.test(text);
  const hasStrongSchedule = SCHEDULE_STRONG_PATTERN.test(text);
  const hasSoftSchedule = SCHEDULE_SOFT_PATTERN.test(text);

  if (hasIncomeSignal && !hasExpenseSignal) {
    kind = "income";
    category = inferIncomeCategory(text, projectName);
    confidence = money !== null ? 0.88 : INCOME_STRONG_PATTERN.test(text) ? 0.76 : 0.65;
  } else if (hasExpenseSignal) {
    kind = "expense";
    category = inferExpenseCategory(text);
    confidence = money !== null ? 0.88 : 0.68;
  } else if (hasStrongSchedule || (hasSoftSchedule && dueAt !== null)) {
    kind = "schedule";
    confidence = dueAt !== null ? 0.88 : 0.76;
  } else if (IDEA_PATTERN.test(text)) {
    kind = "idea";
    confidence = 0.82;
  } else if (DECISION_PATTERN.test(text)) {
    kind = "decision";
    confidence = 0.82;
  } else if (JOURNAL_PATTERN.test(text)) {
    kind = "journal";
    confidence = 0.8;
  } else if (JOB_UPDATE_PATTERN.test(text) && (projectName !== null || hasClearCaptureCue)) {
    kind = "job_update";
    confidence = projectName !== null ? 0.8 : 0.72;
  } else if (money !== null) {
    kind = "expense";
    category = "other";
    confidence = 0.74;
  } else if (dueAt !== null) {
    kind = "schedule";
    confidence = 0.75;
  }

  const isLikelyPersonalCapture =
    !codingBlocked &&
    (hasClearCaptureCue ||
      (confidence >= 0.72 &&
        (((kind === "expense" || kind === "income") && money !== null) ||
          (kind === "schedule" && (dueAt !== null || hasStrongSchedule)))));

  return {
    kind,
    title,
    amount: money?.amount ?? null,
    currency: money?.currency ?? null,
    category,
    projectName,
    dueAt,
    confidence,
    isLikelyPersonalCapture,
  };
}

function sanitizeInlineText(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\]/g, ")")
    .trim();
}

function buildDataviewFields(entry: ObsidianLifeCaptureEntry): string {
  const fields: Array<string> = [];
  if (entry.amount !== undefined && entry.amount !== null) {
    fields.push(`[amount:: ${entry.amount}]`);
  }
  if (entry.currency) {
    fields.push(`[currency:: ${sanitizeInlineText(entry.currency)}]`);
  }
  if (entry.category) {
    fields.push(`[category:: ${sanitizeInlineText(entry.category)}]`);
  }
  if (entry.projectName) {
    fields.push(`[project:: ${sanitizeInlineText(entry.projectName)}]`);
  }
  if (entry.dueAt) {
    fields.push(`[due:: ${sanitizeInlineText(entry.dueAt)}]`);
  }
  fields.push(`[id:: ${sanitizeInlineText(entry.id)}]`);
  return fields.join(" ");
}

export function formatObsidianLedgerRow(entry: ObsidianLifeCaptureEntry): string {
  const datePrefix = entry.createdAt ? `${entry.createdAt.slice(0, 10)} ` : "";
  const title = sanitizeInlineText(entry.title);
  const fields = buildDataviewFields(entry);
  return `- ${datePrefix}[kind:: ${entry.kind}] ${title} ${fields} <!-- orbis-life:${entry.id} -->`;
}

export function formatObsidianDailyBullet(entry: ObsidianLifeCaptureEntry): string {
  const prefix = entry.kind === "schedule" ? "- [ ] " : "- ";
  const title = sanitizeInlineText(entry.title);
  const fields = buildDataviewFields(entry);
  return `${prefix}[kind:: ${entry.kind}] ${title} ${fields} <!-- orbis-life:${entry.id} -->`;
}

export interface DetectedCommitment {
  readonly text: string;
  readonly dueAtIso: string | null;
  readonly confidence: number;
}

export interface ParsedReceiptSnap {
  readonly merchant: string | null;
  readonly amount: number | null;
  readonly currency: string | null;
  readonly category: string | null;
  readonly isReceipt: boolean;
  readonly isWhiteboard: boolean;
}

const COMMITMENT_PATTERNS: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly confidence: number;
}> = [
  {
    pattern:
      /\b(?:nanti|ntar|entar)\s+(?:gua|gw|gue|aku|saya|ku)\s+(?:kirim|bayar|transfer|tf|kabarin|kabar|telepon|telpon|call|balas|reply|cek|kerjain|selesain|selesaikan|submit|upload|update|buat|bikin|siapin|share|kasih|follow\s*up)\b[\s\S]*$/i,
    confidence: 0.88,
  },
  {
    pattern:
      /\b(?:besok|lusa|hari\s+ini|minggu\s+depan)\s+(?:gua|gw|gue|aku|saya|ku)\s+(?:kirim|bayar|transfer|tf|kabarin|kabar|telepon|telpon|call|balas|reply|cek|kerjain|selesain|selesaikan|submit|upload|update|buat|bikin|siapin|share|kasih|follow\s*up)\b[\s\S]*$/i,
    confidence: 0.9,
  },
  {
    pattern:
      /\b(?:(?:gua|gw|gue|aku|saya)\s+)?(?:janji|berjanji)\s+(?:akan\s+|bakal\s+|mau\s+)?(?:kirim|bayar|transfer|tf|kabarin|kabar|telepon|telpon|call|balas|reply|cek|kerjain|selesain|selesaikan|submit|upload|update|buat|bikin|siapin|share|kasih|datang|hadir|follow\s*up)\b[\s\S]*$/i,
    confidence: 0.9,
  },
  {
    pattern: /\b(?:jangan|jgn)\s+lupa\s+\S[\s\S]*$/i,
    confidence: 0.86,
  },
  {
    pattern:
      /\b(?:harus|wajib|mesti)\s+(?:selesai|selesain|kelar|kirim|bayar|transfer|submit|cek|balas|reply|follow\s*up)\b[\s\S]*$/i,
    confidence: 0.8,
  },
  {
    pattern: /\bdeadline\s+\S[\s\S]*$/i,
    confidence: 0.85,
  },
  {
    pattern:
      /\b(?:i'll|i\s+will)\s+(?:send|call|pay|transfer|reply|follow\s*up|check|finish|submit|upload|update|share|deliver|prepare|email|message|text|ping|fix|review)\b[\s\S]*$/i,
    confidence: 0.88,
  },
  {
    pattern: /\bremind\s+me\s+to\s+\S[\s\S]*$/i,
    confidence: 0.9,
  },
  {
    pattern: /\b(?:don't|dont|do\s+not)\s+forget\s+to\s+\S[\s\S]*$/i,
    confidence: 0.88,
  },
  {
    pattern: /\bi\s+promise\s+to\s+\S[\s\S]*$/i,
    confidence: 0.9,
  },
];

export function extractCommitments(
  text: string,
  nowMs: number,
  timeZone?: string,
): ReadonlyArray<DetectedCommitment> {
  const trimmed = text.trim();
  if (trimmed.length === 0 || /^\s*\//.test(trimmed)) {
    return [];
  }

  const lines = trimmed
    .split(/\n+/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("/"));

  const seen = new Set<string>();
  const results: Array<DetectedCommitment> = [];

  for (const line of lines) {
    const sentences = line
      .split(/(?<=[.?!;])\s+/u)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    for (const sentence of sentences) {
      for (const entry of COMMITMENT_PATTERNS) {
        const match = entry.pattern.exec(sentence);
        if (match === null) continue;

        const commitmentText = match[0]!.replace(/[.?!;]+$/u, "").trim();
        if (commitmentText.length === 0) break;

        const key = commitmentText.toLowerCase();
        if (seen.has(key)) break;
        seen.add(key);

        const dueAtIso =
          parseIndonesianAndEnglishDateTime(commitmentText, nowMs, timeZone) ??
          parseIndonesianAndEnglishDateTime(sentence, nowMs, timeZone);
        const confidence =
          dueAtIso !== null ? Math.min(0.95, entry.confidence + 0.04) : entry.confidence;
        results.push({
          text: commitmentText,
          dueAtIso,
          confidence,
        });
        break;
      }
    }
  }

  return results;
}

const RECEIPT_CUE_PATTERN =
  /\b(?:struk|nota|receipt|invoice|total\s+bayar|grand\s+total|subtotal|kuitansi|kwitansi)\b/i;
const WHITEBOARD_CUE_PATTERN = /\b(?:whiteboard|papan\s+tulis)\b/i;
const EXPLICIT_MERCHANT_LINE_PATTERN =
  /^\s*(?:merchant|store|toko|vendor|dari|from)\s*[:-]\s*(.+)$/im;
const PRIORITY_TOTAL_LINE_PATTERN =
  /\b(?:grand\s+total|total\s+bayar|total\s+tagihan|amount\s+due|total\s+due)\b/i;
const GENERIC_TOTAL_LINE_PATTERN = /\btotal\b/i;
const SUBTOTAL_LINE_PATTERN = /\bsubtotal\b/i;
const GENERIC_RECEIPT_HEADER_PATTERN =
  /^(?:struk(?:\s+belanja)?|nota(?:\s+belanja)?|receipt|invoice(?:\s*#?\s*[\w-]+)?|kuitansi|kwitansi|total(?:\s+bayar)?|grand\s+total|subtotal|kasir|cashier|tanggal|date|waktu|time|no\.?|ref\.?|order|table|whiteboard|papan\s+tulis)\s*$/i;

function extractReceiptTotalAmount(
  text: string,
  lines: ReadonlyArray<string>,
  defaultCurrency: string,
): ParsedMoneyAmount | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (PRIORITY_TOTAL_LINE_PATTERN.test(line) && !SUBTOTAL_LINE_PATTERN.test(line)) {
      const parsed = parseMoneyAmount(line, defaultCurrency);
      if (parsed !== null) return parsed;
    }
  }

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (GENERIC_TOTAL_LINE_PATTERN.test(line) && !SUBTOTAL_LINE_PATTERN.test(line)) {
      const parsed = parseMoneyAmount(line, defaultCurrency);
      if (parsed !== null) return parsed;
    }
  }

  const inlineTotalMatches = [
    ...text.matchAll(/\b(?:grand\s+total|total\s+bayar|total)\b/gi),
  ].filter((m) => {
    const before = text.slice(Math.max(0, (m.index ?? 0) - 3), m.index ?? 0).toLowerCase();
    return before !== "sub";
  });
  for (let i = inlineTotalMatches.length - 1; i >= 0; i -= 1) {
    const m = inlineTotalMatches[i]!;
    const slice = text.slice(m.index ?? 0);
    const parsed = parseMoneyAmount(slice, defaultCurrency);
    if (parsed !== null) return parsed;
  }

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    if (SUBTOTAL_LINE_PATTERN.test(line)) {
      const parsed = parseMoneyAmount(line, defaultCurrency);
      if (parsed !== null) return parsed;
    }
  }

  return parseMoneyAmount(text, defaultCurrency);
}

function extractReceiptMerchant(
  text: string,
  lines: ReadonlyArray<string>,
  isReceipt: boolean,
  defaultCurrency: string,
): string | null {
  const labeled = EXPLICIT_MERCHANT_LINE_PATTERN.exec(text);
  if (labeled !== null) {
    const candidate = labeled[1]!.trim();
    if (candidate.length > 0) return candidate;
  }

  if (!isReceipt) {
    return null;
  }

  if (lines.length > 1) {
    for (const line of lines) {
      if (line.length < 2) continue;
      if (GENERIC_RECEIPT_HEADER_PATTERN.test(line)) continue;
      if (/^[\d\s.,:/-]+$/.test(line)) continue;
      if (parseMoneyAmount(line, defaultCurrency) !== null) continue;
      return line;
    }
  }

  const singleCue = /\b(?:struk|nota|receipt|invoice)\b\s+([^\n]+)/i.exec(text);
  if (singleCue !== null) {
    const cleaned = singleCue[1]!
      .replace(/\b(?:grand\s+total|total\s+bayar|subtotal|total)\b[\s\S]*$/i, "")
      .replace(/\b(?:rp|idr|usd|eur|sgd)\b[\s\S]*$/i, "")
      .replace(/(?:S\$|US\$|\$|€)\s*\d[\s\S]*$/i, "")
      .replace(/\b\d+(?:[.,]\d+)*\s*(?:juta|ribu|jt|rb|k)\b[\s\S]*$/i, "")
      .replace(/[:#-]+$/g, "")
      .trim();
    if (cleaned.length >= 2 && !GENERIC_RECEIPT_HEADER_PATTERN.test(cleaned)) {
      return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
  }

  return null;
}

export function extractReceiptSnap(
  text: string,
  defaultCurrency = "IDR",
): ParsedReceiptSnap | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;

  const isReceipt = RECEIPT_CUE_PATTERN.test(trimmed);
  const isWhiteboard = WHITEBOARD_CUE_PATTERN.test(trimmed);
  if (!isReceipt && !isWhiteboard) {
    return null;
  }

  const lines = trimmed
    .split(/\n+/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const money = extractReceiptTotalAmount(trimmed, lines, defaultCurrency);
  const merchant = extractReceiptMerchant(trimmed, lines, isReceipt, defaultCurrency);
  const category = isReceipt || money !== null ? inferExpenseCategory(trimmed) : null;

  return {
    merchant,
    amount: money?.amount ?? null,
    currency: money?.currency ?? null,
    category,
    isReceipt,
    isWhiteboard,
  };
}

const MAX_SPOKEN_BRIEF_CHARS = 360;
const INDONESIAN_BRIEF_CUE_PATTERN =
  /\b(?:hari\s+ini|besok|lusa|rapat|jadwal|tagihan|pengeluaran|pemasukan|minggu\s+ini|bulan\s+ini|listrik|catatan|peringatan|rp\s*\d)\b/i;

function resolveBriefLanguage(
  language: "auto" | "id" | "en" | undefined,
  sampleText: string,
): "id" | "en" {
  if (language === "id" || language === "en") return language;
  return INDONESIAN_BRIEF_CUE_PATTERN.test(sampleText) ? "id" : "en";
}

function extractBriefClockTime(startAt: string): string {
  const match = /T(\d{2}:\d{2})/.exec(startAt);
  return match ? match[1]! : "";
}

function sanitizeSpokenSegment(value: string): string {
  return value
    .replace(/[*_`#[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateToMaxChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars - 3);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,:;.\s]+$/u, "")}...`;
}

export function buildSpokenDailyBrief(input: {
  readonly upcomingEvents: ReadonlyArray<{
    readonly title: string;
    readonly startAt: string;
    readonly matchedProject?: string | null;
  }>;
  readonly recapSummary?: string | null;
  readonly alerts: ReadonlyArray<{ readonly title: string }>;
  readonly language?: "auto" | "id" | "en";
}): { readonly spokenText: string; readonly markdownSummary: string } {
  const recapClean = input.recapSummary ? sanitizeSpokenSegment(input.recapSummary) : "";
  const combinedSample = [
    ...input.upcomingEvents.map((event) => event.title),
    ...input.alerts.map((alert) => alert.title),
    recapClean,
  ].join(" ");
  const lang = resolveBriefLanguage(input.language, combinedSample);

  const eventCount = input.upcomingEvents.length;
  const alertCount = input.alerts.length;

  const formatSpokenEvent = (event: {
    readonly title: string;
    readonly startAt: string;
    readonly matchedProject?: string | null;
  }): string => {
    const title = sanitizeSpokenSegment(event.title);
    const time = extractBriefClockTime(event.startAt);
    return time ? `${title} (${time})` : title;
  };

  const parts: Array<string> = [];
  if (lang === "id") {
    if (eventCount === 0) {
      parts.push("Orbis brief: tidak ada agenda mendesak.");
    } else if (eventCount === 1) {
      parts.push(`Orbis brief: 1 agenda, ${formatSpokenEvent(input.upcomingEvents[0]!)}.`);
    } else {
      const first = formatSpokenEvent(input.upcomingEvents[0]!);
      const second = formatSpokenEvent(input.upcomingEvents[1]!);
      parts.push(`Orbis brief: ${eventCount} agenda, dimulai dengan ${first} lalu ${second}.`);
    }
    if (alertCount > 0) {
      const topAlert = sanitizeSpokenSegment(input.alerts[0]!.title);
      parts.push(
        alertCount === 1
          ? `1 peringatan: ${topAlert}.`
          : `${alertCount} peringatan, termasuk ${topAlert}.`,
      );
    }
  } else {
    if (eventCount === 0) {
      parts.push("Orbis brief: no upcoming events on your schedule.");
    } else if (eventCount === 1) {
      parts.push(`Orbis brief: 1 upcoming event, ${formatSpokenEvent(input.upcomingEvents[0]!)}.`);
    } else {
      const first = formatSpokenEvent(input.upcomingEvents[0]!);
      const second = formatSpokenEvent(input.upcomingEvents[1]!);
      parts.push(
        `Orbis brief: ${eventCount} upcoming events, starting with ${first} and ${second}.`,
      );
    }
    if (alertCount > 0) {
      const topAlert = sanitizeSpokenSegment(input.alerts[0]!.title);
      parts.push(
        alertCount === 1
          ? `1 active alert: ${topAlert}.`
          : `${alertCount} active alerts, led by ${topAlert}.`,
      );
    }
  }

  let spokenText = parts.join(" ");
  if (recapClean.length > 0) {
    const withRecap = `${spokenText} ${recapClean.endsWith(".") ? recapClean : `${recapClean}.`}`;
    if (withRecap.length <= MAX_SPOKEN_BRIEF_CHARS) {
      spokenText = withRecap;
    } else if (spokenText.length < MAX_SPOKEN_BRIEF_CHARS - 24) {
      spokenText = truncateToMaxChars(withRecap, MAX_SPOKEN_BRIEF_CHARS);
    }
  }
  spokenText = truncateToMaxChars(spokenText, MAX_SPOKEN_BRIEF_CHARS);

  const copy =
    lang === "id"
      ? {
          heading: "### Ringkasan Harian Orbis",
          eventsLabel: `**Agenda (${eventCount}):**`,
          noEvents: "**Agenda:** Tidak ada jadwal mendesak.",
          alertsLabel: `**Peringatan (${alertCount}):**`,
          recapLabel: "**Rekap:**",
        }
      : {
          heading: "### Orbis Daily Brief",
          eventsLabel: `**Upcoming Events (${eventCount}):**`,
          noEvents: "**Upcoming Events:** None scheduled.",
          alertsLabel: `**Active Alerts (${alertCount}):**`,
          recapLabel: "**Recap:**",
        };

  const mdLines: Array<string> = [copy.heading];
  if (eventCount > 0) {
    mdLines.push("", copy.eventsLabel);
    for (const event of input.upcomingEvents.slice(0, 5)) {
      const time = extractBriefClockTime(event.startAt);
      const timeLabel = time ? `${time}: ` : "";
      const projLabel = event.matchedProject ? ` [${event.matchedProject}]` : "";
      mdLines.push(`- ${timeLabel}${event.title}${projLabel}`);
    }
  } else {
    mdLines.push("", copy.noEvents);
  }
  if (alertCount > 0) {
    mdLines.push("", copy.alertsLabel);
    for (const alert of input.alerts.slice(0, 5)) {
      mdLines.push(`- ${alert.title}`);
    }
  }
  if (recapClean.length > 0) {
    mdLines.push("", `${copy.recapLabel} ${recapClean}`);
  }

  return {
    spokenText,
    markdownSummary: mdLines.join("\n"),
  };
}
