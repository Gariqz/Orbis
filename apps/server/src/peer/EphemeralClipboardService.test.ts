import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as EphemeralClipboardService from "./EphemeralClipboardService.ts";

function buildTestLayer() {
  return EphemeralClipboardService.makeLayerForTest().pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

describe("EphemeralClipboardService", () => {
  it.effect("scrubs OTPs, passwords, and API keys before storing in RAM buffer", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T10:00:00.000Z"));
      const testLayer = buildTestLayer();

      yield* Effect.gen(function* () {
        const svc = yield* EphemeralClipboardService.EphemeralClipboardService;
        const pushed = yield* svc.push({
          text: "kode otp 482910 password=secretpass key sk-1234567890abcdef12345",
          sourceDevice: "MacBook Pro",
        });

        expect(pushed.item.id).toMatch(/^clip_/);
        expect(pushed.item.sourceDevice).toBe("MacBook Pro");
        expect(pushed.item.text).not.toContain("482910");
        expect(pushed.item.text).not.toContain("secretpass");
        expect(pushed.item.text).not.toContain("sk-1234567890abcdef12345");
        expect(pushed.item.redactedCategories).toEqual(
          expect.arrayContaining(["OTP", "PASSWORD", "API_SECRET"]),
        );
        expect(pushed.item.createdAt).toBe("2026-12-23T10:00:00.000Z");
        expect(pushed.item.expiresAt).toBe("2026-12-23T10:15:00.000Z");

        const latest = yield* svc.latest({});
        expect(latest.items).toHaveLength(1);
        expect(latest.items[0]?.id).toBe(pushed.item.id);
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("caps ring buffer at 20 items newest-first and defaults sourceDevice", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T10:00:00.000Z"));
      const testLayer = buildTestLayer();

      yield* Effect.gen(function* () {
        const svc = yield* EphemeralClipboardService.EphemeralClipboardService;

        for (let i = 1; i <= 25; i += 1) {
          yield* svc.push({ text: `snippet-${i}` });
        }

        const top = yield* svc.latest({ limit: 20 });
        expect(top.items).toHaveLength(20);
        expect(top.items[0]?.text).toBe("snippet-25");
        expect(top.items[0]?.sourceDevice).toBe("This device");
        expect(top.items[19]?.text).toBe("snippet-6");

        const limited = yield* svc.latest({ limit: 5 });
        expect(limited.items).toHaveLength(5);
        expect(limited.items.map((item) => item.text)).toEqual([
          "snippet-25",
          "snippet-24",
          "snippet-23",
          "snippet-22",
          "snippet-21",
        ]);
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("lazily prunes expired items based on TTL without background timers", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T10:00:00.000Z"));
      const testLayer = buildTestLayer();

      yield* Effect.gen(function* () {
        const svc = yield* EphemeralClipboardService.EphemeralClipboardService;

        yield* svc.push({ text: "short-lived", ttlMinutes: 5 });
        yield* svc.push({ text: "default-ttl" });

        yield* TestClock.adjust("6 minutes");

        const afterSixMin = yield* svc.latest({});
        expect(afterSixMin.items.map((item) => item.text)).toEqual(["default-ttl"]);

        yield* TestClock.adjust("10 minutes");

        const afterSixteenMin = yield* svc.latest({});
        expect(afterSixteenMin.items).toEqual([]);
      }).pipe(Effect.provide(testLayer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
