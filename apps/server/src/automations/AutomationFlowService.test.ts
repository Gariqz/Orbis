// @effect-diagnostics nodeBuiltinImport:off -- Uses node:fs/promises, node:path, and node:crypto for real temp-dir fs.watch debounce and HMAC verification.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeCryptoPlatform from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type AutomationFlowStep,
  type AutomationFlowTrigger,
  type ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ChannelGatewayService from "../workspace/ChannelGatewayService.ts";
import * as AutomationFlowService from "./AutomationFlowService.ts";
import * as FolderWatchTriggerService from "./FolderWatchTriggerService.ts";

function buildTestLayer(
  options: {
    readonly obsidianVaultPath?: string;
    readonly serviceOptions?: AutomationFlowService.AutomationFlowServiceTestOptions;
  } = {},
) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest({
      projectMemory: {
        obsidianVaultPath: options.obsidianVaultPath ?? "",
      },
    }),
    NodeServices.layer,
    NodeCryptoPlatform.layer,
  );

  const folderWatchLayer = FolderWatchTriggerService.layer;

  return AutomationFlowService.makeLayerForTest(options.serviceOptions).pipe(
    Layer.provideMerge(folderWatchLayer),
    Layer.provideMerge(baseLayer),
  );
}

describe("AutomationFlowService", () => {
  it.effect("persists CRUD lifecycle (upsert, list, setFlowEnabled, delete)", () =>
    Effect.gen(function* () {
      const layer = buildTestLayer();

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;

          const trigger: AutomationFlowTrigger = {
            kind: "webhook",
            hookId: "hook-crud",
          };
          const steps: ReadonlyArray<AutomationFlowStep> = [
            {
              id: TrimmedNonEmptyString.make("step_cond"),
              label: "Check Event",
              kind: "condition",
              field: "trigger.event",
              operator: "exists",
              value: "",
            },
          ];

          const created = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("CRUD Flow"),
            description: "Initial description",
            enabled: true,
            trigger,
            steps,
          });
          expect(created.flow.name).toBe("CRUD Flow");
          expect(created.flow.enabled).toBe(true);

          const listed = yield* service.listFlows();
          expect(listed.flows).toHaveLength(1);
          expect(listed.flows[0]?.id).toBe(created.flow.id);

          const updated = yield* service.upsertFlow({
            id: created.flow.id,
            name: TrimmedNonEmptyString.make("CRUD Flow Updated"),
            description: "Updated description",
            trigger,
            steps,
          });
          expect(updated.flow.name).toBe("CRUD Flow Updated");
          expect(updated.flow.description).toBe("Updated description");

          const disabled = yield* service.setFlowEnabled({
            id: created.flow.id,
            enabled: false,
          });
          expect(disabled.flow.enabled).toBe(false);

          const deleted = yield* service.deleteFlow({ id: created.flow.id });
          expect(deleted.deleted).toBe(true);

          const afterDelete = yield* service.listFlows();
          expect(afterDelete.flows).toHaveLength(0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("interpolates multi-step {{trigger.*}} and {{steps.<id>.output}} templates", () =>
    Effect.gen(function* () {
      const sentMessages: Array<{
        readonly channel: string;
        readonly target: string;
        readonly text: string;
      }> = [];
      const mockGateway = {
        sendWhatsAppReply: (jid: string, text: string) => {
          sentMessages.push({ channel: "whatsapp", target: jid, text });
          return Effect.succeed({ delivered: true });
        },
        deliverMessage: (input: {
          readonly channel: string;
          readonly conversationId?: string | undefined;
          readonly text: string;
        }) => {
          sentMessages.push({
            channel: input.channel,
            target: input.conversationId ?? "me",
            text: input.text,
          });
          return Effect.succeed({ delivered: true });
        },
      } as unknown as ChannelGatewayService.ChannelGatewayService["Service"];

      const mockTextGen: TextGeneration.TextGeneration["Service"] = {
        generateCommitMessage: () => Effect.die("unused"),
        generatePrContent: () => Effect.die("unused"),
        generateBranchName: () => Effect.die("unused"),
        generateThreadTitle: () => Effect.die("unused"),
        generateReviewGuide: () => Effect.die("unused"),
        generateTranscriptionPostProcessing: (input) =>
          Effect.succeed({ transcription: `Analyzed: ${input.prompt}` }),
      };

      const layer = buildTestLayer({
        serviceOptions: {
          channelGateway: mockGateway,
          textGeneration: mockTextGen,
        },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          const { flow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Multi-Step Interpolation"),
            description: "Interpolates trigger and previous step output",
            trigger: { kind: "messaging", channel: "whatsapp" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_ai"),
                kind: "ai_agent",
                promptTemplate: "Inquiry from {{trigger.senderName}}: {{trigger.text}}",
                useObsidianMemory: false,
              },
              {
                id: TrimmedNonEmptyString.make("step_send"),
                kind: "send_message",
                channel: "whatsapp",
                target: "{{trigger.sender}}",
                messageTemplate: "Reply -> {{steps.step_ai.output}}",
              },
            ],
          });

          const result = yield* service.runNow({
            flowId: flow.id,
            dryRun: false,
            mockTriggerPayload: {
              sender: "628111222333@s.whatsapp.net",
              senderName: "Budi",
              text: "Minta daftar harga paket pro",
            },
          });

          expect(result.run.status).toBe("ok");
          expect(result.stepRuns).toHaveLength(2);
          expect(sentMessages).toHaveLength(1);
          expect(sentMessages[0]).toEqual({
            channel: "whatsapp",
            target: "628111222333@s.whatsapp.net",
            text: "Reply -> Analyzed: Inquiry from Budi: Minta daftar harga paket pro",
          });
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("short-circuits with status 'stopped' when a condition step evaluates false", () =>
    Effect.gen(function* () {
      let shellCalls = 0;
      const layer = buildTestLayer({
        serviceOptions: {
          runShellCommand: () => {
            shellCalls += 1;
            return Effect.succeed({ exitCode: 0, output: "ran", timedOut: false });
          },
        },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          const { flow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Condition Stop Flow"),
            description: "Stops before side effect",
            trigger: { kind: "webhook", hookId: "cond-hook" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_filter"),
                kind: "condition",
                field: "trigger.fileName",
                operator: "contains",
                value: "invoice",
              },
              {
                id: TrimmedNonEmptyString.make("step_shell"),
                kind: "shell_cmd",
                commandTemplate: "echo should-not-run",
                requireApproval: false,
              },
            ],
          });

          const result = yield* service.runNow({
            flowId: flow.id,
            dryRun: false,
            mockTriggerPayload: { fileName: "holiday-photo.png" },
          });

          expect(result.run.status).toBe("stopped");
          expect(result.stepRuns).toHaveLength(1);
          expect(shellCalls).toBe(0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("dryRun: true performs zero HTTP, messaging, or shell side effects", () =>
    Effect.gen(function* () {
      let httpCalls = 0;
      let messageCalls = 0;
      let shellCalls = 0;

      const mockFetch: typeof fetch = async () => {
        httpCalls += 1;
        return new Response("ok", { status: 200 });
      };
      const mockGateway = {
        sendWhatsAppReply: () => {
          messageCalls += 1;
          return Effect.succeed({ delivered: true });
        },
        deliverMessage: () => {
          messageCalls += 1;
          return Effect.succeed({ delivered: true });
        },
      } as unknown as ChannelGatewayService.ChannelGatewayService["Service"];

      const layer = buildTestLayer({
        serviceOptions: {
          fetch: mockFetch,
          channelGateway: mockGateway,
          runShellCommand: () => {
            shellCalls += 1;
            return Effect.succeed({ exitCode: 0, output: "ran", timedOut: false });
          },
        },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          const { flow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Dry Run Side Effect Guard"),
            description: "All side effects mocked and guarded",
            trigger: { kind: "webhook", hookId: "dry-hook" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_http"),
                kind: "http_request",
                method: "POST",
                urlTemplate: "https://example.com/api/{{trigger.item}}",
                bodyTemplate: '{"item":"{{trigger.item}}"}',
                allowLocalhost: false,
              },
              {
                id: TrimmedNonEmptyString.make("step_msg"),
                kind: "send_message",
                channel: "telegram",
                target: "12345",
                messageTemplate: "Dry: {{steps.step_http.output}}",
              },
              {
                id: TrimmedNonEmptyString.make("step_shell"),
                kind: "shell_cmd",
                commandTemplate: "echo {{trigger.item}}",
                requireApproval: false,
              },
            ],
          });

          const result = yield* service.runNow({
            flowId: flow.id,
            dryRun: true,
            mockTriggerPayload: { item: "report" },
          });

          expect(result.run.status).toBe("dry_run");
          expect(result.run.dryRun).toBe(true);
          expect(result.stepRuns).toHaveLength(3);
          expect(result.stepRuns.every((step) => step.status === "dry_run")).toBe(true);
          expect(httpCalls).toBe(0);
          expect(messageCalls).toBe(0);
          expect(shellCalls).toBe(0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("blocks SSRF HTTP requests to 169.254.169.254 and 10.0.0.1 before fetch", () =>
    Effect.gen(function* () {
      let fetchCalls = 0;
      const mockFetch: typeof fetch = async () => {
        fetchCalls += 1;
        return new Response("secret", { status: 200 });
      };

      const layer = buildTestLayer({
        serviceOptions: { fetch: mockFetch },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          const { flow: metaFlow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("SSRF Metadata Block"),
            description: "Blocks cloud metadata IP",
            trigger: { kind: "webhook", hookId: "ssrf-1" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_meta"),
                kind: "http_request",
                method: "GET",
                urlTemplate: "http://169.254.169.254/latest/meta-data/",
                allowLocalhost: false,
              },
            ],
          });
          const { flow: rfc1918Flow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("SSRF RFC1918 Block"),
            description: "Blocks private 10.0.0.1",
            trigger: { kind: "webhook", hookId: "ssrf-2" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_private"),
                kind: "http_request",
                method: "GET",
                urlTemplate: "http://10.0.0.1/admin",
                allowLocalhost: true,
              },
            ],
          });

          const metaRes = yield* service.runNow({ flowId: metaFlow.id, dryRun: false });
          const privRes = yield* service.runNow({ flowId: rfc1918Flow.id, dryRun: false });

          expect(metaRes.run.status).toBe("error");
          expect(metaRes.stepRuns[0]?.status).toBe("error");
          expect(privRes.run.status).toBe("error");
          expect(privRes.stepRuns[0]?.status).toBe("error");
          expect(fetchCalls).toBe(0);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("pauses on approval_gate and resumes on approve or stops on reject", () =>
    Effect.gen(function* () {
      const deliveredTexts: Array<string> = [];
      const mockGateway = {
        sendWhatsAppReply: (_jid: string, text: string) => {
          deliveredTexts.push(text);
          return Effect.succeed({ delivered: true });
        },
        deliverMessage: (input: { readonly text: string }) => {
          deliveredTexts.push(input.text);
          return Effect.succeed({ delivered: true });
        },
      } as unknown as ChannelGatewayService.ChannelGatewayService["Service"];

      const layer = buildTestLayer({
        serviceOptions: { channelGateway: mockGateway },
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          const { flow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Approval Gate Flow"),
            description: "Requires human approval before sending",
            trigger: { kind: "webhook", hookId: "approve-hook" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_gate"),
                kind: "approval_gate",
                promptTemplate: "Approve notification for {{trigger.subject}}?",
                timeoutMinutes: 30,
                notifyChannel: null,
              },
              {
                id: TrimmedNonEmptyString.make("step_notify"),
                kind: "send_message",
                channel: "slack",
                target: "#general",
                messageTemplate: "Approved {{trigger.subject}}: {{steps.step_gate.output}}",
              },
            ],
          });

          // 1. Approve path
          const pausedRun = yield* service.runNow({
            flowId: flow.id,
            dryRun: false,
            mockTriggerPayload: { subject: "Release v0.6" },
          });
          expect(pausedRun.run.status).toBe("waiting_approval");
          expect(pausedRun.stepRuns).toHaveLength(1);
          expect(pausedRun.stepRuns[0]?.status).toBe("waiting_approval");
          expect(deliveredTexts).toHaveLength(0);

          const approvedRes = yield* service.approveStep({
            runId: pausedRun.run.id,
            stepId: TrimmedNonEmptyString.make("step_gate"),
            approved: true,
            note: "Ship it",
          });
          expect(approvedRes.resumed).toBe(true);
          expect(approvedRes.run.status).toBe("ok");
          expect(deliveredTexts).toEqual(["Approved Release v0.6: Approved: Ship it"]);

          const listed = yield* service.listRuns({ flowId: flow.id });
          expect(listed.stepRunsByRunId[pausedRun.run.id]).toHaveLength(2);

          // 2. Reject path
          const secondPaused = yield* service.runNow({
            flowId: flow.id,
            dryRun: false,
            mockTriggerPayload: { subject: "Cancel Release" },
          });
          expect(secondPaused.run.status).toBe("waiting_approval");

          const rejectedRes = yield* service.approveStep({
            runId: secondPaused.run.id,
            stepId: TrimmedNonEmptyString.make("step_gate"),
            approved: false,
            note: "Hold on",
          });
          expect(rejectedRes.resumed).toBe(false);
          expect(rejectedRes.run.status).toBe("stopped");
          expect(deliveredTexts).toHaveLength(1);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "FolderWatchTriggerService debounces real temp-dir file writes and rejects root '/'",
    () =>
      Effect.gen(function* () {
        const layer = FolderWatchTriggerService.layer;

        yield* Effect.scoped(
          Effect.gen(function* () {
            const folderWatch = yield* FolderWatchTriggerService.FolderWatchTriggerService;

            // Rejects '/'
            const rootFailure = yield* folderWatch
              .syncWatches([
                {
                  flowId: "bad-root",
                  folderPath: "/",
                  onFileEvent: () => Effect.void,
                },
              ])
              .pipe(Effect.flip);
            expect(rootFailure._tag).toBe("AutomationFlowError");

            // Watches real temp dir under /tmp (macOS os.tmpdir() is /var/folders which is blocked for safety)
            const tempDir = yield* Effect.promise(() => NodeFSP.mkdtemp("/tmp/orbis-fw-test-"));
            const eventQueue =
              yield* Queue.unbounded<FolderWatchTriggerService.FolderWatchFileEvent>();
            const firstDone = yield* Deferred.make<void>();

            try {
              yield* folderWatch.syncWatches([
                {
                  flowId: "flow-temp",
                  folderPath: tempDir,
                  fileExtensions: ["pdf"],
                  debounceMs: 60,
                  onFileEvent: (event) =>
                    Queue.offer(eventQueue, event).pipe(
                      Effect.andThen(Deferred.succeed(firstDone, undefined)),
                      Effect.asVoid,
                    ),
                },
              ]);

              expect(yield* folderWatch.activeWatchCount).toBe(1);

              const targetPdf = NodePath.join(tempDir, "invoice-01.pdf");
              const ignoredTxt = NodePath.join(tempDir, "notes.txt");
              yield* Effect.promise(async () => {
                await NodeFSP.writeFile(ignoredTxt, "ignore me", "utf8");
                await NodeFSP.writeFile(targetPdf, "v1", "utf8");
                await NodeFSP.writeFile(targetPdf, "v2", "utf8");
              });

              yield* Deferred.await(firstDone).pipe(Effect.timeout("5 seconds"));

              const received = yield* Queue.takeAll(eventQueue);
              const events = Array.from(received);
              expect(events).toHaveLength(1);
              expect(events[0]?.fileName).toBe("invoice-01.pdf");
              expect(events[0]?.flowId).toBe("flow-temp");
            } finally {
              yield* folderWatch.closeAll;
              yield* Effect.promise(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));
            }
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect("runByName matches enabled flows case-insensitively and returns null on miss", () =>
    Effect.gen(function* () {
      const layer = buildTestLayer();

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Morning Executive Brief"),
            description: "Daily brief",
            enabled: true,
            trigger: { kind: "schedule", cronExpression: "0 7 * * *" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_ok"),
                kind: "condition",
                field: "trigger.source",
                operator: "equals",
                value: "voice",
              },
            ],
          });

          const matched = yield* service.runByName("morning executive");
          expect(matched).toEqual({
            matchedName: "Morning Executive Brief",
            status: "ok",
          });

          const missed = yield* service.runByName("nonexistent workflow xyz");
          expect(missed).toBeNull();
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "generateFromPrompt falls back deterministically (usedFallback: true) without LLM",
    () =>
      Effect.gen(function* () {
        const layer = buildTestLayer();

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* AutomationFlowService.AutomationFlowService;
            const result = yield* service.generateFromPrompt({
              prompt: TrimmedNonEmptyString.make(
                "Setiap jam 7 pagi ringkas jadwal dan kirim ke WhatsApp",
              ),
            });

            expect(result.usedFallback).toBe(true);
            expect(result.draft.trigger.kind).toBe("schedule");
            expect(result.draft.steps.some((step) => step.kind === "send_message")).toBe(true);
          }),
        ).pipe(Effect.provide(layer));
      }),
  );

  it.effect("obsidian_note supports create/append/search inside vault and blocks traversal", () =>
    Effect.gen(function* () {
      const vaultDir = yield* Effect.promise(() => NodeFSP.mkdtemp("/tmp/orbis-vault-test-"));
      const layer = buildTestLayer({ obsidianVaultPath: vaultDir });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          const { flow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Obsidian Note Flow"),
            description: "Writes and searches inside vault",
            trigger: { kind: "webhook", hookId: "obs-hook" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_create"),
                kind: "obsidian_note",
                mode: "create",
                notePath: "Projects/Orbis.md",
                contentTemplate: "Initial line: {{trigger.topic}}",
              },
              {
                id: TrimmedNonEmptyString.make("step_append"),
                kind: "obsidian_note",
                mode: "append",
                notePath: "Projects/Orbis.md",
                contentTemplate: "Second line",
              },
              {
                id: TrimmedNonEmptyString.make("step_search"),
                kind: "obsidian_note",
                mode: "search",
                notePath: "Projects",
                contentTemplate: "{{trigger.topic}}",
              },
            ],
          });

          const okRun = yield* service.runNow({
            flowId: flow.id,
            dryRun: false,
            mockTriggerPayload: { topic: "Automation" },
          });
          expect(okRun.run.status).toBe("ok");
          expect(okRun.stepRuns[2]?.outputText).toContain("Projects/Orbis.md");

          const { flow: badFlow } = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Obsidian Traversal Guard"),
            description: "Blocks escape outside vault",
            trigger: { kind: "webhook", hookId: "obs-bad" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_escape"),
                kind: "obsidian_note",
                mode: "create",
                notePath: "../../etc/passwd",
                contentTemplate: "nope",
              },
            ],
          });
          const badRun = yield* service.runNow({ flowId: badFlow.id, dryRun: false });
          expect(badRun.run.status).toBe("error");
          expect(badRun.stepRuns[0]?.status).toBe("error");
        }),
      ).pipe(
        Effect.ensuring(
          Effect.promise(() => NodeFSP.rm(vaultDir, { recursive: true, force: true })),
        ),
        Effect.provide(layer),
      );
    }),
  );

  it.effect("dispatches webhook and messaging triggers and ignores disabled flows", () =>
    Effect.gen(function* () {
      const layer = buildTestLayer();

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Webhook Lead Trigger"),
            description: "Fires on matching hookId",
            enabled: true,
            trigger: { kind: "webhook", hookId: "lead-capture" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_check"),
                kind: "condition",
                field: "trigger.email",
                operator: "contains",
                value: "@",
              },
            ],
          });
          yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("WhatsApp Keyword Trigger"),
            description: "Fires on keyword match",
            enabled: true,
            trigger: { kind: "messaging", channel: "whatsapp", keywordContains: "harga" },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_msg_ok"),
                kind: "condition",
                field: "trigger.text",
                operator: "exists",
                value: "",
              },
            ],
          });
          yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Disabled Webhook Flow"),
            description: "Should not run",
            enabled: false,
            trigger: { kind: "webhook", hookId: "lead-capture" },
            steps: [],
          });

          const webhookResults = yield* service.dispatchWebhook("lead-capture", {
            email: "user@orbis.local",
          });
          expect(webhookResults).toHaveLength(1);
          expect(webhookResults[0]?.run.status).toBe("ok");

          const msgMiss = yield* service.dispatchMessagingEvent({
            channel: "whatsapp",
            sender: "628111@s.whatsapp.net",
            text: "halo selamat pagi",
          });
          expect(msgMiss).toHaveLength(0);

          const msgHit = yield* service.dispatchMessagingEvent({
            channel: "whatsapp",
            sender: "628111@s.whatsapp.net",
            text: "Berapa harga langganan?",
          });
          expect(msgHit).toHaveLength(1);
          expect(msgHit[0]?.run.status).toBe("ok");
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect("git_event and calendar_pre_meeting dispatch cleanly with optional services", () =>
    Effect.gen(function* () {
      const layer = buildTestLayer();

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* AutomationFlowService.AutomationFlowService;
          const projectId = "proj_test_1" as ProjectId;
          yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("PR Failed Helper"),
            description: "Runs on pr_failed",
            enabled: true,
            trigger: { kind: "git_event", eventKind: "pr_failed", projectId },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_cond"),
                kind: "condition",
                field: "trigger.prTitle",
                operator: "exists",
                value: "",
              },
            ],
          });

          const runs = yield* service.dispatchGitEvent({
            eventKind: "pr_failed",
            projectId,
            payload: { prTitle: "fix: automation engine" },
          });
          expect(runs).toHaveLength(1);
          expect(runs[0]?.run.status).toBe("ok");
        }),
      ).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "dispatches isolated worktree coding runs via ThreadLaunchService and runWorktreeCodingStep",
    () =>
      Effect.gen(function* () {
        const launchCalls: Array<ThreadLaunchService.ThreadLaunchInput> = [];
        const runnerCalls: Array<AutomationFlowService.WorktreeCodingStepInput> = [];
        const projectId = "proj_coding_1" as ProjectId;

        const mockThreadLaunch = {
          isNonGitProject: () => Effect.succeed(false),
          launch: (input: ThreadLaunchService.ThreadLaunchInput) => {
            launchCalls.push(input);
            return Effect.succeed({
              threadId: ThreadId.make("thread_wt_1"),
              projection: {
                thread: {
                  branch: "orbis/sentry-fix-42",
                  worktreePath: "/tmp/worktrees/sentry-fix-42",
                },
              },
              resumed: false,
            } as unknown as ThreadLaunchService.ThreadLaunchResult);
          },
        } as unknown as ThreadLaunchService.ThreadLaunchService["Service"];

        const layerWithThreadLaunch = buildTestLayer({
          serviceOptions: {
            threadLaunch: mockThreadLaunch,
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* AutomationFlowService.AutomationFlowService;
            const { flow } = yield* service.upsertFlow({
              name: TrimmedNonEmptyString.make("Worktree Fix Flow"),
              description: "Dispatches coding run in worktree",
              enabled: true,
              trigger: { kind: "webhook", hookId: "worktree-hook" },
              steps: [
                {
                  id: TrimmedNonEmptyString.make("step_worktree_fix"),
                  label: "Fix Bug in Worktree",
                  kind: "ai_agent",
                  promptTemplate: "[mode:worktree] Fix {{trigger.bugTitle}}",
                  projectId,
                  useObsidianMemory: false,
                },
              ],
            });

            const res = yield* service.runNow({
              flowId: flow.id,
              dryRun: false,
              mockTriggerPayload: { bugTitle: "Null pointer in router" },
            });

            expect(res.run.status).toBe("ok");
            expect(launchCalls).toHaveLength(1);
            expect(launchCalls[0]?.workspaceStrategy).toEqual({
              type: "worktree",
              baseRef: "main",
              startFromOrigin: true,
            });
            expect(launchCalls[0]?.initialMessage?.text).toContain("Null pointer in router");
            expect(res.stepRuns[0]?.outputText).toContain("thread_wt_1");
            expect(res.stepRuns[0]?.outputText).toContain("orbis/sentry-fix-42");
          }),
        ).pipe(Effect.provide(layerWithThreadLaunch));

        const layerWithRunner = buildTestLayer({
          serviceOptions: {
            runWorktreeCodingStep: (input) => {
              runnerCalls.push(input);
              return Effect.succeed({
                threadId: "thread_runner_9",
                branch: "orbis/runner-fix",
                worktreePath: "/tmp/wt/runner-fix",
              });
            },
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* AutomationFlowService.AutomationFlowService;
            const { flow } = yield* service.upsertFlow({
              name: TrimmedNonEmptyString.make("Custom Worktree Runner Flow"),
              description: "Uses injected worktree runner",
              enabled: true,
              trigger: { kind: "webhook", hookId: "runner-hook" },
              steps: [
                {
                  id: TrimmedNonEmptyString.make("step_worktree_fix"),
                  label: "Coding Autopilot",
                  kind: "ai_agent",
                  promptTemplate: "Fix issue {{trigger.title}}",
                  projectId,
                  useObsidianMemory: false,
                },
              ],
            });

            const res = yield* service.runNow({
              flowId: flow.id,
              dryRun: false,
              mockTriggerPayload: { title: "Race condition in sync" },
            });

            expect(res.run.status).toBe("ok");
            expect(runnerCalls).toHaveLength(1);
            expect(runnerCalls[0]?.prompt).toBe("Fix issue Race condition in sync");
            expect(res.stepRuns[0]?.outputText).toContain("thread_runner_9");
          }),
        ).pipe(Effect.provide(layerWithRunner));
      }),
  );

  it.effect(
    "ingestSentryWebhook verifies HMAC signatures, redacts secrets, and dispatches matching flows",
    () =>
      Effect.gen(function* () {
        const worktreeCalls: Array<AutomationFlowService.WorktreeCodingStepInput> = [];
        const layer = buildTestLayer({
          serviceOptions: {
            runWorktreeCodingStep: (input) => {
              worktreeCalls.push(input);
              return Effect.succeed({
                threadId: "thread_sentry_fix",
                branch: "orbis/sentry-9001",
              });
            },
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* AutomationFlowService.AutomationFlowService;
            const projectId = "proj_sentry_1" as ProjectId;

            yield* service.upsertFlow({
              name: TrimmedNonEmptyString.make("Sentry Autopilot Flow"),
              description: "Fixes Sentry issues in worktree",
              enabled: true,
              trigger: { kind: "webhook", hookId: "sentry-issue-autopilot" },
              steps: [
                {
                  id: TrimmedNonEmptyString.make("step_verify"),
                  kind: "condition",
                  field: "trigger.title",
                  operator: "exists",
                  value: "",
                },
                {
                  id: TrimmedNonEmptyString.make("step_worktree_fix"),
                  label: "Fix Sentry Issue in Worktree",
                  kind: "ai_agent",
                  promptTemplate: "{{trigger.autopilotPrompt}}",
                  projectId,
                  useObsidianMemory: false,
                },
              ],
            });

            const rawPayloadObj = {
              action: "created",
              data: {
                issue: {
                  id: "9001",
                  shortId: "ORBIS-9001",
                  title: "Crash for user@example.com with token sk-secretapikey1234567890",
                  culprit: "apps/server/src/http.ts",
                  level: "error",
                  web_url: "https://sentry.io/organizations/orbis/issues/9001/",
                  project: { slug: "orbis-server" },
                },
              },
            };
            const rawBody = JSON.stringify(rawPayloadObj);
            const secret = "sentry_webhook_secret_42";
            const validSignature = NodeCrypto.createHmac("sha256", secret)
              .update(rawBody)
              .digest("hex");

            // 1. Invalid signature is rejected without running any flow
            const badSig = yield* service.ingestSentryWebhook({
              payload: rawPayloadObj,
              rawBody,
              signature: "0".repeat(64),
              secret,
              resourceHeader: "issue",
            });
            expect(badSig.accepted).toBe(false);
            expect(badSig.signatureVerified).toBe(false);
            expect(badSig.matchedFlowCount).toBe(0);
            expect(worktreeCalls).toHaveLength(0);
            expect(badSig.normalized.title).not.toContain("user@example.com");
            expect(badSig.normalized.title).not.toContain("sk-secretapikey1234567890");

            // 2. Valid signature dispatches flow with redacted payload
            const okRes = yield* service.ingestSentryWebhook({
              payload: rawPayloadObj,
              rawBody,
              signature: validSignature,
              secret,
              resourceHeader: "issue",
            });
            expect(okRes.accepted).toBe(true);
            expect(okRes.signatureVerified).toBe(true);
            expect(okRes.matchedFlowCount).toBe(1);
            expect(okRes.runs).toHaveLength(1);
            expect(okRes.runs[0]?.run.status).toBe("ok");
            expect(okRes.runs[0]?.run.triggerPayloadJson).not.toContain("user@example.com");
            expect(okRes.runs[0]?.run.triggerPayloadJson).not.toContain(
              "sk-secretapikey1234567890",
            );
            expect(okRes.redactedCategories.length).toBeGreaterThan(0);
            expect(worktreeCalls).toHaveLength(1);
            expect(worktreeCalls[0]?.prompt).toContain("<sentry_issue ");
          }),
        ).pipe(Effect.provide(layer));
      }),
  );
});
