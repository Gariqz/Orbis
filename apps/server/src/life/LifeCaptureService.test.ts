import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProjectId,
  ScheduledTaskId,
  type ScheduledTask,
  type ScheduledTaskDeleteInput,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts";
import type { LifeCaptureConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LifeCaptureService from "./LifeCaptureService.ts";

const makeTempVaultDir = Effect.fn("test.lifeCapture.makeTempVaultDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "t3-life-vault-" });
});

function makeSettingsLayer(options?: {
  readonly obsidianVaultPath?: string;
  readonly defaultProjectId?: ProjectId | null;
  readonly lifeCapture?: Partial<LifeCaptureConfig>;
}) {
  return ServerSettings.ServerSettingsService.layerTest({
    projectMemory: {
      obsidianVaultPath: options?.obsidianVaultPath ?? "",
    },
    messagingGateways: {
      defaultProjectId: options?.defaultProjectId ?? null,
    },
    ...(options?.lifeCapture !== undefined ? { lifeCapture: options.lifeCapture } : {}),
  });
}

function buildTestLayer(options?: {
  readonly obsidianVaultPath?: string;
  readonly defaultProjectId?: ProjectId | null;
  readonly lifeCapture?: Partial<LifeCaptureConfig>;
  readonly testOptions?: LifeCaptureService.LifeCaptureServiceTestOptions;
}) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    makeSettingsLayer(options),
    NodeServices.layer,
    NodeCrypto.layer,
  );
  return LifeCaptureService.makeLayerForTest(options?.testOptions).pipe(
    Layer.provideMerge(baseLayer),
  );
}

describe("LifeCaptureService", () => {
  it.effect(
    "dual-writes expenses, income, decisions, ideas, journals, and unsorted entries to SQLite and Obsidian",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T02:00:00.000Z"));
        const vaultDir = yield* makeTempVaultDir();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const testLayer = buildTestLayer({
          obsidianVaultPath: vaultDir,
          lifeCapture: { timeZone: "Asia/Jakarta" },
        });

        yield* Effect.gen(function* () {
          const svc = yield* LifeCaptureService.LifeCaptureService;

          const expense = yield* svc.capture({
            text: "Beli kopi susu 25rb",
            source: "whatsapp",
          });
          expect(expense.entry.kind).toBe("expense");
          expect(expense.entry.amount).toBe(25_000);
          expect(expense.entry.currency).toBe("IDR");
          expect(expense.entry.obsidianPath).toBe("Finance/Ledger/2026-12.md");
          expect(expense.needsConfirmation).toBe(false);
          expect(expense.summary).toContain("[expense]");
          expect(expense.summary).toContain(expense.entry.id);

          const income = yield* svc.capture({
            text: "Gajian 10 juta",
            source: "web",
          });
          expect(income.entry.kind).toBe("income");
          expect(income.entry.amount).toBe(10_000_000);
          expect(income.entry.obsidianPath).toBe("Finance/Ledger/2026-12.md");

          const decision = yield* svc.capture({
            text: "Sepakat pakai PostgreSQL untuk modul billing",
            projectHint: "OrbisCore",
          });
          expect(decision.entry.kind).toBe("decision");
          expect(decision.entry.obsidianPath).toBe("Projects/OrbisCore/OrbisCore — Decisions.md");

          const idea = yield* svc.capture({
            text: "Ide baru: widget recap harian di mobile",
          });
          expect(idea.entry.kind).toBe("idea");
          expect(idea.entry.obsidianPath).toBe("Ideas/Inbox.md");

          const journal = yield* svc.capture({
            text: "Alhamdulillah hari ini produktif banget",
          });
          expect(journal.entry.kind).toBe("journal");
          expect(journal.entry.obsidianPath).toBe("Daily/2026-12-23.md");

          const unsorted = yield* svc.capture({
            text: "Catatan random tanpa konteks jelas",
          });
          expect(unsorted.entry.kind).toBe("unsorted");
          expect(unsorted.entry.obsidianPath).toBe("Inbox/Unsorted.md");
          expect(unsorted.needsConfirmation).toBe(true);

          const ledgerText = yield* fs.readFileString(
            path.join(vaultDir, "Finance/Ledger/2026-12.md"),
          );
          expect(ledgerText).toContain("type: finance-ledger");
          expect(ledgerText).toContain("| Date | Kind | Title |");
          expect(ledgerText).toContain(`<!-- orbis-life:${expense.entry.id} -->`);
          expect(ledgerText).toContain(`<!-- orbis-life:${income.entry.id} -->`);

          const dailyText = yield* fs.readFileString(path.join(vaultDir, "Daily/2026-12-23.md"));
          expect(dailyText).toContain(`<!-- orbis-life:${expense.entry.id} -->`);
          expect(dailyText).toContain(`<!-- orbis-life:${journal.entry.id} -->`);

          const decisionText = yield* fs.readFileString(
            path.join(vaultDir, "Projects/OrbisCore/OrbisCore — Decisions.md"),
          );
          expect(decisionText).toContain(`<!-- orbis-life:${decision.entry.id} -->`);

          const listed = yield* svc.list({ limit: 10 });
          expect(listed.entries.length).toBe(6);
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back gracefully to SQLite-only when Obsidian vault path is unset or missing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T02:00:00.000Z"));
        const missingLayer = buildTestLayer({
          obsidianVaultPath: "/tmp/non-existent-life-vault-99999",
        });

        yield* Effect.gen(function* () {
          const svc = yield* LifeCaptureService.LifeCaptureService;
          const added = yield* svc.capture({
            text: "Beli bensin 50rb",
            source: "http_text",
          });
          expect(added.entry.obsidianPath).toBe("");
          expect(added.entry.amount).toBe(50_000);
          expect(added.summary).toContain("(SQLite only)");

          const recap = yield* svc.recap({ period: "today" });
          expect(recap.totalsByCurrency).toEqual([
            { currency: "IDR", income: 0, expense: 50_000, net: -50_000, count: 1 },
          ]);

          const undone = yield* svc.undo({ id: added.entry.id });
          expect(undone.ok).toBe(true);
          expect(undone.undoneId).toBe(added.entry.id);
        }).pipe(Effect.provide(missingLayer));
      }),
  );

  it.effect("rejects path traversal attempts and symlinked targets inside the vault", () =>
    Effect.gen(function* () {
      const vaultDir = yield* makeTempVaultDir();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const testLayer = buildTestLayer({ obsidianVaultPath: vaultDir });

      yield* Effect.gen(function* () {
        const svc = yield* LifeCaptureService.LifeCaptureService;

        const traversalCapture = yield* svc
          .capture({
            text: "Sepakat pakai PostgreSQL",
            projectHint: "../../etc",
          })
          .pipe(Effect.flip);
        expect(traversalCapture._tag).toBe("LifeCaptureError");
        expect(traversalCapture.message).toContain("unsafe path");

        const saved = yield* svc.capture({
          text: "Ide fitur baru",
        });

        const traversalMove = yield* svc
          .move({
            id: saved.entry.id,
            targetKind: "decision",
            targetProjectName: "../outside",
          })
          .pipe(Effect.flip);
        expect(traversalMove._tag).toBe("LifeCaptureError");
        expect(traversalMove.message).toContain("unsafe path");

        const outsideDir = yield* makeTempVaultDir();
        yield* fs.symlink(outsideDir, path.join(vaultDir, "IdeasLink"));
        yield* fs.makeDirectory(path.join(vaultDir, "Projects"), { recursive: true });
        yield* fs.symlink(outsideDir, path.join(vaultDir, "Projects", "LinkedProj"));

        const symlinkCapture = yield* svc
          .capture({
            text: "Sepakat migrasi database",
            projectHint: "LinkedProj",
          })
          .pipe(Effect.flip);
        expect(symlinkCapture._tag).toBe("LifeCaptureError");
        expect(symlinkCapture.message).toContain("symbolic link");
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("discovers Projects/* folders and fuzzy-routes MI Assa’idiyyah notes", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T02:00:00.000Z"));
      const vaultDir = yield* makeTempVaultDir();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const folderName = "MI Assa’idiyyah";
      yield* fs.makeDirectory(path.join(vaultDir, "Projects", folderName), { recursive: true });
      yield* fs.makeDirectory(path.join(vaultDir, "Projects", ".hidden"), { recursive: true });

      const testLayer = buildTestLayer({
        obsidianVaultPath: vaultDir,
        lifeCapture: { timeZone: "Asia/Jakarta" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* LifeCaptureService.LifeCaptureService;
        const job = yield* svc.capture({
          text: "Progress renovasi kelas asaidiyah hari ini selesai",
        });
        expect(job.entry.kind).toBe("job_update");
        expect(job.entry.projectName).toBe(folderName);
        expect(job.entry.obsidianPath).toBe(
          `Projects/${folderName}/${folderName} — Current Work.md`,
        );

        const content = yield* fs.readFileString(path.join(vaultDir, job.entry.obsidianPath));
        expect(content).toContain(`<!-- orbis-life:${job.entry.id} -->`);
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "auto-creates one-shot reminder for future schedules and cleans up SQLite, Obsidian, and reminder on undo",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T02:00:00.000Z"));
        const vaultDir = yield* makeTempVaultDir();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const upserts: Array<ScheduledTaskUpsertInput> = [];
        const deletions: Array<ScheduledTaskDeleteInput> = [];
        const reminderId = ScheduledTaskId.make("scheduled-task:life-rem-1");
        const fallbackProjectId = ProjectId.make("proj-life-1");

        const mockScheduledTasks = ScheduledTaskService.ScheduledTaskService.of({
          list: () => Effect.succeed({ tasks: [] }),
          subscribeList: () => Effect.die("unused") as never,
          upsert: (input) =>
            Effect.sync(() => {
              upserts.push(input);
              return {
                task: { id: reminderId } as ScheduledTask,
              };
            }),
          setEnabled: () => Effect.die("unused"),
          setAllEnabled: () => Effect.die("unused"),
          delete: (input) =>
            Effect.sync(() => {
              deletions.push(input);
              return { id: input.id };
            }),
          deleteForThread: () => Effect.void,
          moveThreadTasks: () => Effect.void,
          runNow: () => Effect.die("unused"),
          rotateWebhookToken: () => Effect.die("unused"),
          listWebhookDeliveries: () => Effect.die("unused"),
          getWebhookDelivery: () => Effect.die("unused"),
          triggerWebhook: () => Effect.die("unused"),
        });

        const mockProjectStore = ProjectStore.ProjectStoreV2.of({
          apply: () => Effect.void,
          get: () => Effect.succeedNone,
          list: () =>
            Effect.succeed([
              {
                projectId: fallbackProjectId,
                title: "Personal",
                hasCustomTitle: false,
                workspaceRoot: "/tmp/personal",
                defaultModelSelection: null,
                defaultThreadEnvMode: null,
                autoPull: false,
                faviconPath: null,
                projectIcon: null,
                scripts: [],
                trackedFolders: [],
                pinnedAt: null,
                archivedAt: null,
                createdAt: "2026-12-01T00:00:00.000Z" as never,
                updatedAt: "2026-12-01T00:00:00.000Z" as never,
                deletedAt: null,
              },
            ]),
          findActiveByWorkspaceRoot: () => Effect.succeedNone,
          getShell: () => Effect.succeedNone,
          listShells: () => Effect.succeed([]),
        });

        const testLayer = buildTestLayer({
          obsidianVaultPath: vaultDir,
          lifeCapture: {
            timeZone: "Asia/Jakarta",
            autoCreateReminders: true,
          },
          testOptions: {
            scheduledTasks: mockScheduledTasks,
            projectStore: mockProjectStore,
          },
        });

        yield* Effect.gen(function* () {
          const svc = yield* LifeCaptureService.LifeCaptureService;
          const scheduled = yield* svc.capture({
            text: "Ingetin meeting klien besok jam 10 pagi",
            source: "telegram",
          });
          expect(scheduled.entry.kind).toBe("schedule");
          expect(scheduled.createdReminderId).toBe(reminderId);
          expect(scheduled.entry.scheduledTaskId).toBe(reminderId);
          expect(upserts).toHaveLength(1);
          expect(upserts[0]?.projectId).toBe(fallbackProjectId);
          expect(upserts[0]?.schedule).toEqual({
            type: "once",
            runAt: "2026-12-24T03:00:00.000Z",
          });

          const schedulePath = path.join(vaultDir, "Schedule/2026-12.md");
          const dailyPath = path.join(vaultDir, "Daily/2026-12-23.md");
          expect(yield* fs.readFileString(schedulePath)).toContain(
            `<!-- orbis-life:${scheduled.entry.id} -->`,
          );
          expect(yield* fs.readFileString(dailyPath)).toContain(
            `<!-- orbis-life:${scheduled.entry.id} -->`,
          );

          const undone = yield* svc.undo({});
          expect(undone.ok).toBe(true);
          expect(undone.undoneId).toBe(scheduled.entry.id);
          expect(deletions).toEqual([{ id: reminderId }]);
          expect(yield* fs.readFileString(schedulePath)).not.toContain(
            `<!-- orbis-life:${scheduled.entry.id} -->`,
          );
          expect(yield* fs.readFileString(dailyPath)).not.toContain(
            `<!-- orbis-life:${scheduled.entry.id} -->`,
          );
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "computes exact multi-currency SQL recaps, respects undo/filters, and renders HTML chart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T02:00:00.000Z"));
        const vaultDir = yield* makeTempVaultDir();
        const testLayer = buildTestLayer({
          obsidianVaultPath: vaultDir,
          lifeCapture: { timeZone: "Asia/Jakarta" },
        });

        yield* Effect.gen(function* () {
          const svc = yield* LifeCaptureService.LifeCaptureService;

          yield* svc.capture({ text: "Beli makan siang 35rb" });
          yield* svc.capture({ text: "Bayar gojek 20rb" });
          yield* svc.capture({ text: "Gajian 5 juta" });
          yield* svc.capture({ text: "Paid $120 for hosting server" });
          yield* svc.capture({ text: "Received $500 from client" });
          yield* svc.capture({ text: "Ingetin jadwal pajak besok jam 9 pagi" });
          const toUndo = yield* svc.capture({ text: "Beli kopi salah catat 99rb" });
          yield* svc.undo({ id: toUndo.entry.id });

          const recap = yield* svc.recap({ period: "month" });
          expect(recap.totalsByCurrency).toEqual([
            { currency: "IDR", income: 5_000_000, expense: 55_000, net: 4_945_000, count: 3 },
            { currency: "USD", income: 500, expense: 120, net: 380, count: 2 },
          ]);
          expect(recap.topExpenseCategories).toEqual([
            { category: "food_drink", currency: "IDR", total: 35_000, count: 1 },
            { category: "transport", currency: "IDR", total: 20_000, count: 1 },
            { category: "work_tools", currency: "USD", total: 120, count: 1 },
          ]);
          expect(recap.upcomingSchedules).toHaveLength(1);
          expect(recap.markdownSummary).toContain("Cashflow by Currency");
          expect(recap.markdownSummary).toContain("IDR");
          expect(recap.markdownSummary).toContain("USD");

          const html = LifeCaptureService.renderLifeRecapChartHtml(recap);
          expect(html).toContain("<svg");
          expect(html).toContain("IDR");
          expect(html).toContain("USD");
          expect(html).toContain("work_tools");
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "moves captures between Obsidian notes and learns keyword rules for future classifications",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T02:00:00.000Z"));
        const vaultDir = yield* makeTempVaultDir();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const testLayer = buildTestLayer({
          obsidianVaultPath: vaultDir,
          lifeCapture: { timeZone: "Asia/Jakarta" },
        });

        yield* Effect.gen(function* () {
          const svc = yield* LifeCaptureService.LifeCaptureService;
          const sql = yield* SqlClient.SqlClient;

          const initial = yield* svc.capture({
            text: "Kasbon pak budi kantin",
          });
          expect(initial.entry.kind).toBe("unsorted");
          expect(initial.entry.obsidianPath).toBe("Inbox/Unsorted.md");

          const moved = yield* svc.move({
            id: initial.entry.id,
            targetKind: "expense",
            targetProjectName: "Kantin",
            targetCategory: "food_drink",
          });
          expect(moved.previousObsidianPath).toBe("Inbox/Unsorted.md");
          expect(moved.entry.kind).toBe("expense");
          expect(moved.entry.projectName).toBe("Kantin");
          expect(moved.entry.category).toBe("food_drink");
          expect(moved.entry.obsidianPath).toBe("Finance/Ledger/2026-12.md");
          expect(moved.learnedRulePattern).not.toBeNull();

          const unsortedText = yield* fs.readFileString(path.join(vaultDir, "Inbox/Unsorted.md"));
          expect(unsortedText).not.toContain(`<!-- orbis-life:${initial.entry.id} -->`);
          const ledgerText = yield* fs.readFileString(
            path.join(vaultDir, "Finance/Ledger/2026-12.md"),
          );
          expect(ledgerText).toContain(`<!-- orbis-life:${initial.entry.id} -->`);

          const ruleRows =
            yield* sql`SELECT pattern, target_kind, target_project_name FROM life_capture_rules`;
          expect(ruleRows).toHaveLength(1);

          const subsequent = yield* svc.capture({
            text: "Kasbon pak budi kantin 15rb",
          });
          expect(subsequent.entry.kind).toBe("expense");
          expect(subsequent.entry.projectName).toBe("Kantin");
          expect(subsequent.entry.category).toBe("food_drink");
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
