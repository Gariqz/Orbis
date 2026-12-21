import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import { forkParked, withoutParentSpan } from "../serverActivation.ts";

const DEFAULT_FALLBACK_INTERVAL_MS = 5_000;
const MIN_IMMEDIATE_RETRY_MS = 1_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface SchedulerRegisterOptions {
  readonly nextDueAtMs?: Effect.Effect<number | null>;
  readonly fallbackIntervalMs?: number;
}

interface SchedulerSource {
  readonly run: Effect.Effect<void>;
  readonly nextDueAtMs?: Effect.Effect<number | null>;
  readonly fallbackIntervalMs: number;
}

export class Scheduler extends Context.Service<
  Scheduler,
  {
    readonly register: <E, R>(
      name: string,
      runDueWork: Effect.Effect<void, E, R>,
      options?: SchedulerRegisterOptions,
    ) => Effect.Effect<void, never, R | Scope.Scope>;
    readonly notify: Effect.Effect<void>;
  }
>()("t3/scheduling/Scheduler") {}

const make = Effect.gen(function* () {
  const sources = yield* Ref.make(new Map<symbol, SchedulerSource>());
  const wakeupQueue = yield* Queue.sliding<void>(1);
  let tickRequested = false;

  const notify = Effect.sync(() => {
    tickRequested = true;
  }).pipe(Effect.andThen(Queue.offer(wakeupQueue, undefined)), Effect.asVoid);

  const register: Scheduler["Service"]["register"] = Effect.fnUntraced(function* <E, R>(
    name: string,
    runDueWork: Effect.Effect<void, E, R>,
    options?: SchedulerRegisterOptions,
  ) {
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<R>();
    const permit = yield* Semaphore.make(1);
    const run = runDueWork.pipe(
      withoutParentSpan,
      Effect.provideContext(context),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Scheduler source failed", { source: name, cause }),
      ),
      permit.withPermitsIfAvailable(1),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
    const id = Symbol(name);
    const entry: SchedulerSource = {
      run,
      ...(options?.nextDueAtMs === undefined ? {} : { nextDueAtMs: options.nextDueAtMs }),
      fallbackIntervalMs: options?.fallbackIntervalMs ?? DEFAULT_FALLBACK_INTERVAL_MS,
    };
    yield* Effect.acquireRelease(
      Ref.update(sources, (current) => new Map(current).set(id, entry)).pipe(
        Effect.andThen(Queue.offer(wakeupQueue, undefined)),
      ),
      () =>
        Ref.update(sources, (current) => {
          const next = new Map(current);
          next.delete(id);
          return next;
        }).pipe(Effect.andThen(Queue.offer(wakeupQueue, undefined)), Effect.asVoid),
    );
    // Due work waits for startup recovery, which would cancel runs it started.
    yield* forkParked(run);
  });

  const runAllSources = Ref.get(sources).pipe(
    Effect.flatMap((current) =>
      Effect.forEach(current.values(), (source) => source.run, { discard: true }),
    ),
  );

  const runDueSources = Effect.gen(function* () {
    const current = yield* Ref.get(sources);
    const nowMs = yield* Clock.currentTimeMillis;
    yield* Effect.forEach(
      current.values(),
      (source) =>
        Effect.gen(function* () {
          if (source.nextDueAtMs === undefined) {
            yield* source.run;
            return;
          }
          const dueAtMs = yield* source.nextDueAtMs.pipe(Effect.orElseSucceed(() => null));
          if (dueAtMs !== null && Number.isFinite(dueAtMs) && dueAtMs <= nowMs) {
            yield* source.run;
          }
        }),
      { discard: true },
    );
  });

  const nextSleepMs = Effect.gen(function* () {
    const current = yield* Ref.get(sources);
    if (current.size === 0) return null;
    const nowMs = yield* Clock.currentTimeMillis;
    let earliestDueAtMs = Number.POSITIVE_INFINITY;
    for (const source of current.values()) {
      if (source.nextDueAtMs !== undefined) {
        const dueAtMs = yield* source.nextDueAtMs.pipe(Effect.orElseSucceed(() => null));
        if (dueAtMs !== null && Number.isFinite(dueAtMs)) {
          earliestDueAtMs = Math.min(earliestDueAtMs, dueAtMs);
        }
      } else {
        earliestDueAtMs = Math.min(earliestDueAtMs, nowMs + source.fallbackIntervalMs);
      }
    }
    if (!Number.isFinite(earliestDueAtMs)) return MAX_TIMEOUT_MS;
    const delta = earliestDueAtMs - nowMs;
    return delta <= 0 ? MIN_IMMEDIATE_RETRY_MS : Math.min(MAX_TIMEOUT_MS, delta);
  });

  const loop = Effect.forever(
    Effect.gen(function* () {
      if (tickRequested) {
        tickRequested = false;
        yield* Queue.clear(wakeupQueue);
        yield* runAllSources;
        return;
      }
      const sleepMs = yield* nextSleepMs;
      if (sleepMs === null) {
        yield* Queue.take(wakeupQueue);
        if (tickRequested) {
          tickRequested = false;
          yield* Queue.clear(wakeupQueue);
          yield* runAllSources;
        }
        return;
      }
      const wokenBy = yield* Effect.raceFirst(
        Effect.sleep(Duration.millis(sleepMs)).pipe(Effect.as("timer" as const)),
        Queue.take(wakeupQueue).pipe(Effect.as("wakeup" as const)),
      );
      if (tickRequested) {
        tickRequested = false;
        yield* Queue.clear(wakeupQueue);
        yield* runAllSources;
        return;
      }
      if (wokenBy === "timer") {
        yield* runDueSources;
      }
    }),
  );

  yield* forkParked(loop);
  return Scheduler.of({ register, notify });
});

export const layer = Layer.effect(Scheduler, make);
