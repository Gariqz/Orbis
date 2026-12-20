import { UsageDay } from "@t3tools/contracts";
import {
  COST_BUDGET_EXCEEDED_CODE,
  evaluateCostBudget,
  formatCostBudgetBlockMessage,
} from "@t3tools/shared/costBudgets";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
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

export interface CostBudgetDispatchInput {
  readonly overrideCostBudget?: boolean | undefined;
}

export class CostBudgetGuard extends Context.Service<
  CostBudgetGuard,
  {
    readonly checkDispatch: (
      input?: CostBudgetDispatchInput,
    ) => Effect.Effect<void, CostBudgetExceededError>;
    readonly invalidateCache: Effect.Effect<void>;
    readonly startMilestoneSubscriber: Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/workspace/CostBudgetGuard") {}

export const checkCostBudgetBeforeLaunch = Effect.fn("CostBudgetGuard.checkCostBudgetBeforeLaunch")(
  function* (input?: CostBudgetDispatchInput): Effect.fn.Return<void, CostBudgetExceededError> {
    const guard = yield* Effect.serviceOption(CostBudgetGuard);
    if (Option.isNone(guard)) {
      return;
    }
    yield* guard.value.checkDispatch(input);
  },
);

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const usageService = yield* UsageService.UsageService;
  const milestoneHubOpt = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);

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
            Effect.logWarning("CostBudgetGuard failed to read usage summary; failing closed", {
              cause,
            }).pipe(Effect.as(null)),
          ),
        );
      if (summary === null) {
        return yield* new CostBudgetExceededError({
          message: `Monthly cost budget could not be verified against hard limit ($${costBudget.monthlyHardLimitUsd.toFixed(2)}). Dispatch blocked because enforceHardLimit is enabled; retry with override or disable hard limit enforcement. [${COST_BUDGET_EXCEEDED_CODE}]`,
          spentUsd: 0,
          hardLimitUsd: costBudget.monthlyHardLimitUsd,
        });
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

  const startMilestoneSubscriber: CostBudgetGuard["Service"]["startMilestoneSubscriber"] =
    Effect.gen(function* () {
      if (Option.isNone(milestoneHubOpt)) {
        return;
      }
      const events = yield* milestoneHubOpt.value.subscribe({ types: ["thread.run_settled"] });
      yield* events.pipe(
        Stream.runForEach(() => invalidateCache),
        Effect.forkScoped,
      );
    }).pipe(Effect.withSpan("CostBudgetGuard.startMilestoneSubscriber"));

  return CostBudgetGuard.of({
    checkDispatch,
    invalidateCache,
    startMilestoneSubscriber,
  });
});

export const layer = Layer.effect(CostBudgetGuard, make);
