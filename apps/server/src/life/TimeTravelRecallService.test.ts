import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as CalendarService from "../calendar/CalendarService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LifeCaptureService from "./LifeCaptureService.ts";
import * as ProactivePredictionService from "./ProactivePredictionService.ts";
import * as TimeTravelRecallService from "./TimeTravelRecallService.ts";

function buildBaseLayer() {
  return Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest({
      projectMemory: { obsidianVaultPath: "" },
      lifeCapture: { timeZone: "UTC", defaultCurrency: "IDR", autoCreateReminders: false },
    }),
    NodeServices.layer,
    NodeCrypto.layer,
  );
}

function buildRecallTestLayer() {
  return TimeTravelRecallService.makeLayerForTest().pipe(Layer.provideMerge(buildBaseLayer()));
}

function buildDailyBriefTestLayer() {
  const baseLayer = buildBaseLayer();
  return Layer.mergeAll(
    TimeTravelRecallService.makeLayerForTest(),
    CalendarService.makeLayerForTest(),
    LifeCaptureService.makeLayerForTest(),
    ProactivePredictionService.makeLayerForTest(),
  ).pipe(Layer.provideMerge(baseLayer));
}

describe("TimeTravelRecallService", () => {
  it.effect(
    "recalls across all 5 sources, ranks hits, truncates snippets, and handles punctuation safely",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T08:00:00.000Z"));
        const testLayer = buildRecallTestLayer();

        yield* Effect.gen(function* () {
          const recallSvc = yield* TimeTravelRecallService.TimeTravelRecallService;
          const sql = yield* SqlClient.SqlClient;

          const longSnippetText = `OrbisCore deployment notes: ${"alpha beta gamma ".repeat(20)}end.`;
          yield* sql`
            INSERT INTO memory_chunks (
              id, vault_path, relative_path, scope, project_key, section_title, content,
              mtime_ms, size_bytes, content_hash, recall_count, last_recalled_at, updated_at
            )
            VALUES (
              'mem-1', '/vault', 'Projects/OrbisCore/Architecture.md', 'project', 'orbiscore',
              'OrbisCore Architecture', ${longSnippetText},
              1000, 128, 'hash1', 0, ${null}, '2026-12-22T10:00:00.000Z'
            )
          `;
          yield* sql`
            INSERT INTO memory_chunks_fts (chunk_id, section_title, content, relative_path)
            VALUES ('mem-1', 'OrbisCore Architecture', ${longSnippetText}, 'Projects/OrbisCore/Architecture.md')
          `;

          yield* sql`
            INSERT INTO life_captures (
              id, kind, title, raw_text, amount, currency, category, project_name,
              due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
            )
            VALUES
              (
                'lc-1', 'expense', 'OrbisCore server hosting', 'Paid hosting for OrbisCore 150000 IDR',
                150000, 'IDR', 'work_tools', 'OrbisCore', ${null}, 'Finance/Ledger/2026-12.md',
                0.9, 'web', ${null}, ${null}, '2026-12-22T11:00:00.000Z'
              ),
              (
                'lc-undone', 'expense', 'OrbisCore undone', 'Should not appear',
                50000, 'IDR', 'other', 'OrbisCore', ${null}, '',
                0.9, 'web', ${null}, '2026-12-22T12:00:00.000Z', '2026-12-22T11:30:00.000Z'
              )
          `;

          yield* sql`
            INSERT INTO work_context_notes (
              id, channel, chat_id, chat_label, sender_label, scrubbed_text, project_name, created_at
            )
            VALUES (
              'wc-1', 'whatsapp', 'chat-1', 'Eng Ops', 'Budi',
              'OrbisCore staging build passed all checks', 'OrbisCore', '2026-12-22T12:00:00.000Z'
            )
          `;

          yield* sql`
            INSERT INTO calendar_events (
              id, feed_id, feed_name, uid, title, description, location,
              start_at, end_at, all_day, matched_project, updated_at
            )
            VALUES (
              'cal-1', 'f1', 'Work', 'u1', 'OrbisCore Sprint Review', 'Demo recall feature', 'Meet',
              '2026-12-23T09:00:00.000Z', '2026-12-23T10:00:00.000Z', 0, 'OrbisCore', '2026-12-22T12:00:00.000Z'
            )
          `;

          yield* sql`
            INSERT INTO orchestration_v2_projection_threads (
              thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
              active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
            )
            VALUES
              (
                'thr-1', 'proj-1', 'OrbisCore recall pipeline', 'codex', 'full-access', 'default',
                ${null}, '2026-12-22T09:00:00.000Z', '2026-12-22T13:00:00.000Z', ${null}, ${null}, '{}'
              ),
              (
                'thr-deleted', 'proj-1', 'OrbisCore deleted thread', 'codex', 'full-access', 'default',
                ${null}, '2026-12-22T09:00:00.000Z', '2026-12-22T13:00:00.000Z', ${null}, '2026-12-22T14:00:00.000Z', '{}'
              )
          `;

          const allHits = yield* recallSvc.recall({ query: "OrbisCore" });
          expect(allHits.query).toBe("OrbisCore");
          expect(allHits.elapsedMs).toBeGreaterThanOrEqual(0);
          expect(allHits.hits).toHaveLength(5);
          expect(allHits.hits.map((h) => h.source).sort()).toEqual([
            "calendar",
            "life_capture",
            "obsidian_memory",
            "thread",
            "work_context",
          ]);
          expect(allHits.hits.some((h) => h.id === "lc-undone" || h.id === "thr-deleted")).toBe(
            false,
          );
          const memoryHit = allHits.hits.find((h) => h.source === "obsidian_memory");
          expect(memoryHit?.snippet.length).toBeLessThanOrEqual(200);
          expect(memoryHit?.snippet.endsWith("...")).toBe(true);
          for (let i = 1; i < allHits.hits.length; i += 1) {
            expect(allHits.hits[i - 1]!.score).toBeGreaterThanOrEqual(allHits.hits[i]!.score);
          }

          const limited = yield* recallSvc.recall({
            query: "OrbisCore",
            limit: 2,
            sources: ["calendar", "work_context"],
          });
          expect(limited.hits).toHaveLength(2);
          expect(
            limited.hits.every((h) => h.source === "calendar" || h.source === "work_context"),
          ).toBe(true);

          const punctuated = yield* recallSvc.recall({ query: 'OrbisCore: "v2"! (alpha) & +++' });
          expect(punctuated.hits.length).toBeGreaterThan(0);

          const punctuationOnly = yield* recallSvc.recall({ query: "--- ??? !!!" });
          expect(punctuationOnly.hits).toEqual([]);
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "falls back gracefully when memory_chunks_fts or orchestration_v2_projection_threads are absent",
    () =>
      Effect.gen(function* () {
        const testLayer = buildRecallTestLayer();
        yield* Effect.gen(function* () {
          const recallSvc = yield* TimeTravelRecallService.TimeTravelRecallService;
          const sql = yield* SqlClient.SqlClient;

          yield* sql`
            INSERT INTO memory_chunks (
              id, vault_path, relative_path, scope, project_key, section_title, content,
              mtime_ms, size_bytes, content_hash, recall_count, last_recalled_at, updated_at
            )
            VALUES (
              'mem-fallback', '/vault', 'Notes/Fallback.md', 'global', ${null},
              'Fallback Note', 'Contains target keyword %_test_token',
              1000, 64, 'hash2', 0, ${null}, '2026-12-22T10:00:00.000Z'
            )
          `;
          yield* sql`DROP TABLE IF EXISTS memory_chunks_fts`;
          yield* sql`DROP TABLE IF EXISTS orchestration_v2_projection_threads`;

          const res = yield* recallSvc.recall({
            query: "%_test_token",
            sources: ["obsidian_memory", "thread"],
          });
          expect(res.hits).toHaveLength(1);
          expect(res.hits[0]?.id).toBe("mem-fallback");
          expect(res.hits[0]?.source).toBe("obsidian_memory");
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "builds 30s spoken daily brief from optional calendar, life capture, and predictions",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T08:00:00.000Z"));
        const testLayer = buildDailyBriefTestLayer();

        yield* Effect.gen(function* () {
          const recallSvc = yield* TimeTravelRecallService.TimeTravelRecallService;
          const lifeCapture = yield* LifeCaptureService.LifeCaptureService;
          const predictions = yield* ProactivePredictionService.ProactivePredictionService;
          const sql = yield* SqlClient.SqlClient;

          yield* sql`
          INSERT INTO calendar_events (
            id, feed_id, feed_name, uid, title, description, location,
            start_at, end_at, all_day, matched_project, updated_at
          )
          VALUES (
            'cal-brief-1', 'f1', 'Work', 'u-b1', 'Product Standup', 'Daily sync', 'Zoom',
            '2026-12-23T10:00:00.000Z', '2026-12-23T10:30:00.000Z', 0, 'OrbisCore', '2026-12-23T07:50:00.000Z'
          )
        `;

          yield* sql`
          INSERT INTO proactive_predictions (
            id, dedupe_key, kind, title, detail, severity, suggested_action, dismissed_at, created_at
          )
          VALUES (
            'prd-brief-1', 'bill:internet:2026-12', 'recurring_bill', 'Recurring bill check: Internet',
            'Internet bill due', 'info', 'Log Internet expense', ${null}, '2026-12-23T07:00:00.000Z'
          )
        `;

          // Exercise receipt, whiteboard, and commitment enrichment in LifeCaptureService.capture
          const receipt = yield* lifeCapture.capture({
            text: "Struk\nKopi Kenangan\nSubtotal 20000 IDR\nGrand Total 25000 IDR",
            source: "web",
          });
          expect(receipt.entry.kind).toBe("expense");
          expect(receipt.entry.amount).toBe(25_000);
          expect(receipt.entry.title).toBe("Kopi Kenangan");

          const whiteboard = yield* lifeCapture.capture({
            text: "Whiteboard architecture sync for Q1 roadmap",
            source: "web",
          });
          expect(whiteboard.entry.kind).toBe("idea");

          const commitment = yield* lifeCapture.capture({
            text: "I'll send the Q1 proposal tomorrow at 10am",
            source: "web",
          });
          expect(commitment.entry.dueAt).toBe("2026-12-24T10:00:00.000Z");

          const brief = yield* recallSvc.buildDailyBrief({ language: "en", hoursAhead: 24 });
          expect(brief.upcomingEventCount).toBe(1);
          expect(brief.activeAlertCount).toBe(1);
          expect(brief.spokenText).toContain("Product Standup");
          expect(brief.spokenText).toContain("Recurring bill check: Internet");
          expect(brief.spokenText.length).toBeLessThanOrEqual(360);
          expect(brief.markdownSummary).toContain("### Orbis Daily Brief");
          expect(brief.markdownSummary).toContain("25000 IDR");
          expect(brief.generatedAt).toBe("2026-12-23T08:00:00.000Z");

          const listedPredictions = yield* predictions.list({});
          expect(listedPredictions.items).toHaveLength(1);
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
