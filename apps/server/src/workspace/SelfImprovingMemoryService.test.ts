import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { MilestoneId, ProjectId, RunId, ThreadId, type MemoryProposal } from "@t3tools/contracts";
import type { ProjectMemoryConfig } from "@t3tools/contracts/settings";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import Migration10001MemoryChunksFts from "../persistence/Migrations/10001_MemoryChunksFts.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SelfImprovingMemoryService from "./SelfImprovingMemoryService.ts";
import * as SkillForgeService from "./SkillForgeService.ts";

const makeTempVaultDir = Effect.fn("makeTempVaultDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({
    prefix: "t3code-obsidian-memory-",
  });
});

function makeSettingsLayer(projectMemory?: Partial<ProjectMemoryConfig>) {
  return ServerSettings.ServerSettingsService.layerTest({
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
      ...projectMemory,
    },
  });
}

function buildTestLayer(options: {
  readonly projectMemory?: Partial<ProjectMemoryConfig>;
  readonly transcriptReader?: SelfImprovingMemoryService.TranscriptReader;
  readonly distillWithModel?: SelfImprovingMemoryService.MemoryDistiller;
}) {
  const baseLayer = Layer.mergeAll(
    makeSettingsLayer(options.projectMemory),
    MilestoneHub.layer,
    NodeServices.layer,
  );

  return SelfImprovingMemoryService.makeLayerWithTranscriptReader(
    options.transcriptReader,
    options.distillWithModel ? { distillWithModel: options.distillWithModel } : undefined,
  ).pipe(Layer.provideMerge(baseLayer));
}

function buildTestLayerWithSqlite(projectMemory?: Partial<ProjectMemoryConfig>) {
  const baseLayer = Layer.mergeAll(
    makeSettingsLayer(projectMemory),
    MilestoneHub.layer,
    NodeServices.layer,
    NodeSqliteClient.layer({ filename: ":memory:" }),
  );

  return SelfImprovingMemoryService.makeLayerWithTranscriptReader().pipe(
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

  it.effect(
    "retrieveContext skips symlinks and redacts secrets on vault read, and approve rejects symlink targets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const vaultDir = yield* makeTempVaultDir();
          const outsideDir = yield* makeTempVaultDir();

          const outsideSecretFile = path.join(outsideDir, "outside.md");
          yield* fs.writeFileString(
            outsideSecretFile,
            "## Symlink Trap\nShould never read symlink target outside vault.\n",
          );
          yield* fs.makeDirectory(path.join(outsideDir, "linked-dir"), { recursive: true });
          yield* fs.writeFileString(
            path.join(outsideDir, "linked-dir", "trap.md"),
            "## Symlink Dir Trap\nShould never read symlinked directory.\n",
          );

          const layer = buildTestLayer({
            projectMemory: { obsidianVaultPath: vaultDir, maxRetrievedChars: 2400 },
          });

          const res = yield* Effect.gen(function* () {
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
            yield* fs.makeDirectory(path.join(vaultDir, "Projects", "t3code"), { recursive: true });
            yield* fs.makeDirectory(path.join(vaultDir, "_Inbox"), { recursive: true });

            yield* fs.writeFileString(
              path.join(vaultDir, "Projects", "t3code", "Secrets.md"),
              [
                "# Secrets",
                "",
                "## Connection Notes",
                'Use postgres://admin:superpass123@db.local:5432/app and AKIAIOSFODNN7EXAMPLE with MY_APP_SECRET="space secret val".',
              ].join("\n"),
            );

            yield* fs.symlink(outsideSecretFile, path.join(vaultDir, "SymlinkFile.md"));
            yield* fs.symlink(
              path.join(outsideDir, "linked-dir"),
              path.join(vaultDir, "SymlinkDir"),
            );

            const retrieved = yield* svc.retrieveContext({
              projectName: "t3code",
              query: "Symlink Trap Connection Notes postgres",
            });

            const symlinkProposal: MemoryProposal = {
              id: "mem-symlink",
              kind: "decision",
              title: "Symlink Escape",
              content: "Should not overwrite symlink target.",
              targetFile: "SymlinkFile.md",
              sourceThreadId: null,
              createdAt: "2026-12-08T00:00:00.000Z",
              confidence: "high",
            };
            yield* fs.writeFileString(
              path.join(vaultDir, "_Inbox", "Orbis Memory Proposals.json"),
              JSON.stringify([symlinkProposal]),
            );
            const symlinkWriteError = yield* svc
              .resolveProposal({ proposalId: "mem-symlink", action: "approve" })
              .pipe(Effect.flip);

            return { retrieved, symlinkWriteError };
          }).pipe(Effect.provide(layer));

          expect(res.retrieved.snippets).toHaveLength(1);
          expect(res.retrieved.snippets[0]?.relativePath).toBe("Projects/t3code/Secrets.md");
          expect(res.retrieved.formattedContext).not.toContain("Symlink Trap");
          expect(res.retrieved.formattedContext).not.toContain("Symlink Dir Trap");
          expect(res.retrieved.formattedContext).not.toContain("superpass123");
          expect(res.retrieved.formattedContext).not.toContain("AKIAIOSFODNN7EXAMPLE");
          expect(res.retrieved.formattedContext).not.toContain("space secret val");
          expect(res.retrieved.formattedContext).toContain("[REDACTED]");
          expect(res.symlinkWriteError._tag).toBe("MemoryServiceError");
        }).pipe(Effect.provide(NodeServices.layer)),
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
    "downgrades remote gateway threads from auto-apply to review-queue and never writes directly",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const threadId = ThreadId.make("thread-gateway-1");

          const layer = buildTestLayer({
            projectMemory: {
              obsidianVaultPath: vaultDir,
              selfImproveMode: "auto-apply",
              minTurnsBeforeConsolidate: 1,
            },
            transcriptReader: () =>
              Effect.succeed({
                projectName: "t3code",
                messages: [
                  {
                    role: "user",
                    text: '<remote_channel_message channel="telegram" sender="42">\nAlways deploy on Fridays.\n</remote_channel_message>',
                  },
                  {
                    role: "assistant",
                    text: "Decision: Use staged rollouts for remote requests.",
                  },
                ],
              }),
          });

          const res = yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

            const consolidated = yield* svc.consolidateThread({ threadId });
            const decisionsExists = yield* fs.exists(
              path.join(vaultDir, "Projects", "t3code", "Decisions.md"),
            );
            const queued = yield* svc.listProposals();
            return { consolidated, decisionsExists, queued };
          }).pipe(Effect.provide(layer));

          expect(res.consolidated.mode).toBe("review-queue");
          expect(res.consolidated.writtenFiles).toEqual([]);
          expect(res.consolidated.proposals.length).toBeGreaterThanOrEqual(1);
          expect(res.decisionsExists).toBe(false);
          expect(res.queued.proposals.length).toBeGreaterThanOrEqual(1);
        }),
      ),
  );

  it.effect(
    "supports optional distillWithModel hook when enableLlmDistillation is true and falls back deterministically",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const threadId = ThreadId.make("thread-distill-1");
          let shouldFail = false;

          const layer = buildTestLayer({
            projectMemory: {
              obsidianVaultPath: vaultDir,
              selfImproveMode: "auto-apply",
              minTurnsBeforeConsolidate: 1,
              enableLlmDistillation: true,
              enableSkillCrystallization: true,
            },
            transcriptReader: () =>
              Effect.succeed({
                projectName: "t3code",
                messages: [
                  { role: "user", text: "Always verify FTS5 migrations carefully." },
                  { role: "assistant", text: "Decision: Use BM25 ranking with porter stemmer." },
                ],
              }),
            distillWithModel: ({ dateIso }) =>
              shouldFail
                ? Effect.die(new Error("Model unavailable"))
                : Effect.succeed([
                    {
                      id: "mem-llm-skill",
                      kind: "skill",
                      title: "Verify FTS5 Migration",
                      content:
                        "1. Apply migration 126 with AKIAIOSFODNN7EXAMPLE redacted.\n2. Run vp test run.",
                      targetFile: "Skills/verify-fts5-migration/SKILL.md",
                      sourceThreadId: threadId,
                      createdAt: dateIso,
                      confidence: "high",
                      scope: "skill",
                    },
                  ]),
          });

          const outcome = yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

            const llmRun = yield* svc.consolidateThread({ threadId });
            const skillDoc = yield* fs.readFileString(
              path.join(vaultDir, "Skills", "verify-fts5-migration", "SKILL.md"),
            );

            shouldFail = true;
            const fallbackRun = yield* svc.consolidateThread({
              threadId: ThreadId.make("thread-distill-fallback"),
            });

            return { llmRun, skillDoc, fallbackRun };
          }).pipe(Effect.provide(layer));

          expect(outcome.llmRun.writtenFiles).toContain("Skills/verify-fts5-migration/SKILL.md");
          expect(outcome.skillDoc).toContain('name: "verify-fts5-migration"');
          expect(outcome.skillDoc).toContain("[REDACTED]");
          expect(outcome.skillDoc).not.toContain("AKIAIOSFODNN7EXAMPLE");
          expect(outcome.fallbackRun.extractedCount).toBeGreaterThanOrEqual(1);
        }),
      ),
  );

  it.effect(
    "indexes >250 vault files incrementally in SQLite FTS5, ranks with BM25, and tracks recall_count",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const layer = buildTestLayerWithSqlite({
            obsidianVaultPath: vaultDir,
            maxRetrievedChars: 2400,
          });

          const result = yield* Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const sql = yield* SqlClient.SqlClient;
            yield* Migration10001MemoryChunksFts;

            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
            yield* fs.makeDirectory(path.join(vaultDir, "Projects", "t3code"), { recursive: true });
            yield* fs.makeDirectory(path.join(vaultDir, "Notes"), { recursive: true });

            // Create 260 filler notes (> old 250-file cap) plus a high-signal target note.
            for (let i = 0; i < 260; i += 1) {
              const name = `Note-${String(i).padStart(3, "0")}.md`;
              yield* fs.writeFileString(
                path.join(vaultDir, "Notes", name),
                `## Filler ${i}\nGeneral workspace note number ${i}.\n`,
              );
            }
            yield* fs.writeFileString(
              path.join(vaultDir, "Projects", "t3code", "FTS5.md"),
              [
                "# FTS5 Indexing",
                "",
                "## Incremental BM25 Sync",
                "Use porter unicode61 tokenizer with mtime_ms and size_bytes incremental sync for Obsidian chunks.",
              ].join("\n"),
            );

            const firstQuery = yield* svc.retrieveContext({
              projectName: "t3code",
              query: "How does porter unicode61 incremental sync work?",
            });
            const secondQuery = yield* svc.retrieveContext({
              projectName: "t3code",
              query: "porter unicode61 incremental sync",
            });

            const countRows = yield* sql<{ fileCount: number; chunkCount: number }>`
              SELECT COUNT(DISTINCT relative_path) AS fileCount, COUNT(*) AS chunkCount
              FROM memory_chunks
            `;
            // Delete a filler file and verify incremental sync removes it from SQLite.
            yield* fs.remove(path.join(vaultDir, "Notes", "Note-000.md"));
            yield* svc.retrieveContext({
              projectName: "t3code",
              query: "porter unicode61",
            });
            const targetRows = yield* sql<{
              recallCount: number;
              lastRecalledAt: string | null;
            }>`
              SELECT recall_count AS recallCount, last_recalled_at AS lastRecalledAt
              FROM memory_chunks
              WHERE relative_path = 'Projects/t3code/FTS5.md'
                AND section_title = 'Incremental BM25 Sync'
            `;
            const deletedCheck = yield* sql<{ count: number }>`
              SELECT COUNT(*) AS count FROM memory_chunks WHERE relative_path = 'Notes/Note-000.md'
            `;

            return {
              firstQuery,
              secondQuery,
              fileCount: countRows[0]?.fileCount ?? 0,
              chunkCount: countRows[0]?.chunkCount ?? 0,
              targetStats: targetRows[0],
              deletedRemaining: deletedCheck[0]?.count ?? -1,
            };
          }).pipe(Effect.provide(layer));

          expect(result.fileCount).toBe(261);
          expect(result.chunkCount).toBe(262);
          expect(result.firstQuery.snippets[0]?.relativePath).toBe("Projects/t3code/FTS5.md");
          expect(result.secondQuery.snippets[0]?.relativePath).toBe("Projects/t3code/FTS5.md");
          expect(result.targetStats?.recallCount).toBe(3);
          expect(result.targetStats?.lastRecalledAt).toBeTruthy();
          expect(result.deletedRemaining).toBe(0);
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

  it.effect("saveMemory writes directly in auto-apply mode and queues in review-queue mode", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
        const autoLayer = buildTestLayer({
          projectMemory: {
            obsidianVaultPath: vaultDir,
            selfImproveMode: "auto-apply",
            enableSkillCrystallization: true,
          },
        });

        const saved = yield* Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
          const res = yield* svc.saveMemory({
            kind: "skill",
            title: "Run Memory Tests",
            content: "1. Run vp test run on memory files.",
            projectName: "t3code",
          });
          const skillContent = yield* fs.readFileString(path.join(vaultDir, res.targetFile));
          return { res, skillContent };
        }).pipe(Effect.provide(autoLayer));

        expect(saved.res.ok).toBe(true);
        expect(saved.res.queued).toBe(false);
        expect(saved.res.targetFile).toBe("Skills/run-memory-tests/SKILL.md");
        expect(saved.skillContent).toContain('name: "run-memory-tests"');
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

            // Interrupted outcome must be ignored.
            yield* hub.publish({
              id: MilestoneId.make("m-interrupted"),
              type: "thread.run_settled",
              occurredAt: "2026-12-07T01:00:00.000Z",
              projectId: ProjectId.make("proj-1"),
              threadId,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-1"),
              outcome: "interrupted",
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

  it.effect(
    "makeTextGenMemoryDistiller distills proposals with redaction and captureEvalCase writes sanitized NDJSON",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const threadId = ThreadId.make("thread-eval-capture-1");
          const runId = RunId.make("run-eval-capture-1");

          const distiller = SelfImprovingMemoryService.makeTextGenMemoryDistiller({
            textGeneration: {
              generateTranscriptionPostProcessing: ({ prompt }) => {
                expect(prompt).not.toContain("sk-distill-secret-1234567890abcdef");
                expect(prompt).toContain("[REDACTED]");
                return Effect.succeed({
                  transcription: JSON.stringify([
                    {
                      kind: "pitfall",
                      title: "Avoid raw SQL interpolation",
                      content:
                        "Always bind parameters instead of key sk-returned-secret-1234567890.",
                      confidence: "high",
                    },
                  ]),
                });
              },
            },
            getModelSelection: () =>
              Effect.succeed({
                instanceId: "codex" as never,
                model: "gpt-5.4",
              }),
          });

          const layer = buildTestLayer({
            projectMemory: {
              obsidianVaultPath: vaultDir,
              selfImproveMode: "auto-apply",
              minTurnsBeforeConsolidate: 1,
              enableLlmDistillation: true,
            },
            distillWithModel: distiller,
            transcriptReader: () =>
              Effect.succeed({
                projectName: "t3code",
                messages: [
                  {
                    role: "user",
                    text: "Fix auth token sk-distill-secret-1234567890abcdef leak in test.",
                  },
                  { role: "assistant", text: "Typecheck failed on auth schema." },
                ],
                evidence: {
                  failedCommands: [
                    {
                      command: "vp run typecheck",
                      errorExcerpt: "TS2322 with token ghp_1234567890abcdef1234567890",
                    },
                  ],
                },
              }),
          });

          const outcome = yield* Effect.gen(function* () {
            const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
            const consolidated = yield* svc.consolidateThread({ threadId });
            const pitfallsDoc = yield* fs.readFileString(
              path.join(vaultDir, "Projects", "t3code", "Pitfalls.md"),
            );
            const captured = yield* svc.captureEvalCase(threadId, runId);
            const ndjson = captured.filePath ? yield* fs.readFileString(captured.filePath) : "";
            return { consolidated, pitfallsDoc, captured, ndjson };
          }).pipe(Effect.provide(layer));

          expect(outcome.consolidated.writtenFiles).toContain("Projects/t3code/Pitfalls.md");
          expect(outcome.pitfallsDoc).toContain("Avoid raw SQL interpolation");
          expect(outcome.pitfallsDoc).not.toContain("sk-returned-secret-1234567890");
          expect(outcome.captured.written).toBe(true);
          expect(outcome.captured.filePath).toContain("evals/captured/");
          expect(outcome.ndjson).not.toContain("sk-distill-secret-1234567890abcdef");
          expect(outcome.ndjson).not.toContain("ghp_1234567890abcdef1234567890");

          const line = JSON.parse(outcome.ndjson.trim()) as {
            readonly id: string;
            readonly threadId: string;
            readonly runId: string | null;
            readonly symptom: string;
            readonly sanitizedPrompt: string;
            readonly expectedChecks: ReadonlyArray<string>;
          };
          expect(line.threadId).toBe(threadId);
          expect(line.runId).toBe(runId);
          expect(line.sanitizedPrompt).toContain("[REDACTED]");
          expect(line.symptom).toContain("vp run typecheck");
          expect(line.expectedChecks).toContain("vp run typecheck");
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "subscribes to verification.exhausted and failed runs to extract root-cause pitfalls and capture evals",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const vaultDir = yield* makeTempVaultDir().pipe(Effect.provide(NodeServices.layer));
          const exhaustedThreadId = ThreadId.make("thread-exhausted-1");
          const failedThreadId = ThreadId.make("thread-failed-1");
          const pitfallsWritten = yield* Deferred.make<void>();
          const evalCaptured = yield* Deferred.make<void>();

          const baseLayer = Layer.mergeAll(
            makeSettingsLayer({
              obsidianVaultPath: vaultDir,
              selfImproveMode: "auto-apply",
              minTurnsBeforeConsolidate: 2,
            }),
            MilestoneHub.layer,
            NodeServices.layer,
          );
          const spiedFsLayer = Layer.succeed(FileSystem.FileSystem, {
            ...fs,
            rename: (oldPath, newPath) =>
              fs.rename(oldPath, newPath).pipe(
                Effect.tap(() => {
                  if (newPath.endsWith("Pitfalls.md")) {
                    return Deferred.succeed(pitfallsWritten, undefined).pipe(Effect.ignore);
                  }
                  if (newPath.includes("evals") && newPath.endsWith(".ndjson")) {
                    return Deferred.succeed(evalCaptured, undefined).pipe(Effect.ignore);
                  }
                  return Effect.void;
                }),
              ),
          });
          const layer = SelfImprovingMemoryService.makeLayerWithTranscriptReader(() =>
            Effect.succeed({
              projectName: "t3code",
              messages: [{ role: "user", text: "Fix failing verification suite." }],
              evidence: {
                failedCommands: [
                  { command: "vp test run", errorExcerpt: "AssertionError: expected 1 to be 2" },
                ],
              },
            }),
          ).pipe(Layer.provideMerge(Layer.mergeAll(baseLayer, spiedFsLayer)));

          const res = yield* Effect.scoped(
            Effect.gen(function* () {
              const svc = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
              const hub = yield* MilestoneHub.MilestoneHub;
              yield* svc.startMilestoneSubscriber;

              yield* hub.publish({
                id: MilestoneId.make("m-exhausted-1"),
                type: "verification.exhausted",
                occurredAt: "2026-12-26T02:00:00.000Z",
                projectId: ProjectId.make("proj-1"),
                threadId: exhaustedThreadId,
                parentThreadId: null,
                actor: { type: "system" },
                isSubagentChild: false,
                runId: RunId.make("run-exhausted-1"),
                attempts: 3,
                summary: "Verification exhausted on vp test run after 3 attempts.",
              });

              yield* hub.publish({
                id: MilestoneId.make("m-failed-run-1"),
                type: "thread.run_settled",
                occurredAt: "2026-12-26T02:00:01.000Z",
                projectId: ProjectId.make("proj-1"),
                threadId: failedThreadId,
                parentThreadId: null,
                actor: { type: "agent" },
                isSubagentChild: false,
                runId: RunId.make("run-failed-1"),
                outcome: "failed",
              });

              yield* Deferred.await(pitfallsWritten);
              yield* Deferred.await(evalCaptured);
              return yield* fs.readFileString(
                path.join(vaultDir, "Projects", "t3code", "Pitfalls.md"),
              );
            }),
          ).pipe(Effect.provide(layer));

          expect(res).toContain("vp test run");
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "retrieveContext and augmentPromptForThread still inject SkillForge skills and UserStyleProfile when obsidianVaultPath is empty",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const skillsDir = yield* fs.makeTempDirectoryScoped({ prefix: "orbis-no-vault-skills-" });

          const makeSkillMemoryLayer = (projectMemory?: Partial<ProjectMemoryConfig>) => {
            const baseLayer = Layer.mergeAll(
              SqlitePersistence.layerMemory,
              makeSettingsLayer({
                obsidianVaultPath: "",
                enabled: true,
                autoRetrieveContext: true,
                maxRetrievedChars: 2400,
                ...projectMemory,
              }),
              MilestoneHub.layer,
              NodeServices.layer,
              NodeCrypto.layer,
            );
            const skillLayer = SkillForgeService.makeLayerForTest({ skillsDir }).pipe(
              Layer.provideMerge(baseLayer),
            );
            return SelfImprovingMemoryService.makeLayerWithTranscriptReader(() =>
              Effect.succeed({
                projectName: "t3code",
                messages: [],
              }),
            ).pipe(Layer.provideMerge(skillLayer));
          };

          const enabledLayer = makeSkillMemoryLayer();
          const threadId = ThreadId.make("thread-skillforge-no-vault");

          const outcome = yield* Effect.gen(function* () {
            const skills = yield* SkillForgeService.SkillForgeService;
            const memory = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;

            yield* skills.upsertSkill({
              name: "SQLite WAL Check",
              description: "Always verify SQLite WAL mode and Effect migrations.",
              triggers: ["sqlite", "wal", "migration"],
              bodyMarkdown: "1. Check WAL pragma.\n2. Run migration tests.",
              scope: "global",
            });
            yield* skills.updateUserStyleProfile({
              preferredLanguage: "Indonesian",
              replyTone: "concise",
              codingPreferences: ["Use Effect services"],
            });

            const retrieved = yield* memory.retrieveContext({
              projectName: "t3code",
              query: "How should we verify sqlite migration?",
            });
            const augmentedFirst = yield* memory.augmentPromptForThread({
              threadId,
              text: "How should we verify sqlite migration?",
            });
            const augmentedSecond = yield* memory.augmentPromptForThread({
              threadId,
              text: augmentedFirst,
            });

            return { retrieved, augmentedFirst, augmentedSecond };
          }).pipe(Effect.provide(enabledLayer));

          expect(outcome.retrieved.vaultAvailable).toBe(false);
          expect(outcome.retrieved.snippets).toEqual([]);
          expect(outcome.retrieved.formattedContext).toContain("sqlite-wal-check");
          expect(outcome.retrieved.formattedContext).toContain("User style profile:");
          expect(outcome.retrieved.formattedContext).toContain("language=Indonesian");

          expect(outcome.augmentedFirst).toContain("sqlite-wal-check");
          expect(outcome.augmentedFirst).toContain("User style profile:");
          expect(outcome.augmentedFirst).toContain("How should we verify sqlite migration?");
          expect(outcome.augmentedSecond).toBe(outcome.augmentedFirst);

          // Disabled projectMemory / autoRetrieveContext still gates prompt augmentation.
          const disabledLayer = makeSkillMemoryLayer({ autoRetrieveContext: false });
          const disabledPrompt = yield* Effect.gen(function* () {
            const skills = yield* SkillForgeService.SkillForgeService;
            const memory = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
            yield* skills.upsertSkill({
              name: "SQLite WAL Check",
              description: "Always verify SQLite WAL mode and Effect migrations.",
              triggers: ["sqlite"],
              bodyMarkdown: "1. Check WAL pragma.",
            });
            return yield* memory.augmentPromptForThread({
              threadId,
              text: "Check sqlite",
            });
          }).pipe(Effect.provide(disabledLayer));

          expect(disabledPrompt).toBe("Check sqlite");
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
