// @effect-diagnostics nodeBuiltinImport:off -- Synchronous SHA-256 content hashing for unchanged-output suppression.
import * as NodeCrypto from "node:crypto";
import {
  type ApprovalRiskLevel,
  type AutomationChainConfig,
  type AutomationDeliveryConfig,
  type AutomationDeliveryTarget,
  type MessagingGatewayChannel,
  MilestoneId,
  type ProjectId,
  type RunId,
  type ScheduledTaskError,
  type ScheduledTaskId,
  type TaskBacklogEnqueueInput,
  type TaskBacklogError,
  type TaskQueueItem,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { meetsApprovalRiskThreshold } from "@t3tools/shared/approvalGateway";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { sanitizeObsidianProjectFolderName } from "@t3tools/shared/projectMemory";
import { redactMemorySecrets } from "@t3tools/shared/selfImprovingMemory";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ApprovalGatewayService from "../workspace/ApprovalGatewayService.ts";
import * as ChannelGatewayService from "../workspace/ChannelGatewayService.ts";
import * as SelfImprovingMemoryService from "../workspace/SelfImprovingMemoryService.ts";

const CONCISE_CHANNEL_MAX_CHARS = 1_200;
const MILESTONE_SUMMARY_MAX_CHARS = 1_000;
const DEFAULT_MAX_CHAIN_DEPTH = 3;
const HARD_MAX_CHAIN_DEPTH = 5;
const NO_ACTION_RE = /\bNO_ACTION\b|\[SILENT_OK\]/i;
const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const decodeThreadIdOption = Schema.decodeUnknownOption(ThreadId);

class AutomationVaultLogError extends Schema.TaggedError<AutomationVaultLogError>()(
  "AutomationVaultLogError",
  { message: Schema.String },
) {}

export interface ChannelInlineAction {
  readonly label: string;
  readonly callbackData: string;
}

export interface ChannelDeliveryMessageInput {
  readonly channel: MessagingGatewayChannel;
  readonly conversationId?: string | undefined;
  readonly text: string;
  readonly threadId?: ThreadId | undefined;
  readonly inlineActions?: ReadonlyArray<ChannelInlineAction> | undefined;
}

export interface ChannelDeliveryMessageResult {
  readonly delivered: boolean;
  readonly queued?: boolean | undefined;
  readonly error?: string | undefined;
}

/** Wave 7A extension methods added concurrently on ChannelGatewayService. */
export interface ChannelGatewayDeliveryExtension {
  readonly deliverMessage?: (
    input: ChannelDeliveryMessageInput,
  ) => Effect.Effect<ChannelDeliveryMessageResult>;
  readonly resolveOriginForThread?: (threadId: ThreadId) => Effect.Effect<{
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
  } | null>;
}

export interface DeliverRunOutcomeInput {
  readonly taskId?: ScheduledTaskId | undefined;
  readonly backlogItemId?: string | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly projectName?: string | undefined;
  readonly title: string;
  readonly status: "succeeded" | "failed";
  readonly summaryText: string;
  readonly threadId?: ThreadId | string | null | undefined;
  readonly runId?: RunId | null | undefined;
  readonly delivery?: AutomationDeliveryConfig | undefined;
  readonly lastDeliveryHash?: string | null | undefined;
  readonly lastRunStatus?: string | null | undefined;
  readonly chain?: AutomationChainConfig | undefined;
  readonly chainDepth?: number | undefined;
}

export type DeliverySuppressedReason = "no_action" | "unchanged" | "status_filtered";

export interface DeliverRunOutcomeResult {
  readonly deliveredTargets: ReadonlyArray<AutomationDeliveryTarget["kind"]>;
  readonly suppressedReason?: DeliverySuppressedReason | undefined;
  readonly nextHash: string;
  readonly milestoneEmitted: boolean;
  readonly chainedTaskId?: ScheduledTaskId | undefined;
  readonly chainedBacklogItemId?: string | undefined;
  readonly targetErrors?: ReadonlyArray<string> | undefined;
}

export interface AutomationDeliveryRuntimeBindings {
  readonly runScheduledTask?: (
    taskId: ScheduledTaskId,
  ) => Effect.Effect<unknown, ScheduledTaskError>;
  readonly enqueueBacklog?: (
    input: TaskBacklogEnqueueInput,
  ) => Effect.Effect<TaskQueueItem, TaskBacklogError>;
  readonly channelGateway?: ChannelGatewayService.ChannelGatewayService["Service"] &
    ChannelGatewayDeliveryExtension;
  readonly approvalGateway?: ApprovalGatewayService.ApprovalGatewayService["Service"];
  readonly selfImprovingMemory?: SelfImprovingMemoryService.SelfImprovingMemoryService["Service"];
  readonly milestoneHub?: MilestoneHub.MilestoneHub["Service"];
  readonly projectStore?: ProjectStore.ProjectStoreV2["Service"];
  readonly serverSettings?: ServerSettings.ServerSettingsService["Service"];
}

export interface AutomationDeliveryTestOptions extends AutomationDeliveryRuntimeBindings {
  readonly deliverChannelMessage?: (
    input: ChannelDeliveryMessageInput,
  ) => Effect.Effect<ChannelDeliveryMessageResult>;
  readonly dispatchApproval?: (
    input: ApprovalGatewayService.ApprovalGatewayNotificationInput,
  ) => Effect.Effect<ApprovalGatewayService.ApprovalGatewayDispatchResult>;
  readonly appendObsidianDailyLog?: (input: {
    readonly projectName: string;
    readonly dateYmd: string;
    readonly bulletLine: string;
  }) => Effect.Effect<void, AutomationVaultLogError>;
}

export function normalizeSummaryForDeliveryHash(text: string): string {
  return text
    .replace(ISO_TIMESTAMP_RE, "<ts>")
    .replace(UUID_RE, "<uuid>")
    .replace(/\s+/g, " ")
    .trim();
}

export function computeDeliveryHash(text: string): string {
  const normalized = normalizeSummaryForDeliveryHash(text);
  return NodeCrypto.createHash("sha256").update(normalized, "utf8").digest("hex");
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  if (maxChars <= 3) return trimmed.slice(0, maxChars);
  return `${trimmed.slice(0, maxChars - 3).trimEnd()}...`;
}

function formatChannelDeliveryText(input: {
  readonly title: string;
  readonly status: "succeeded" | "failed";
  readonly summaryText: string;
  readonly format?: "concise" | "full" | undefined;
}): string {
  const header =
    input.status === "succeeded" ? `[Succeeded] ${input.title}` : `[Failed] ${input.title}`;
  const body = input.summaryText.trim();
  const full = body.length > 0 ? `${header}\n\n${body}` : header;
  return input.format === "full" ? full : truncateText(full, CONCISE_CHANNEL_MAX_CHARS);
}

const resolveInsideVault = Effect.fn("AutomationDeliveryService.resolveInsideVault")(function* (
  path: Path.Path,
  vaultRoot: string,
  relativePath: string,
) {
  const normalizedInput = relativePath.trim().replace(/\\/g, "/");
  if (
    normalizedInput.length === 0 ||
    relativePath.includes("\0") ||
    /^[a-zA-Z]:/.test(normalizedInput) ||
    normalizedInput.startsWith("/")
  ) {
    return yield* new AutomationVaultLogError({
      message: `Obsidian daily log path "${relativePath}" is outside the vault.`,
    });
  }
  const resolvedRoot = path.resolve(vaultRoot);
  const maybeTarget = path.resolveWithin(resolvedRoot, normalizedInput);
  if (Option.isNone(maybeTarget) || maybeTarget.value === resolvedRoot) {
    return yield* new AutomationVaultLogError({
      message: `Obsidian daily log path "${relativePath}" escapes the vault.`,
    });
  }
  return maybeTarget.value;
});

const assertNoSymlinkSegments = Effect.fn("AutomationDeliveryService.assertNoSymlinkSegments")(
  function* (fs: FileSystem.FileSystem, path: Path.Path, vaultRoot: string, targetPath: string) {
    const resolvedRoot = path.resolve(vaultRoot);
    const relative = path.relative(resolvedRoot, targetPath);
    const segments = relative.split(path.sep).filter((segment) => segment.length > 0);
    let cursor = resolvedRoot;
    for (const segment of segments) {
      cursor = path.join(cursor, segment);
      const info = yield* fs.lstat(cursor).pipe(Effect.orElseSucceed(() => null));
      if (info !== null && info.type === "SymbolicLink") {
        return yield* new AutomationVaultLogError({
          message: `Refusing to write through symbolic link inside vault: ${cursor}`,
        });
      }
    }
  },
);

export class AutomationDeliveryService extends Context.Service<
  AutomationDeliveryService,
  {
    readonly deliverRunOutcome: (
      input: DeliverRunOutcomeInput,
    ) => Effect.Effect<DeliverRunOutcomeResult>;
    readonly bindRuntime: (bindings: AutomationDeliveryRuntimeBindings) => Effect.Effect<void>;
  }
>()("t3/scheduledTasks/AutomationDeliveryService") {}

const makeLayer = (
  options?: AutomationDeliveryTestOptions,
): Layer.Layer<AutomationDeliveryService> =>
  Layer.effect(
    AutomationDeliveryService,
    Effect.gen(function* () {
      const milestoneHubOpt = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
      const channelGatewayOpt = yield* Effect.serviceOption(
        ChannelGatewayService.ChannelGatewayService,
      );
      const approvalGatewayOpt = yield* Effect.serviceOption(
        ApprovalGatewayService.ApprovalGatewayService,
      );
      const memoryOpt = yield* Effect.serviceOption(
        SelfImprovingMemoryService.SelfImprovingMemoryService,
      );
      const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
      const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
      const pathOpt = yield* Effect.serviceOption(Path.Path);

      const vaultWriteSemaphore = yield* Semaphore.make(1);
      let runtimeBindings: AutomationDeliveryRuntimeBindings = {
        ...options,
      };

      const bindRuntime: AutomationDeliveryService["Service"]["bindRuntime"] = (bindings) =>
        Effect.sync(() => {
          runtimeBindings = { ...runtimeBindings, ...bindings };
        });

      const getMilestoneHub = () =>
        runtimeBindings.milestoneHub ?? Option.getOrUndefined(milestoneHubOpt);
      const getChannelGateway = ():
        | (ChannelGatewayService.ChannelGatewayService["Service"] & ChannelGatewayDeliveryExtension)
        | undefined => runtimeBindings.channelGateway ?? Option.getOrUndefined(channelGatewayOpt);
      const getApprovalGateway = () =>
        runtimeBindings.approvalGateway ?? Option.getOrUndefined(approvalGatewayOpt);
      const getMemoryService = () =>
        runtimeBindings.selfImprovingMemory ?? Option.getOrUndefined(memoryOpt);
      const getProjectStore = () =>
        runtimeBindings.projectStore ?? Option.getOrUndefined(projectStoreOpt);
      const getServerSettings = () =>
        runtimeBindings.serverSettings ?? Option.getOrUndefined(serverSettingsOpt);

      const resolveProjectName = Effect.fnUntraced(function* (
        input: Pick<DeliverRunOutcomeInput, "projectId" | "projectName">,
        targetProjectName?: string,
      ) {
        const explicit = targetProjectName?.trim() || input.projectName?.trim();
        if (explicit && explicit.length > 0) return explicit;
        const store = getProjectStore();
        if (store !== undefined && input.projectId != null) {
          const project = yield* store
            .get(input.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(project) && project.value.title.trim().length > 0) {
            return project.value.title.trim();
          }
        }
        return "Workspace";
      });

      const appendObsidianDailyLogEntry = Effect.fn(
        "AutomationDeliveryService.appendObsidianDailyLogEntry",
      )(function* (input: {
        readonly projectName: string;
        readonly title: string;
        readonly status: "succeeded" | "failed";
        readonly summaryText: string;
        readonly threadId: ThreadId | null;
        readonly occurredAtIso: string;
      }) {
        const dateYmd = input.occurredAtIso.slice(0, 10);
        const timeHms = input.occurredAtIso.slice(11, 19);
        const cleanTitle = redactMemorySecrets(input.title).replace(/\s+/g, " ").trim();
        const cleanSummary = redactMemorySecrets(input.summaryText).replace(/\s+/g, " ").trim();
        const bulletLine = `- [${timeHms}Z] **${cleanTitle}** (${input.status}): ${truncateText(cleanSummary || input.status, 500)}`;

        if (options?.appendObsidianDailyLog !== undefined) {
          yield* options.appendObsidianDailyLog({
            projectName: input.projectName,
            dateYmd,
            bulletLine,
          });
          return true;
        }

        const settingsService = getServerSettings();
        const fs =
          Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem)) ??
          Option.getOrUndefined(fsOpt);
        const path =
          Option.getOrUndefined(yield* Effect.serviceOption(Path.Path)) ??
          Option.getOrUndefined(pathOpt);
        if (settingsService !== undefined && fs !== undefined && path !== undefined) {
          const settings = yield* settingsService.getSettings.pipe(
            Effect.orElseSucceed(() => null),
          );
          const rawVaultPath = settings?.projectMemory.obsidianVaultPath?.trim() ?? "";
          if (rawVaultPath.length > 0) {
            const rootInfo = yield* fs.lstat(rawVaultPath).pipe(Effect.orElseSucceed(() => null));
            if (rootInfo !== null && rootInfo.type === "Directory") {
              const projectFolder = sanitizeObsidianProjectFolderName(input.projectName);
              const relPath = `Projects/${projectFolder}/Journal/${dateYmd}.md`;
              const targetPath = yield* resolveInsideVault(path, rawVaultPath, relPath);
              yield* vaultWriteSemaphore.withPermits(1)(
                Effect.gen(function* () {
                  yield* assertNoSymlinkSegments(fs, path, rawVaultPath, targetPath);
                  yield* fs.makeDirectory(path.dirname(targetPath), { recursive: true });
                  const existing = yield* fs
                    .readFileString(targetPath)
                    .pipe(Effect.orElseSucceed(() => null));
                  const nextContent =
                    existing === null || existing.trim().length === 0
                      ? `# ${dateYmd}\n\n${bulletLine}\n`
                      : `${existing.replace(/\n*$/u, "\n")}${bulletLine}\n`;
                  yield* writeFileStringAtomically({
                    filePath: targetPath,
                    contents: nextContent,
                  }).pipe(
                    Effect.provideService(FileSystem.FileSystem, fs),
                    Effect.provideService(Path.Path, path),
                  );
                }),
              );
              return true;
            }
          }
        }

        const memoryService = getMemoryService();
        if (memoryService !== undefined) {
          const saved = yield* memoryService.saveMemory({
            kind: "journal",
            title: cleanTitle,
            content: bulletLine,
            projectName: input.projectName,
            scope: "project",
            sourceThreadId: input.threadId,
          });
          return saved.ok;
        }

        return false;
      });

      const deliverRunOutcome: AutomationDeliveryService["Service"]["deliverRunOutcome"] =
        Effect.fn("AutomationDeliveryService.deliverRunOutcome")(function* (input) {
          const now = yield* DateTime.now;
          const nowIso = DateTime.formatIso(DateTime.toUtc(now));
          const parsedThreadId =
            input.threadId == null ? null : Option.getOrNull(decodeThreadIdOption(input.threadId));
          const nextHash = computeDeliveryHash(input.summaryText);
          const delivery = input.delivery;
          const targetErrors: Array<string> = [];
          const deliveredTargets: Array<AutomationDeliveryTarget["kind"]> = [];
          let milestoneEmitted = false;

          const emitAutomationSettledMilestone = Effect.gen(function* () {
            if (milestoneEmitted || input.taskId === undefined) return false;
            const hub = getMilestoneHub();
            if (hub === undefined) return false;
            const milestoneId = MilestoneId.make(
              `automation-settled:${input.taskId}:${input.runId ?? nowIso}`,
            );
            yield* hub
              .publish({
                id: milestoneId,
                type: "automation.run_settled",
                occurredAt: nowIso,
                projectId: input.projectId ?? null,
                threadId: parsedThreadId,
                parentThreadId: null,
                actor: { type: "system" },
                isSubagentChild: false,
                scheduledTaskId: input.taskId,
                runId: input.runId ?? null,
                outcome: input.status,
                summary: truncateText(
                  redactMemorySecrets(input.summaryText),
                  MILESTONE_SUMMARY_MAX_CHARS,
                ),
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("AutomationDeliveryService failed to emit milestone", {
                    taskId: input.taskId,
                    cause,
                  }),
                ),
              );
            milestoneEmitted = true;
            return true;
          });

          const runChaining = Effect.gen(function* () {
            const chain = input.chain;
            if (chain === undefined) {
              return {} as {
                readonly chainedTaskId?: ScheduledTaskId | undefined;
                readonly chainedBacklogItemId?: string | undefined;
              };
            }
            const currentDepth = input.chainDepth ?? 0;
            const maxDepth = Math.min(
              chain.maxChainDepth ?? DEFAULT_MAX_CHAIN_DEPTH,
              HARD_MAX_CHAIN_DEPTH,
            );
            if (currentDepth >= maxDepth) {
              return {};
            }

            if (input.status === "succeeded" && chain.onSuccessTaskId !== undefined) {
              if (runtimeBindings.runScheduledTask !== undefined) {
                yield* runtimeBindings.runScheduledTask(chain.onSuccessTaskId).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("AutomationDeliveryService onSuccess chain failed", {
                      sourceTaskId: input.taskId,
                      targetTaskId: chain.onSuccessTaskId,
                      cause,
                    }),
                  ),
                );
                return { chainedTaskId: chain.onSuccessTaskId };
              }
            }

            if (input.status === "failed") {
              let chainedTaskId: ScheduledTaskId | undefined;
              let chainedBacklogItemId: string | undefined;

              if (
                chain.onFailureTaskId !== undefined &&
                runtimeBindings.runScheduledTask !== undefined
              ) {
                yield* runtimeBindings.runScheduledTask(chain.onFailureTaskId).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("AutomationDeliveryService onFailure task chain failed", {
                      sourceTaskId: input.taskId,
                      targetTaskId: chain.onFailureTaskId,
                      cause,
                    }),
                  ),
                );
                chainedTaskId = chain.onFailureTaskId;
              }

              if (
                chain.onFailureEnqueuePrompt !== undefined &&
                input.projectId != null &&
                runtimeBindings.enqueueBacklog !== undefined
              ) {
                const enqueued = yield* runtimeBindings
                  .enqueueBacklog({
                    projectId: input.projectId,
                    title: TrimmedNonEmptyString.make(
                      truncateText(`Follow-up: ${input.title}`, 120),
                    ),
                    prompt: chain.onFailureEnqueuePrompt,
                    hookChainDepth: currentDepth + 1,
                    ...(delivery === undefined ? {} : { delivery }),
                  })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning(
                        "AutomationDeliveryService onFailure backlog enqueue failed",
                        {
                          sourceTaskId: input.taskId,
                          cause,
                        },
                      ).pipe(Effect.as(null)),
                    ),
                  );
                if (enqueued !== null) {
                  chainedBacklogItemId = enqueued.id;
                }
              }

              return {
                ...(chainedTaskId === undefined ? {} : { chainedTaskId }),
                ...(chainedBacklogItemId === undefined ? {} : { chainedBacklogItemId }),
              };
            }

            return {};
          });

          const statusMatchesPolicy =
            delivery === undefined ||
            (input.status === "succeeded"
              ? delivery.onSuccess !== false
              : delivery.onFailure !== false);

          if (!statusMatchesPolicy) {
            yield* emitAutomationSettledMilestone;
            const chainResult = yield* runChaining;
            return {
              deliveredTargets,
              suppressedReason: "status_filtered",
              nextHash,
              milestoneEmitted,
              ...chainResult,
            };
          }

          if (
            delivery?.notifyOnlyOnAction === true &&
            input.status === "succeeded" &&
            (input.summaryText.trim().length === 0 || NO_ACTION_RE.test(input.summaryText))
          ) {
            yield* emitAutomationSettledMilestone;
            const chainResult = yield* runChaining;
            return {
              deliveredTargets,
              suppressedReason: "no_action",
              nextHash,
              milestoneEmitted,
              ...chainResult,
            };
          }

          const statusChanged =
            input.lastRunStatus !== undefined &&
            input.lastRunStatus !== null &&
            input.lastRunStatus !== "never" &&
            input.lastRunStatus !== input.status;

          if (
            delivery?.suppressIfUnchanged === true &&
            input.status === "succeeded" &&
            !statusChanged &&
            input.lastDeliveryHash != null &&
            input.lastDeliveryHash === nextHash
          ) {
            yield* emitAutomationSettledMilestone;
            const chainResult = yield* runChaining;
            return {
              deliveredTargets,
              suppressedReason: "unchanged",
              nextHash,
              milestoneEmitted,
              ...chainResult,
            };
          }

          const targets = delivery?.targets ?? [];
          const inlineActions: ReadonlyArray<ChannelInlineAction> | undefined =
            input.taskId !== undefined
              ? [
                  { label: "Run now", callbackData: `automation:run:${input.taskId}` },
                  { label: "Pause", callbackData: `automation:pause:${input.taskId}` },
                ]
              : undefined;

          for (const target of targets) {
            switch (target.kind) {
              case "channel": {
                const channelText = formatChannelDeliveryText({
                  title: input.title,
                  status: input.status,
                  summaryText: input.summaryText,
                  format: target.format,
                });
                const deliverFn =
                  options?.deliverChannelMessage ?? getChannelGateway()?.deliverMessage;
                if (deliverFn === undefined) {
                  targetErrors.push(`Channel delivery unavailable for ${target.channel}.`);
                  break;
                }
                const res = yield* deliverFn({
                  channel: target.channel,
                  ...(target.conversationId === undefined
                    ? {}
                    : { conversationId: target.conversationId }),
                  text: channelText,
                  ...(parsedThreadId === null ? {} : { threadId: parsedThreadId }),
                  ...(inlineActions === undefined ? {} : { inlineActions }),
                }).pipe(
                  Effect.catchCause((cause) =>
                    Effect.succeed<ChannelDeliveryMessageResult>({
                      delivered: false,
                      error: String(cause),
                    }),
                  ),
                );
                if (res.delivered || res.queued) {
                  deliveredTargets.push("channel");
                } else if (res.error !== undefined) {
                  targetErrors.push(res.error);
                }
                break;
              }
              case "approval_gateway": {
                const riskLevel: ApprovalRiskLevel = input.status === "failed" ? "high" : "low";
                if (
                  target.minRiskLevel !== undefined &&
                  !meetsApprovalRiskThreshold(riskLevel, target.minRiskLevel)
                ) {
                  break;
                }
                const dispatchFn =
                  options?.dispatchApproval ?? getApprovalGateway()?.dispatchNotification;
                if (dispatchFn === undefined) {
                  targetErrors.push("Approval gateway unavailable.");
                  break;
                }
                const res = yield* dispatchFn({
                  title: `${input.status === "succeeded" ? "Automation completed" : "Automation failed"}: ${input.title}`,
                  summary: truncateText(input.summaryText, CONCISE_CHANNEL_MAX_CHARS),
                  riskLevel,
                  threadId: parsedThreadId,
                  occurredAt: nowIso,
                }).pipe(
                  Effect.catchCause((cause) =>
                    Effect.succeed<ApprovalGatewayService.ApprovalGatewayDispatchResult>({
                      delivered: false,
                      status: null,
                      reason: String(cause),
                    }),
                  ),
                );
                if (res.delivered) {
                  deliveredTargets.push("approval_gateway");
                } else if (res.reason !== undefined) {
                  targetErrors.push(res.reason);
                }
                break;
              }
              case "obsidian_daily_log": {
                const projectName = yield* resolveProjectName(input, target.projectName);
                const wrote = yield* appendObsidianDailyLogEntry({
                  projectName,
                  title: input.title,
                  status: input.status,
                  summaryText: input.summaryText,
                  threadId: parsedThreadId,
                  occurredAtIso: nowIso,
                }).pipe(
                  Effect.catchCause((cause) => {
                    const squashed = Cause.squash(cause);
                    targetErrors.push(
                      squashed instanceof Error
                        ? squashed.message
                        : "Failed to write Obsidian daily log.",
                    );
                    return Effect.succeed(false);
                  }),
                );
                if (wrote) {
                  deliveredTargets.push("obsidian_daily_log");
                }
                break;
              }
              case "in_app": {
                const emitted = yield* emitAutomationSettledMilestone;
                if (emitted || input.backlogItemId !== undefined) {
                  deliveredTargets.push("in_app");
                }
                break;
              }
            }
          }

          yield* emitAutomationSettledMilestone;
          const chainResult = yield* runChaining;

          return {
            deliveredTargets,
            nextHash,
            milestoneEmitted,
            ...chainResult,
            ...(targetErrors.length === 0 ? {} : { targetErrors }),
          };
        });

      return AutomationDeliveryService.of({
        deliverRunOutcome,
        bindRuntime,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = (
  options?: AutomationDeliveryTestOptions,
): Layer.Layer<AutomationDeliveryService> => makeLayer(options);
