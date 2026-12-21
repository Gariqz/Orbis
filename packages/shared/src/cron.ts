// @effect-diagnostics globalDate:off -- Pure zero-dependency cron parser uses native Date and Intl.DateTimeFormat.
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// 4 leap-year days covers Feb 29 -> next Feb 29 across a full 4-year cycle plus TZ margin.
const MAX_SEARCH_MS = 4 * 366 * DAY_MS;

const CRON_ALIASES: Readonly<Record<string, string>> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
};

const MONTH_NAMES: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const WEEKDAY_NAMES_MAP: Readonly<Record<string, number>> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export interface ParsedCronExpression {
  readonly source: string;
  readonly normalized: string;
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly daysOfMonth: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly daysOfWeek: ReadonlySet<number>;
  readonly dayOfMonthWildcard: boolean;
  readonly dayOfWeekWildcard: boolean;
}

type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

interface FieldSpec {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly wildcardEnd: number;
  readonly names?: Readonly<Record<string, number>> | undefined;
  readonly normalize?: ((value: number) => number) | undefined;
}

const MINUTE_SPEC: FieldSpec = {
  label: "minute",
  min: 0,
  max: 59,
  wildcardEnd: 59,
};

const HOUR_SPEC: FieldSpec = {
  label: "hour",
  min: 0,
  max: 23,
  wildcardEnd: 23,
};

const DOM_SPEC: FieldSpec = {
  label: "day-of-month",
  min: 1,
  max: 31,
  wildcardEnd: 31,
};

const MONTH_SPEC: FieldSpec = {
  label: "month",
  min: 1,
  max: 12,
  wildcardEnd: 12,
  names: MONTH_NAMES,
};

const DOW_SPEC: FieldSpec = {
  label: "day-of-week",
  min: 0,
  max: 7,
  wildcardEnd: 6,
  names: WEEKDAY_NAMES_MAP,
  normalize: (value) => (value === 7 ? 0 : value),
};

function parseAtom(token: string, spec: FieldSpec): ParseResult<number> {
  if (token.length === 0) {
    return { ok: false, error: `Empty value in ${spec.label} field.` };
  }
  const lower = token.toLowerCase();
  if (spec.names !== undefined && lower in spec.names) {
    return { ok: true, value: spec.names[lower]! };
  }
  if (!/^\d+$/.test(token)) {
    return { ok: false, error: `Invalid token "${token}" in ${spec.label} field.` };
  }
  const num = Number(token);
  if (!Number.isSafeInteger(num) || num < spec.min || num > spec.max) {
    return {
      ok: false,
      error: `Value ${token} out of range [${spec.min}..${spec.max}] in ${spec.label} field.`,
    };
  }
  return { ok: true, value: num };
}

function parseField(
  raw: string,
  spec: FieldSpec,
): ParseResult<{ readonly values: ReadonlySet<number>; readonly wildcard: boolean }> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: `Empty ${spec.label} field.` };
  }

  const values = new Set<number>();
  const addValue = (v: number) => {
    values.add(spec.normalize ? spec.normalize(v) : v);
  };

  if (trimmed === "*") {
    for (let v = spec.min; v <= spec.wildcardEnd; v += 1) {
      addValue(v);
    }
    return { ok: true, value: { values, wildcard: true } };
  }

  const items = trimmed.split(",");
  for (const item of items) {
    if (item.length === 0) {
      return { ok: false, error: `Malformed list "${trimmed}" in ${spec.label} field.` };
    }
    const slashParts = item.split("/");
    if (slashParts.length > 2) {
      return { ok: false, error: `Invalid step syntax "${item}" in ${spec.label} field.` };
    }

    let step = 1;
    if (slashParts.length === 2) {
      const stepToken = slashParts[1]!;
      if (!/^\d+$/.test(stepToken)) {
        return { ok: false, error: `Invalid step "${stepToken}" in ${spec.label} field.` };
      }
      step = Number(stepToken);
      if (!Number.isSafeInteger(step) || step < 1) {
        return {
          ok: false,
          error: `Step must be >= 1 in ${spec.label} field (got "${stepToken}").`,
        };
      }
    }

    const base = slashParts[0]!;
    if (base === "*") {
      for (let v = spec.min; v <= spec.wildcardEnd; v += step) {
        addValue(v);
      }
      continue;
    }

    if (base.includes("-")) {
      const rangeParts = base.split("-");
      if (rangeParts.length !== 2) {
        return { ok: false, error: `Invalid range "${base}" in ${spec.label} field.` };
      }
      const start = parseAtom(rangeParts[0]!, spec);
      if (!start.ok) return start;
      const end = parseAtom(rangeParts[1]!, spec);
      if (!end.ok) return end;
      if (start.value > end.value) {
        return {
          ok: false,
          error: `Inverted range "${base}" (${start.value} > ${end.value}) in ${spec.label} field.`,
        };
      }
      for (let v = start.value; v <= end.value; v += step) {
        addValue(v);
      }
      continue;
    }

    const single = parseAtom(base, spec);
    if (!single.ok) return single;
    if (slashParts.length === 2) {
      const end = Math.max(single.value, spec.wildcardEnd);
      for (let v = single.value; v <= end; v += step) {
        addValue(v);
      }
    } else {
      addValue(single.value);
    }
  }

  return { ok: true, value: { values, wildcard: false } };
}

export function parseCronExpression(expr: string): ParseResult<ParsedCronExpression> {
  const source = expr.trim();
  if (source.length === 0) {
    return { ok: false, error: "Cron expression cannot be empty." };
  }

  let normalized = source;
  if (source.startsWith("@")) {
    const alias = CRON_ALIASES[source.toLowerCase()];
    if (alias === undefined) {
      return { ok: false, error: `Unknown cron alias "${source}".` };
    }
    normalized = alias;
  }

  const fields = normalized.split(/\s+/);
  if (fields.length !== 5) {
    return {
      ok: false,
      error: `Expected 5 cron fields (minute hour day-of-month month day-of-week), got ${fields.length}.`,
    };
  }

  const minute = parseField(fields[0]!, MINUTE_SPEC);
  if (!minute.ok) return minute;
  const hour = parseField(fields[1]!, HOUR_SPEC);
  if (!hour.ok) return hour;
  const dom = parseField(fields[2]!, DOM_SPEC);
  if (!dom.ok) return dom;
  const month = parseField(fields[3]!, MONTH_SPEC);
  if (!month.ok) return month;
  const dow = parseField(fields[4]!, DOW_SPEC);
  if (!dow.ok) return dow;

  return {
    ok: true,
    value: {
      source,
      normalized,
      minutes: minute.value.values,
      hours: hour.value.values,
      daysOfMonth: dom.value.values,
      months: month.value.values,
      daysOfWeek: dow.value.values,
      dayOfMonthWildcard: dom.value.wildcard,
      dayOfWeekWildcard: dow.value.wildcard,
    },
  };
}

export function validateCronExpression(expr: string): string | null {
  const parsed = parseCronExpression(expr);
  return parsed.ok ? null : parsed.error;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function sortedValues(set: ReadonlySet<number>): ReadonlyArray<number> {
  return [...set].sort((a, b) => a - b);
}

function detectStep(values: ReadonlyArray<number>, min: number, max: number): number | null {
  if (values.length < 2 || values[0] !== min) return null;
  const step = values[1]! - values[0]!;
  if (step <= 1) return null;
  let expected = min;
  for (const value of values) {
    if (value !== expected) return null;
    expected += step;
  }
  return expected > max ? step : null;
}

export function describeCronExpression(expr: string): string {
  const trimmed = expr.trim();
  const parsedResult = parseCronExpression(expr);
  if (!parsedResult.ok) return trimmed || expr;

  const p = parsedResult.value;
  const allMinutes = p.minutes.size === 60;
  const allHours = p.hours.size === 24;
  const allMonths = p.months.size === 12;

  if (allMonths && p.dayOfMonthWildcard && p.dayOfWeekWildcard) {
    if (allMinutes && allHours) return "Every minute";

    if (allHours) {
      const mins = sortedValues(p.minutes);
      const minStep = detectStep(mins, 0, 59);
      if (minStep !== null) {
        return `Every ${minStep} minutes`;
      }
      if (mins.length === 1) {
        return mins[0] === 0 ? "Every hour" : `Hourly at :${pad2(mins[0]!)}`;
      }
    }

    if (p.minutes.size === 1 && p.minutes.has(0)) {
      const hrs = sortedValues(p.hours);
      const hourStep = detectStep(hrs, 0, 23);
      if (hourStep !== null) {
        return `Every ${hourStep} hours`;
      }
    }
  }

  if (allMonths && p.minutes.size === 1 && p.hours.size === 1) {
    const minute = sortedValues(p.minutes)[0]!;
    const hour = sortedValues(p.hours)[0]!;
    const time = `${pad2(hour)}:${pad2(minute)}`;

    if (p.dayOfMonthWildcard && p.dayOfWeekWildcard) {
      return `Daily at ${time}`;
    }

    if (p.dayOfMonthWildcard && !p.dayOfWeekWildcard) {
      const dows = sortedValues(p.daysOfWeek);
      if (dows.length === 7) return `Daily at ${time}`;
      if (dows.length === 5 && dows.every((d, i) => d === i + 1)) {
        return `Weekdays at ${time}`;
      }
      if (dows.length === 2 && dows[0] === 0 && dows[1] === 6) {
        return `Weekends at ${time}`;
      }
      if (dows.length === 1) {
        return `Weekly ${WEEKDAY_LABELS[dows[0]!]} at ${time}`;
      }
      return `${dows.map((d) => WEEKDAY_LABELS[d]).join(", ")} at ${time}`;
    }

    if (!p.dayOfMonthWildcard && p.dayOfWeekWildcard && p.daysOfMonth.size === 1) {
      const dom = sortedValues(p.daysOfMonth)[0]!;
      return `Monthly on day ${dom} at ${time}`;
    }
  }

  return trimmed;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const cached = formatterCache.get(timeZone);
  if (cached !== undefined) return cached;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    if (formatterCache.size >= 64) {
      const oldest = formatterCache.keys().next().value;
      if (oldest !== undefined) formatterCache.delete(oldest);
    }
    formatterCache.set(timeZone, formatter);
    return formatter;
  } catch {
    return null;
  }
}

interface WallParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly weekday: number;
}

function getWallParts(utcMs: number, formatter: Intl.DateTimeFormat | null): WallParts {
  if (formatter === null) {
    const date = new Date(utcMs);
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      weekday: date.getUTCDay(),
    };
  }

  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  for (const part of formatter.formatToParts(new Date(utcMs))) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
  }
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, hour, minute, weekday };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dayMatches(parsed: ParsedCronExpression, day: number, weekday: number): boolean {
  const domMatch = parsed.daysOfMonth.has(day);
  const dowMatch = parsed.daysOfWeek.has(weekday);
  if (parsed.dayOfMonthWildcard && parsed.dayOfWeekWildcard) return true;
  if (parsed.dayOfMonthWildcard) return dowMatch;
  if (parsed.dayOfWeekWildcard) return domMatch;
  return domMatch || dowMatch;
}

function advanceDayStep(hour: number, minute: number): number {
  if (hour < 22) {
    return (22 - hour) * HOUR_MS - minute * MINUTE_MS;
  }
  return (60 - minute) * MINUTE_MS;
}

export function nextCronOccurrence(
  expr: string,
  fromUtcMs: number,
  timeZone?: string,
): number | null {
  if (!Number.isFinite(fromUtcMs)) return null;
  const parsedResult = parseCronExpression(expr);
  if (!parsedResult.ok) return null;
  const parsed = parsedResult.value;

  const resolvedZone = timeZone?.trim();
  const formatter =
    resolvedZone === undefined || resolvedZone === "" || resolvedZone === "UTC"
      ? null
      : getDateTimeFormatter(resolvedZone);
  if (
    resolvedZone !== undefined &&
    resolvedZone !== "" &&
    resolvedZone !== "UTC" &&
    formatter === null
  ) {
    return null;
  }

  let t = Math.floor(fromUtcMs / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  const limitMs = t + MAX_SEARCH_MS;

  while (t <= limitMs) {
    const w = getWallParts(t, formatter);

    if (!parsed.months.has(w.month)) {
      const daysLeft = daysInMonth(w.year, w.month) - w.day;
      t += daysLeft >= 2 ? (daysLeft - 1) * DAY_MS : advanceDayStep(w.hour, w.minute);
      continue;
    }

    if (!dayMatches(parsed, w.day, w.weekday)) {
      t += advanceDayStep(w.hour, w.minute);
      continue;
    }

    if (!parsed.hours.has(w.hour)) {
      t += (60 - w.minute) * MINUTE_MS;
      continue;
    }

    if (!parsed.minutes.has(w.minute)) {
      t += MINUTE_MS;
      continue;
    }

    return t;
  }

  return null;
}

export function previewNextCronRuns(
  expr: string,
  count = 5,
  fromUtcMs = Date.now(),
  timeZone?: string,
): ReadonlyArray<number> {
  if (!Number.isFinite(count) || count <= 0) return [];
  const limit = Math.floor(count);
  const runs: Array<number> = [];
  let cursor = fromUtcMs;
  for (let i = 0; i < limit; i += 1) {
    const next = nextCronOccurrence(expr, cursor, timeZone);
    if (next === null) break;
    runs.push(next);
    cursor = next;
  }
  return runs;
}
