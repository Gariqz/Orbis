import { UsageDay } from "@t3tools/contracts";
import { evaluateCostBudget, formatCostBudgetBlockMessage } from "@t3tools/shared/costBudgets";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../serverSettings.ts";
import * as UsageService from "../usage/UsageService.ts";

const CACHE_TTL_MS = 30_000;

interface CachedMonthlySpend {
  readonly monthKey: string;
  readonly spentUsd: number;
  readonly cachedAtMs: number;
}

function resolveLocalMonthWindow(nowMs: number): {
  readonly timeZone: string;
  readonly monthKey: string;
  readonly sinceDay: UsageDay;
  readonly untilDay: UsageDay;
} {
  let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    timeZone = "UTC";
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }

  const untilDay = format.format(nowMs);
  const monthKey = untilDay.slice(0, 7);
  return {
    timeZone,
    monthKey,
    sinceDay: UsageDay.make(`${monthKey}-01`),
    untilDay: UsageDay.make(untilDay),
  };
}

export class CostBudgetExceededError extends Schema.TaggedError<CostBudgetExceededError>()(
  "CostBudgetExceededError",
  {
    message: Schema.String,
    spentUsd: Schema.Number,
    hardLimitUsd: Schema.Number,
  },
) {}

export class CostBudgetGuard extends Context.Service<
  CostBudgetGuard,
  {
    readonly checkDispatch: (input?: {
      readonly overrideCostBudget?: boolean | undefined;
    }) => Effect.Effect<void, CostBudgetExceededError>;
    readonly invalidateCache: Effect.Effect<void>;
  }
>()("t3/workspace/CostBudgetGuard") {}

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const usageService = yield* UsageService.UsageService;

  let cachedSpend: CachedMonthlySpend | null = null;

  const checkDispatch: CostBudgetGuard["Service"]["checkDispatch"] = Effect.fn(
    "CostBudgetGuard.checkDispatch",
  )(function* (input) {
    if (input?.overrideCostBudget === true) {
      return;
    }

    const settings = yield* serverSettings.getSettings.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("CostBudgetGuard failed to read server settings; failing open", {
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
    if (settings === null) {
      return;
    }

    const costBudget = settings.costBudget;
    if (
      !costBudget.enabled ||
      !costBudget.enforceHardLimit ||
      costBudget.monthlyHardLimitUsd === null
    ) {
      return;
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const { timeZone, monthKey, sinceDay, untilDay } = resolveLocalMonthWindow(nowMs);

    let spentUsd: number;
    if (
      cachedSpend !== null &&
      cachedSpend.monthKey === monthKey &&
      nowMs - cachedSpend.cachedAtMs >= 0 &&
      nowMs - cachedSpend.cachedAtMs < CACHE_TTL_MS
    ) {
      spentUsd = cachedSpend.spentUsd;
    } else {
      const summary = yield* usageService
        .readSummary({
          timeZone,
          sinceDay,
          untilDay,
          provisional: true,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("CostBudgetGuard failed to read usage summary; failing open", {
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
      if (summary === null) {
        return;
      }
      spentUsd = summary.buckets.reduce((sum, bucket) => sum + bucket.costUsd, 0);
      cachedSpend = {
        monthKey,
        spentUsd,
        cachedAtMs: nowMs,
      };
    }

    const evaluation = evaluateCostBudget({
      spentUsd,
      config: costBudget,
    });
    if (evaluation.status === "exceeded") {
      return yield* new CostBudgetExceededError({
        message: formatCostBudgetBlockMessage(evaluation),
        spentUsd: evaluation.spentUsd,
        hardLimitUsd: evaluation.hardLimitUsd ?? 0,
      });
    }
  });

  const invalidateCache: CostBudgetGuard["Service"]["invalidateCache"] = Effect.sync(() => {
    cachedSpend = null;
  });

  return CostBudgetGuard.of({
    checkDispatch,
    invalidateCache,
  });
});

export const layer = Layer.effect(CostBudgetGuard, make);
