import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  IsoDateTime,
  MilestoneId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStoreV2 from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as CostBudgetGuard from "../workspace/CostBudgetGuard.ts";
import * as SelfImprovingMemoryService from "../workspace/SelfImprovingMemoryService.ts";
import * as OrbisVoiceAgentService from "./OrbisVoiceAgentService.ts";

function makeProjectRow(input: {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot?: string;
  readonly updatedAt?: string;
  readonly archivedAt?: string | null;
}): ProjectStoreV2.ProjectRow {
  const ts = IsoDateTime.make(input.updatedAt ?? "2026-12-20T10:00:00.000Z");
  return {
    projectId: ProjectId.make(input.id),
    title: input.title,
    hasCustomTitle: true,
    workspaceRoot: input.workspaceRoot ?? `/tmp/${input.id}`,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: input.archivedAt ? IsoDateTime.make(input.archivedAt) : null,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
}

function makeThreadShell(projectId: ProjectId, threadId: ThreadId): OrchestrationV2ThreadShell {
  const now = DateTime.makeUnsafe("2026-12-20T10:00:00.000Z");
  return {
    createdBy: "user",
    creationSource: "server",
    id: threadId,
    projectId,
    title: "Orbis Voice",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: null,
    activeRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
  };
}

function makeLaunchResult(
  projectId: ProjectId,
  threadId: ThreadId,
  runId: RunId,
): ThreadLaunchService.ThreadLaunchResult {
  const now = DateTime.makeUnsafe("2026-12-20T10:00:00.000Z");
  const projection: OrchestrationV2ThreadProjection = {
    thread: makeThreadShell(projectId, threadId) as never,
    runs: [
      {
        id: runId,
        threadId,
        projectId,
        userMessageId: "msg-1" as never,
        status: "running",
        mode: "auto",
        modelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: now,
        updatedAt: now,
      } as never,
    ],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
  };
  return { threadId, projection, resumed: false };
}

describe("OrbisVoiceAgentService", () => {
  it.effect("degrades cleanly when optional orchestration services are absent", () =>
    Effect.gen(function* () {
      const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;
      expect(yield* agent.hasPendingApproval).toBe(false);

      const approvalReply = yield* agent.respondToPendingApproval("accept", "en");
      expect(approvalReply.handled).toBe(false);

      const interruptReply = yield* agent.interruptActiveRun();
      expect(interruptReply.interrupted).toBe(false);

      const result = yield* agent.dispatchVoiceTask({
        text: "cek git status",
        language: "id",
      });
      expect(result.status).toBe("unavailable");
      expect(result.threadRef).toBeNull();
      expect(result.spokenSummary.length).toBeGreaterThan(0);
    }).pipe(Effect.provide(OrbisVoiceAgentService.layer)),
  );

  it.effect(
    "auto-resolves project by explicit activeProjectId, spoken title, then most recently updated",
    () =>
      Effect.gen(function* () {
        const alpha = makeProjectRow({
          id: "proj-alpha",
          title: "Alpha Core",
          updatedAt: "2026-12-19T10:00:00.000Z",
        });
        const beta = makeProjectRow({
          id: "proj-beta",
          title: "Billing API",
          updatedAt: "2026-12-21T10:00:00.000Z",
        });
        const archived = makeProjectRow({
          id: "proj-archived",
          title: "Legacy App",
          updatedAt: "2026-12-23T10:00:00.000Z",
          archivedAt: "2026-12-23T11:00:00.000Z",
        });

        const launchedProjects: Array<string> = [];
        let launchCounter = 0;

        const projectStoreLayer = Layer.mock(ProjectStoreV2.ProjectStoreV2)({
          list: () => Effect.succeed([alpha, beta, archived]),
        });

        const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) => {
            launchCounter += 1;
            launchedProjects.push(input.projectId);
            const threadId = input.threadId ?? ThreadId.make(`thread-${launchCounter}`);
            return Effect.succeed(
              makeLaunchResult(input.projectId, threadId, RunId.make(`run-${launchCounter}`)),
            );
          },
        });

        const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(null),
        });

        const appLayer = OrbisVoiceAgentService.layer.pipe(
          Layer.provide(Layer.mergeAll(projectStoreLayer, launchLayer, threadsLayer)),
        );

        yield* Effect.gen(function* () {
          const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;

          // 1. Explicit activeProjectId wins even when another project is newer or mentioned.
          const res1 = yield* agent.dispatchVoiceTask({
            text: "cek repo Billing API",
            language: "id",
            activeProjectId: "proj-alpha",
          });
          expect(res1.threadRef?.projectId).toBe("proj-alpha");
          expect(res1.threadRef?.projectTitle).toBe("Alpha Core");

          // 2. Spoken project title matches case-insensitively when activeProjectId is absent.
          const res2 = yield* agent.dispatchVoiceTask({
            text: "tolong cek error di alpha core",
            language: "id",
          });
          expect(res2.threadRef?.projectId).toBe("proj-alpha");

          // 3. Most recently updated non-archived project wins when neither is specified.
          const res3 = yield* agent.dispatchVoiceTask({
            text: "cek git status",
            language: "id",
          });
          expect(res3.threadRef?.projectId).toBe("proj-beta");
          expect(res3.threadRef?.projectTitle).toBe("Billing API");
        }).pipe(Effect.provide(appLayer));

        expect(launchedProjects).toEqual(["proj-alpha", "proj-alpha", "proj-beta"]);
      }),
  );

  it.effect("falls back to scratch project when no active projects exist", () =>
    Effect.gen(function* () {
      const scratchId = ProjectId.make("proj-scratch");
      const launchedProjects: Array<ProjectId> = [];

      const projectStoreLayer = Layer.mock(ProjectStoreV2.ProjectStoreV2)({
        list: () => Effect.succeed([]),
      });
      const managedFoldersLayer = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
        namedProjectsRoot: "/tmp/orbis-named",
        ensureScratchProject: Effect.succeed({ projectId: scratchId }),
      });
      const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) => {
          launchedProjects.push(input.projectId);
          return Effect.succeed(
            makeLaunchResult(
              input.projectId,
              input.threadId ?? ThreadId.make("thread-scratch"),
              RunId.make("run-scratch"),
            ),
          );
        },
      });
      const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(null),
      });

      const appLayer = OrbisVoiceAgentService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(projectStoreLayer, managedFoldersLayer, launchLayer, threadsLayer),
        ),
      );

      yield* Effect.gen(function* () {
        const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;
        const result = yield* agent.dispatchVoiceTask({
          text: "create a quick script",
          language: "en",
        });
        expect(result.status).toBe("completed");
        expect(result.threadRef?.projectId).toBe(scratchId);
        expect(result.threadRef?.projectTitle).toBe("No project");
      }).pipe(Effect.provide(appLayer));

      expect(launchedProjects).toEqual([scratchId]);
    }),
  );

  it.effect("returns budget_blocked without launching a thread when CostBudgetGuard fails", () =>
    Effect.gen(function* () {
      let launchCalled = false;
      const budgetLayer = Layer.mock(CostBudgetGuard.CostBudgetGuard)({
        checkDispatch: () =>
          Effect.fail(
            new CostBudgetGuard.CostBudgetExceededError({
              message: "Monthly budget limit exceeded.",
              spentUsd: 100,
              hardLimitUsd: 100,
            }),
          ),
      });
      const projectStoreLayer = Layer.mock(ProjectStoreV2.ProjectStoreV2)({
        list: () => Effect.succeed([makeProjectRow({ id: "proj-1", title: "Orbis" })]),
      });
      const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: () => {
          launchCalled = true;
          return Effect.die("should not launch when budget blocked");
        },
      });

      const appLayer = OrbisVoiceAgentService.layer.pipe(
        Layer.provide(Layer.mergeAll(budgetLayer, projectStoreLayer, launchLayer)),
      );

      yield* Effect.gen(function* () {
        const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;
        const res = yield* agent.dispatchVoiceTask({
          text: "fix all typescript errors",
          language: "en",
        });
        expect(res.status).toBe("budget_blocked");
        expect(res.threadRef).toBeNull();
        expect(res.spokenSummary.toLowerCase()).toContain("budget");
        expect(launchCalled).toBe(false);
      }).pipe(Effect.provide(appLayer));
    }),
  );

  it.effect(
    "launches thread, persists 0o600 binding, reuses it on next turn, and summarizes run_settled reply",
    () =>
      Effect.gen(function* () {
        const project = makeProjectRow({ id: "proj-orbis", title: "Orbis" });
        const runId1 = RunId.make("run-voice-1");
        const runId2 = RunId.make("run-voice-2");
        let createdThreadId: ThreadId | null = null;
        let launchedPrompt = "";
        let sentCount = 0;

        const projectStoreLayer = Layer.mock(ProjectStoreV2.ProjectStoreV2)({
          list: () => Effect.succeed([project]),
        });
        const memoryLayer = Layer.mock(SelfImprovingMemoryService.SelfImprovingMemoryService)({
          augmentPromptForThread: (input) =>
            Effect.succeed(
              `<recalled_obsidian_memory>Use vp test</recalled_obsidian_memory>\n\n${input.text}`,
            ),
        });
        const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        } as unknown as ServerSettings.ServerSettingsService["Service"]);

        const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) => {
            createdThreadId = input.threadId ?? ThreadId.make("thread-orbis-voice");
            launchedPrompt = input.initialMessage?.text ?? "";
            return Effect.succeed(makeLaunchResult(input.projectId, createdThreadId, runId1));
          },
        });

        const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed(
              createdThreadId !== null && id === createdThreadId
                ? makeThreadShell(project.projectId, createdThreadId)
                : null,
            ),
          sendToThread: () => {
            sentCount += 1;
            return Effect.succeed({
              run: { id: runId2 },
            } as never);
          },
          getThreadRecords: (threadId, fields) => {
            if ((fields as ReadonlyArray<string>).includes("messages")) {
              return Effect.succeed({
                thread: makeThreadShell(project.projectId, threadId),
                messages: [
                  {
                    id: "msg-assistant-1" as never,
                    threadId,
                    runId: runId1,
                    role: "assistant" as const,
                    text: "## Summary\n\nAll **28 tests** passed in `orbisVoice.test.ts`.\n```ts\nconst ok = true;\n```",
                    attachments: [],
                    createdAt: DateTime.makeUnsafe("2026-12-20T10:01:00.000Z"),
                    updatedAt: DateTime.makeUnsafe("2026-12-20T10:01:00.000Z"),
                  },
                ],
              } as never);
            }
            return Effect.succeed({
              thread: makeThreadShell(project.projectId, threadId),
            } as never);
          },
          streamDomainEvents: Stream.empty,
        });

        const textGenLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateTranscriptionPostProcessing: () =>
            Effect.succeed({
              transcription: "All 28 tests in orbisVoice passed cleanly.",
              modelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
            } as never),
        });

        const configLayer = ServerConfig.layerTest(process.cwd(), {
          prefix: "orbis-voice-binding-",
        }).pipe(Layer.provideMerge(NodeServices.layer));

        const baseLayer = Layer.mergeAll(
          configLayer,
          MilestoneHub.layer,
          projectStoreLayer,
          memoryLayer,
          settingsLayer,
          launchLayer,
          threadsLayer,
          textGenLayer,
        );

        const appLayer = OrbisVoiceAgentService.layer.pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;
          const hub = yield* MilestoneHub.MilestoneHub;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const config = yield* ServerConfig.ServerConfig;

          const boundRefs: Array<OrbisVoiceAgentService.VoiceAgentThreadRef> = [];
          const pills: Array<{ readonly label: string; readonly status: string }> = [];
          const boundSignal = yield* Deferred.make<OrbisVoiceAgentService.VoiceAgentThreadRef>();

          const fiber = yield* agent
            .dispatchVoiceTask({
              text: "jalankan test orbisVoice",
              language: "en",
              onThreadBound: (ref) =>
                Effect.sync(() => {
                  boundRefs.push(ref);
                }).pipe(Effect.andThen(Deferred.succeed(boundSignal, ref)), Effect.asVoid),
              onToolPill: (pill) =>
                Effect.sync(() => {
                  pills.push(pill);
                }),
            })
            .pipe(Effect.forkChild);

          const ref = yield* Deferred.await(boundSignal);
          expect(ref.projectId).toBe("proj-orbis");
          expect(createdThreadId).toBe(ref.threadId);
          expect(launchedPrompt).toContain("<recalled_obsidian_memory>");
          expect(launchedPrompt).toContain("jalankan test orbisVoice");

          // Verify bindings.json was persisted with 0o600 permissions.
          const bindingsPath = path.join(config.stateDir, "voice", "bindings.json");
          const stat = yield* fs.stat(bindingsPath);
          expect(stat.mode & 0o777).toBe(0o600);

          yield* hub.publish({
            id: MilestoneId.make("m-settled-1"),
            type: "thread.run_settled",
            occurredAt: IsoDateTime.make("2026-12-20T10:01:00.000Z"),
            projectId: project.projectId,
            threadId: ThreadId.make(ref.threadId),
            parentThreadId: null,
            actor: { type: "agent" },
            isSubagentChild: false,
            runId: runId1,
            outcome: "completed",
          });

          const result = yield* Fiber.join(fiber);
          expect(result.status).toBe("completed");
          expect(result.spokenSummary).toBe("All 28 tests in orbisVoice passed cleanly.");
          expect(result.threadRef?.runId).toBe(runId1);
          expect(pills.some((p) => p.status === "done")).toBe(true);

          // Second dispatch for the same project reuses the persisted Orbis Voice thread via sendToThread.
          const secondBound = yield* Deferred.make<OrbisVoiceAgentService.VoiceAgentThreadRef>();
          const fiber2 = yield* agent
            .dispatchVoiceTask({
              text: "run tests again",
              language: "en",
              onThreadBound: (nextRef) =>
                Deferred.succeed(secondBound, nextRef).pipe(Effect.asVoid),
            })
            .pipe(Effect.forkChild);

          const ref2 = yield* Deferred.await(secondBound);
          expect(ref2.threadId).toBe(ref.threadId);
          expect(sentCount).toBe(1);

          yield* hub.publish({
            id: MilestoneId.make("m-settled-2"),
            type: "thread.run_settled",
            occurredAt: IsoDateTime.make("2026-12-20T10:02:00.000Z"),
            projectId: project.projectId,
            threadId: ThreadId.make(ref.threadId),
            parentThreadId: null,
            actor: { type: "agent" },
            isSubagentChild: false,
            runId: runId2,
            outcome: "completed",
          });

          const result2 = yield* Fiber.join(fiber2);
          expect(result2.status).toBe("completed");
        }).pipe(Effect.scoped, Effect.provide(appLayer));
      }),
  );

  it.effect(
    "handles needs_input approval prompt -> hasPendingApproval -> respondToPendingApproval('accept')",
    () =>
      Effect.gen(function* () {
        const project = makeProjectRow({ id: "proj-sec", title: "Security" });
        const threadId = ThreadId.make("thread-approval");
        const runId = RunId.make("run-approval");
        const requestId = RuntimeRequestId.make("req-rm-1");
        const respondedCalls: Array<{
          readonly threadId: ThreadId;
          readonly requestId: RuntimeRequestId;
          readonly decision: "accept" | "decline";
        }> = [];
        const now = DateTime.makeUnsafe("2026-12-20T10:00:00.000Z");

        const projectStoreLayer = Layer.mock(ProjectStoreV2.ProjectStoreV2)({
          list: () => Effect.succeed([project]),
        });
        const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) => Effect.succeed(makeLaunchResult(input.projectId, threadId, runId)),
        });
        const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(null),
          getThreadRecords: (_tid, fields) => {
            if ((fields as ReadonlyArray<string>).includes("runtimeRequests")) {
              return Effect.succeed({
                thread: makeThreadShell(project.projectId, threadId),
                runtimeRequests: [
                  {
                    id: requestId,
                    nodeId: NodeId.make("node-1"),
                    providerTurnId: null,
                    nativeRequestRef: null,
                    kind: "command" as const,
                    status: "pending" as const,
                    responseCapability: { type: "message" as const },
                    createdAt: now,
                    resolvedAt: null,
                  },
                ],
                turnItems: [
                  {
                    id: TurnItemId.make("item-cmd-1"),
                    nodeId: NodeId.make("node-1"),
                    type: "command_execution" as const,
                    status: "waiting" as const,
                    ordinal: 0,
                    input: "rm -rf ./dist",
                    createdAt: now,
                    updatedAt: now,
                  },
                  {
                    id: TurnItemId.make("item-app-1"),
                    nodeId: NodeId.make("node-1"),
                    type: "approval_request" as const,
                    status: "waiting" as const,
                    ordinal: 1,
                    requestId,
                    requestKind: "command" as const,
                    prompt: "rm -rf ./dist",
                    createdAt: now,
                    updatedAt: now,
                  },
                ],
              } as never);
            }
            return Effect.succeed({
              thread: makeThreadShell(project.projectId, threadId),
              messages: [
                {
                  id: "msg-done" as never,
                  threadId,
                  runId,
                  role: "assistant" as const,
                  text: "Cleaned dist directory.",
                  attachments: [],
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            } as never);
          },
          dispatch: (cmd) => {
            if (
              cmd.type === "runtime-request.respond" &&
              (cmd.decision === "accept" || cmd.decision === "decline")
            ) {
              respondedCalls.push({
                threadId: cmd.threadId,
                requestId: cmd.requestId,
                decision: cmd.decision,
              });
            }
            return Effect.succeed({ sequence: 1, storedEvents: [] } as never);
          },
          streamDomainEvents: Stream.empty,
        });

        const baseLayer = Layer.mergeAll(
          MilestoneHub.layer,
          projectStoreLayer,
          launchLayer,
          threadsLayer,
        );
        const appLayer = OrbisVoiceAgentService.layer.pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;
          const hub = yield* MilestoneHub.MilestoneHub;
          const boundSignal = yield* Deferred.make<void>();
          const approvalSignal = yield* Deferred.make<{
            readonly requestId: string;
            readonly summary: string;
            readonly risk: "low" | "medium" | "high";
          }>();

          const fiber = yield* agent
            .dispatchVoiceTask({
              text: "clean dist build folder",
              language: "en",
              onThreadBound: () => Deferred.succeed(boundSignal, undefined).pipe(Effect.asVoid),
              onApprovalPrompt: (prompt) =>
                Deferred.succeed(approvalSignal, prompt).pipe(Effect.asVoid),
            })
            .pipe(Effect.forkChild);

          yield* Deferred.await(boundSignal);

          yield* hub.publish({
            id: MilestoneId.make("m-needs-input"),
            type: "thread.needs_input",
            occurredAt: IsoDateTime.make("2026-12-20T10:00:10.000Z"),
            projectId: project.projectId,
            threadId,
            parentThreadId: null,
            actor: { type: "agent" },
            isSubagentChild: false,
            requestId,
            kind: "approval",
          });

          const prompt = yield* Deferred.await(approvalSignal);
          expect(prompt.requestId).toBe(requestId);
          expect(prompt.risk).toBe("high");
          expect(prompt.summary).toContain("rm -rf ./dist");
          expect(yield* agent.hasPendingApproval).toBe(true);

          const approvalRes = yield* agent.respondToPendingApproval("accept", "en");
          expect(approvalRes.handled).toBe(true);
          expect(yield* agent.hasPendingApproval).toBe(false);
          expect(respondedCalls).toEqual([{ threadId, requestId, decision: "accept" }]);

          yield* hub.publish({
            id: MilestoneId.make("m-settled-approval"),
            type: "thread.run_settled",
            occurredAt: IsoDateTime.make("2026-12-20T10:00:20.000Z"),
            projectId: project.projectId,
            threadId,
            parentThreadId: null,
            actor: { type: "agent" },
            isSubagentChild: false,
            runId,
            outcome: "completed",
          });

          const result = yield* Fiber.join(fiber);
          expect(result.status).toBe("completed");
          expect(result.spokenSummary).toBe("Cleaned dist directory.");
        }).pipe(Effect.scoped, Effect.provide(appLayer));
      }),
  );

  it.effect("interruptActiveRun() cancels active run and clears pending state cleanly", () =>
    Effect.gen(function* () {
      const project = makeProjectRow({ id: "proj-int", title: "Interruptible" });
      const threadId = ThreadId.make("thread-interrupt");
      const runId = RunId.make("run-interrupt");
      const interruptedThreads: Array<ThreadId> = [];

      const projectStoreLayer = Layer.mock(ProjectStoreV2.ProjectStoreV2)({
        list: () => Effect.succeed([project]),
      });
      const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) => Effect.succeed(makeLaunchResult(input.projectId, threadId, runId)),
      });
      const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: () => Effect.succeed(null),
        interruptThread: (input) => {
          interruptedThreads.push(input.threadId);
          return Effect.succeed({
            type: "interrupt_requested",
            run: { id: runId },
            dispatch: { sequence: 2, storedEvents: [] },
          } as never);
        },
        streamDomainEvents: Stream.empty,
      });

      const baseLayer = Layer.mergeAll(
        MilestoneHub.layer,
        projectStoreLayer,
        launchLayer,
        threadsLayer,
      );
      const appLayer = OrbisVoiceAgentService.layer.pipe(Layer.provideMerge(baseLayer));

      yield* Effect.gen(function* () {
        const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;
        const boundSignal = yield* Deferred.make<void>();

        const fiber = yield* agent
          .dispatchVoiceTask({
            text: "refactor seluruh backend",
            language: "id",
            onThreadBound: () => Deferred.succeed(boundSignal, undefined).pipe(Effect.asVoid),
          })
          .pipe(Effect.forkChild);

        yield* Deferred.await(boundSignal);

        const interruptOutcome = yield* agent.interruptActiveRun();
        expect(interruptOutcome.interrupted).toBe(true);
        expect(interruptedThreads).toEqual([threadId]);

        const result = yield* Fiber.join(fiber);
        expect(result.status).toBe("interrupted");
        expect(yield* agent.hasPendingApproval).toBe(false);

        const secondInterrupt = yield* agent.interruptActiveRun();
        expect(secondInterrupt.interrupted).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(appLayer));
    }),
  );

  it.effect(
    "falls back to deterministic markdown stripping when TextGeneration fails and supports decline approval",
    () =>
      Effect.gen(function* () {
        const project = makeProjectRow({ id: "proj-fb", title: "Fallback" });
        const threadId = ThreadId.make("thread-fallback");
        const runId = RunId.make("run-fallback");
        const requestId = RuntimeRequestId.make("req-decline");
        const now = DateTime.makeUnsafe("2026-12-20T10:00:00.000Z");
        const responded: Array<"accept" | "decline"> = [];

        const projectStoreLayer = Layer.mock(ProjectStoreV2.ProjectStoreV2)({
          list: () => Effect.succeed([project]),
        });
        const launchLayer = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (input) => Effect.succeed(makeLaunchResult(input.projectId, threadId, runId)),
        });
        const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadShell: () => Effect.succeed(null),
          getThreadRecords: (_tid, fields) => {
            if ((fields as ReadonlyArray<string>).includes("runtimeRequests")) {
              return Effect.succeed({
                thread: makeThreadShell(project.projectId, threadId),
                runtimeRequests: [],
                turnItems: [],
              } as never);
            }
            return Effect.succeed({
              thread: makeThreadShell(project.projectId, threadId),
              messages: [
                {
                  id: "msg-md" as never,
                  threadId,
                  runId,
                  role: "assistant" as const,
                  text: "### Hasil\n- **Sukses** memperbaiki `auth.ts`!\n```ts\nexport const x = 1;\n```\nSemua tes hijau.",
                  attachments: [],
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            } as never);
          },
          dispatch: (cmd) => {
            if (
              cmd.type === "runtime-request.respond" &&
              (cmd.decision === "accept" || cmd.decision === "decline")
            ) {
              responded.push(cmd.decision);
            }
            return Effect.succeed({ sequence: 1, storedEvents: [] } as never);
          },
          streamDomainEvents: Stream.empty,
        });
        const failingTextGen = Layer.mock(TextGeneration.TextGeneration)({
          generateTranscriptionPostProcessing: () =>
            Effect.fail({ _tag: "TextGenerationError" } as never),
        });

        const baseLayer = Layer.mergeAll(
          MilestoneHub.layer,
          projectStoreLayer,
          launchLayer,
          threadsLayer,
          failingTextGen,
        );
        const appLayer = OrbisVoiceAgentService.layer.pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const agent = yield* OrbisVoiceAgentService.OrbisVoiceAgentService;
          const hub = yield* MilestoneHub.MilestoneHub;
          const boundSignal = yield* Deferred.make<void>();
          const approvalSignal = yield* Deferred.make<void>();

          const fiber = yield* agent
            .dispatchVoiceTask({
              text: "perbaiki auth",
              language: "id",
              onThreadBound: () => Deferred.succeed(boundSignal, undefined).pipe(Effect.asVoid),
              onApprovalPrompt: () =>
                Deferred.succeed(approvalSignal, undefined).pipe(Effect.asVoid),
            })
            .pipe(Effect.forkChild);

          yield* Deferred.await(boundSignal);

          yield* hub.publish({
            id: MilestoneId.make("m-decline-need"),
            type: "thread.needs_input",
            occurredAt: IsoDateTime.make("2026-12-20T10:00:05.000Z"),
            projectId: project.projectId,
            threadId,
            parentThreadId: null,
            actor: { type: "agent" },
            isSubagentChild: false,
            requestId,
            kind: "approval",
          });

          yield* Deferred.await(approvalSignal);
          const declineRes = yield* agent.respondToPendingApproval("decline", "id");
          expect(declineRes.handled).toBe(true);
          expect(responded).toEqual(["decline"]);

          yield* hub.publish({
            id: MilestoneId.make("m-decline-settled"),
            type: "thread.run_settled",
            occurredAt: IsoDateTime.make("2026-12-20T10:00:10.000Z"),
            projectId: project.projectId,
            threadId,
            parentThreadId: null,
            actor: { type: "agent" },
            isSubagentChild: false,
            runId,
            outcome: "completed",
          });

          const result = yield* Fiber.join(fiber);
          expect(result.status).toBe("completed");
          expect(result.spokenSummary).not.toContain("```");
          expect(result.spokenSummary).not.toContain("**");
          expect(result.spokenSummary).not.toContain("###");
          expect(result.spokenSummary).toContain("auth.ts");
        }).pipe(Effect.scoped, Effect.provide(appLayer));
      }),
  );
});
