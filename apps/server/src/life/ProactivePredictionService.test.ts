import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ProactivePredictionsConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LifeCaptureService from "./LifeCaptureService.ts";
import * as ProactivePredictionService from "./ProactivePredictionService.ts";

function buildTestLayer(options?: {
  readonly proactivePredictions?: Partial<ProactivePredictionsConfig>;
  readonly preMeetingBriefMinutes?: number;
}) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest({
      lifeCapture: { timeZone: "UTC", defaultCurrency: "IDR" },
      ...(options?.proactivePredictions !== undefined
        ? { proactivePredictions: options.proactivePredictions }
        : {}),
      ...(options?.preMeetingBriefMinutes !== undefined
        ? { calendar: { preMeetingBriefMinutes: options.preMeetingBriefMinutes } }
        : {}),
    }),
    NodeServices.layer,
    NodeCrypto.layer,
  );
  return ProactivePredictionService.makeLayerForTest().pipe(Layer.provideMerge(baseLayer));
}

describe("ProactivePredictionService", () => {
  it("handles quiet hours across same-day and overnight ranges", () => {
    expect(ProactivePredictionService.isWithinQuietHours("23:30", "22:00", "07:00")).toBe(true);
    expect(ProactivePredictionService.isWithinQuietHours("06:59", "22:00", "07:00")).toBe(true);
    expect(ProactivePredictionService.isWithinQuietHours("07:00", "22:00", "07:00")).toBe(false);
    expect(ProactivePredictionService.isWithinQuietHours("15:00", "22:00", "07:00")).toBe(false);
    expect(ProactivePredictionService.isWithinQuietHours("13:15", "13:00", "14:00")).toBe(true);
    expect(ProactivePredictionService.isWithinQuietHours("14:00", "13:00", "14:00")).toBe(false);
  });

  it.effect(
    "detects spending spikes, schedule conflicts, pre-meeting briefs, recurring bills, dedupes, and persists dismiss",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T08:52:00.000Z"));
        const testLayer = buildTestLayer({
          proactivePredictions: {
            enabled: true,
            quietHoursStart: "22:00",
            quietHoursEnd: "07:00",
            maxNudgesPerDay: 10,
            spendingSpikeMultiplier: 1.5,
          },
          preMeetingBriefMinutes: 10,
        });

        yield* Effect.gen(function* () {
          const svc = yield* ProactivePredictionService.ProactivePredictionService;
          const sql = yield* SqlClient.SqlClient;

          // Seed prior 28d expenses (>= 3 rows) averaging 100_000/week (400_000 total over 28d)
          const priorExpenses = [
            ["exp-p1", "Makan", 100_000, "food_drink", "2026-11-28T10:00:00.000Z"],
            ["exp-p2", "Kopi", 150_000, "food_drink", "2026-12-05T10:00:00.000Z"],
            ["exp-p3", "Grab", 150_000, "transport", "2026-12-12T10:00:00.000Z"],
            // Last 7 days spike: 350_000 >= (700_000 / 4) * 1.5 = 262_500
            ["exp-l1", "Belanja", 350_000, "shopping", "2026-12-22T10:00:00.000Z"],
            // Recurring bill in Oct 22 and Nov 24 (+/- 3 days of Dec 23), not logged in Dec
            ["exp-b1", "Internet", 300_000, "utilities", "2026-10-22T09:00:00.000Z"],
            ["exp-b2", "Internet", 300_000, "utilities", "2026-11-24T09:00:00.000Z"],
          ] as const;

          for (const [id, title, amount, category, createdAt] of priorExpenses) {
            yield* sql`
              INSERT INTO life_captures (
                id, kind, title, raw_text, amount, currency, category, project_name,
                due_at, obsidian_path, confidence, source, scheduled_task_id, undone_at, created_at
              )
              VALUES (
                ${id}, 'expense', ${title}, ${title}, ${amount}, 'IDR', ${category}, ${null},
                ${null}, '', 0.9, 'web', ${null}, ${null}, ${createdAt}
              )
            `;
          }

          // Seed calendar events: one imminent with matched_project, plus an overlapping conflict pair
          yield* sql`
            INSERT INTO calendar_events (
              id, feed_id, feed_name, uid, title, description, location,
              start_at, end_at, all_day, matched_project, updated_at
            )
            VALUES
              (
                'cal-1', 'f1', 'Work', 'u1', 'OrbisCore Sync', 'Discuss milestone', 'Meet',
                '2026-12-23T09:00:00.000Z', '2026-12-23T10:00:00.000Z', 0, 'OrbisCore', '2026-12-23T08:00:00.000Z'
              ),
              (
                'cal-2', 'f1', 'Work', 'u2', 'Design Review', 'UI check', 'Zoom',
                '2026-12-23T09:30:00.000Z', '2026-12-23T10:30:00.000Z', 0, ${null}, '2026-12-23T08:00:00.000Z'
              )
          `;

          const firstEval = yield* svc.evaluateNow();
          expect(firstEval.quietHours).toBe(false);
          expect(firstEval.created).toBe(4);

          // Dedupe idempotency check
          const secondEval = yield* svc.evaluateNow();
          expect(secondEval.created).toBe(0);

          const listed = yield* svc.list({});
          expect(listed.items).toHaveLength(4);
          expect(listed.items.map((i) => i.kind).sort()).toEqual([
            "pre_meeting_brief",
            "recurring_bill",
            "schedule_conflict",
            "spending_spike",
          ]);

          const spike = listed.items.find((i) => i.kind === "spending_spike");
          expect(spike?.severity).toBe("warn");

          const conflict = listed.items.find((i) => i.kind === "schedule_conflict");
          expect(conflict?.severity).toBe("warn");

          const brief = listed.items.find((i) => i.kind === "pre_meeting_brief");
          expect(brief?.severity).toBe("info");
          expect(brief?.title).toContain("OrbisCore");
          expect(brief?.detail).toContain("Project: OrbisCore");

          const bill = listed.items.find((i) => i.kind === "recurring_bill");
          expect(bill?.severity).toBe("info");
          expect(bill?.title).toContain("utilities");

          // Dismiss persistence
          const dismissed = yield* svc.dismiss({ id: spike!.id });
          expect(dismissed.dismissed).toBe(true);
          expect((yield* svc.dismiss({ id: spike!.id })).dismissed).toBe(false);

          const activeOnly = yield* svc.list({});
          expect(activeOnly.items).toHaveLength(3);
          const withDismissed = yield* svc.list({ includeDismissed: true });
          expect(withDismissed.items).toHaveLength(4);
          expect(withDismissed.items.find((i) => i.id === spike!.id)?.dismissedAt).not.toBeNull();
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "marks a recurring bill prediction paid, records expense via LifeCaptureService, and handles missing or already-dismissed predictions",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T09:00:00.000Z"));
        const baseLayer = Layer.mergeAll(
          SqlitePersistence.layerMemory,
          ServerSettings.ServerSettingsService.layerTest({
            projectMemory: { obsidianVaultPath: "" },
            lifeCapture: { timeZone: "UTC", defaultCurrency: "IDR" },
          }),
          NodeServices.layer,
          NodeCrypto.layer,
        );
        const testLayer = Layer.mergeAll(
          ProactivePredictionService.makeLayerForTest(),
          LifeCaptureService.makeLayerForTest(),
        ).pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const svc = yield* ProactivePredictionService.ProactivePredictionService;
          const lifeCapture = yield* LifeCaptureService.LifeCaptureService;
          const sql = yield* SqlClient.SqlClient;

          yield* sql`
            INSERT INTO proactive_predictions (
              id, dedupe_key, kind, title, detail, severity, suggested_action, dismissed_at, created_at
            )
            VALUES (
              'prd_bill_1', 'recurring_bill:cat:bills:2026-12', 'recurring_bill',
              'Recurring bill check: Internet Biznet', 'Monthly internet bill', 'info',
              'Log Internet Biznet expense if paid', ${null}, '2026-12-23T08:00:00.000Z'
            )
          `;

          const missingError = yield* svc
            .markBillPaid({ predictionId: "prd_does_not_exist", amount: 100_000 })
            .pipe(Effect.flip);
          expect(missingError._tag).toBe("ProactivePredictionError");

          const paid = yield* svc.markBillPaid({
            predictionId: "prd_bill_1",
            amount: 350_000,
            currency: "IDR",
          });
          expect(paid.dismissed).toBe(true);
          expect(paid.captureId).not.toBeNull();
          expect(paid.message).toContain("Internet Biznet");

          const captures = yield* lifeCapture.list({ kind: "expense" });
          expect(captures.entries).toHaveLength(1);
          expect(captures.entries[0]?.id).toBe(paid.captureId);
          expect(captures.entries[0]?.amount).toBe(350_000);

          const repeat = yield* svc.markBillPaid({ predictionId: "prd_bill_1", amount: 350_000 });
          expect(repeat.dismissed).toBe(false);
          expect(repeat.captureId).toBeNull();
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
