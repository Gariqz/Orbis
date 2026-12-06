import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_COST_BUDGET,
  DEFAULT_SERVER_SETTINGS,
  USAGE_CONTRACT_VERSION,
  UsageReadError,
  type CostBudgetConfig,
  type ServerSettings as ServerSettingsValue,
  type UsageSummary,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import { COST_BUDGET_EXCEEDED_CODE } from "@t3tools/shared/costBudgets";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as CostBudgetGuard from "./CostBudgetGuard.ts";

function makeSummary(input: UsageSummaryInput, bucketCosts: readonly number[]): UsageSummary {
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt: "2026-12-06T00:00:00.000Z",
    timeZone: input.timeZone,
    sinceDay: input.sinceDay,
    untilDay: input.untilDay,
    buckets: bucketCosts.map((costUsd, index) => ({
      day: input.untilDay,
      provider: "claude",
      model: `claude-model-${index}`,
      totals: {
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
      },
      costUsd,
      cacheSavingsUsd: 0,
      costSource: "modelPriced",
      records: 1,
      unpricedRecords: 0,
      sessions: 1,
    })),
    sources: [],
    pricing: {
      status: "fresh",
      source: "test",
      fetchedAt: null,
      knownModels: 0,
    },
    scanDurationMs: 1,
  };
}

function makeTestHarness(options: {
  readonly costBudget?: Partial<CostBudgetConfig>;
  readonly readSummaryImpl: (
    input: UsageSummaryInput,
  ) => Effect.Effect<UsageSummary, UsageReadError>;
}) {
  const recordedInputs: Array<UsageSummaryInput> = [];
  const initialSettings: ServerSettingsValue = {
    ...DEFAULT_SERVER_SETTINGS,
    costBudget: {
      ...DEFAULT_COST_BUDGET,
      ...options.costBudget,
    },
  };

  const settingsRef = Ref.makeUnsafe(initialSettings);

  const settingsLayer = Layer.succeed(
    ServerSettings.ServerSettingsService,
    ServerSettings.ServerSettingsService.of({
      start: Effect.void,
      ready: Effect.void,
      getSettings: Ref.get(settingsRef),
      updateSettings: (patch) =>
        Ref.updateAndGet(settingsRef, (current) => ({
          ...current,
          costBudget: patch.costBudget ?? current.costBudget,
        })),
      updateProviderInstance: () => Effect.die("Unexpected provider mutation"),
      updateProjectMcpServer: () => Effect.die("Unexpected MCP server update"),
      withSettingsSnapshot: (use) => Effect.flatMap(Ref.get(settingsRef), use),
      streamChanges: Stream.empty,
      subscribeChanges: Effect.succeed(Stream.empty),
    }),
  );

  const usageLayer = Layer.succeed(
    UsageService.UsageService,
    UsageService.UsageService.of({
      readSummary: (input) =>
        Effect.sync(() => {
          recordedInputs.push(input);
        }).pipe(Effect.andThen(options.readSummaryImpl(input))),
      refreshRates: Effect.die("Unexpected refreshRates call"),
    }),
  );

  const layer = CostBudgetGuard.layer.pipe(
    Layer.provide(Layer.mergeAll(settingsLayer, usageLayer)),
  );

  return { layer, recordedInputs, settingsRef };
}

describe("CostBudgetGuard", () => {
  it.effect("bypasses without invoking UsageService when budget is disabled", () => {
    const { layer, recordedInputs } = makeTestHarness({
      costBudget: {
        enabled: false,
        enforceHardLimit: true,
        monthlyHardLimitUsd: 100,
      },
      readSummaryImpl: () => Effect.die("UsageService should not be called"),
    });

    return Effect.gen(function* () {
      const guard = yield* CostBudgetGuard.CostBudgetGuard;
      yield* guard.checkDispatch();
      expect(recordedInputs).toHaveLength(0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("bypasses without invoking UsageService when enforceHardLimit is false", () => {
    const { layer, recordedInputs } = makeTestHarness({
      costBudget: {
        enabled: true,
        enforceHardLimit: false,
        monthlyHardLimitUsd: 100,
      },
      readSummaryImpl: () => Effect.die("UsageService should not be called"),
    });

    return Effect.gen(function* () {
      const guard = yield* CostBudgetGuard.CostBudgetGuard;
      yield* guard.checkDispatch();
      expect(recordedInputs).toHaveLength(0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("bypasses without invoking UsageService when overrideCostBudget is true", () => {
    const { layer, recordedInputs } = makeTestHarness({
      costBudget: {
        enabled: true,
        enforceHardLimit: true,
        monthlyHardLimitUsd: 10,
      },
      readSummaryImpl: () => Effect.die("UsageService should not be called"),
    });

    return Effect.gen(function* () {
      const guard = yield* CostBudgetGuard.CostBudgetGuard;
      yield* guard.checkDispatch({ overrideCostBudget: true });
      expect(recordedInputs).toHaveLength(0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("allows dispatch when monthly spend is under the hard limit", () => {
    const { layer, recordedInputs } = makeTestHarness({
      costBudget: {
        enabled: true,
        enforceHardLimit: true,
        monthlyHardLimitUsd: 100,
      },
      readSummaryImpl: (input) => Effect.succeed(makeSummary(input, [40, 35.5])),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-06T12:00:00.000Z"));
      const guard = yield* CostBudgetGuard.CostBudgetGuard;
      yield* guard.checkDispatch();

      expect(recordedInputs).toHaveLength(1);
      expect(recordedInputs[0]?.provisional).toBe(true);
      expect(recordedInputs[0]?.sinceDay).toMatch(/^\d{4}-\d{2}-01$/);
      expect(recordedInputs[0]?.untilDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails with CostBudgetExceededError when spend reaches or exceeds the hard cap", () => {
    const { layer } = makeTestHarness({
      costBudget: {
        enabled: true,
        enforceHardLimit: true,
        monthlyHardLimitUsd: 100,
      },
      readSummaryImpl: (input) => Effect.succeed(makeSummary(input, [75, 50])),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-06T12:00:00.000Z"));
      const guard = yield* CostBudgetGuard.CostBudgetGuard;
      const exit = yield* Effect.exit(guard.checkDispatch());

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const failure = exit.cause.reasons[0];
        expect(failure?._tag).toBe("Fail");
        if (failure?._tag === "Fail") {
          expect(failure.error).toBeInstanceOf(CostBudgetGuard.CostBudgetExceededError);
          expect(failure.error.spentUsd).toBe(125);
          expect(failure.error.hardLimitUsd).toBe(100);
          expect(failure.error.message).toContain(`[${COST_BUDGET_EXCEEDED_CODE}]`);
          expect(failure.error.message).toContain("$125.00");
          expect(failure.error.message).toContain("$100.00");
        }
      }
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "caches monthly spend for 30s and refreshes on clock advance, rollover, or invalidateCache",
    () => {
      let currentCosts: readonly number[] = [50];
      const { layer, recordedInputs } = makeTestHarness({
        costBudget: {
          enabled: true,
          enforceHardLimit: true,
          monthlyHardLimitUsd: 100,
        },
        readSummaryImpl: (input) => Effect.succeed(makeSummary(input, currentCosts)),
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-15T12:00:00.000Z"));
        const guard = yield* CostBudgetGuard.CostBudgetGuard;

        yield* guard.checkDispatch();
        expect(recordedInputs).toHaveLength(1);

        currentCosts = [120];
        yield* TestClock.adjust("15 seconds");
        yield* guard.checkDispatch();
        expect(recordedInputs).toHaveLength(1);

        yield* TestClock.adjust("15 seconds");
        const afterTtl = yield* Effect.exit(guard.checkDispatch());
        expect(recordedInputs).toHaveLength(2);
        expect(Exit.isFailure(afterTtl)).toBe(true);

        currentCosts = [20];
        yield* guard.invalidateCache;
        yield* guard.checkDispatch();
        expect(recordedInputs).toHaveLength(3);

        // Month rollover inside the 30s TTL window invalidates the stale month's cache entry.
        yield* TestClock.setTime(Date.parse("2027-01-01T12:00:00.000Z"));
        yield* guard.checkDispatch();
        expect(recordedInputs).toHaveLength(4);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("fails open without caching when UsageService.readSummary fails", () => {
    let shouldFail = true;
    const { layer, recordedInputs } = makeTestHarness({
      costBudget: {
        enabled: true,
        enforceHardLimit: true,
        monthlyHardLimitUsd: 100,
      },
      readSummaryImpl: (input) =>
        shouldFail
          ? Effect.fail(
              new UsageReadError({
                reason: "scanFailed",
                detail: "Transient transcript error",
              }),
            )
          : Effect.succeed(makeSummary(input, [150])),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-06T12:00:00.000Z"));
      const guard = yield* CostBudgetGuard.CostBudgetGuard;

      yield* guard.checkDispatch();
      expect(recordedInputs).toHaveLength(1);

      shouldFail = false;
      const secondExit = yield* Effect.exit(guard.checkDispatch());
      expect(recordedInputs).toHaveLength(2);
      expect(Exit.isFailure(secondExit)).toBe(true);
    }).pipe(Effect.provide(layer));
  });
});
