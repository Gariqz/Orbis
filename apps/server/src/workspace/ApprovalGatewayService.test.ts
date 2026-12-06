import {
  type ApprovalGatewayConfig,
  MilestoneId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ApprovalGatewayService from "./ApprovalGatewayService.ts";

function buildGatewayLayer(
  handler: Parameters<typeof HttpClient.make>[0],
  approvalGatewayOverrides: Partial<ApprovalGatewayConfig> = {},
) {
  const settingsOverrides: Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0] = {
    approvalGateway: {
      enabled: true,
      webhookUrl: "https://ntfy.sh/orbis-test",
      webhookFormat: "ntfy",
      minRiskLevel: "medium",
      requireConfirmForHighRisk: true,
      ...approvalGatewayOverrides,
    },
  };

  const baseLayer = Layer.mergeAll(
    ServerSettings.ServerSettingsService.layerTest(settingsOverrides),
    MilestoneHub.layer,
    Layer.succeed(HttpClient.HttpClient, HttpClient.make(handler)),
  );

  return ApprovalGatewayService.layerWithoutHttpClient.pipe(Layer.provideMerge(baseLayer));
}

describe("ApprovalGatewayService", () => {
  it.effect("delivers webhook notification when enabled and risk meets threshold", () =>
    Effect.gen(function* () {
      const captured: Array<{ url: string; method: string; body: unknown }> = [];
      const layer = buildGatewayLayer((request) => {
        captured.push({ url: request.url, method: request.method, body: request.body });
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
        );
      });

      const result = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.dispatchNotification({
          title: "Approval needed",
          summary: "Run terraform apply",
          riskLevel: "high",
          threadId: "thread-1",
          requestId: "req-1",
        });
      }).pipe(Effect.provide(layer));

      expect(result).toEqual({ delivered: true, status: 200 });
      expect(captured).toHaveLength(1);
      expect(captured[0]?.url).toBe("https://ntfy.sh/orbis-test");
      expect(captured[0]?.method).toBe("POST");
    }),
  );

  it.effect("skips delivery when disabled or risk is below minRiskLevel", () =>
    Effect.gen(function* () {
      let called = 0;
      const disabledLayer = buildGatewayLayer(
        (request) => {
          called += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
          );
        },
        { enabled: false },
      );

      const disabledResult = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.dispatchNotification({
          title: "Approval needed",
          summary: "Run rm -rf",
          riskLevel: "high",
        });
      }).pipe(Effect.provide(disabledLayer));

      expect(disabledResult.delivered).toBe(false);
      expect(disabledResult.status).toBeNull();
      expect(called).toBe(0);

      const thresholdLayer = buildGatewayLayer(
        (request) => {
          called += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
          );
        },
        { enabled: true, minRiskLevel: "high" },
      );

      const lowResult = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.dispatchNotification({
          title: "Approval needed",
          summary: "Run npm install",
          riskLevel: "medium",
        });
      }).pipe(Effect.provide(thresholdLayer));

      expect(lowResult.delivered).toBe(false);
      expect(lowResult.status).toBeNull();
      expect(called).toBe(0);
    }),
  );

  it.effect("handles HTTP errors and transport failures gracefully without crashing", () =>
    Effect.gen(function* () {
      const errorLayer = buildGatewayLayer((request) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new Error("ECONNREFUSED"),
            }),
          }),
        ),
      );

      const transportResult = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.dispatchNotification({
          title: "Approval needed",
          summary: "Run sudo apt update",
          riskLevel: "high",
        });
      }).pipe(Effect.provide(errorLayer));

      expect(transportResult.delivered).toBe(false);
      expect(transportResult.status).toBeNull();
      expect(transportResult.reason).toBeTruthy();

      const statusLayer = buildGatewayLayer((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("Bad Gateway", { status: 502 })),
        ),
      );

      const statusResult = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.dispatchNotification({
          title: "Approval needed",
          summary: "Run sudo apt update",
          riskLevel: "high",
        });
      }).pipe(Effect.provide(statusLayer));

      expect(statusResult.delivered).toBe(false);
      expect(statusResult.status).toBe(502);
    }),
  );

  it.effect("testGateway validates URL and sends test payload using override or settings", () =>
    Effect.gen(function* () {
      const requests: Array<{ url: string; headers: Record<string, string>; bodyText: string }> =
        [];
      const layer = buildGatewayLayer((request) => {
        const bodyText =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
        requests.push({
          url: request.url,
          headers: { ...request.headers },
          bodyText,
        });
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("ok", { status: 202 })),
        );
      });

      const invalidError = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.testGateway({ webhookUrl: "http://example.com/insecure" });
      }).pipe(Effect.provide(layer), Effect.flip);

      expect(invalidError._tag).toBe("ApprovalGatewayError");

      const okResult = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.testGateway({
          webhookUrl: "http://127.0.0.1:4040/hook",
          webhookFormat: "generic-json",
        });
      }).pipe(Effect.provide(layer));

      expect(okResult).toMatchObject({ ok: true, status: 202 });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe("http://127.0.0.1:4040/hook");
      expect(requests[0]?.bodyText).toContain("Orbis Approval Gateway Test");
    }),
  );

  it.effect("startMilestoneSubscriber dispatches only approval thread.needs_input events", () =>
    Effect.gen(function* () {
      const delivered = yield* Deferred.make<{ url: string; title: string }>();
      let callCount = 0;

      const layer = buildGatewayLayer((request) => {
        callCount += 1;
        const headers = request.headers;
        return Deferred.succeed(delivered, {
          url: request.url,
          title: headers.title ?? "",
        }).pipe(
          Effect.andThen(
            Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
            ),
          ),
        );
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* ApprovalGatewayService.ApprovalGatewayService;
          const hub = yield* MilestoneHub.MilestoneHub;
          yield* service.startMilestoneSubscriber;

          yield* hub.publish({
            id: MilestoneId.make("m-question"),
            type: "thread.needs_input",
            occurredAt: "2026-12-06T04:00:00.000Z",
            projectId: ProjectId.make("proj-1"),
            threadId: ThreadId.make("thread-1"),
            parentThreadId: null,
            actor: { type: "agent", label: "Codex" },
            isSubagentChild: false,
            requestId: RuntimeRequestId.make("req-question"),
            kind: "user_input",
          });

          yield* hub.publish({
            id: MilestoneId.make("m-approval"),
            type: "thread.needs_input",
            occurredAt: "2026-12-06T04:00:01.000Z",
            projectId: ProjectId.make("proj-1"),
            threadId: ThreadId.make("thread-1"),
            parentThreadId: null,
            actor: { type: "agent", label: "Codex" },
            isSubagentChild: false,
            requestId: RuntimeRequestId.make("req-approval"),
            kind: "approval",
          });

          const sent = yield* Deferred.await(delivered);
          expect(sent.url).toBe("https://ntfy.sh/orbis-test");
          expect(sent.title).toContain("Approval required");
          expect(callCount).toBe(1);
        }),
      ).pipe(Effect.provide(layer));
    }),
  );
});
