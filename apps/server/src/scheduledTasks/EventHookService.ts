import {
  EventHookConfig,
  EventHookDeleteInput,
  type EventHookDeleteResult,
  EventHookKind,
  EventHooksListInput,
  type EventHooksListResult,
  EventHookUpsertInput,
  type MilestoneEvent,
  ProjectId,
  TaskBacklogError,
  type TaskBacklogEnqueueInput,
  type TaskQueueItem,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as TaskBacklogService from "./TaskBacklogService.ts";

const MAX_DEDUPE_KEYS = 2_000;

const decodeListInput = Schema.decodeUnknownEffect(EventHooksListInput);
const decodeUpsertInput = Schema.decodeUnknownEffect(EventHookUpsertInput);
const decodeDeleteInput = Schema.decodeUnknownEffect(EventHookDeleteInput);
const decodeHookKind = Schema.decodeUnknownEffect(EventHookKind);
const decodeHookConfig = Schema.decodeUnknownEffect(EventHookConfig);
const isTaskBacklogError = Schema.is(TaskBacklogError);

interface EventHookRow {
  readonly id: string;
  readonly project_id: string;
  readonly kind: string;
  readonly enabled: number;
  readonly prompt_template: string;
  readonly use_worktree: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface DirectEventHookEvent {
  readonly kind: EventHookKind;
  readonly projectId: ProjectId;
  readonly eventId: string;
  readonly summary?: string | undefined;
  readonly threadId?: string | null | undefined;
  readonly prNumber?: number | null | undefined;
}

type IncomingHookEvent = MilestoneEvent | DirectEventHookEvent;

interface EventHookTestOptions {
  readonly enqueueTask?: (
    input: TaskBacklogEnqueueInput,
  ) => Effect.Effect<TaskQueueItem, TaskBacklogError>;
}

interface MappedHookEvent {
  readonly kind: EventHookKind;
  readonly projectId: ProjectId;
  readonly eventId: string;
  readonly summary: string;
  readonly threadId: string;
  readonly prNumber: string;
}

function toHookError(message: string, cause?: unknown): TaskBacklogError {
  const detail =
    cause instanceof Error ? cause.message : typeof cause === "string" ? cause : undefined;
  return new TaskBacklogError({
    message: detail ? `${message}: ${detail}` : message,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function renderPromptTemplate(
  template: string,
  vars: { readonly summary: string; readonly threadId: string; readonly prNumber: string },
): string {
  const rendered = template.replace(
    /\{\{(summary|threadId|prNumber)\}\}/g,
    (_match, key: keyof typeof vars) => vars[key],
  );
  return rendered.trim().length > 0 ? rendered : template;
}

function mapPullRequestWakeKind(
  event: Extract<MilestoneEvent, { readonly type: "pr.watch_wake" }>,
): EventHookKind | null {
  if (
    event.outcome === "failed" ||
    /\b(?:ci|check|checks)\s+failed\b|\bfailed\s+check/i.test(event.summary)
  ) {
    return "pr.ci_failed";
  }
  if (/\bmerged\b/i.test(event.summary)) {
    return "pr.merged";
  }
  if (/\breview/i.test(event.summary)) {
    return "pr.review_requested";
  }
  return null;
}

function mapIncomingEvent(event: IncomingHookEvent): MappedHookEvent | null {
  if (!("type" in event)) {
    return {
      kind: event.kind,
      projectId: event.projectId,
      eventId: event.eventId,
      summary: event.summary ?? event.kind,
      threadId: event.threadId ?? "",
      prNumber: event.prNumber != null ? String(event.prNumber) : "",
    };
  }

  if (event.projectId === null || event.isSubagentChild) {
    return null;
  }

  switch (event.type) {
    case "thread.run_settled":
      return {
        kind: "run.settled",
        projectId: event.projectId,
        eventId: event.id,
        summary: `Thread run ${event.runId} ${event.outcome}.`,
        threadId: event.threadId ?? "",
        prNumber: "",
      };
    case "pr.watch_wake": {
      const kind = mapPullRequestWakeKind(event);
      if (kind === null) return null;
      const prNumber = event.pullRequests[0]?.number;
      return {
        kind,
        projectId: event.projectId,
        eventId: event.id,
        summary: event.summary,
        threadId: event.threadId ?? "",
        prNumber: prNumber !== undefined ? String(prNumber) : "",
      };
    }
    default:
      return null;
  }
}

const decodeRow = Effect.fn("EventHookService.decodeRow")(function* (row: EventHookRow) {
  const kind = yield* decodeHookKind(row.kind).pipe(
    Effect.mapError((cause) => toHookError(`Invalid event hook kind on ${row.id}`, cause)),
  );
  return yield* decodeHookConfig({
    id: row.id,
    projectId: row.project_id,
    kind,
    enabled: row.enabled === 1,
    promptTemplate: row.prompt_template,
    useWorktree: row.use_worktree === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError((cause) => toHookError(`Invalid event hook row ${row.id}`, cause)));
});

export class EventHookService extends Context.Service<
  EventHookService,
  {
    readonly list: (
      input?: EventHooksListInput,
    ) => Effect.Effect<EventHooksListResult, TaskBacklogError>;
    readonly upsert: (
      input: EventHookUpsertInput,
    ) => Effect.Effect<EventHookConfig, TaskBacklogError>;
    readonly remove: (
      input: EventHookDeleteInput,
    ) => Effect.Effect<EventHookDeleteResult, TaskBacklogError>;
    readonly handleEvent: (
      event: IncomingHookEvent,
    ) => Effect.Effect<ReadonlyArray<TaskQueueItem>, TaskBacklogError>;
    readonly startMilestoneSubscriber: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/scheduledTasks/EventHookService") {}

const makeLayer = (
  options?: EventHookTestOptions,
): Layer.Layer<EventHookService, never, SqlClient.SqlClient> =>
  Layer.effect(
    EventHookService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const milestoneHubOpt = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
      const backlogOpt = yield* Effect.serviceOption(TaskBacklogService.TaskBacklogService);
      const firedEventKeys = new Set<string>();

      const currentIso = Effect.map(DateTime.now, DateTime.formatIso);

      const rememberFiredKey = (key: string): boolean => {
        if (firedEventKeys.has(key)) return false;
        firedEventKeys.add(key);
        if (firedEventKeys.size > MAX_DEDUPE_KEYS) {
          const oldest = firedEventKeys.values().next().value;
          if (oldest !== undefined) firedEventKeys.delete(oldest);
        }
        return true;
      };

      const enqueueTriggeredTask = (input: TaskBacklogEnqueueInput) => {
        if (options?.enqueueTask !== undefined) {
          return options.enqueueTask(input);
        }
        if (Option.isSome(backlogOpt)) {
          return backlogOpt.value.enqueue(input);
        }
        return Effect.fail(
          new TaskBacklogError({
            message: "TaskBacklogService is unavailable to enqueue event hook task.",
          }),
        );
      };

      const list: EventHookService["Service"]["list"] = Effect.fn("EventHookService.list")(
        function* (input = {}) {
          const decoded = yield* decodeListInput(input).pipe(
            Effect.mapError((cause) => toHookError("Invalid event hooks list input", cause)),
          );
          const rows =
            decoded.projectId !== undefined
              ? yield* sql<EventHookRow>`
              SELECT
                id,
                project_id,
                kind,
                enabled,
                prompt_template,
                use_worktree,
                created_at,
                updated_at
              FROM event_hooks
              WHERE project_id = ${decoded.projectId}
              ORDER BY created_at ASC, rowid ASC
            `
              : yield* sql<EventHookRow>`
              SELECT
                id,
                project_id,
                kind,
                enabled,
                prompt_template,
                use_worktree,
                created_at,
                updated_at
              FROM event_hooks
              ORDER BY created_at ASC, rowid ASC
            `;

          const hooks = yield* Effect.forEach(rows, decodeRow);
          return { hooks };
        },
        Effect.mapError((cause) =>
          isTaskBacklogError(cause) ? cause : toHookError("Failed to list event hooks", cause),
        ),
      );

      const upsert: EventHookService["Service"]["upsert"] = Effect.fn("EventHookService.upsert")(
        function* (input) {
          const decoded = yield* decodeUpsertInput(input).pipe(
            Effect.mapError((cause) => toHookError("Invalid event hook upsert input", cause)),
          );
          const nowIso = yield* currentIso;
          const useWorktree = decoded.useWorktree ?? true;

          const existingRows =
            decoded.id !== undefined
              ? yield* sql<EventHookRow>`
                SELECT
                  id,
                  project_id,
                  kind,
                  enabled,
                  prompt_template,
                  use_worktree,
                  created_at,
                  updated_at
                FROM event_hooks
                WHERE id = ${decoded.id}
                LIMIT 1
              `.pipe(Effect.mapError((cause) => toHookError("Failed to lookup event hook", cause)))
              : [];

          const existing = existingRows[0];
          const id = decoded.id ?? TrimmedNonEmptyString.make(`hook:${yield* randomUuidV4}`);
          const createdAt = existing?.created_at ?? nowIso;

          if (existing !== undefined) {
            yield* sql`
            UPDATE event_hooks
            SET
              project_id = ${decoded.projectId},
              kind = ${decoded.kind},
              enabled = ${decoded.enabled ? 1 : 0},
              prompt_template = ${decoded.promptTemplate},
              use_worktree = ${useWorktree ? 1 : 0},
              updated_at = ${nowIso}
            WHERE id = ${id}
          `.pipe(Effect.mapError((cause) => toHookError("Failed to update event hook", cause)));
          } else {
            yield* sql`
            INSERT INTO event_hooks (
              id,
              project_id,
              kind,
              enabled,
              prompt_template,
              use_worktree,
              created_at,
              updated_at
            ) VALUES (
              ${id},
              ${decoded.projectId},
              ${decoded.kind},
              ${decoded.enabled ? 1 : 0},
              ${decoded.promptTemplate},
              ${useWorktree ? 1 : 0},
              ${createdAt},
              ${nowIso}
            )
          `.pipe(Effect.mapError((cause) => toHookError("Failed to insert event hook", cause)));
          }

          return yield* decodeHookConfig({
            id,
            projectId: decoded.projectId,
            kind: decoded.kind,
            enabled: decoded.enabled,
            promptTemplate: decoded.promptTemplate,
            useWorktree,
            createdAt,
            updatedAt: nowIso,
          }).pipe(Effect.mapError((cause) => toHookError("Invalid upserted event hook", cause)));
        },
      );

      const remove: EventHookService["Service"]["remove"] = Effect.fn("EventHookService.remove")(
        function* (input) {
          const decoded = yield* decodeDeleteInput(input).pipe(
            Effect.mapError((cause) => toHookError("Invalid event hook delete input", cause)),
          );
          const existing = yield* sql<{ readonly id: string }>`
          SELECT id FROM event_hooks WHERE id = ${decoded.id} LIMIT 1
        `.pipe(Effect.mapError((cause) => toHookError("Failed to query event hook", cause)));
          if (existing.length === 0) {
            return { deleted: false };
          }
          yield* sql`
          DELETE FROM event_hooks WHERE id = ${decoded.id}
        `.pipe(Effect.mapError((cause) => toHookError("Failed to delete event hook", cause)));
          return { deleted: true };
        },
      );

      const handleEvent: EventHookService["Service"]["handleEvent"] = Effect.fn(
        "EventHookService.handleEvent",
      )(function* (event) {
        const mapped = mapIncomingEvent(event);
        if (mapped === null) {
          return [];
        }

        const rows = yield* sql<EventHookRow>`
        SELECT
          id,
          project_id,
          kind,
          enabled,
          prompt_template,
          use_worktree,
          created_at,
          updated_at
        FROM event_hooks
        WHERE project_id = ${mapped.projectId} AND kind = ${mapped.kind} AND enabled = 1
        ORDER BY created_at ASC, id ASC
      `.pipe(
          Effect.mapError((cause) => toHookError("Failed to query matching event hooks", cause)),
        );

        const hooks = yield* Effect.forEach(rows, decodeRow);
        const enqueued: Array<TaskQueueItem> = [];

        for (const hook of hooks) {
          const dedupeKey = `${hook.id}:${mapped.eventId}`;
          if (!rememberFiredKey(dedupeKey)) {
            continue;
          }
          const prompt = renderPromptTemplate(hook.promptTemplate, {
            summary: mapped.summary,
            threadId: mapped.threadId,
            prNumber: mapped.prNumber,
          });
          const title = mapped.prNumber
            ? `Hook: ${hook.kind} (#${mapped.prNumber})`
            : `Hook: ${hook.kind}`;
          const created = yield* enqueueTriggeredTask({
            projectId: hook.projectId,
            title: TrimmedNonEmptyString.make(title),
            prompt: TrimmedNonEmptyString.make(prompt),
            useWorktree: hook.useWorktree,
          });
          enqueued.push(created);
        }

        return enqueued;
      });

      const startMilestoneSubscriber: EventHookService["Service"]["startMilestoneSubscriber"] =
        Effect.fn("EventHookService.startMilestoneSubscriber")(function* () {
          if (Option.isNone(milestoneHubOpt)) {
            return;
          }
          const events = yield* milestoneHubOpt.value.subscribe({
            types: ["thread.run_settled", "pr.watch_wake"],
          });
          yield* events.pipe(
            Stream.runForEach((event) =>
              handleEvent(event).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("EventHookService failed handling milestone event", {
                    eventId: event.id,
                    cause,
                  }),
                ),
                Effect.asVoid,
              ),
            ),
            Effect.forkScoped,
          );
        });

      return EventHookService.of({
        list,
        upsert,
        remove,
        handleEvent,
        startMilestoneSubscriber,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = (
  options?: EventHookTestOptions,
): Layer.Layer<EventHookService, never, SqlClient.SqlClient> => makeLayer(options);
