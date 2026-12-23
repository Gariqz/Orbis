import * as DateTime from "effect/DateTime";

export const MAX_ICS_BYTES = 2 * 1024 * 1024;
export const MAX_RRULE_INSTANCES = 200;
const MAX_RRULE_ITERATIONS = 5000;
const MS_PER_DAY = 86_400_000;

export interface ParsedIcsEvent {
  readonly uid: string;
  readonly title: string;
  readonly description: string;
  readonly location: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly allDay: boolean;
}

export interface ParseIcsOptions {
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly defaultTimeZone?: string;
}

interface ParsedProperty {
  readonly name: string;
  readonly params: ReadonlyMap<string, string>;
  readonly value: string;
}

interface ParsedDateTime {
  readonly epochMs: number;
  readonly allDay: boolean;
  readonly isUtc: boolean;
  readonly timeZone: string | null;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

interface RawVEvent {
  uid: string;
  summary: string;
  description: string;
  location: string;
  dtstart?: ParsedProperty;
  dtend?: ParsedProperty;
  durationMs?: number;
  rrule?: string;
}

const WEEKDAY_TO_NUM: Readonly<Record<string, number>> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

const utf8Encoder = new TextEncoder();

function unescapeIcsText(raw: string): string {
  return raw.replace(/\\([\\,;nN])/g, (_match, escaped: string) => {
    switch (escaped) {
      case "n":
      case "N":
        return "\n";
      case ",":
        return ",";
      case ";":
        return ";";
      case "\\":
        return "\\";
      default:
        return escaped;
    }
  });
}

function unfoldIcsLines(raw: string): ReadonlyArray<string> {
  const unfolded = raw.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "");
  return unfolded.split(/\r?\n/);
}

function parseContentLine(line: string): ParsedProperty | null {
  const colonIdx = findUnquotedColon(line);
  if (colonIdx <= 0) return null;

  const left = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const segments = splitUnquotedSemicolons(left);
  const name = segments[0]?.trim().toUpperCase() ?? "";
  if (name.length === 0) return null;

  const params = new Map<string, string>();
  for (let idx = 1; idx < segments.length; idx += 1) {
    const seg = segments[idx];
    if (!seg) continue;
    const eqIdx = seg.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = seg.slice(0, eqIdx).trim().toUpperCase();
    let paramVal = seg.slice(eqIdx + 1).trim();
    if (paramVal.startsWith('"') && paramVal.endsWith('"') && paramVal.length >= 2) {
      paramVal = paramVal.slice(1, -1);
    }
    params.set(key, paramVal);
  }

  return { name, params, value };
}

function findUnquotedColon(line: string): number {
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ":" && !inQuotes) {
      return i;
    }
  }
  return -1;
}

function splitUnquotedSemicolons(text: string): ReadonlyArray<string> {
  const out: Array<string> = [];
  let inQuotes = false;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ";" && !inQuotes) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

function resolveValidTimeZone(candidate: string | undefined): string | null {
  const trimmed = candidate?.trim() ?? "";
  if (trimmed.length === 0) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

function getZonedParts(
  epochMs: number,
  timeZone: string,
): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(epochMs);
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
  const first = getZonedParts(targetUtc, timeZone);
  const firstAsUtc = Date.UTC(
    first.year,
    first.month - 1,
    first.day,
    first.hour,
    first.minute,
    first.second,
    0,
  );
  let candidateMs = targetUtc - (firstAsUtc - targetUtc);
  const secondParts = getZonedParts(candidateMs, timeZone);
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

function parseIcsDateTimeValue(
  rawValue: string,
  params: ReadonlyMap<string, string>,
  defaultTimeZone: string,
): ParsedDateTime | null {
  const trimmed = rawValue.trim();
  const valueParam = params.get("VALUE")?.toUpperCase();
  const dateOnlyMatch = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number.parseInt(dateOnlyMatch[1]!, 10);
    const month = Number.parseInt(dateOnlyMatch[2]!, 10);
    const day = Number.parseInt(dateOnlyMatch[3]!, 10);
    return {
      epochMs: Date.UTC(year, month - 1, day, 0, 0, 0, 0),
      allDay: true,
      isUtc: true,
      timeZone: null,
      year,
      month,
      day,
      hour: 0,
      minute: 0,
      second: 0,
    };
  }

  const dateTimeMatch = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i.exec(trimmed);
  if (!dateTimeMatch) {
    return null;
  }
  const year = Number.parseInt(dateTimeMatch[1]!, 10);
  const month = Number.parseInt(dateTimeMatch[2]!, 10);
  const day = Number.parseInt(dateTimeMatch[3]!, 10);
  const hour = Number.parseInt(dateTimeMatch[4]!, 10);
  const minute = Number.parseInt(dateTimeMatch[5]!, 10);
  const second = Number.parseInt(dateTimeMatch[6]!, 10);
  const isUtc = dateTimeMatch[7]?.toUpperCase() === "Z";
  const allDay = valueParam === "DATE";

  if (isUtc) {
    return {
      epochMs: Date.UTC(year, month - 1, day, hour, minute, second, 0),
      allDay,
      isUtc: true,
      timeZone: null,
      year,
      month,
      day,
      hour,
      minute,
      second,
    };
  }

  const tzidRaw = params.get("TZID");
  const resolvedTz =
    tzidRaw !== undefined
      ? (resolveValidTimeZone(tzidRaw) ?? "UTC")
      : (resolveValidTimeZone(defaultTimeZone) ?? "UTC");
  const epochMs = zonedWallClockToEpochMs(year, month, day, hour, minute, second, resolvedTz);

  return {
    epochMs,
    allDay,
    isUtc: false,
    timeZone: resolvedTz,
    year,
    month,
    day,
    hour,
    minute,
    second,
  };
}

function parseIcsDurationMs(raw: string): number | null {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(
    raw.trim(),
  );
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const weeks = match[2] ? Number.parseInt(match[2], 10) : 0;
  const days = match[3] ? Number.parseInt(match[3], 10) : 0;
  const hours = match[4] ? Number.parseInt(match[4], 10) : 0;
  const minutes = match[5] ? Number.parseInt(match[5], 10) : 0;
  const seconds = match[6] ? Number.parseInt(match[6], 10) : 0;
  const totalMs =
    ((weeks * 7 + days) * 86_400 + hours * 3_600 + minutes * 60 + seconds) * 1000 * sign;
  return Number.isFinite(totalMs) ? totalMs : null;
}

function civilDateToEpochMs(
  year: number,
  month: number,
  day: number,
  start: ParsedDateTime,
): number {
  if (start.allDay || start.isUtc || start.timeZone === null) {
    return Date.UTC(year, month - 1, day, start.hour, start.minute, start.second, 0);
  }
  return zonedWallClockToEpochMs(
    year,
    month,
    day,
    start.hour,
    start.minute,
    start.second,
    start.timeZone,
  );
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

function addDaysToCivil(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { readonly year: number; readonly month: number; readonly day: number } {
  return civilFromDays(daysFromCivil(year, month, day) + deltaDays);
}

function daysInMonth(year: number, month: number): number {
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return daysFromCivil(nextYear, nextMonth, 1) - daysFromCivil(year, month, 1);
}

function weekdayOfCivil(year: number, month: number, day: number): number {
  return (((daysFromCivil(year, month, day) + 4) % 7) + 7) % 7;
}

function expandRruleStartTimes(
  start: ParsedDateTime,
  durationMs: number,
  rruleRaw: string,
  windowStartMs: number,
  windowEndMs: number,
  defaultTimeZone: string,
): ReadonlyArray<number> {
  const parts = new Map<string, string>();
  for (const segment of rruleRaw.split(";")) {
    const eq = segment.indexOf("=");
    if (eq <= 0) continue;
    parts.set(segment.slice(0, eq).trim().toUpperCase(), segment.slice(eq + 1).trim());
  }

  const freq = parts.get("FREQ")?.toUpperCase();
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY") {
    return start.epochMs + durationMs >= windowStartMs && start.epochMs <= windowEndMs
      ? [start.epochMs]
      : [];
  }

  const intervalParsed = Number.parseInt(parts.get("INTERVAL") ?? "1", 10);
  const interval = Number.isInteger(intervalParsed) && intervalParsed >= 1 ? intervalParsed : 1;

  const countRaw = parts.get("COUNT");
  const countParsed = countRaw !== undefined ? Number.parseInt(countRaw, 10) : null;
  const maxCount =
    countParsed !== null && Number.isInteger(countParsed) && countParsed >= 1
      ? Math.min(countParsed, MAX_RRULE_INSTANCES)
      : null;

  let untilMs: number | null = null;
  const untilRaw = parts.get("UNTIL");
  if (untilRaw !== undefined) {
    const parsedUntil = parseIcsDateTimeValue(untilRaw, new Map(), defaultTimeZone);
    if (parsedUntil !== null) {
      untilMs = parsedUntil.allDay ? parsedUntil.epochMs + MS_PER_DAY - 1 : parsedUntil.epochMs;
    }
  }

  const byDayRaw = parts.get("BYDAY");
  const byDays: ReadonlyArray<number> = byDayRaw
    ? Array.from(
        new Set(
          byDayRaw
            .split(",")
            .map((token) => WEEKDAY_TO_NUM[token.trim().slice(-2).toUpperCase()])
            .filter((num): num is number => num !== undefined),
        ),
      ).sort((a, b) => a - b)
    : [];

  const matchedStarts: Array<number> = [];
  let totalOccurrences = 0;

  const considerCandidate = (candidateMs: number): "continue" | "stop" => {
    if (candidateMs < start.epochMs) {
      return "continue";
    }
    if (untilMs !== null && candidateMs > untilMs) {
      return "stop";
    }
    if (candidateMs > windowEndMs) {
      return "stop";
    }
    totalOccurrences += 1;
    if (maxCount !== null && totalOccurrences > maxCount) {
      return "stop";
    }
    if (candidateMs + durationMs >= windowStartMs) {
      matchedStarts.push(candidateMs);
      if (matchedStarts.length >= MAX_RRULE_INSTANCES) {
        return "stop";
      }
    }
    if (maxCount !== null && totalOccurrences >= maxCount) {
      return "stop";
    }
    return "continue";
  };

  if (freq === "DAILY") {
    let civil = { year: start.year, month: start.month, day: start.day };
    for (let iter = 0; iter < MAX_RRULE_ITERATIONS; iter += 1) {
      const candidateMs = civilDateToEpochMs(civil.year, civil.month, civil.day, start);
      if (considerCandidate(candidateMs) === "stop") break;
      civil = addDaysToCivil(civil.year, civil.month, civil.day, interval);
    }
    return matchedStarts;
  }

  if (freq === "WEEKLY") {
    const startWeekday = weekdayOfCivil(start.year, start.month, start.day);
    const targetWeekdays = byDays.length > 0 ? byDays : [startWeekday];
    const weekStartCivil = addDaysToCivil(start.year, start.month, start.day, -startWeekday);

    for (let weekIdx = 0; weekIdx < MAX_RRULE_ITERATIONS; weekIdx += 1) {
      const baseWeek = addDaysToCivil(
        weekStartCivil.year,
        weekStartCivil.month,
        weekStartCivil.day,
        weekIdx * interval * 7,
      );
      let shouldStop = false;
      for (const weekday of targetWeekdays) {
        const dayCivil = addDaysToCivil(baseWeek.year, baseWeek.month, baseWeek.day, weekday);
        const candidateMs = civilDateToEpochMs(dayCivil.year, dayCivil.month, dayCivil.day, start);
        if (considerCandidate(candidateMs) === "stop") {
          shouldStop = true;
          break;
        }
      }
      if (shouldStop) break;
    }
    return matchedStarts;
  }

  // FREQ=MONTHLY
  for (let monthOffset = 0; monthOffset < MAX_RRULE_ITERATIONS; monthOffset += 1) {
    const totalMonths = start.month - 1 + monthOffset * interval;
    const targetYear = start.year + Math.floor(totalMonths / 12);
    const targetMonth = (totalMonths % 12) + 1;
    if (start.day <= daysInMonth(targetYear, targetMonth)) {
      const candidateMs = civilDateToEpochMs(targetYear, targetMonth, start.day, start);
      if (considerCandidate(candidateMs) === "stop") break;
    } else {
      const monthProbeMs = civilDateToEpochMs(targetYear, targetMonth, 1, start);
      if ((untilMs !== null && monthProbeMs > untilMs) || monthProbeMs > windowEndMs) {
        break;
      }
    }
  }

  return matchedStarts;
}

export function parseIcsCalendar(
  rawIcs: string,
  options: ParseIcsOptions,
): ReadonlyArray<ParsedIcsEvent> {
  const byteLength = utf8Encoder.encode(rawIcs).byteLength;
  if (byteLength > MAX_ICS_BYTES) {
    throw new Error(`ICS payload exceeds maximum allowed size (${MAX_ICS_BYTES} bytes).`);
  }

  const defaultTimeZone =
    resolveValidTimeZone(options.defaultTimeZone) ??
    Intl.DateTimeFormat().resolvedOptions().timeZone;
  const lines = unfoldIcsLines(rawIcs);
  const results: Array<ParsedIcsEvent> = [];

  let currentEvent: RawVEvent | null = null;
  let nestedDepth = 0;
  let fallbackUidCounter = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) continue;

    if (/^BEGIN:VEVENT$/i.test(trimmed)) {
      currentEvent = {
        uid: "",
        summary: "",
        description: "",
        location: "",
      };
      nestedDepth = 0;
      continue;
    }

    if (currentEvent === null) continue;

    if (/^BEGIN:/i.test(trimmed)) {
      nestedDepth += 1;
      continue;
    }

    if (/^END:VEVENT$/i.test(trimmed)) {
      if (currentEvent.dtstart !== undefined) {
        const parsedStart = parseIcsDateTimeValue(
          currentEvent.dtstart.value,
          currentEvent.dtstart.params,
          defaultTimeZone,
        );
        if (parsedStart !== null) {
          let durationMs: number;
          if (currentEvent.dtend !== undefined) {
            const parsedEnd = parseIcsDateTimeValue(
              currentEvent.dtend.value,
              currentEvent.dtend.params,
              defaultTimeZone,
            );
            durationMs =
              parsedEnd !== null
                ? Math.max(0, parsedEnd.epochMs - parsedStart.epochMs)
                : parsedStart.allDay
                  ? MS_PER_DAY
                  : 0;
          } else if (currentEvent.durationMs !== undefined) {
            durationMs = Math.max(0, currentEvent.durationMs);
          } else {
            durationMs = parsedStart.allDay ? MS_PER_DAY : 0;
          }

          fallbackUidCounter += 1;
          const uid =
            currentEvent.uid.trim().length > 0
              ? currentEvent.uid.trim()
              : `ics-event-${fallbackUidCounter}`;
          const title = currentEvent.summary.trim() || "(Untitled event)";
          const starts = currentEvent.rrule
            ? expandRruleStartTimes(
                parsedStart,
                durationMs,
                currentEvent.rrule,
                options.windowStartMs,
                options.windowEndMs,
                defaultTimeZone,
              )
            : parsedStart.epochMs + durationMs >= options.windowStartMs &&
                parsedStart.epochMs <= options.windowEndMs
              ? [parsedStart.epochMs]
              : [];

          for (const startMs of starts) {
            const endMs = startMs + durationMs;
            results.push({
              uid,
              title,
              description: currentEvent.description,
              location: currentEvent.location,
              startAt: DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(startMs))),
              endAt: DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(endMs))),
              startMs,
              endMs,
              allDay: parsedStart.allDay,
            });
          }
        }
      }
      currentEvent = null;
      nestedDepth = 0;
      continue;
    }

    if (/^END:/i.test(trimmed)) {
      nestedDepth = Math.max(0, nestedDepth - 1);
      continue;
    }

    if (nestedDepth > 0) continue;

    const prop = parseContentLine(rawLine);
    if (prop === null) continue;

    switch (prop.name) {
      case "UID":
        currentEvent.uid = unescapeIcsText(prop.value);
        break;
      case "SUMMARY":
        currentEvent.summary = unescapeIcsText(prop.value);
        break;
      case "DESCRIPTION":
        currentEvent.description = unescapeIcsText(prop.value);
        break;
      case "LOCATION":
        currentEvent.location = unescapeIcsText(prop.value);
        break;
      case "DTSTART":
        currentEvent.dtstart = prop;
        break;
      case "DTEND":
        currentEvent.dtend = prop;
        break;
      case "DURATION": {
        const parsedDuration = parseIcsDurationMs(prop.value);
        if (parsedDuration !== null) {
          currentEvent.durationMs = parsedDuration;
        }
        break;
      }
      case "RRULE":
        currentEvent.rrule = prop.value.trim();
        break;
      default:
        break;
    }
  }

  return results.sort((a, b) => a.startMs - b.startMs);
}
