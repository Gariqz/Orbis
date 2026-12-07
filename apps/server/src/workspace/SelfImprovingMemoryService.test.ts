import * as NodeServices from "@effect/platform-node/NodeServices";
import { MilestoneId, ProjectId, RunId, ThreadId, type MemoryProposal } from "@t3tools/contracts";
import type { ProjectMemoryConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SelfImprovingMemoryService from "./SelfImprovingMemoryService.ts";

const makeTempVaultDir = Effect.fn("makeTempVaultDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({
    prefix: "t3code-obsidian-memory-",
  });
});

function buildTestLayer(options: {
  readonly projectMemory?: Partial<ProjectMemoryConfig>;
  readonly transcriptReader?: SelfImprovingMemoryService.TranscriptReader;
}) {
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
    projectMemory: {
      enabled: true,
      autoInjectOnNewThread: true,
      obsidianVaultPath: "",
      instructionFiles: ["AGENTS.md"],
      selfImproveMode: "review-queue",
      autoRetrieveContext: true,
      maxRetrievedChars: 2400,
      minTurnsBeforeConsolidate: 2,
      redactSecrets: true,
      ...options.projectMemory,
    },
  });

  const baseLayer = Layer.mergeAll(settingsLayer, MilestoneHub.layer, NodeServices.layer);

  return SelfImprovingMemoryService.makeLayerWithTranscriptReader(options.transcriptReader).pipe(
    Layer.provideMerge(baseLayer),
  );
}

describe("SelfImprovingMemoryService", () => {
  it.effect(
    "retrieveContext returns vaultAvailable: false when vault is unconfigured or missing",
    () =>
      Effect.gen(function* () {
        const emptyLayer = buildTestLayer({
          projectMemory: { obsidianVaultPath: "" },
        });
        const emptyRes = yield* Effect.gen(function* () {
          const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
          return yield* svc.retrieveContext({ projectName: "t3code", query: "sqlite" });
        }).pipe(Effect.provide(emptyLayer));

        expect(emptyRes).toEqual({
          vaultAvailable: false,
          snippets: [],
          formattedContext: "",
        });

        const missingLayer = buildTestLayer({
          projectMemory: { obsidianVaultPath: "/tmp/non-existent-vault-xyz-999999" },
        });
        const missingRes = yield* Effect.gen(function* () {
          const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
          return yield* svc.retrieveContext({ projectName: "t3code", query: "sqlite" });
        }).pipe(Effect.provide(missingLayer));

        expect(missingRes).toEqual({
          vaultAvailable: false,
          snippets: [],
          formattedContext: "",
        });
      }),
  );

  it.effect(
    "retrieveContext scans vault markdown files, skips excluded dirs & huge files, and ranks snippets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const layer = buildTestLayer({
            projectMemory: { obsidianVaultPath: vaultDir, maxRetrievedChars: 2400 },
          });

          const result = yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

            yield* fs.makeDirectory(path.join(vaultDir, "Projects", "t3code"), { recursive: true });
            yield* fs.makeDirectory(path.join(vaultDir, ".obsidian"), { recursive: true });
            yield* fs.makeDirectory(path.join(vaultDir, "_Inbox"), { recursive: true });
            yield* fs.makeDirectory(path.join(vaultDir, ".trash"), { recursive: true });
            yield* fs.makeDirectory(path.join(vaultDir, "node_modules"), { recursive: true });

            yield* fs.writeFileString(
              path.join(vaultDir, "Projects", "t3code", "Decisions.md"),
              "# Decisions\n\n## Effect SQLite Layer\nAlways use NodeSqliteClient for WAL SQLite queries.\n",
            );
            yield* fs.writeFileString(
              path.join(vaultDir, ".obsidian", "workspace.md"),
              "## Effect SQLite Layer\nIgnored obsidian internal file.\n",
            );
            yield* fs.writeFileString(
              path.join(vaultDir, "_Inbox", "Orbis Memory Proposals.md"),
              "## Pending\nIgnored inbox file about Effect SQLite Layer.\n",
            );
            yield* fs.writeFileString(
              path.join(vaultDir, ".trash", "old.md"),
              "## Effect SQLite Layer\nIgnored trash file.\n",
            );
            yield* fs.writeFileString(
              path.join(vaultDir, "node_modules", "pkg.md"),
              "## Effect SQLite Layer\nIgnored node_modules file.\n",
            );
            // Oversized > 256 KiB file should be skipped cleanly.
            yield* fs.writeFileString(
              path.join(vaultDir, "Huge.md"),
              `## Effect SQLite Layer\n${"x".repeat(270 * 1024)}`,
            );

            return yield* svc.retrieveContext({
              projectName: "t3code",
              query: "How do we run Effect SQLite queries?",
            });
          }).pipe(Effect.provide(layer));

          expect(result.vaultAvailable).toBe(true);
          expect(result.snippets).toHaveLength(1);
          expect(result.snippets[0]?.relativePath).toBe("Projects/t3code/Decisions.md");
          expect(result.formattedContext).toContain("<recalled_obsidian_memory>");
          expect(result.formattedContext).toContain("NodeSqliteClient");
        }),
      ),
  );

  it.effect("augmentPromptForThread prepends memory when enabled and is idempotent", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
        const threadId = ThreadId.make("thread-augment-1");

        const enabledLayer = buildTestLayer({
          projectMemory: { obsidianVaultPath: vaultDir, autoRetrieveContext: true },
          transcriptReader: () =>
            Effect.succeed({
              projectName: "t3code",
              messages: [],
            }),
        });

        const augmented = yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

          yield* fs.makeDirectory(path.join(vaultDir, "Projects", "t3code"), { recursive: true });
          yield* fs.writeFileString(
            path.join(vaultDir, "Projects", "t3code", "Pitfalls.md"),
            "# Pitfalls\n\n## Vite Proxy\nNever set VITE_HTTP_URL in dev mode.\n",
          );

          const first = yield* svc.augmentPromptForThread({
            threadId,
            text: "Should we set VITE_HTTP_URL in dev?",
          });
          const second = yield* svc.augmentPromptForThread({
            threadId,
            text: first,
          });
          return { first, second };
        }).pipe(Effect.provide(enabledLayer));

        expect(augmented.first).toContain("<recalled_obsidian_memory>");
        expect(augmented.first).toContain("Never set VITE_HTTP_URL in dev mode.");
        expect(augmented.first).toContain("Should we set VITE_HTTP_URL in dev?");
        // Already contains <recalled_obsidian_memory>, so second pass returns unchanged.
        expect(augmented.second).toBe(augmented.first);

        const disabledLayer = buildTestLayer({
          projectMemory: { obsidianVaultPath: vaultDir, autoRetrieveContext: false },
        });
        const untouched = yield* Effect.gen(function* () {
          const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
          return yield* svc.augmentPromptForThread({
            threadId,
            text: "Should we set VITE_HTTP_URL in dev?",
          });
        }).pipe(Effect.provide(disabledLayer));

        expect(untouched).toBe("Should we set VITE_HTTP_URL in dev?");
      }),
    ),
  );

  it.effect(
    "consolidateThread enforces minTurns, supports auto-apply, and deduplicates across runs",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const threadId = ThreadId.make("thread-auto-1");
          let messages: Array<{ role: string; text: string }> = [
            { role: "user", text: "Always use TypeScript strict mode." },
          ];

          const layer = buildTestLayer({
            projectMemory: {
              obsidianVaultPath: vaultDir,
              selfImproveMode: "auto-apply",
              minTurnsBeforeConsolidate: 2,
            },
            transcriptReader: () =>
              Effect.succeed({
                projectName: "t3code",
                messages,
              }),
          });

          const outcome = yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

            const skipped = yield* svc.consolidateThread({ threadId });

            messages = [
              {
                role: "user",
                text: "Always prefer Effect services and never store sk-secret1234567890abcdef.",
              },
              {
                role: "assistant",
                text: "Decision: Use Effect.fn and Context.Service for workspace modules.",
              },
              {
                role: "user",
                text: "Got it, watch out for path traversal!",
              },
              {
                role: "assistant",
                text: "Root cause: Missing Path.resolveWithin allowed relative escape.",
              },
            ];

            const firstRun = yield* svc.consolidateThread({ threadId });
            const secondRun = yield* svc.consolidateThread({ threadId });

            const prefFile = yield* fs.readFileString(path.join(vaultDir, "User — Preferences.md"));
            const decisionsFile = yield* fs.readFileString(
              path.join(vaultDir, "Projects", "t3code", "Decisions.md"),
            );

            return { skipped, firstRun, secondRun, prefFile, decisionsFile };
          }).pipe(Effect.provide(layer));

          expect(outcome.skipped.extractedCount).toBe(0);
          expect(outcome.skipped.skippedReason).toContain("below minimum 2");

          expect(outcome.firstRun.mode).toBe("auto-apply");
          expect(outcome.firstRun.extractedCount).toBeGreaterThanOrEqual(3);
          expect(outcome.firstRun.writtenFiles).toContain("User — Preferences.md");
          expect(outcome.firstRun.writtenFiles).toContain("Projects/t3code/Decisions.md");
          expect(outcome.prefFile).toContain("[REDACTED]");
          expect(outcome.prefFile).not.toContain("sk-secret1234567890abcdef");
          expect(outcome.decisionsFile).toContain("## Architectural Decisions");

          // Second run on unchanged transcript finds no new entries due to cross-run corpus dedup.
          expect(outcome.secondRun.extractedCount).toBe(0);
          expect(outcome.secondRun.writtenFiles).toEqual([]);
        }),
      ),
  );

  it.effect(
    "review-queue queues proposals, supports approve/dismiss, and blocks path traversal",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const threadId = ThreadId.make("thread-queue-1");

          const layer = buildTestLayer({
            projectMemory: {
              obsidianVaultPath: vaultDir,
              selfImproveMode: "review-queue",
              minTurnsBeforeConsolidate: 1,
            },
            transcriptReader: () =>
              Effect.succeed({
                projectName: "t3code",
                messages: [
                  { role: "user", text: "Always use Bun or Node ESM imports." },
                  { role: "assistant", text: "Decision: Use FileSystem and Path from Effect." },
                ],
              }),
          });

          const res = yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

            const consolidated = yield* svc.consolidateThread({ threadId });
            const listed = yield* svc.listProposals();

            const mdMirror = yield* fs.readFileString(
              path.join(vaultDir, "_Inbox", "Orbis Memory Proposals.md"),
            );

            const firstId = listed.proposals[0]!.id;
            const secondId = listed.proposals[1]!.id;

            const approved = yield* svc.resolveProposal({
              proposalId: firstId,
              action: "approve",
            });
            const dismissed = yield* svc.resolveProposal({
              proposalId: secondId,
              action: "dismiss",
            });

            const approvedTargetContent = yield* fs.readFileString(
              path.join(vaultDir, listed.proposals[0]!.targetFile),
            );

            // Inject a malicious traversal proposal into the JSON queue and ensure approve rejects it.
            const maliciousProposal: MemoryProposal = {
              id: "mem-evil",
              kind: "decision",
              title: "Evil",
              content: "Should never write outside vault.",
              targetFile: "../../outside-escape.md",
              sourceThreadId: null,
              createdAt: "2026-12-07T00:00:00.000Z",
              confidence: "high",
            };
            yield* fs.writeFileString(
              path.join(vaultDir, "_Inbox", "Orbis Memory Proposals.json"),
              JSON.stringify([maliciousProposal]),
            );
            const escapeError = yield* svc
              .resolveProposal({ proposalId: "mem-evil", action: "approve" })
              .pipe(Effect.flip);

            return {
              consolidated,
              listed,
              mdMirror,
              approved,
              dismissed,
              approvedTargetContent,
              escapeError,
            };
          }).pipe(Effect.provide(layer));

          expect(res.consolidated.mode).toBe("review-queue");
          expect(res.listed.proposals.length).toBeGreaterThanOrEqual(2);
          expect(res.mdMirror).toContain("# Orbis Memory Proposals");
          expect(res.approved.ok).toBe(true);
          expect(res.approved.writtenFile).toBe(res.listed.proposals[0]!.targetFile);
          expect(res.approved.remainingCount).toBe(res.listed.proposals.length - 1);
          expect(res.dismissed.ok).toBe(true);
          expect(res.dismissed.writtenFile).toBeUndefined();
          expect(res.approvedTargetContent).toContain("orbis-memory");
          expect(res.escapeError._tag).toBe("MemoryServiceError");
        }),
      ),
  );

  it.effect("startMilestoneSubscriber consolidates completed runs and respects 60s cooldown", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
        const threadId = ThreadId.make("thread-milestone-1");
        const firstRead = yield* Deferred.make<void>();
        let readerCalls = 0;

        const layer = buildTestLayer({
          projectMemory: {
            obsidianVaultPath: vaultDir,
            selfImproveMode: "auto-apply",
            minTurnsBeforeConsolidate: 1,
          },
          transcriptReader: () => {
            readerCalls += 1;
            return Deferred.succeed(firstRead, undefined).pipe(
              Effect.as({
                projectName: "t3code",
                messages: [
                  { role: "user", text: "Always keep milestone subscribers non-blocking." },
                  { role: "assistant", text: "Decision: Fork consolidation per run." },
                ],
              }),
            );
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* svc.startMilestoneSubscriber;

            // Failed outcome must be ignored.
            yield* hub.publish({
              id: MilestoneId.make("m-failed"),
              type: "thread.run_settled",
              occurredAt: "2026-12-07T01:00:00.000Z",
              projectId: ProjectId.make("proj-1"),
              threadId,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-1"),
              outcome: "failed",
            });

            // Completed outcome triggers consolidation.
            yield* hub.publish({
              id: MilestoneId.make("m-ok-1"),
              type: "thread.run_settled",
              occurredAt: "2026-12-07T01:00:01.000Z",
              projectId: ProjectId.make("proj-1"),
              threadId,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-2"),
              outcome: "completed",
            });

            yield* Deferred.await(firstRead);

            // Immediate second completed event within 60s must be skipped by cooldown.
            yield* hub.publish({
              id: MilestoneId.make("m-ok-2"),
              type: "thread.run_settled",
              occurredAt: "2026-12-07T01:00:02.000Z",
              projectId: ProjectId.make("proj-1"),
              threadId,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-3"),
              outcome: "completed",
            });

            yield* Effect.yieldNow;
            expect(readerCalls).toBe(1);
          }),
        ).pipe(Effect.provide(layer));
      }),
    ),
  );
});
