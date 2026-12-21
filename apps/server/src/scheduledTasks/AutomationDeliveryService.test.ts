import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type MilestoneEvent,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ServerSettings from "../serverSettings.ts";
import type * as ApprovalGatewayService from "../workspace/ApprovalGatewayService.ts";
import * as AutomationDeliveryService from "./AutomationDeliveryService.ts";

describe("AutomationDeliveryService", () => {
  it.effect(
    "suppresses NO_ACTION and [SILENT_OK] or empty summaries when notifyOnlyOnAction is true",
    () =>
      Effect.gen(function* () {
        const channelCalls: Array<AutomationDeliveryService.ChannelDeliveryMessageInput> = [];
        const layer = AutomationDeliveryService.makeLayerForTest({
          deliverChannelMessage: (input) =>
            Effect.sync(() => {
              channelCalls.push(input);
              return { delivered: true };
            }),
        }).pipe(Layer.provideMerge(MilestoneHub.layer));

        yield* Effect.gen(function* () {
          const svc = yield* AutomationDeliveryService.AutomationDeliveryService;
          const hub = yield* MilestoneHub.MilestoneHub;
          const events: Array<MilestoneEvent> = [];
          const stream = yield* hub.subscribe({ types: ["automation.run_settled"] });
          yield* stream.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                events.push(event);
              }),
            ),
            Effect.forkScoped,
          );
          yield* Effect.yieldNow;

          const delivery = {
            targets: [
              { kind: "channel" as const, channel: "telegram" as const, conversationId: "chat-1" },
            ],
            notifyOnlyOnAction: true,
          };

          const r1 = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-silent-1"),
            title: "Daily check",
            status: "succeeded",
            summaryText: "Checked repo: NO_ACTION needed today.",
            delivery,
          });
          expect(r1.suppressedReason).toBe("no_action");
          expect(r1.deliveredTargets).toEqual([]);
          expect(r1.milestoneEmitted).toBe(true);

          const r2 = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-silent-2"),
            title: "Daily check",
            status: "succeeded",
            summaryText: "   [silent_ok] ",
            delivery,
          });
          expect(r2.suppressedReason).toBe("no_action");
          expect(r2.deliveredTargets).toEqual([]);

          const r3 = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-silent-3"),
            title: "Daily check",
            status: "succeeded",
            summaryText: "   ",
            delivery,
          });
          expect(r3.suppressedReason).toBe("no_action");
          expect(channelCalls).toHaveLength(0);

          // Failures ALWAYS deliver even if body mentions NO_ACTION.
          const r4 = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-silent-4"),
            title: "Daily check",
            status: "failed",
            summaryText: "NO_ACTION crashed",
            delivery,
          });
          expect(r4.suppressedReason).toBeUndefined();
          expect(r4.deliveredTargets).toEqual(["channel"]);
          expect(channelCalls).toHaveLength(1);

          yield* Effect.yieldNow;
          expect(events).toHaveLength(4);
        }).pipe(Effect.scoped, Effect.provide(layer));
      }),
  );

  it.effect(
    "suppresses unchanged SHA-256 outputs (ignoring ISO timestamps & UUIDs) unless status changed or failed",
    () =>
      Effect.gen(function* () {
        const delivered: Array<string> = [];
        const layer = AutomationDeliveryService.makeLayerForTest({
          deliverChannelMessage: (input) =>
            Effect.sync(() => {
              delivered.push(input.text);
              return { delivered: true };
            }),
        });

        yield* Effect.gen(function* () {
          const svc = yield* AutomationDeliveryService.AutomationDeliveryService;
          const delivery = {
            targets: [
              { kind: "channel" as const, channel: "slack" as const, conversationId: "C123" },
            ],
            suppressIfUnchanged: true,
          };

          const first = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-hash"),
            title: "Monitor",
            status: "succeeded",
            summaryText:
              "All 3 checks green at 2026-12-20T01:00:00.123Z for run 123e4567-e89b-12d3-a456-426614174000",
            delivery,
            lastDeliveryHash: null,
            lastRunStatus: "never",
          });
          expect(first.suppressedReason).toBeUndefined();
          expect(first.deliveredTargets).toEqual(["channel"]);

          // Same logical message with different timestamp, UUID, and whitespace -> suppressed!
          const second = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-hash"),
            title: "Monitor",
            status: "succeeded",
            summaryText:
              "All 3 checks green at   2026-12-20T02:00:00Z for run 999e4567-e89b-12d3-a456-426614174999",
            delivery,
            lastDeliveryHash: first.nextHash,
            lastRunStatus: "succeeded",
          });
          expect(second.suppressedReason).toBe("unchanged");
          expect(second.deliveredTargets).toEqual([]);
          expect(second.nextHash).toBe(first.nextHash);

          // Same hash, but status transitioned failed -> succeeded => MUST deliver!
          const recovery = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-hash"),
            title: "Monitor",
            status: "succeeded",
            summaryText:
              "All 3 checks green at 2026-12-20T03:00:00Z for run 111e4567-e89b-12d3-a456-426614174111",
            delivery,
            lastDeliveryHash: first.nextHash,
            lastRunStatus: "failed",
          });
          expect(recovery.suppressedReason).toBeUndefined();
          expect(recovery.deliveredTargets).toEqual(["channel"]);
          expect(delivered).toHaveLength(2);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "fans out across channel (concise bound + inline actions), approval gateway, obsidian daily log with secret redaction, and in_app",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vaultDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-auto-delivery-vault-" });
        yield* TestClock.setTime(Date.parse("2026-12-20T14:30:00.000Z"));

        const channelCalls: Array<AutomationDeliveryService.ChannelDeliveryMessageInput> = [];
        const approvalCalls: Array<ApprovalGatewayService.ApprovalGatewayNotificationInput> = [];

        const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
          projectMemory: {
            obsidianVaultPath: vaultDir,
            redactSecrets: true,
          },
        });

        const layer = AutomationDeliveryService.makeLayerForTest({
          deliverChannelMessage: (input) =>
            Effect.sync(() => {
              channelCalls.push(input);
              return { delivered: true };
            }),
          dispatchApproval: (input) =>
            Effect.sync(() => {
              approvalCalls.push(input);
              return { delivered: true, status: 200 };
            }),
        }).pipe(Layer.provideMerge(Layer.mergeAll(MilestoneHub.layer, settingsLayer)));

        yield* Effect.gen(function* () {
          const svc = yield* AutomationDeliveryService.AutomationDeliveryService;
          const longSummary = `API_KEY=supersecretvalue123 ${"A".repeat(1500)}`;

          const res = yield* svc.deliverRunOutcome({
            taskId: ScheduledTaskId.make("task-fanout"),
            projectId: ProjectId.make("proj-1"),
            projectName: "MyApp",
            title: "Nightly Audit",
            status: "failed",
            summaryText: longSummary,
            threadId: ThreadId.make("thread-1"),
            runId: RunId.make("run-1"),
            delivery: {
              targets: [
                {
                  kind: "channel",
                  channel: "telegram",
                  conversationId: "tg-42",
                  format: "concise",
                },
                { kind: "approval_gateway", minRiskLevel: "medium" },
                { kind: "obsidian_daily_log" },
                { kind: "in_app" },
              ],
            },
          });

          expect(res.deliveredTargets).toEqual([
            "channel",
            "approval_gateway",
            "obsidian_daily_log",
            "in_app",
          ]);
          expect(res.milestoneEmitted).toBe(true);
          expect(channelCalls).toHaveLength(1);
          expect(channelCalls[0]?.text.length).toBeLessThanOrEqual(1_200);
          expect(channelCalls[0]?.inlineActions).toEqual([
            { label: "Run now", callbackData: "automation:run:task-fanout" },
            { label: "Pause", callbackData: "automation:pause:task-fanout" },
          ]);

          expect(approvalCalls).toHaveLength(1);
          expect(approvalCalls[0]?.riskLevel).toBe("high");

          const logPath = path.join(vaultDir, "Projects", "MyApp", "Journal", "2026-12-20.md");
          const logContent = yield* fs.readFileString(logPath);
          expect(logContent).toContain("Nightly Audit");
          expect(logContent).toContain("[REDACTED]");
          expect(logContent).not.toContain("supersecretvalue123");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses symlink escapes inside Obsidian vault daily log", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vaultDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-vault-symlink-" });
      const outsideDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-outside-" });
      const outsideFile = path.join(outsideDir, "pwned.md");
      yield* fs.writeFileString(outsideFile, "untouched");

      yield* fs.makeDirectory(path.join(vaultDir, "Projects", "MyApp", "Journal"), {
        recursive: true,
      });
      yield* fs.symlink(
        outsideFile,
        path.join(vaultDir, "Projects", "MyApp", "Journal", "2026-12-20.md"),
      );
      yield* TestClock.setTime(Date.parse("2026-12-20T05:00:00.000Z"));

      const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
        projectMemory: { obsidianVaultPath: vaultDir },
      });
      const layer = AutomationDeliveryService.makeLayerForTest().pipe(
        Layer.provideMerge(settingsLayer),
      );

      yield* Effect.gen(function* () {
        const svc = yield* AutomationDeliveryService.AutomationDeliveryService;
        const res = yield* svc.deliverRunOutcome({
          projectName: "MyApp",
          title: "Symlink test",
          status: "succeeded",
          summaryText: "Should not overwrite outside file",
          delivery: { targets: [{ kind: "obsidian_daily_log" }] },
        });
        expect(res.deliveredTargets).toEqual([]);
        expect(res.targetErrors?.[0]).toContain("symbolic link");
        expect(yield* fs.readFileString(outsideFile)).toBe("untouched");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("enforces depth-bounded post-run chaining up to cap (min(maxChainDepth ?? 3, 5))", () =>
    Effect.gen(function* () {
      const triggeredTasks: Array<ScheduledTaskId> = [];
      const enqueued: Array<{ readonly prompt: string; readonly depth: number | undefined }> = [];

      const layer = AutomationDeliveryService.makeLayerForTest({
        runScheduledTask: (taskId) =>
          Effect.sync(() => {
            triggeredTasks.push(taskId);
          }),
        enqueueBacklog: (input) =>
          Effect.sync(() => {
            enqueued.push({ prompt: input.prompt, depth: input.hookChainDepth });
            return {
              id: TrimmedNonEmptyString.make("backlog:chained-1"),
              projectId: input.projectId,
              title: input.title,
              prompt: input.prompt,
              priority: 50,
              status: "queued" as const,
              dependsOn: [],
              useWorktree: true,
              verificationRequired: true,
              threadId: null,
              error: null,
              hookChainDepth: input.hookChainDepth,
              createdAt: "2026-12-20T00:00:00.000Z",
              updatedAt: "2026-12-20T00:00:00.000Z",
            };
          }),
      });

      yield* Effect.gen(function* () {
        const svc = yield* AutomationDeliveryService.AutomationDeliveryService;
        const nextTaskId = ScheduledTaskId.make("task-next");
        const failTaskId = ScheduledTaskId.make("task-fail-handler");

        const ok = yield* svc.deliverRunOutcome({
          taskId: ScheduledTaskId.make("task-root"),
          projectId: ProjectId.make("proj-chain"),
          title: "Step 1",
          status: "succeeded",
          summaryText: "Done",
          chain: { onSuccessTaskId: nextTaskId, maxChainDepth: 10 },
          chainDepth: 4, // cap is min(10, 5) = 5 -> depth 4 < 5 runs!
        });
        expect(ok.chainedTaskId).toBe(nextTaskId);
        expect(triggeredTasks).toEqual([nextTaskId]);

        const capped = yield* svc.deliverRunOutcome({
          taskId: ScheduledTaskId.make("task-root"),
          projectId: ProjectId.make("proj-chain"),
          title: "Step 5",
          status: "succeeded",
          summaryText: "Done",
          chain: { onSuccessTaskId: nextTaskId, maxChainDepth: 10 },
          chainDepth: 5, // capped at HARD_MAX_CHAIN_DEPTH = 5
        });
        expect(capped.chainedTaskId).toBeUndefined();
        expect(triggeredTasks).toHaveLength(1);

        const failChain = yield* svc.deliverRunOutcome({
          taskId: ScheduledTaskId.make("task-root"),
          projectId: ProjectId.make("proj-chain"),
          title: "Build",
          status: "failed",
          summaryText: "Compile error",
          chain: {
            onFailureTaskId: failTaskId,
            onFailureEnqueuePrompt: TrimmedNonEmptyString.make("Diagnose build failure"),
          },
          chainDepth: 1,
        });
        expect(failChain.chainedTaskId).toBe(failTaskId);
        expect(failChain.chainedBacklogItemId).toBe("backlog:chained-1");
        expect(enqueued).toEqual([{ prompt: "Diagnose build failure", depth: 2 }]);
      }).pipe(Effect.provide(layer));
    }),
  );
});
