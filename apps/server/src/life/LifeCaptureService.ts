import {
  LifeCaptureError,
  LifeCaptureId,
  ProjectId,
  ScheduledTaskId,
  TrimmedNonEmptyString,
  type LifeCaptureAddInput,
  type LifeCaptureAddResult,
  type LifeCaptureCategoryTotal,
  type LifeCaptureCurrencyTotal,
  type LifeCaptureEntry,
  type LifeCaptureKind,
  type LifeCaptureListInput,
  type LifeCaptureListResult,
  type LifeCaptureMoveInput,
  type LifeCaptureMoveResult,
  type LifeCapturePeriod,
  type LifeCaptureRecapInput,
  type LifeCaptureRecapResult,
  type LifeCaptureSource,
  type LifeCaptureUndoInput,
  type LifeCaptureUndoResult,
  type PrivacyAuditSource,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { isResolvedPathInsideRoot } from "../../../../packages/shared/src/autonomyPolicy.ts";
import {
  classifyLifeCaptureHeuristically,
  extractCommitments,
  extractReceiptSnap,
  formatObsidianDailyBullet,
  formatObsidianLedgerRow,
  matchKnownProject,
  type LearnedLifeCaptureRule,
} from "@t3tools/shared/lifeCaptureParser";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as PrivacyFirewallService from "../privacy/PrivacyFirewallService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";

const LIFE_CAPTURE_ID_MARKER_PREFIX = "<!-- orbis-life:";
const LIFE_CAPTURE_ID_MARKER_SUFFIX = " -->";

const CaptureDbRow = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  raw_text: Schema.String,
  amount: Schema.NullOr(Schema.Number),
  currency: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.String),
  project_name: Schema.NullOr(Schema.String),
  due_at: Schema.NullOr(Schema.String),
  obsidian_path: Schema.String,
  confidence: Schema.Number,
  source: Schema.String,
  scheduled_task_id: Schema.NullOr(Schema.String),
  undone_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
});

const RuleDbRow = Schema.Struct({
  id: Schema.String,
  pattern: Schema.String,
  target_kind: Schema.String,
  target_project_name: Schema.NullOr(Schema.String),
  target_category: Schema.NullOr(Schema.String),
});

const CurrencyTotalDbRow = Schema.Struct({
  currency: Schema.String,
  income: Schema.Number,
  expense: Schema.Number,
  count: Schema.Number,
});

const CategoryTotalDbRow = Schema.Struct({
  category: Schema.String,
  currency: Schema.String,
  total: Schema.Number,
  count: Schema.Number,
});

const decodeCaptureDbRows = Schema.decodeUnknownEffect(Schema.Array(CaptureDbRow));
const decodeRuleDbRows = Schema.decodeUnknownEffect(Schema.Array(RuleDbRow));
const decodeCurrencyTotalDbRows = Schema.decodeUnknownEffect(Schema.Array(CurrencyTotalDbRow));
const decodeCategoryTotalDbRows = Schema.decodeUnknownEffect(Schema.Array(CategoryTotalDbRow));

const decodeKind = Schema.decodeUnknownSync(
  Schema.Literals([
    "expense",
    "income",
    "schedule",
    "job_update",
    "idea",
    "decision",
    "journal",
    "unsorted",
  ]),
);

const decodeSource = Schema.decodeUnknownSync(
  Schema.Literals([
    "whatsapp",
    "telegram",
    "discord",
    "slack",
    "http_voice",
    "http_text",
    "web",
    "mobile",
    "mcp",
  ]),
);

export interface LifeCaptureServiceTestOptions {
  readonly scheduledTasks?: ScheduledTaskService.ScheduledTaskService["Service"];
  readonly projectStore?: ProjectStore.ProjectStoreV2["Service"];
}

export class LifeCaptureService extends Context.Service<
  LifeCaptureService,
  {
    readonly capture: (
      input: LifeCaptureAddInput,
    ) => Effect.Effect<LifeCaptureAddResult, LifeCaptureError>;
    readonly recap: (
      input: LifeCaptureRecapInput,
    ) => Effect.Effect<LifeCaptureRecapResult, LifeCaptureError>;
    readonly list: (
      input: LifeCaptureListInput,
    ) => Effect.Effect<LifeCaptureListResult, LifeCaptureError>;
    readonly undo: (
      input: LifeCaptureUndoInput,
    ) => Effect.Effect<LifeCaptureUndoResult, LifeCaptureError>;
    readonly move: (
      input: LifeCaptureMoveInput,
    ) => Effect.Effect<LifeCaptureMoveResult, LifeCaptureError>;
  }
>()("t3/life/LifeCaptureService") {}

function toPrivacyAuditSource(source: LifeCaptureSource): PrivacyAuditSource {
  switch (source) {
    case "whatsapp":
    case "telegram":
    case "discord":
    case "slack":
    case "http_voice":
    case "http_text":
      return source;
    case "web":
    case "mobile":
    case "mcp":
      return "life_capture";
  }
}

const isLifeCaptureError = Schema.is(LifeCaptureError);

function toLifeCaptureError(fallback: string, cause: unknown): LifeCaptureError {
  if (isLifeCaptureError(cause)) return cause;
  return new LifeCaptureError({ message: fallback, cause });
}

function rowToEntry(row: typeof CaptureDbRow.Type): LifeCaptureEntry {
  return {
    id: LifeCaptureId.make(row.id),
    kind: decodeKind(row.kind),
    title: row.title,
    rawText: row.raw_text,
    amount: row.amount,
    currency: row.currency,
    category: row.category,
    projectName: row.project_name,
    dueAt: row.due_at,
    obsidianPath: row.obsidian_path,
    confidence: row.confidence,
    source: decodeSource(row.source),
    scheduledTaskId: row.scheduled_task_id,
    undoneAt: row.undone_at,
    createdAt: row.created_at,
  };
}

function resolveTimeZone(timeZone?: string): string {
  const candidate = timeZone?.trim() ?? "";
  if (candidate.length > 0) {
    try {
      return new Intl.DateTimeFormat("en-US", { timeZone: candidate }).resolvedOptions().timeZone;
    } catch {
      // Fall back to host local timezone when configured zone is invalid.
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function getZonedParts(epochMs: number, timeZone: string): ZonedParts {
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
  ms: number,
  timeZone: string,
): number {
  const targetUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const first = getZonedParts(targetUtc, timeZone);
  const firstAsUtc = Date.UTC(
    first.year,
    first.month - 1,
    first.day,
    first.hour,
    first.minute,
    first.second,
    ms,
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
    ms,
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

function localDateStrings(
  epochMs: number,
  timeZone: string,
): {
  readonly yearMonth: string;
  readonly date: string;
} {
  const parts = getZonedParts(epochMs, timeZone);
  const year = String(parts.year).padStart(4, "0");
  const month = padTwo(parts.month);
  const day = padTwo(parts.day);
  return {
    yearMonth: `${year}-${month}`,
    date: `${year}-${month}-${day}`,
  };
}

function epochMsToUtcIso(epochMs: number): string {
  return DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(epochMs)));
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

function computeRecapDateRange(
  period: LifeCapturePeriod,
  nowMs: number,
  timeZone: string,
): { readonly dateFrom: string; readonly dateTo: string } {
  const parts = getZonedParts(nowMs, timeZone);
  const endOfTodayMs = zonedWallClockToEpochMs(
    parts.year,
    parts.month,
    parts.day,
    23,
    59,
    59,
    999,
    timeZone,
  );
  if (period === "all") {
    return {
      dateFrom: "1970-01-01T00:00:00.000Z",
      dateTo: epochMsToUtcIso(Math.max(endOfTodayMs, nowMs)),
    };
  }
  let startCivil: { readonly year: number; readonly month: number; readonly day: number } = {
    year: parts.year,
    month: parts.month,
    day: parts.day,
  };
  if (period === "week") {
    const weekdaySun0 = (((daysFromCivil(parts.year, parts.month, parts.day) + 4) % 7) + 7) % 7;
    const daysSinceMonday = (weekdaySun0 + 6) % 7;
    startCivil = civilFromDays(daysFromCivil(parts.year, parts.month, parts.day) - daysSinceMonday);
  } else if (period === "month") {
    startCivil = { year: parts.year, month: parts.month, day: 1 };
  }
  const startMs = zonedWallClockToEpochMs(
    startCivil.year,
    startCivil.month,
    startCivil.day,
    0,
    0,
    0,
    0,
    timeZone,
  );
  return {
    dateFrom: epochMsToUtcIso(startMs),
    dateTo: epochMsToUtcIso(endOfTodayMs),
  };
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function assertSafeProjectName(
  projectName: string | null,
): Effect.Effect<string | null, LifeCaptureError> {
  if (projectName === null) return Effect.succeed(null);
  const trimmed = projectName.trim();
  if (trimmed.length === 0) return Effect.succeed(null);
  if (
    trimmed.includes("\0") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..")
  ) {
    return Effect.fail(
      new LifeCaptureError({
        message: `Project name "${projectName}" contains unsafe path segments.`,
      }),
    );
  }
  return Effect.succeed(trimmed);
}

function destinationPathsForCapture(input: {
  readonly kind: LifeCaptureKind;
  readonly projectName: string | null;
  readonly ledgerYearMonth: string;
  readonly scheduleYearMonth: string;
  readonly dailyDate: string;
}): {
  readonly primaryPath: string;
  readonly dailyPath: string | null;
  readonly useDailyBullet: boolean;
} {
  const dailyPath = `Daily/${input.dailyDate}.md`;
  switch (input.kind) {
    case "expense":
    case "income":
      return {
        primaryPath: `Finance/Ledger/${input.ledgerYearMonth}.md`,
        dailyPath,
        useDailyBullet: false,
      };
    case "schedule":
      return {
        primaryPath: `Schedule/${input.scheduleYearMonth}.md`,
        dailyPath,
        useDailyBullet: true,
      };
    case "job_update":
      if (input.projectName !== null) {
        return {
          // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches Obsidian vault filename convention.
          primaryPath: `Projects/${input.projectName}/${input.projectName} — Current Work.md`,
          dailyPath,
          useDailyBullet: false,
        };
      }
      return {
        primaryPath: dailyPath,
        dailyPath: null,
        useDailyBullet: true,
      };
    case "decision":
      if (input.projectName !== null) {
        return {
          // oxlint-disable-next-line t3code/no-em-dash-copy -- Matches Obsidian vault filename convention.
          primaryPath: `Projects/${input.projectName}/${input.projectName} — Decisions.md`,
          dailyPath: null,
          useDailyBullet: false,
        };
      }
      return {
        primaryPath: dailyPath,
        dailyPath: null,
        useDailyBullet: true,
      };
    case "idea":
      return {
        primaryPath: "Ideas/Inbox.md",
        dailyPath: null,
        useDailyBullet: false,
      };
    case "journal":
      return {
        primaryPath: dailyPath,
        dailyPath: null,
        useDailyBullet: true,
      };
    case "unsorted":
      return {
        primaryPath: "Inbox/Unsorted.md",
        dailyPath: null,
        useDailyBullet: false,
      };
  }
}

function initialHeaderForObsidianFile(relativePath: string): string {
  if (relativePath.startsWith("Finance/Ledger/") && relativePath.endsWith(".md")) {
    const month = relativePath.slice("Finance/Ledger/".length, -".md".length);
    return [
      "---",
      "type: finance-ledger",
      `month: ${month}`,
      "---",
      "",
      `# Finance Ledger (${month})`,
      "",
      "| Date | Kind | Title | Amount | Currency | Category | Project |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      "",
      "## Entries",
      "",
    ].join("\n");
  }
  if (relativePath.startsWith("Schedule/") && relativePath.endsWith(".md")) {
    const month = relativePath.slice("Schedule/".length, -".md".length);
    return `---\ntype: schedule\nmonth: ${month}\n---\n\n# Schedule (${month})\n\n`;
  }
  if (relativePath.startsWith("Daily/") && relativePath.endsWith(".md")) {
    const date = relativePath.slice("Daily/".length, -".md".length);
    return `---\ntype: daily-note\ndate: ${date}\n---\n\n# Daily Note (${date})\n\n## Captures\n\n`;
  }
  if (relativePath === "Ideas/Inbox.md") {
    return "# Ideas Inbox\n\n";
  }
  if (relativePath === "Inbox/Unsorted.md") {
    return "# Unsorted Inbox\n\n";
  }
  const baseName = relativePath.split("/").at(-1)?.replace(/\.md$/u, "") ?? "Notes";
  return `# ${baseName}\n\n`;
}

function markerForId(id: string): string {
  return `${LIFE_CAPTURE_ID_MARKER_PREFIX}${id}${LIFE_CAPTURE_ID_MARKER_SUFFIX}`;
}

const RULE_STOPWORDS = new Set([
  "catat",
  "catatin",
  "simpan",
  "simpanin",
  "inget",
  "ingetin",
  "ingatkan",
  "tolong",
  "beli",
  "bayar",
  "makan",
  "minum",
  "uang",
  "dana",
  "di",
  "ke",
  "dari",
  "yang",
  "dan",
  "atau",
  "untuk",
  "dengan",
  "pada",
  "ini",
  "itu",
  "rp",
  "idr",
  "usd",
  "eur",
  "sgd",
  "the",
  "for",
  "and",
  "with",
  "from",
  "into",
  "today",
  "tomorrow",
  "besok",
  "lusa",
  "hari",
  "log",
  "track",
]);

function deriveLearnedRulePattern(rawText: string, title: string): string {
  const source = rawText.trim() || title.trim();
  const tokens = source
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]+/gu, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(
      (token) =>
        token.length >= 3 &&
        !/^\d+(?:[.,]\d+)?(?:k|rb|ribu|jt|juta)?$/i.test(token) &&
        !RULE_STOPWORDS.has(token),
    );
  if (tokens.length >= 2) {
    return `${tokens[0]} ${tokens[1]}`;
  }
  if (tokens.length === 1) {
    return tokens[0]!;
  }
  const fallback = title.trim().toLowerCase().slice(0, 60);
  return fallback || "capture";
}

function formatCaptureSummary(input: {
  readonly id: string;
  readonly kind: LifeCaptureKind;
  readonly title: string;
  readonly amount: number | null;
  readonly currency: string | null;
  readonly dueAt: string | null;
  readonly obsidianPath: string;
  readonly createdReminderId: string | null;
}): string {
  const parts: Array<string> = [`[${input.kind}] ${input.title}`];
  if (input.amount !== null) {
    parts.push(`${input.amount} ${input.currency ?? ""}`.trim());
  }
  if (input.dueAt !== null) {
    parts.push(`due ${input.dueAt}`);
  }
  parts.push(input.obsidianPath.length > 0 ? `-> ${input.obsidianPath}` : "(SQLite only)");
  if (input.createdReminderId !== null) {
    parts.push(`reminder ${input.createdReminderId}`);
  }
  parts.push(`id:${input.id}`);
  return parts.join(" | ");
}

function buildRecapMarkdownSummary(recap: Omit<LifeCaptureRecapResult, "markdownSummary">): string {
  const lines: Array<string> = [
    `## Life Recap (${recap.period})`,
    `Range: \`${recap.dateFrom}\` to \`${recap.dateTo}\``,
    "",
  ];
  if (recap.totalsByCurrency.length > 0) {
    lines.push("### Cashflow by Currency");
    for (const total of recap.totalsByCurrency) {
      lines.push(
        `- **${total.currency}**: income ${total.income}, expense ${total.expense}, net ${total.net} (${total.count} entries)`,
      );
    }
    lines.push("");
  } else {
    lines.push("### Cashflow by Currency", "- No income or expense entries in range.", "");
  }
  if (recap.topExpenseCategories.length > 0) {
    lines.push("### Top Expense Categories");
    for (const cat of recap.topExpenseCategories) {
      lines.push(`- **${cat.category}** (${cat.currency}): ${cat.total} (${cat.count})`);
    }
    lines.push("");
  }
  if (recap.upcomingSchedules.length > 0) {
    lines.push("### Upcoming Schedules");
    for (const item of recap.upcomingSchedules) {
      lines.push(`- ${item.title} (${item.dueAt ?? "unscheduled"})`);
    }
    lines.push("");
  }
  lines.push(`### Recent Entries (${recap.recentEntries.length})`);
  for (const item of recap.recentEntries.slice(0, 10)) {
    const amountSuffix =
      item.amount !== null ? ` (${item.amount} ${item.currency ?? ""}`.trimEnd() + ")" : "";
    lines.push(`- [${item.kind}] ${item.title}${amountSuffix} (\`${item.id}\`)`);
  }
  return lines.join("\n");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderLifeRecapChartHtml(recap: LifeCaptureRecapResult): string {
  const maxMoney = Math.max(
    1,
    ...recap.totalsByCurrency.flatMap((row) => [row.income, row.expense]),
  );
  const barRows = recap.totalsByCurrency
    .map((row, idx) => {
      const y = 24 + idx * 54;
      const incomeW = Math.round((row.income / maxMoney) * 260);
      const expenseW = Math.round((row.expense / maxMoney) * 260);
      return [
        `<text x="12" y="${y}" font-size="12" font-weight="600" fill="#e2e8f0">${escapeHtml(row.currency)}</text>`,
        `<rect x="70" y="${y - 12}" width="${incomeW}" height="14" rx="3" fill="#22c55e" />`,
        `<text x="${76 + incomeW}" y="${y - 1}" font-size="11" fill="#bbf7d0">+${row.income}</text>`,
        `<rect x="70" y="${y + 6}" width="${expenseW}" height="14" rx="3" fill="#ef4444" />`,
        `<text x="${76 + expenseW}" y="${y + 17}" font-size="11" fill="#fecaca">-${row.expense}</text>`,
      ].join("");
    })
    .join("");
  const svgHeight = Math.max(80, 32 + recap.totalsByCurrency.length * 54);
  const categoryItems = recap.topExpenseCategories
    .map(
      (cat) =>
        `<li><strong>${escapeHtml(cat.category)}</strong> (${escapeHtml(cat.currency)}): ${cat.total} (${cat.count})</li>`,
    )
    .join("");
  const scheduleItems = recap.upcomingSchedules
    .map(
      (item) => `<li>${escapeHtml(item.title)} <span>${escapeHtml(item.dueAt ?? "")}</span></li>`,
    )
    .join("");

  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    `<title>Life Recap (${escapeHtml(recap.period)})</title>`,
    "<style>",
    "body{font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:24px;}",
    ".card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:16px;margin-bottom:16px;}",
    "h1,h2{margin:0 0 12px;font-size:16px;}",
    "ul{margin:0;padding-left:18px;line-height:1.6;}",
    "</style>",
    "</head>",
    "<body>",
    `<div class="card"><h1>Life Recap (${escapeHtml(recap.period)})</h1><p>${escapeHtml(recap.dateFrom)} &rarr; ${escapeHtml(recap.dateTo)}</p>`,
    `<svg viewBox="0 0 460 ${svgHeight}" width="100%" height="${svgHeight}" role="img" aria-label="Cashflow summary">${barRows}</svg></div>`,
    `<div class="card"><h2>Top Expense Categories</h2><ul>${categoryItems || "<li>None</li>"}</ul></div>`,
    `<div class="card"><h2>Upcoming Schedules</h2><ul>${scheduleItems || "<li>None</li>"}</ul></div>`,
    "</body>",
    "</html>",
  ].join("");
}

const makeLayer = (options?: LifeCaptureServiceTestOptions) =>
  Layer.effect(
    LifeCaptureService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const secureRandom = yield* SecureRandom.SecureRandom;
      const maybeScheduledTasks = yield* Effect.serviceOption(
        ScheduledTaskService.ScheduledTaskService,
      );
      const maybeProjectStore = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);

      const getScheduledTasks = () =>
        Effect.serviceOption(ScheduledTaskService.ScheduledTaskService).pipe(
          Effect.map(
            (liveOpt) =>
              options?.scheduledTasks ??
              Option.getOrUndefined(liveOpt) ??
              Option.getOrUndefined(maybeScheduledTasks),
          ),
        );

      const getProjectStore = () =>
        Effect.serviceOption(ProjectStore.ProjectStoreV2).pipe(
          Effect.map(
            (liveOpt) =>
              options?.projectStore ??
              Option.getOrUndefined(liveOpt) ??
              Option.getOrUndefined(maybeProjectStore),
          ),
        );

      const checkVaultRoot = Effect.fn("LifeCaptureService.checkVaultRoot")(function* (
        rawPath: string,
      ): Effect.fn.Return<string | null> {
        const trimmed = rawPath.trim();
        if (trimmed.length === 0) return null;
        const resolved = path.resolve(trimmed);
        const info = yield* fs.lstat(resolved).pipe(Effect.orElseSucceed(() => null));
        if (info === null || info.type !== "Directory") {
          return null;
        }
        return resolved;
      });

      const resolveVaultWritePath = Effect.fn("LifeCaptureService.resolveVaultWritePath")(
        function* (
          vaultRoot: string,
          relativePath: string,
        ): Effect.fn.Return<string, LifeCaptureError> {
          const normalized = relativePath.trim().replace(/\\/g, "/");
          if (
            normalized.length === 0 ||
            relativePath.includes("\0") ||
            /^[a-zA-Z]:/.test(normalized) ||
            normalized.startsWith("/")
          ) {
            return yield* new LifeCaptureError({
              message: `Obsidian path "${relativePath}" is outside the vault boundary.`,
            });
          }
          const resolvedRoot = path.resolve(vaultRoot);
          const resolvedTarget = path.resolve(resolvedRoot, normalized);
          if (!isResolvedPathInsideRoot(resolvedTarget, resolvedRoot, { allowEqual: false })) {
            return yield* new LifeCaptureError({
              message: `Obsidian path "${relativePath}" escapes the Obsidian vault.`,
            });
          }
          const segments = normalized.split("/").filter(Boolean);
          let cursor = resolvedRoot;
          for (const segment of segments) {
            if (segment === "." || segment === "..") {
              return yield* new LifeCaptureError({
                message: `Obsidian path "${relativePath}" contains invalid traversal segments.`,
              });
            }
            cursor = path.join(cursor, segment);
            const info = yield* fs.lstat(cursor).pipe(Effect.orElseSucceed(() => null));
            if (info !== null && info.type === "SymbolicLink") {
              return yield* new LifeCaptureError({
                message: `Obsidian path "${relativePath}" cannot target a symbolic link.`,
              });
            }
          }
          return resolvedTarget;
        },
      );

      const discoverKnownProjects = Effect.fn("LifeCaptureService.discoverKnownProjects")(
        function* (vaultRoot: string | null): Effect.fn.Return<ReadonlyArray<string>> {
          if (vaultRoot === null) return [];
          const projectsDir = path.join(vaultRoot, "Projects");
          const dirInfo = yield* fs.stat(projectsDir).pipe(Effect.orElseSucceed(() => null));
          if (dirInfo === null || dirInfo.type !== "Directory") {
            return [];
          }
          const entries = yield* fs
            .readDirectory(projectsDir)
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
          const projects: Array<string> = [];
          for (const entry of entries) {
            if (entry.startsWith(".")) continue;
            const info = yield* fs
              .stat(path.join(projectsDir, entry))
              .pipe(Effect.orElseSucceed(() => null));
            if (info !== null && info.type === "Directory") {
              projects.push(entry);
            }
          }
          return projects.sort();
        },
      );

      const loadLearnedRules = Effect.fn("LifeCaptureService.loadLearnedRules")(function* () {
        const raw = yield* sql`
          SELECT id, pattern, target_kind, target_project_name, target_category
          FROM life_capture_rules
          ORDER BY hit_count DESC, updated_at DESC
        `.pipe(NodeSqliteClient.readOnly);
        const rows = yield* decodeRuleDbRows(raw);
        return rows.map((row): LearnedLifeCaptureRule => ({
          id: row.id,
          pattern: row.pattern,
          targetKind: decodeKind(row.target_kind),
          targetProjectName: row.target_project_name,
          targetCategory: row.target_category,
        }));
      });

      const appendObsidianLine = Effect.fn("LifeCaptureService.appendObsidianLine")(function* (
        vaultRoot: string,
        relativePath: string,
        line: string,
      ): Effect.fn.Return<void, LifeCaptureError> {
        const absPath = yield* resolveVaultWritePath(vaultRoot, relativePath);
        const existing = yield* fs.readFileString(absPath).pipe(Effect.orElseSucceed(() => null));
        const base =
          existing === null
            ? initialHeaderForObsidianFile(relativePath)
            : existing.endsWith("\n") || existing.length === 0
              ? existing
              : `${existing}\n`;
        const nextContents = `${base}${line}\n`;
        yield* writeFileStringAtomically({
          filePath: absPath,
          contents: nextContents,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError((cause) =>
            toLifeCaptureError(`Failed to write Obsidian note at ${relativePath}.`, cause),
          ),
        );
      });

      const removeObsidianLineById = Effect.fn("LifeCaptureService.removeObsidianLineById")(
        function* (
          vaultRoot: string,
          relativePath: string,
          captureId: string,
        ): Effect.fn.Return<boolean, LifeCaptureError> {
          if (relativePath.trim().length === 0) return false;
          const absPath = yield* resolveVaultWritePath(vaultRoot, relativePath);
          const existing = yield* fs.readFileString(absPath).pipe(Effect.orElseSucceed(() => null));
          if (existing === null) return false;
          const marker = markerForId(captureId);
          if (!existing.includes(marker)) return false;
          const trailingNewline = existing.endsWith("\n");
          const kept = existing.split("\n").filter((line) => !line.includes(marker));
          const rebuilt = kept.join("\n") + (trailingNewline && kept.at(-1) !== "" ? "\n" : "");
          yield* writeFileStringAtomically({
            filePath: absPath,
            contents: rebuilt,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError((cause) =>
              toLifeCaptureError(`Failed to update Obsidian note at ${relativePath}.`, cause),
            ),
          );
          return true;
        },
      );

      const resolveReminderProjectId = Effect.fn("LifeCaptureService.resolveReminderProjectId")(
        function* (defaultProjectId: ProjectId | null): Effect.fn.Return<ProjectId | null> {
          if (defaultProjectId !== null) return defaultProjectId;
          const projectStore = yield* getProjectStore();
          if (projectStore === undefined) return null;
          const projects = yield* projectStore.list().pipe(Effect.orElseSucceed(() => []));
          return projects[0]?.projectId ?? null;
        },
      );

      const capture: LifeCaptureService["Service"]["capture"] = Effect.fn(
        "LifeCaptureService.capture",
      )(function* (input) {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) => toLifeCaptureError("Failed to read server settings.", cause)),
        );
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const createdAt = epochMsToUtcIso(nowMs);
        const timeZone = resolveTimeZone(input.timeZone || settings.lifeCapture.timeZone);
        const vaultRoot = yield* checkVaultRoot(settings.projectMemory.obsidianVaultPath);
        const knownProjects = yield* discoverKnownProjects(vaultRoot);
        const learnedRules = yield* loadLearnedRules().pipe(
          Effect.mapError((cause) =>
            toLifeCaptureError("Failed to load life capture rules.", cause),
          ),
        );

        const explicitHint = yield* assertSafeProjectName(input.projectHint ?? null);
        const currencyOverride = input.currencyOverride?.trim().toUpperCase();
        const defaultCurrency =
          currencyOverride && currencyOverride.length > 0
            ? currencyOverride
            : settings.lifeCapture.defaultCurrency;

        const source: LifeCaptureSource = input.source ?? "web";
        const privacyOpt = yield* Effect.serviceOption(
          PrivacyFirewallService.PrivacyFirewallService,
        );
        let scrubbedText: string;
        if (Option.isSome(privacyOpt)) {
          const scrubbedResult = yield* privacyOpt.value
            .scrubAndEvaluate({
              source: toPrivacyAuditSource(source),
              text: input.text,
              isSelfChannel: true,
            })
            .pipe(
              Effect.mapError((cause) =>
                toLifeCaptureError("Failed to scrub life capture content.", cause),
              ),
            );
          scrubbedText = scrubbedResult.scrubbedText;
        } else {
          const strict = settings.privacyFirewall?.strictPiiScrubbing ?? true;
          const enabled = settings.privacyFirewall?.enabled ?? true;
          scrubbedText = enabled
            ? scrubSensitiveContent(input.text, { strict }).scrubbedText
            : input.text;
        }

        const classified = classifyLifeCaptureHeuristically({
          text: scrubbedText,
          nowMs,
          defaultCurrency,
          timeZone,
          knownProjects,
          learnedRules,
        });

        let resolvedProjectName: string | null = classified.projectName;
        if (explicitHint !== null) {
          resolvedProjectName = matchKnownProject(explicitHint, knownProjects) ?? explicitHint;
        }
        resolvedProjectName = yield* assertSafeProjectName(resolvedProjectName);

        let resolvedKind = classified.kind;
        let resolvedTitle = classified.title;
        let resolvedAmount = classified.amount;
        let resolvedCurrency = classified.currency;
        let resolvedCategory = classified.category;
        let resolvedDueAt = classified.dueAt;
        let resolvedConfidence = classified.confidence;

        const receiptSnap = extractReceiptSnap(scrubbedText, defaultCurrency);
        if (receiptSnap !== null) {
          if (receiptSnap.isReceipt && receiptSnap.amount !== null) {
            resolvedKind = "expense";
            resolvedAmount = receiptSnap.amount;
            if (!(currencyOverride && currencyOverride.length > 0)) {
              resolvedCurrency = receiptSnap.currency ?? resolvedCurrency;
            }
            resolvedCategory = receiptSnap.category ?? resolvedCategory;
            if (receiptSnap.merchant !== null) {
              resolvedTitle = receiptSnap.merchant;
            }
            resolvedConfidence = Math.max(resolvedConfidence, 0.88);
          } else if (receiptSnap.isWhiteboard && resolvedKind === "unsorted") {
            resolvedKind = resolvedProjectName !== null ? "job_update" : "idea";
            resolvedConfidence = Math.max(resolvedConfidence, 0.78);
          }
        }

        const commitments = extractCommitments(scrubbedText, nowMs, timeZone);
        const commitmentWithDue = commitments.find((item) => item.dueAtIso !== null);
        if (resolvedDueAt === null && commitmentWithDue?.dueAtIso !== undefined) {
          resolvedDueAt = commitmentWithDue.dueAtIso;
        }
        if (resolvedKind === "unsorted" && commitmentWithDue !== undefined) {
          resolvedKind = "schedule";
          resolvedConfidence = Math.max(resolvedConfidence, commitmentWithDue.confidence);
        }

        const amount = resolvedAmount;
        const currency =
          amount !== null
            ? currencyOverride && currencyOverride.length > 0
              ? currencyOverride
              : (resolvedCurrency ?? defaultCurrency)
            : null;

        let dueAtIso: string | null = null;
        let dueEpochMs: number | null = null;
        if (resolvedDueAt !== null) {
          const parsedDue = DateTime.make(resolvedDueAt);
          if (Option.isSome(parsedDue)) {
            dueEpochMs = DateTime.toEpochMillis(parsedDue.value);
            dueAtIso = epochMsToUtcIso(dueEpochMs);
          } else {
            dueAtIso = resolvedDueAt;
          }
        }

        const uuid = yield* secureRandom
          .uuidV4()
          .pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to generate life capture id.", cause),
            ),
          );
        const id = LifeCaptureId.make(`lc_${uuid.replace(/-/g, "").slice(0, 12)}`);

        const nowLocal = localDateStrings(nowMs, timeZone);
        const scheduleLocal =
          dueEpochMs !== null ? localDateStrings(dueEpochMs, timeZone) : nowLocal;
        const routing = destinationPathsForCapture({
          kind: resolvedKind,
          projectName: resolvedProjectName,
          ledgerYearMonth: nowLocal.yearMonth,
          scheduleYearMonth: scheduleLocal.yearMonth,
          dailyDate: nowLocal.date,
        });

        let obsidianPath = "";
        if (vaultRoot !== null) {
          const obsidianEntry = {
            id,
            kind: resolvedKind,
            title: resolvedTitle,
            amount,
            currency,
            category: resolvedCategory,
            projectName: resolvedProjectName,
            dueAt: dueAtIso,
            createdAt: `${nowLocal.date}T00:00:00Z`,
          };
          const primaryLine = routing.useDailyBullet
            ? formatObsidianDailyBullet(obsidianEntry)
            : formatObsidianLedgerRow(obsidianEntry);
          yield* appendObsidianLine(vaultRoot, routing.primaryPath, primaryLine);
          if (routing.dailyPath !== null && routing.dailyPath !== routing.primaryPath) {
            yield* appendObsidianLine(
              vaultRoot,
              routing.dailyPath,
              formatObsidianDailyBullet(obsidianEntry),
            );
          }
          obsidianPath = routing.primaryPath;
        }

        let createdReminderId: string | null = null;
        if (
          (resolvedKind === "schedule" || commitmentWithDue !== undefined) &&
          settings.lifeCapture.autoCreateReminders &&
          dueAtIso !== null &&
          dueEpochMs !== null &&
          dueEpochMs > nowMs
        ) {
          const scheduledTasks = yield* getScheduledTasks();
          const projectId =
            scheduledTasks !== undefined
              ? yield* resolveReminderProjectId(settings.messagingGateways.defaultProjectId)
              : null;
          if (scheduledTasks !== undefined && projectId !== null) {
            const reminderResult = yield* scheduledTasks
              .upsert({
                title: TrimmedNonEmptyString.make(resolvedTitle.slice(0, 120)),
                prompt: TrimmedNonEmptyString.make(
                  `Reminder: ${resolvedTitle}${resolvedProjectName ? ` (${resolvedProjectName})` : ""}`,
                ),
                enabled: true,
                schedule: {
                  type: "once",
                  runAt: TrimmedNonEmptyString.make(dueAtIso),
                },
                projectId,
                threadId: null,
                threadMode: "new_thread",
                workspaceStrategy: { type: "root" },
                modelSelection: settings.textGenerationModelSelection,
                runtimeMode: "approval-required",
                interactionMode: "default",
                createdBy: "user",
                creationSource: "server",
              })
              .pipe(
                Effect.map((res) => res.task.id as string),
                Effect.catch((error) =>
                  Effect.logWarning("Failed to auto-create reminder for life capture", {
                    captureId: id,
                    error: error.message,
                  }).pipe(Effect.as(null)),
                ),
              );
            createdReminderId = reminderResult;
          }
        }

        yield* sql`
          INSERT INTO life_captures (
            id,
            kind,
            title,
            raw_text,
            amount,
            currency,
            category,
            project_name,
            due_at,
            obsidian_path,
            confidence,
            source,
            scheduled_task_id,
            undone_at,
            created_at
          )
          VALUES (
            ${id},
            ${resolvedKind},
            ${resolvedTitle},
            ${scrubbedText},
            ${amount},
            ${currency},
            ${resolvedCategory},
            ${resolvedProjectName},
            ${dueAtIso},
            ${obsidianPath},
            ${resolvedConfidence},
            ${source},
            ${createdReminderId},
            ${null},
            ${createdAt}
          )
        `.pipe(
          Effect.mapError((cause) => toLifeCaptureError("Failed to store life capture.", cause)),
        );

        const entry: LifeCaptureEntry = {
          id,
          kind: resolvedKind,
          title: resolvedTitle,
          rawText: scrubbedText,
          amount,
          currency,
          category: resolvedCategory,
          projectName: resolvedProjectName,
          dueAt: dueAtIso,
          obsidianPath,
          confidence: resolvedConfidence,
          source,
          scheduledTaskId: createdReminderId,
          undoneAt: null,
          createdAt,
        };

        return {
          entry,
          createdReminderId,
          summary: formatCaptureSummary({
            id,
            kind: resolvedKind,
            title: resolvedTitle,
            amount,
            currency,
            dueAt: dueAtIso,
            obsidianPath,
            createdReminderId,
          }),
          needsConfirmation: resolvedConfidence < settings.lifeCapture.confidenceThreshold,
        };
      });

      const recap: LifeCaptureService["Service"]["recap"] = Effect.fn("LifeCaptureService.recap")(
        function* (input) {
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to read server settings.", cause),
            ),
          );
          const now = yield* DateTime.now;
          const nowMs = DateTime.toEpochMillis(now);
          const nowIso = epochMsToUtcIso(nowMs);
          const timeZone = resolveTimeZone(settings.lifeCapture.timeZone);
          const defaultCurrency = settings.lifeCapture.defaultCurrency || "IDR";
          const computedRange = computeRecapDateRange(input.period, nowMs, timeZone);
          const dateFrom = input.dateFrom ?? computedRange.dateFrom;
          const dateTo = input.dateTo ?? computedRange.dateTo;

          const baseConditions = [
            sql`undone_at IS NULL`,
            sql`created_at >= ${dateFrom}`,
            sql`created_at <= ${dateTo}`,
            ...(input.kind === undefined ? [] : [sql`kind = ${input.kind}`]),
            ...(input.projectName === undefined ? [] : [sql`project_name = ${input.projectName}`]),
            ...(input.currency === undefined
              ? []
              : [sql`COALESCE(currency, ${defaultCurrency}) = ${input.currency.toUpperCase()}`]),
          ];

          const [rawCurrencyTotals, rawCategoryTotals, rawUpcoming, rawRecent] = yield* Effect.all([
            sql`
                SELECT
                  COALESCE(currency, ${defaultCurrency}) AS currency,
                  COALESCE(SUM(CASE WHEN kind = 'income' THEN amount ELSE 0 END), 0) AS income,
                  COALESCE(SUM(CASE WHEN kind = 'expense' THEN amount ELSE 0 END), 0) AS expense,
                  COUNT(*) AS count
                FROM life_captures
                WHERE ${sql.and([
                  ...baseConditions,
                  sql`kind IN ('income', 'expense')`,
                  sql`amount IS NOT NULL`,
                ])}
                GROUP BY COALESCE(currency, ${defaultCurrency})
                ORDER BY count DESC, currency ASC
              `.pipe(NodeSqliteClient.readOnly),
            sql`
                SELECT
                  COALESCE(category, 'other') AS category,
                  COALESCE(currency, ${defaultCurrency}) AS currency,
                  COALESCE(SUM(amount), 0) AS total,
                  COUNT(*) AS count
                FROM life_captures
                WHERE ${sql.and([
                  ...baseConditions,
                  sql`kind = 'expense'`,
                  sql`amount IS NOT NULL`,
                ])}
                GROUP BY COALESCE(category, 'other'), COALESCE(currency, ${defaultCurrency})
                ORDER BY total DESC, count DESC, category ASC
                LIMIT 10
              `.pipe(NodeSqliteClient.readOnly),
            sql`
                SELECT
                  id, kind, title, raw_text, amount, currency, category, project_name,
                  due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
                FROM life_captures
                WHERE ${sql.and([
                  sql`undone_at IS NULL`,
                  sql`kind = 'schedule'`,
                  sql`due_at IS NOT NULL`,
                  sql`datetime(due_at) >= datetime(${nowIso})`,
                  ...(input.projectName === undefined
                    ? []
                    : [sql`project_name = ${input.projectName}`]),
                ])}
                ORDER BY datetime(due_at) ASC
                LIMIT 20
              `.pipe(NodeSqliteClient.readOnly),
            sql`
                SELECT
                  id, kind, title, raw_text, amount, currency, category, project_name,
                  due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
                FROM life_captures
                WHERE ${sql.and(baseConditions)}
                ORDER BY created_at DESC, rowid DESC
                LIMIT 20
              `.pipe(NodeSqliteClient.readOnly),
          ]).pipe(
            Effect.mapError((cause) => toLifeCaptureError("Failed to query life recap.", cause)),
          );

          const [currencyRows, categoryRows, upcomingRows, recentRows] = yield* Effect.all([
            decodeCurrencyTotalDbRows(rawCurrencyTotals),
            decodeCategoryTotalDbRows(rawCategoryTotals),
            decodeCaptureDbRows(rawUpcoming),
            decodeCaptureDbRows(rawRecent),
          ]).pipe(
            Effect.mapError((cause) => toLifeCaptureError("Failed to decode life recap.", cause)),
          );

          const totalsByCurrency: ReadonlyArray<LifeCaptureCurrencyTotal> = currencyRows.map(
            (row) => {
              const income = roundMoney(row.income);
              const expense = roundMoney(row.expense);
              return {
                currency: row.currency,
                income,
                expense,
                net: roundMoney(income - expense),
                count: Math.trunc(row.count),
              };
            },
          );

          const topExpenseCategories: ReadonlyArray<LifeCaptureCategoryTotal> = categoryRows.map(
            (row) => ({
              category: row.category,
              currency: row.currency,
              total: roundMoney(row.total),
              count: Math.trunc(row.count),
            }),
          );

          const upcomingSchedules = upcomingRows.map(rowToEntry);
          const recentEntries = recentRows.map(rowToEntry);

          const partial = {
            period: input.period,
            dateFrom,
            dateTo,
            totalsByCurrency,
            topExpenseCategories,
            upcomingSchedules,
            recentEntries,
          };

          return {
            ...partial,
            markdownSummary: buildRecapMarkdownSummary(partial),
          };
        },
      );

      const list: LifeCaptureService["Service"]["list"] = Effect.fn("LifeCaptureService.list")(
        function* (input) {
          const limit = input.limit ?? 50;
          const conditions = [
            ...(input.includeUndone === true ? [] : [sql`undone_at IS NULL`]),
            ...(input.kind === undefined ? [] : [sql`kind = ${input.kind}`]),
            ...(input.projectName === undefined ? [] : [sql`project_name = ${input.projectName}`]),
          ];
          const whereClause = conditions.length > 0 ? sql`WHERE ${sql.and(conditions)}` : sql``;
          const raw = yield* sql`
            SELECT
              id, kind, title, raw_text, amount, currency, category, project_name,
              due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
            FROM life_captures
            ${whereClause}
            ORDER BY created_at DESC, rowid DESC
            LIMIT ${limit}
          `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError((cause) => toLifeCaptureError("Failed to list life captures.", cause)),
          );
          const rows = yield* decodeCaptureDbRows(raw).pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to decode life captures.", cause),
            ),
          );
          return { entries: rows.map(rowToEntry) };
        },
      );

      const undo: LifeCaptureService["Service"]["undo"] = Effect.fn("LifeCaptureService.undo")(
        function* (input) {
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to read server settings.", cause),
            ),
          );
          const raw = yield* (
            input.id !== undefined && input.id.trim().length > 0
              ? sql`
                  SELECT
                    id, kind, title, raw_text, amount, currency, category, project_name,
                    due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
                  FROM life_captures
                  WHERE id = ${input.id.trim()} AND undone_at IS NULL
                  LIMIT 1
                `
              : sql`
                  SELECT
                    id, kind, title, raw_text, amount, currency, category, project_name,
                    due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
                  FROM life_captures
                  WHERE undone_at IS NULL
                  ORDER BY created_at DESC, rowid DESC
                  LIMIT 1
                `
          ).pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to query capture for undo.", cause),
            ),
          );

          const rows = yield* decodeCaptureDbRows(raw).pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to query capture for undo.", cause),
            ),
          );
          const row = rows[0];
          if (row === undefined) {
            return {
              ok: false,
              undoneId: null,
              message:
                input.id !== undefined && input.id.trim().length > 0
                  ? `Active life capture "${input.id.trim()}" not found.`
                  : "No active life capture found to undo.",
            };
          }

          const now = yield* DateTime.now;
          const undoneAt = epochMsToUtcIso(DateTime.toEpochMillis(now));
          yield* sql`
            UPDATE life_captures
            SET undone_at = ${undoneAt}
            WHERE id = ${row.id} AND undone_at IS NULL
          `.pipe(
            Effect.mapError((cause) => toLifeCaptureError("Failed to undo life capture.", cause)),
          );

          const vaultRoot = yield* checkVaultRoot(settings.projectMemory.obsidianVaultPath);
          if (vaultRoot !== null) {
            const timeZone = resolveTimeZone(settings.lifeCapture.timeZone);
            const createdParsed = DateTime.make(row.created_at);
            const localDaily = Option.isSome(createdParsed)
              ? `Daily/${localDateStrings(DateTime.toEpochMillis(createdParsed.value), timeZone).date}.md`
              : null;
            const utcDaily = `Daily/${row.created_at.slice(0, 10)}.md`;
            const candidatePaths = new Set(
              [row.obsidian_path, localDaily, utcDaily].filter(
                (candidate): candidate is string =>
                  candidate !== null && candidate.trim().length > 0,
              ),
            );
            for (const candidatePath of candidatePaths) {
              yield* removeObsidianLineById(vaultRoot, candidatePath, row.id);
            }
          }

          if (row.scheduled_task_id !== null) {
            const scheduledTasks = yield* getScheduledTasks();
            if (scheduledTasks !== undefined) {
              yield* scheduledTasks
                .delete({ id: ScheduledTaskId.make(row.scheduled_task_id) })
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("Failed to delete reminder for undone life capture", {
                      captureId: row.id,
                      scheduledTaskId: row.scheduled_task_id,
                      error: error.message,
                    }),
                  ),
                );
            }
          }

          return {
            ok: true,
            undoneId: row.id,
            message: `Undid [${row.kind}] ${row.title} (${row.id}).`,
          };
        },
      );

      const move: LifeCaptureService["Service"]["move"] = Effect.fn("LifeCaptureService.move")(
        function* (input) {
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to read server settings.", cause),
            ),
          );
          const raw = yield* sql`
            SELECT
              id, kind, title, raw_text, amount, currency, category, project_name,
              due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
            FROM life_captures
            WHERE id = ${input.id} AND undone_at IS NULL
            LIMIT 1
          `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError((cause) => toLifeCaptureError("Failed to load life capture.", cause)),
          );
          const rows = yield* decodeCaptureDbRows(raw).pipe(
            Effect.mapError((cause) => toLifeCaptureError("Failed to decode life capture.", cause)),
          );
          const existing = rows[0];
          if (existing === undefined) {
            return yield* new LifeCaptureError({
              message: `Active life capture "${input.id}" not found.`,
            });
          }

          const nextKind = input.targetKind ?? decodeKind(existing.kind);
          const rawNextProject =
            input.targetProjectName !== undefined ? input.targetProjectName : existing.project_name;
          const nextProjectName = yield* assertSafeProjectName(rawNextProject);
          const nextCategory =
            input.targetCategory !== undefined ? input.targetCategory : existing.category;

          const now = yield* DateTime.now;
          const nowMs = DateTime.toEpochMillis(now);
          const nowIso = epochMsToUtcIso(nowMs);
          const timeZone = resolveTimeZone(settings.lifeCapture.timeZone);
          const createdParsed = DateTime.make(existing.created_at);
          const createdMs = Option.isSome(createdParsed)
            ? DateTime.toEpochMillis(createdParsed.value)
            : nowMs;
          const dueParsed =
            existing.due_at !== null ? DateTime.make(existing.due_at) : Option.none();
          const scheduleMs = Option.isSome(dueParsed)
            ? DateTime.toEpochMillis(dueParsed.value)
            : createdMs;

          const createdLocal = localDateStrings(createdMs, timeZone);
          const scheduleLocal = localDateStrings(scheduleMs, timeZone);
          const routing = destinationPathsForCapture({
            kind: nextKind,
            projectName: nextProjectName,
            ledgerYearMonth: createdLocal.yearMonth,
            scheduleYearMonth: scheduleLocal.yearMonth,
            dailyDate: createdLocal.date,
          });

          const previousObsidianPath = existing.obsidian_path;
          let nextObsidianPath = previousObsidianPath;
          const vaultRoot = yield* checkVaultRoot(settings.projectMemory.obsidianVaultPath);
          if (vaultRoot !== null) {
            const candidateOldPaths = new Set(
              [previousObsidianPath, `Daily/${createdLocal.date}.md`].filter(
                (candidate) => candidate.trim().length > 0,
              ),
            );
            for (const oldPath of candidateOldPaths) {
              yield* removeObsidianLineById(vaultRoot, oldPath, existing.id);
            }
            const obsidianEntry = {
              id: existing.id,
              kind: nextKind,
              title: existing.title,
              amount: existing.amount,
              currency: existing.currency,
              category: nextCategory,
              projectName: nextProjectName,
              dueAt: existing.due_at,
              createdAt: `${createdLocal.date}T00:00:00Z`,
            };
            const primaryLine = routing.useDailyBullet
              ? formatObsidianDailyBullet(obsidianEntry)
              : formatObsidianLedgerRow(obsidianEntry);
            yield* appendObsidianLine(vaultRoot, routing.primaryPath, primaryLine);
            if (routing.dailyPath !== null && routing.dailyPath !== routing.primaryPath) {
              yield* appendObsidianLine(
                vaultRoot,
                routing.dailyPath,
                formatObsidianDailyBullet(obsidianEntry),
              );
            }
            nextObsidianPath = routing.primaryPath;
          }

          yield* sql`
            UPDATE life_captures
            SET
              kind = ${nextKind},
              project_name = ${nextProjectName},
              category = ${nextCategory},
              obsidian_path = ${nextObsidianPath}
            WHERE id = ${existing.id}
          `.pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to update moved life capture.", cause),
            ),
          );

          const pattern = deriveLearnedRulePattern(existing.raw_text, existing.title);
          const existingRuleRaw = yield* sql`
            SELECT id, pattern, target_kind, target_project_name, target_category
            FROM life_capture_rules
            WHERE LOWER(pattern) = LOWER(${pattern})
            LIMIT 1
          `.pipe(
            NodeSqliteClient.readOnly,
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to query learned capture rules.", cause),
            ),
          );
          const existingRules = yield* decodeRuleDbRows(existingRuleRaw).pipe(
            Effect.mapError((cause) =>
              toLifeCaptureError("Failed to query learned capture rules.", cause),
            ),
          );

          if (existingRules[0] !== undefined) {
            yield* sql`
              UPDATE life_capture_rules
              SET
                target_kind = ${nextKind},
                target_project_name = ${nextProjectName},
                target_category = ${nextCategory},
                hit_count = hit_count + 1,
                updated_at = ${nowIso}
              WHERE id = ${existingRules[0].id}
            `.pipe(
              Effect.mapError((cause) =>
                toLifeCaptureError("Failed to update learned capture rule.", cause),
              ),
            );
          } else {
            const ruleUuid = yield* secureRandom
              .uuidV4()
              .pipe(
                Effect.mapError((cause) =>
                  toLifeCaptureError("Failed to generate capture rule id.", cause),
                ),
              );
            yield* sql`
              INSERT INTO life_capture_rules (
                id, pattern, target_kind, target_project_name, target_category, hit_count, updated_at
              )
              VALUES (
                ${`lcr_${ruleUuid.replace(/-/g, "").slice(0, 12)}`},
                ${pattern},
                ${nextKind},
                ${nextProjectName},
                ${nextCategory},
                1,
                ${nowIso}
              )
            `.pipe(
              Effect.mapError((cause) =>
                toLifeCaptureError("Failed to store learned capture rule.", cause),
              ),
            );
          }

          const updatedEntry: LifeCaptureEntry = {
            ...rowToEntry(existing),
            kind: nextKind,
            projectName: nextProjectName,
            category: nextCategory,
            obsidianPath: nextObsidianPath,
          };

          return {
            entry: updatedEntry,
            previousObsidianPath,
            learnedRulePattern: pattern,
          };
        },
      );

      return LifeCaptureService.of({
        capture,
        recap,
        list,
        undo,
        move,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = (options?: LifeCaptureServiceTestOptions) => makeLayer(options);
