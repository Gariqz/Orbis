import {
  AutomationDeliveryConfig,
  CommandId,
  MessageId,
  MilestoneId,
  ProjectId,
  type RunId,
  TaskBacklogCancelInput,
  type TaskBacklogCancelResult,
  TaskBacklogEnqueueInput,
  TaskBacklogError,
  TaskBacklogListInput,
  type TaskBacklogListResult,
  TaskQueueItem,
  TaskQueueStatus,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as VerificationLoopService from "../orchestration-v2/VerificationLoopService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ApprovalGatewayService from "../workspace/ApprovalGatewayService.ts";
import * as CostBudgetGuard from "../workspace/CostBudgetGuard.ts";
import * as AutomationDeliveryService from "./AutomationDeliveryService.ts";

const MAX_CONCURRENT_QUEUE_RUNS = 2;
const DEFAULT_PRIORITY = 50;

const decodeListInput = Schema.decodeUnknownEffect(TaskBacklogListInput);
const decodeEnqueueInput = Schema.decodeUnknownEffect(TaskBacklogEnqueueInput);
const decodeCancelInput = Schema.decodeUnknownEffect(TaskBacklogCancelInput);
const decodeDependsOnJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(TrimmedNonEmptyString)),
);
const encodeDependsOnJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(TrimmedNonEmptyString)),
);
const decodeDeliveryJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AutomationDeliveryConfig),
);
const encodeDeliveryJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(AutomationDeliveryConfig),
);
const decodeStatus = Schema.decodeUnknownEffect(TaskQueueStatus);
const decodeTaskItem = Schema.decodeUnknownEffect(TaskQueueItem);
const isTaskBacklogError = Schema.is(TaskBacklogError);
const decodeThreadIdOption = Schema.decodeUnknownOption(ThreadId);

interface TaskBacklogRow {
  readonly id: string;
  readonly project_id: string;
  readonly title: string;
  readonly prompt: string;
  readonly priority: number;
  readonly status: string;
  readonly depends_on_json: string;
  readonly use_worktree: number;
  readonly verification_required: number;
  readonly thread_id: string | null;
  readonly error: string | null;
  readonly delivery_json: string | null;
  readonly hook_chain_depth: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface TaskBacklogLaunchInput {
  readonly item: TaskQueueItem;
  readonly workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy;
}

interface TaskBacklogDigestEvent {
  readonly item: TaskQueueItem;
  readonly outcome: "completed" | "failed";
}

interface TaskBacklogTestOptions {
  readonly launchTask?: (
    input: TaskBacklogLaunchInput,
  ) => Effect.Effect<{ readonly threadId: ThreadId }, TaskBacklogError | Error>;
  readonly notifyDigest?: (event: TaskBacklogDigestEvent) => Effect.Effect<void>;
  readonly maxConcurrentRuns?: number;
  readonly pollInterval?: Duration.Input;
}

function toBacklogError(message: string, cause?: unknown): TaskBacklogError {
  const detail =
    cause instanceof Error ? cause.message : typeof cause === "string" ? cause : undefined;
  return new TaskBacklogError({
    message: detail ? `${message}: ${detail}` : message,
    ...(cause !== undefined ? { cause } : {}),
  });
}

function causeErrorMessage(cause: Cause.Cause<TaskBacklogError>): string {
  const squashed = Cause.pretty(cause);
  return squashed.length > 0 ? squashed : "Task launch failed.";
}

const decodeRow = Effect.fn("TaskBacklogService.decodeRow")(function* (row: TaskBacklogRow) {
  const dependsOn = yield* decodeDependsOnJson(row.depends_on_json).pipe(
    Effect.mapError((cause) => toBacklogError(`Invalid depends_on_json on task ${row.id}`, cause)),
  );
  const status = yield* decodeStatus(row.status).pipe(
    Effect.mapError((cause) => toBacklogError(`Invalid status on task ${row.id}`, cause)),
  );
  const delivery =
    row.delivery_json === null
      ? undefined
      : yield* decodeDeliveryJson(row.delivery_json).pipe(Effect.orElseSucceed(() => undefined));
  return yield* decodeTaskItem({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    prompt: row.prompt,
    priority: row.priority,
    status,
    dependsOn,
    useWorktree: row.use_worktree === 1,
    verificationRequired: row.verification_required === 1,
    threadId: row.thread_id,
    error: row.error,
    ...(delivery === undefined ? {} : { delivery }),
    hookChainDepth: row.hook_chain_depth,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError((cause) => toBacklogError(`Invalid task backlog row ${row.id}`, cause)));
});

export class TaskBacklogService extends Context.Service<
  TaskBacklogService,
  {
    readonly list: (
      input?: TaskBacklogListInput,
    ) => Effect.Effect<TaskBacklogListResult, TaskBacklogError>;
    readonly enqueue: (
      input: TaskBacklogEnqueueInput,
    ) => Effect.Effect<TaskQueueItem, TaskBacklogError>;
    readonly cancel: (
      input: TaskBacklogCancelInput,
    ) => Effect.Effect<TaskBacklogCancelResult, TaskBacklogError>;
    readonly drainOnce: () => Effect.Effect<number, TaskBacklogError>;
    readonly startWorker: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/scheduledTasks/TaskBacklogService") {}

const makeLayer = (
  options?: TaskBacklogTestOptions,
): Layer.Layer<TaskBacklogService, never, SqlClient.SqlClient> =>
  Layer.effect(
    TaskBacklogService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const milestoneHubOpt = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
      const threadLaunchOpt = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
      const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
      const gitWorkflowOpt = yield* Effect.serviceOption(GitWorkflowService.GitWorkflowService);
      const approvalGatewayOpt = yield* Effect.serviceOption(
        ApprovalGatewayService.ApprovalGatewayService,
      );
      const verificationLoopOpt = yield* Effect.serviceOption(
        VerificationLoopService.VerificationLoopService,
      );
      const automationDeliveryOpt = yield* Effect.serviceOption(
        AutomationDeliveryService.AutomationDeliveryService,
      );

      const maxConcurrentRuns = Math.max(
        1,
        options?.maxConcurrentRuns ?? MAX_CONCURRENT_QUEUE_RUNS,
      );
      const drainSemaphore = yield* Semaphore.make(1);
      const drainSignal = yield* Queue.sliding<void>(1);
      const signalDrain = Queue.offer(drainSignal, undefined).pipe(Effect.asVoid);

      const currentIso = Effect.map(DateTime.now, DateTime.formatIso);

      const notifyCompletion = Effect.fn("TaskBacklogService.notifyCompletion")(function* (
        event: TaskBacklogDigestEvent,
      ) {
        if (options?.notifyDigest !== undefined) {
          yield* options
            .notifyDigest(event)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("TaskBacklogService test digest notifier failed", { cause }),
              ),
            );
          return;
        }
        if (event.item.delivery !== undefined && Option.isSome(automationDeliveryOpt)) {
          const parsedThreadId =
            event.item.threadId !== null
              ? decodeThreadIdOption(event.item.threadId)
              : Option.none<ThreadId>();
          yield* automationDeliveryOpt.value
            .deliverRunOutcome({
              backlogItemId: event.item.id,
              projectId: event.item.projectId,
              title: event.item.title,
              status: event.outcome === "completed" ? "succeeded" : "failed",
              summaryText:
                event.outcome === "completed"
                  ? `Completed queued task "${event.item.title}" (${event.item.id}).`
                  : `Failed queued task "${event.item.title}" (${event.item.id}): ${event.item.error ?? "unknown error"}`,
              ...(Option.isSome(parsedThreadId) ? { threadId: parsedThreadId.value } : {}),
              delivery: event.item.delivery,
              chainDepth: event.item.hookChainDepth ?? 0,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("TaskBacklogService automation delivery failed", { cause }),
              ),
            );
          return;
        }
        if (Option.isSome(approvalGatewayOpt)) {
          yield* approvalGatewayOpt.value
            .dispatchNotification({
              title: `Backlog task ${event.outcome}: ${event.item.title}`,
              summary:
                event.outcome === "completed"
                  ? `Completed queued task "${event.item.title}" (${event.item.id}).`
                  : `Failed queued task "${event.item.title}" (${event.item.id}): ${event.item.error ?? "unknown error"}`,
              riskLevel: event.outcome === "completed" ? "low" : "high",
              threadId: event.item.threadId,
              occurredAt: event.item.updatedAt,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("TaskBacklogService completion digest failed", { cause }),
              ),
            );
        }
      });

      const resolveWorktreeBaseRef = Effect.fnUntraced(function* (cwd: string) {
        const conventional = ["main", "master"];
        if (Option.isSome(gitWorkflowOpt)) {
          const git = gitWorkflowOpt.value;
          const remoteName = yield* git
            .resolvePrimaryRemoteName(cwd)
            .pipe(Effect.orElseSucceed(() => null));
          if (remoteName !== null) {
            const remoteDefault = yield* git
              .resolveDefaultBranchName(cwd, remoteName)
              .pipe(Effect.orElseSucceed(() => null));
            for (const branch of remoteDefault === null
              ? conventional
              : [remoteDefault, ...conventional]) {
              if (
                yield* git
                  .hasRefNamed({ cwd, refName: `refs/remotes/${remoteName}/${branch}` })
                  .pipe(Effect.orElseSucceed(() => false))
              ) {
                return `${remoteName}/${branch}`;
              }
            }
          }
          for (const branch of conventional) {
            if (
              yield* git
                .hasRefNamed({ cwd, refName: `refs/heads/${branch}` })
                .pipe(Effect.orElseSucceed(() => false))
            ) {
              return branch;
            }
          }
          const current = yield* git.currentBranch(cwd).pipe(Effect.orElseSucceed(() => null));
          if (current !== null && current.trim().length > 0) return current;
        }
        return "main";
      });

      const resolveWorkspaceStrategy = Effect.fn("TaskBacklogService.resolveWorkspaceStrategy")(
        function* (
          item: TaskQueueItem,
          projectRow: Option.Option<ProjectStore.ProjectRow>,
        ): Effect.fn.Return<ThreadLaunchService.ThreadLaunchWorkspaceStrategy> {
          if (!item.useWorktree) {
            return { type: "root" };
          }
          if (Option.isSome(threadLaunchOpt)) {
            const nonGit = yield* threadLaunchOpt.value
              .isNonGitProject(item.projectId)
              .pipe(Effect.orElseSucceed(() => false));
            if (nonGit) {
              return { type: "root" };
            }
          }
          const baseRef = Option.isSome(projectRow)
            ? yield* resolveWorktreeBaseRef(projectRow.value.workspaceRoot)
            : "main";
          return {
            type: "worktree",
            baseRef,
            startFromOrigin: true,
          };
        },
      );

      const launchBacklogItem = Effect.fn("TaskBacklogService.launchBacklogItem")(function* (
        item: TaskQueueItem,
      ) {
        const projectRow = Option.isSome(projectStoreOpt)
          ? yield* projectStoreOpt.value
              .get(item.projectId)
              .pipe(Effect.orElseSucceed(() => Option.none()))
          : Option.none();
        const workspaceStrategy = yield* resolveWorkspaceStrategy(item, projectRow);

        if (options?.launchTask !== undefined) {
          return yield* options
            .launchTask({ item, workspaceStrategy })
            .pipe(
              Effect.mapError((cause) =>
                isTaskBacklogError(cause)
                  ? cause
                  : toBacklogError(`Failed to launch task ${item.id}`, cause),
              ),
            );
        }

        if (Option.isNone(threadLaunchOpt)) {
          return yield* new TaskBacklogError({
            message: `Cannot launch backlog task "${item.id}": ThreadLaunchService is unavailable.`,
          });
        }

        const settings = Option.isSome(serverSettingsOpt)
          ? yield* serverSettingsOpt.value.getSettings.pipe(
              Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
            )
          : DEFAULT_SERVER_SETTINGS;
        const resolved = resolveProjectSettings(
          settings,
          item.projectId,
          Option.getOrUndefined(projectRow),
        );
        const modelSelection =
          resolved.settings.defaultModelSelection ??
          resolved.settings.fallbackModelSelection ??
          resolved.settings.textGenerationModelSelection;
        const token = yield* randomUuidV4;

        const launched = yield* threadLaunchOpt.value
          .launch({
            commandId: CommandId.make(`backlog-launch:${token}`),
            projectId: item.projectId,
            title: item.title,
            titleRenamed: true,
            modelSelection,
            runtimeMode: resolved.settings.defaultRuntimeMode,
            interactionMode: "default",
            workspaceStrategy,
            initialMessage: {
              messageId: MessageId.make(`backlog-msg:${token}`),
              text: item.prompt,
              attachments: [],
            },
            createdBy: "system",
            creationSource: "server",
          })
          .pipe(
            Effect.mapError((cause) => toBacklogError(`Failed to launch task ${item.id}`, cause)),
          );

        return { threadId: launched.threadId };
      });

      const getTaskById = Effect.fn("TaskBacklogService.getTaskById")(function* (id: string) {
        const rows = yield* sql<TaskBacklogRow>`
        SELECT
          id,
          project_id,
          title,
          prompt,
          priority,
          status,
          depends_on_json,
          use_worktree,
          verification_required,
          thread_id,
          error,
          delivery_json,
          hook_chain_depth,
          created_at,
          updated_at
        FROM task_backlog_items
        WHERE id = ${id}
        LIMIT 1
      `.pipe(Effect.mapError((cause) => toBacklogError(`Failed to query task ${id}`, cause)));
        const row = rows[0];
        return row === undefined ? null : yield* decodeRow(row);
      });

      const list: TaskBacklogService["Service"]["list"] = Effect.fn("TaskBacklogService.list")(
        function* (input = {}) {
          const decoded = yield* decodeListInput(input).pipe(
            Effect.mapError((cause) => toBacklogError("Invalid task backlog list input", cause)),
          );
          const rows =
            decoded.projectId !== undefined && decoded.status !== undefined
              ? yield* sql<TaskBacklogRow>`
                SELECT
                  id,
                  project_id,
                  title,
                  prompt,
                  priority,
                  status,
                  depends_on_json,
                  use_worktree,
                  verification_required,
                  thread_id,
                  error,
                  delivery_json,
                  hook_chain_depth,
                  created_at,
                  updated_at
                FROM task_backlog_items
                WHERE project_id = ${decoded.projectId} AND status = ${decoded.status}
                ORDER BY priority DESC, created_at ASC
              `
              : decoded.projectId !== undefined
                ? yield* sql<TaskBacklogRow>`
                  SELECT
                    id,
                    project_id,
                    title,
                    prompt,
                    priority,
                    status,
                    depends_on_json,
                    use_worktree,
                    verification_required,
                    thread_id,
                    error,
                    delivery_json,
                    hook_chain_depth,
                    created_at,
                    updated_at
                  FROM task_backlog_items
                  WHERE project_id = ${decoded.projectId}
                  ORDER BY priority DESC, created_at ASC
                `
                : decoded.status !== undefined
                  ? yield* sql<TaskBacklogRow>`
                    SELECT
                      id,
                      project_id,
                      title,
                      prompt,
                      priority,
                      status,
                      depends_on_json,
                      use_worktree,
                      verification_required,
                      thread_id,
                      error,
                      delivery_json,
                      hook_chain_depth,
                      created_at,
                      updated_at
                    FROM task_backlog_items
                    WHERE status = ${decoded.status}
                    ORDER BY priority DESC, created_at ASC
                  `
                  : yield* sql<TaskBacklogRow>`
                    SELECT
                      id,
                      project_id,
                      title,
                      prompt,
                      priority,
                      status,
                      depends_on_json,
                      use_worktree,
                      verification_required,
                      thread_id,
                      error,
                      delivery_json,
                      hook_chain_depth,
                      created_at,
                      updated_at
                    FROM task_backlog_items
                    ORDER BY priority DESC, created_at ASC
                  `;

          const items = yield* Effect.forEach(rows, decodeRow);
          return { items };
        },
        Effect.mapError((cause) =>
          isTaskBacklogError(cause) ? cause : toBacklogError("Failed to list backlog tasks", cause),
        ),
      );

      const enqueue: TaskBacklogService["Service"]["enqueue"] = Effect.fn(
        "TaskBacklogService.enqueue",
      )(function* (input) {
        const decoded = yield* decodeEnqueueInput(input).pipe(
          Effect.mapError((cause) => toBacklogError("Invalid task backlog enqueue input", cause)),
        );
        const nowIso = yield* currentIso;
        const id = TrimmedNonEmptyString.make(`backlog:${yield* randomUuidV4}`);
        const priority = decoded.priority ?? DEFAULT_PRIORITY;
        const dependsOn = Array.from(new Set(decoded.dependsOn ?? []));
        const dependsOnJson = yield* encodeDependsOnJson(dependsOn).pipe(
          Effect.mapError((cause) => toBacklogError("Failed to encode dependsOn", cause)),
        );
        const deliveryJson =
          decoded.delivery === undefined
            ? null
            : yield* encodeDeliveryJson(decoded.delivery).pipe(
                Effect.mapError((cause) => toBacklogError("Failed to encode delivery", cause)),
              );
        const hookChainDepth = decoded.hookChainDepth ?? 0;
        const useWorktree = decoded.useWorktree ?? true;
        const verificationRequired = decoded.verificationRequired ?? true;

        yield* sql`
        INSERT INTO task_backlog_items (
          id,
          project_id,
          title,
          prompt,
          priority,
          status,
          depends_on_json,
          use_worktree,
          verification_required,
          thread_id,
          error,
          delivery_json,
          hook_chain_depth,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${decoded.projectId},
          ${decoded.title},
          ${decoded.prompt},
          ${priority},
          ${"queued"},
          ${dependsOnJson},
          ${useWorktree ? 1 : 0},
          ${verificationRequired ? 1 : 0},
          ${null},
          ${null},
          ${deliveryJson},
          ${hookChainDepth},
          ${nowIso},
          ${nowIso}
        )
      `.pipe(Effect.mapError((cause) => toBacklogError("Failed to enqueue backlog task", cause)));

        yield* signalDrain;

        return yield* decodeTaskItem({
          id,
          projectId: decoded.projectId,
          title: decoded.title,
          prompt: decoded.prompt,
          priority,
          status: "queued",
          dependsOn,
          useWorktree,
          verificationRequired,
          threadId: null,
          error: null,
          ...(decoded.delivery === undefined ? {} : { delivery: decoded.delivery }),
          hookChainDepth,
          createdAt: nowIso,
          updatedAt: nowIso,
        }).pipe(Effect.mapError((cause) => toBacklogError("Invalid enqueued task item", cause)));
      });

      const cancel: TaskBacklogService["Service"]["cancel"] = Effect.fn(
        "TaskBacklogService.cancel",
      )(function* (input) {
        const decoded = yield* decodeCancelInput(input).pipe(
          Effect.mapError((cause) => toBacklogError("Invalid task backlog cancel input", cause)),
        );
        const existing = yield* getTaskById(decoded.id);
        if (existing === null) {
          return { cancelled: false, item: null };
        }
        if (existing.status !== "queued" && existing.status !== "blocked") {
          return { cancelled: false, item: existing };
        }
        const nowIso = yield* currentIso;
        yield* sql`
          UPDATE task_backlog_items
          SET status = ${"cancelled"}, updated_at = ${nowIso}
          WHERE id = ${decoded.id}
        `.pipe(
          Effect.mapError((cause) =>
            toBacklogError(`Failed to cancel backlog task ${decoded.id}`, cause),
          ),
        );
        yield* signalDrain;
        return {
          cancelled: true,
          item: {
            ...existing,
            status: "cancelled",
            updatedAt: nowIso,
          },
        };
      });

      const markBlocked = Effect.fn("TaskBacklogService.markBlocked")(function* (
        item: TaskQueueItem,
        error: string,
      ) {
        const nowIso = yield* currentIso;
        yield* sql`
        UPDATE task_backlog_items
        SET status = ${"blocked"}, error = ${error}, updated_at = ${nowIso}
        WHERE id = ${item.id} AND status = 'queued'
      `.pipe(
          Effect.mapError((cause) =>
            toBacklogError(`Failed to mark backlog task ${item.id} blocked`, cause),
          ),
        );
      });

      const drainOnce: TaskBacklogService["Service"]["drainOnce"] = Effect.fn(
        "TaskBacklogService.drainOnce",
      )(function* () {
        return yield* drainSemaphore.withPermits(1)(
          Effect.gen(function* () {
            const activeRows = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count
            FROM task_backlog_items
            WHERE status IN ('running', 'verifying')
          `.pipe(
              Effect.mapError((cause) =>
                toBacklogError("Failed to count active backlog tasks", cause),
              ),
            );
            let activeCount = activeRows[0]?.count ?? 0;

            const allRows = yield* sql<TaskBacklogRow>`
            SELECT
              id,
              project_id,
              title,
              prompt,
              priority,
              status,
              depends_on_json,
              use_worktree,
              verification_required,
              thread_id,
              error,
              delivery_json,
              hook_chain_depth,
              created_at,
              updated_at
            FROM task_backlog_items
            ORDER BY priority DESC, created_at ASC
          `.pipe(
              Effect.mapError((cause) =>
                toBacklogError("Failed to read backlog items for drain", cause),
              ),
            );
            const allItems = yield* Effect.forEach(allRows, decodeRow);
            const statusById = new Map<string, TaskQueueStatus>(
              allItems.map((item) => [item.id, item.status]),
            );

            let launchedCount = 0;

            for (const item of allItems) {
              if (item.status !== "queued") continue;

              let blockedReason: string | null = null;
              let waitingOnDependency = false;
              for (const depId of item.dependsOn) {
                const depStatus = statusById.get(depId);
                if (
                  depStatus === undefined ||
                  depStatus === "failed" ||
                  depStatus === "cancelled" ||
                  depStatus === "blocked"
                ) {
                  blockedReason =
                    depStatus === undefined
                      ? `Blocked by missing dependency "${depId}".`
                      : `Blocked by dependency "${depId}" (${depStatus}).`;
                  break;
                }
                if (depStatus !== "completed") {
                  waitingOnDependency = true;
                }
              }

              if (blockedReason !== null) {
                yield* markBlocked(item, blockedReason);
                statusById.set(item.id, "blocked");
                continue;
              }
              if (waitingOnDependency || activeCount >= maxConcurrentRuns) {
                continue;
              }

              const budgetCheck = yield* CostBudgetGuard.checkCostBudgetBeforeLaunch({
                overrideCostBudget: false,
              }).pipe(Effect.exit);
              if (Exit.isFailure(budgetCheck)) {
                yield* Effect.logWarning(
                  "TaskBacklogService skipped dispatch due to cost budget guard",
                  {
                    taskId: item.id,
                    cause: budgetCheck.cause,
                  },
                );
                continue;
              }

              const startingIso = yield* currentIso;
              yield* sql`
              UPDATE task_backlog_items
              SET status = ${"running"}, error = ${null}, updated_at = ${startingIso}
              WHERE id = ${item.id} AND status = 'queued'
            `.pipe(
                Effect.mapError((cause) =>
                  toBacklogError(`Failed to transition task ${item.id} to running`, cause),
                ),
              );
              const runningItem: TaskQueueItem = {
                ...item,
                status: "running",
                error: null,
                updatedAt: startingIso,
              };

              const launchExit = yield* launchBacklogItem(runningItem).pipe(Effect.exit);
              const updatedIso = yield* currentIso;

              if (Exit.isSuccess(launchExit)) {
                yield* sql`
                UPDATE task_backlog_items
                SET thread_id = ${launchExit.value.threadId}, updated_at = ${updatedIso}
                WHERE id = ${item.id} AND status = 'running'
              `.pipe(
                  Effect.mapError((cause) =>
                    toBacklogError(`Failed to store thread id for task ${item.id}`, cause),
                  ),
                );
                statusById.set(item.id, "running");
                activeCount += 1;
                launchedCount += 1;
              } else {
                const errMessage = causeErrorMessage(launchExit.cause);
                yield* sql`
                UPDATE task_backlog_items
                SET status = ${"failed"}, error = ${errMessage}, updated_at = ${updatedIso}
                WHERE id = ${item.id}
              `.pipe(
                  Effect.mapError((cause) =>
                    toBacklogError(`Failed to mark task ${item.id} failed`, cause),
                  ),
                );
                statusById.set(item.id, "failed");
                yield* notifyCompletion({
                  item: {
                    ...runningItem,
                    status: "failed",
                    error: errMessage,
                    updatedAt: updatedIso,
                  },
                  outcome: "failed",
                });
              }
            }

            return launchedCount;
          }),
        );
      });

      const handleSettledThread = Effect.fnUntraced(function* (
        threadId: ThreadId,
        outcome: "completed" | "failed" | "interrupted" | "cancelled",
        runId: RunId | null = null,
      ) {
        const rows = yield* sql<TaskBacklogRow>`
        SELECT
          id,
          project_id,
          title,
          prompt,
          priority,
          status,
          depends_on_json,
          use_worktree,
          verification_required,
          thread_id,
          error,
          delivery_json,
          hook_chain_depth,
          created_at,
          updated_at
        FROM task_backlog_items
        WHERE thread_id = ${threadId} AND status IN ('running', 'verifying')
      `.pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<TaskBacklogRow>));

        if (rows.length === 0) return;

        const nowIso = yield* currentIso;
        let transitionedTerminal = false;

        for (const row of rows) {
          const decoded = yield* decodeRow(row).pipe(Effect.orElseSucceed(() => null));
          if (decoded === null) continue;

          if (
            outcome === "completed" &&
            decoded.verificationRequired &&
            runId !== null &&
            Option.isSome(verificationLoopOpt)
          ) {
            const verification = yield* verificationLoopOpt.value
              .evaluateSettledRun({ threadId, runId, outcome })
              .pipe(Effect.catchCause(() => Effect.succeed({ status: "runner_error" as const })));
            if (verification.status === "dispatched_fix") {
              yield* sql`
                UPDATE task_backlog_items
                SET status = ${"verifying"}, error = ${null}, updated_at = ${nowIso}
                WHERE id = ${decoded.id} AND status IN ('running', 'verifying')
              `.pipe(Effect.ignore);
              continue;
            }
            if (verification.status === "exhausted") {
              if (Option.isSome(milestoneHubOpt)) {
                yield* milestoneHubOpt.value
                  .publish({
                    id: MilestoneId.make(`verification-exhausted:${decoded.id}:${nowIso}`),
                    type: "verification.exhausted",
                    occurredAt: nowIso,
                    projectId: decoded.projectId,
                    threadId,
                    parentThreadId: null,
                    actor: { type: "system" },
                    isSubagentChild: false,
                    runId,
                    taskId: decoded.id,
                    attempts: Math.max(1, verification.retriesUsed),
                    summary: `Verification retries exhausted (${verification.retriesUsed}/${verification.maxAutoFixRetries}) for "${decoded.title}".`,
                  })
                  .pipe(Effect.ignore);
              }
              const err = `Verification failed after ${verification.retriesUsed} auto-fix retries.`;
              yield* sql`
                UPDATE task_backlog_items
                SET status = ${"failed"}, error = ${err}, updated_at = ${nowIso}
                WHERE id = ${decoded.id} AND status IN ('running', 'verifying')
              `.pipe(Effect.ignore);
              transitionedTerminal = true;
              yield* notifyCompletion({
                item: { ...decoded, status: "failed", error: err, updatedAt: nowIso },
                outcome: "failed",
              });
              continue;
            }
            if (verification.status === "runner_error") {
              const err = "Verification runner failed.";
              yield* sql`
                UPDATE task_backlog_items
                SET status = ${"failed"}, error = ${err}, updated_at = ${nowIso}
                WHERE id = ${decoded.id} AND status IN ('running', 'verifying')
              `.pipe(Effect.ignore);
              transitionedTerminal = true;
              yield* notifyCompletion({
                item: { ...decoded, status: "failed", error: err, updatedAt: nowIso },
                outcome: "failed",
              });
              continue;
            }
          }

          const terminalOutcome =
            outcome === "completed" ? ("completed" as const) : ("failed" as const);
          const terminalError = outcome === "completed" ? null : `Thread run ${outcome}.`;
          yield* sql`
            UPDATE task_backlog_items
            SET status = ${terminalOutcome}, error = ${terminalError}, updated_at = ${nowIso}
            WHERE id = ${decoded.id} AND status IN ('running', 'verifying')
          `.pipe(Effect.ignore);
          transitionedTerminal = true;
          yield* notifyCompletion({
            item: {
              ...decoded,
              status: terminalOutcome,
              error: terminalError,
              updatedAt: nowIso,
            },
            outcome: terminalOutcome,
          });
        }

        if (transitionedTerminal) {
          yield* signalDrain;
        }
      });

      const startWorker: TaskBacklogService["Service"]["startWorker"] = Effect.fn(
        "TaskBacklogService.startWorker",
      )(function* () {
        if (Option.isSome(milestoneHubOpt)) {
          const events = yield* milestoneHubOpt.value.subscribe({ types: ["thread.run_settled"] });
          yield* events.pipe(
            Stream.runForEach((event) => {
              if (event.type !== "thread.run_settled" || event.threadId === null) {
                return Effect.void;
              }
              return handleSettledThread(event.threadId, event.outcome, event.runId);
            }),
            Effect.forkScoped,
          );
        }

        yield* signalDrain;
        yield* Stream.fromQueue(drainSignal).pipe(
          Stream.runForEach(() => drainOnce().pipe(Effect.ignore)),
          Effect.forkScoped,
        );
      });

      return TaskBacklogService.of({
        list,
        enqueue,
        cancel,
        drainOnce,
        startWorker,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = (
  options?: TaskBacklogTestOptions,
): Layer.Layer<TaskBacklogService, never, SqlClient.SqlClient> => makeLayer(options);

// Keep ProjectId referenced cleanly if imported from contracts.
export type { ProjectId };
