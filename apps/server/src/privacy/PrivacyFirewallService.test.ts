import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { PrivacyFirewallConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as LifeCaptureService from "../life/LifeCaptureService.ts";
import * as PrivacyFirewallService from "./PrivacyFirewallService.ts";

const WorkContextRowSchema = Schema.Struct({
  id: Schema.String,
  scrubbed_text: Schema.String,
});
const decodeWorkContextRows = Schema.decodeUnknownEffect(Schema.Array(WorkContextRowSchema));

function buildTestLayer(privacyFirewall?: Partial<PrivacyFirewallConfig>) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest(
      privacyFirewall !== undefined ? { privacyFirewall } : {},
    ),
    NodeServices.layer,
    NodeCrypto.layer,
  );
  return PrivacyFirewallService.makeLayerForTest().pipe(Layer.provideMerge(baseLayer));
}

describe("PrivacyFirewallService", () => {
  it.effect("blocks neverReadContacts and unlisted senders without storing raw message text", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T04:00:00.000Z"));
      const testLayer = buildTestLayer({
        neverReadContacts: ["628111222333"],
        workAllowlist: ["work-group@g.us"],
        captureWorkWhatsAppContext: true,
      });

      yield* Effect.gen(function* () {
        const svc = yield* PrivacyFirewallService.PrivacyFirewallService;

        const secretMsg = "PIN ATM saya 998877 jangan bilang siapa-siapa";
        const blockedNeverRead = yield* svc.scrubAndEvaluate({
          source: "whatsapp",
          text: secretMsg,
          senderId: "628111222333@s.whatsapp.net",
          senderName: "Ibu",
        });
        expect(blockedNeverRead.allowed).toBe(false);
        expect(blockedNeverRead.zone).toBe("never_read");
        expect(blockedNeverRead.action).toBe("blocked_never_read");
        expect(blockedNeverRead.scrubbedText).toBe("");

        const blockedUnlisted = yield* svc.scrubAndEvaluate({
          source: "whatsapp",
          text: "Halo ini promo rahasia 123456",
          senderId: "628999000111@s.whatsapp.net",
          senderName: "Unknown",
        });
        expect(blockedUnlisted.allowed).toBe(false);
        expect(blockedUnlisted.action).toBe("blocked_unlisted");
        expect(blockedUnlisted.scrubbedText).toBe("");

        const audit = yield* svc.listAudit({});
        expect(audit.entries).toHaveLength(2);
        expect(audit.totalToday).toBe(2);
        for (const entry of audit.entries) {
          expect(entry.summary).not.toContain("998877");
          expect(entry.summary).not.toContain("promo rahasia");
          expect(entry.summary).toContain("Blocked message from");
        }
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect(
    "scrubs PII/secrets on allowed channels and records redacted categories accurately",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T05:00:00.000Z"));
        const testLayer = buildTestLayer({
          workAllowlist: ["eng-group@g.us"],
          captureWorkWhatsAppContext: true,
        });

        yield* Effect.gen(function* () {
          const svc = yield* PrivacyFirewallService.PrivacyFirewallService;
          const sql = yield* SqlClient.SqlClient;

          const workAllowed = yield* svc.scrubAndEvaluate({
            source: "whatsapp",
            text: "Deploy staging pakai sk-1234567890abcdef1234567890 dan kode OTP 482910",
            chatId: "eng-group@g.us",
            senderName: "Raka",
          });
          expect(workAllowed.allowed).toBe(true);
          expect(workAllowed.zone).toBe("work_allowlist");
          expect(workAllowed.action).toBe("redacted");
          expect(workAllowed.redactedCategories).toEqual(["API_SECRET", "OTP"]);
          expect(workAllowed.scrubbedText).not.toContain("sk-1234567890abcdef1234567890");
          expect(workAllowed.scrubbedText).not.toContain("482910");
          expect(workAllowed.scrubbedText).toContain("[REDACTED:API_SECRET]");
          expect(workAllowed.scrubbedText).toContain("[REDACTED:OTP]");

          yield* svc.recordWorkContextNote({
            channel: "whatsapp",
            chatId: "eng-group@g.us",
            chatLabel: "Eng Group",
            senderLabel: "Raka",
            scrubbedText: "password=supersecret jangan lupa",
            projectName: "OrbisCore",
          });

          const noteRows = yield* sql`SELECT id, scrubbed_text FROM work_context_notes`.pipe(
            Effect.flatMap(decodeWorkContextRows),
          );
          expect(noteRows).toHaveLength(1);
          expect(noteRows[0]?.scrubbed_text).not.toContain("supersecret");
          expect(noteRows[0]?.scrubbed_text).toContain("[REDACTED:PASSWORD]");

          const cleanSelf = yield* svc.scrubAndEvaluate({
            source: "life_capture",
            text: "Beli kopi susu 25rb",
            isSelfChannel: true,
          });
          expect(cleanSelf.allowed).toBe(true);
          expect(cleanSelf.zone).toBe("self_capture");
          expect(cleanSelf.action).toBe("allowed");
          expect(cleanSelf.redactedCategories).toEqual([]);

          const onlyRedacted = yield* svc.listAudit({ action: "redacted" });
          expect(onlyRedacted.entries).toHaveLength(1);
          expect(onlyRedacted.entries[0]?.redactedCategories).toEqual(["API_SECRET", "OTP"]);

          const onlySelf = yield* svc.listAudit({ source: "life_capture" });
          expect(onlySelf.entries).toHaveLength(1);
          expect(onlySelf.entries[0]?.zone).toBe("self_capture");
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect(
    "pauses ingestion with duration, resumes when unpaused or expired, and purges by scope",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T06:00:00.000Z"));
        const testLayer = buildTestLayer({
          workAllowlist: ["work-group@g.us"],
          captureWorkWhatsAppContext: true,
        });

        yield* Effect.gen(function* () {
          const svc = yield* PrivacyFirewallService.PrivacyFirewallService;

          const paused = yield* svc.setPaused({ paused: true, durationMinutes: 30 });
          expect(paused.paused).toBe(true);
          expect(paused.pausedUntil).toBe("2026-12-23T06:30:00.000Z");

          const blockedByPause = yield* svc.scrubAndEvaluate({
            source: "whatsapp",
            text: "Meeting update jam 3",
            chatId: "work-group@g.us",
            senderName: "Budi",
          });
          expect(blockedByPause.allowed).toBe(false);
          expect(blockedByPause.action).toBe("paused");

          const listedPaused = yield* svc.listAudit({});
          expect(listedPaused.paused).toBe(true);
          expect(listedPaused.pausedUntil).toBe("2026-12-23T06:30:00.000Z");
          expect(listedPaused.entries[0]?.summary).toBe("Paused ingestion from Budi");

          const resumed = yield* svc.setPaused({ paused: false });
          expect(resumed.paused).toBe(false);
          expect(resumed.pausedUntil).toBeNull();

          const allowedAfterResume = yield* svc.scrubAndEvaluate({
            source: "whatsapp",
            text: "Meeting update jam 3",
            chatId: "work-group@g.us",
            senderName: "Budi",
          });
          expect(allowedAfterResume.allowed).toBe(true);
          expect(allowedAfterResume.action).toBe("allowed");

          yield* svc.recordWorkContextNote({
            channel: "whatsapp",
            chatId: "work-group@g.us",
            chatLabel: "Work Group",
            senderLabel: "Budi",
            scrubbedText: "Meeting update jam 3",
          });

          const purgedContext = yield* svc.purge({ scope: "work_context" });
          expect(purgedContext.deletedContextRows).toBe(1);
          expect(purgedContext.deletedAuditRows).toBe(0);

          const purgedToday = yield* svc.purge({ scope: "all_today" });
          expect(purgedToday.deletedAuditRows).toBe(2);
          expect(purgedToday.deletedContextRows).toBe(0);

          const afterPurge = yield* svc.listAudit({});
          expect(afterPurge.entries).toHaveLength(0);
          expect(afterPurge.totalToday).toBe(0);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect(
    "scrubs secrets before LifeCaptureService stores SQLite rows and audits redaction",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T07:00:00.000Z"));
        const baseLayer = Layer.mergeAll(
          SqlitePersistence.layerMemory,
          ServerSettings.ServerSettingsService.layerTest({
            lifeCapture: { timeZone: "UTC", defaultCurrency: "IDR" },
          }),
          NodeServices.layer,
          NodeCrypto.layer,
        );
        const privacyLayer = PrivacyFirewallService.makeLayerForTest().pipe(
          Layer.provideMerge(baseLayer),
        );
        const lifeWithPrivacyLayer = LifeCaptureService.makeLayerForTest().pipe(
          Layer.provideMerge(privacyLayer),
        );

        yield* Effect.gen(function* () {
          const life = yield* LifeCaptureService.LifeCaptureService;
          const privacy = yield* PrivacyFirewallService.PrivacyFirewallService;

          const captured = yield* life.capture({
            text: "Bayar hosting 150rb pakai password=mysecretpass dan OTP 445566",
            source: "web",
          });

          expect(captured.entry.rawText).not.toContain("mysecretpass");
          expect(captured.entry.rawText).not.toContain("445566");
          expect(captured.entry.title).not.toContain("mysecretpass");
          expect(captured.entry.title).not.toContain("445566");
          expect(captured.entry.rawText).toContain("[REDACTED:PASSWORD]");
          expect(captured.entry.rawText).toContain("[REDACTED:OTP]");

          const audit = yield* privacy.listAudit({ source: "life_capture" });
          expect(audit.entries).toHaveLength(1);
          expect(audit.entries[0]?.action).toBe("redacted");
          expect(audit.entries[0]?.redactedCategories).toEqual(["PASSWORD", "OTP"]);
        }).pipe(Effect.provide(lifeWithPrivacyLayer));
      }),
  );
});
