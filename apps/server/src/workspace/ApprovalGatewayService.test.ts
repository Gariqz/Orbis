import {
  type ApprovalGatewayConfig,
  EnvironmentId,
  MilestoneId,
  NodeId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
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

  it.effect("includes t3code:// deep link in webhook payloads when threadId is provided", () =>
    Effect.gen(function* () {
      const bodies: Array<string> = [];
      const baseLayer = Layer.mergeAll(
        ServerSettings.ServerSettingsService.layerTest({
          approvalGateway: {
            enabled: true,
            webhookUrl: "https://hooks.example.com/orbis",
            webhookFormat: "generic-json",
            minRiskLevel: "low",
            requireConfirmForHighRisk: true,
          },
        }),
        MilestoneHub.layer,
        Layer.succeed(
          ServerEnvironment.ServerEnvironmentIdentity,
          ServerEnvironment.ServerEnvironmentIdentity.of({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("env-remote-1")),
          }),
        ),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            if (request.body._tag === "Uint8Array") {
              bodies.push(new TextDecoder().decode(request.body.body));
            }
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
            );
          }),
        ),
      );
      const layer = ApprovalGatewayService.layerWithoutHttpClient.pipe(
        Layer.provideMerge(baseLayer),
      );

      const result = yield* Effect.gen(function* () {
        const service = yield* ApprovalGatewayService.ApprovalGatewayService;
        return yield* service.dispatchNotification({
          title: "Approval needed",
          summary: "Check changes",
          riskLevel: "medium",
          threadId: "thread-abc",
          requestId: "req-xyz",
        });
      }).pipe(Effect.provide(layer));

      expect(result).toEqual({ delivered: true, status: 200 });
      expect(bodies).toHaveLength(1);
      const parsed = JSON.parse(bodies[0]!) as {
        readonly deepLink?: string;
        readonly summary: string;
      };
      expect(parsed.deepLink).toBe("t3code://threads/env-remote-1/thread-abc");
      expect(parsed.summary).toContain("t3code://threads/env-remote-1/thread-abc");
    }),
  );

  it.effect(
    "classifies milestone approval risk from thread records instead of hardcoding high",
    () =>
      Effect.gen(function* () {
        const dispatchedPayloads: Array<{
          readonly riskLevel: string;
          readonly summary: string;
          readonly deepLink?: string;
        }> = [];
        const highDelivered = yield* Deferred.make<void>();
        const now = DateTime.makeUnsafe("2026-12-06T04:00:00.000Z");

        const mockThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: ((threadId: ThreadId) => {
            if (threadId === ThreadId.make("thread-low")) {
              return Effect.succeed({
                runtimeRequests: [
                  {
                    id: RuntimeRequestId.make("req-low"),
                    nodeId: NodeId.make("node-low"),
                    providerTurnId: null,
                    nativeRequestRef: null,
                    kind: "command" as const,
                    status: "pending" as const,
                    responseCapability: { type: "message" as const },
                    createdAt: now,
                    resolvedAt: null,
                  },
                ],
                turnItems: [
                  {
                    id: "item-cmd-low" as never,
                    nodeId: NodeId.make("node-low"),
                    type: "command_execution" as const,
                    status: "waiting" as const,
                    ordinal: 0,
                    input: "echo hello world",
                    createdAt: now,
                    updatedAt: now,
                  },
                  {
                    id: "item-app-low" as never,
                    nodeId: NodeId.make("node-low"),
                    type: "approval_request" as const,
                    status: "waiting" as const,
                    ordinal: 1,
                    requestId: RuntimeRequestId.make("req-low"),
                    requestKind: "command" as const,
                    prompt: "echo hello world",
                    createdAt: now,
                    updatedAt: now,
                  },
                ],
              });
            }
            return Effect.succeed({
              runtimeRequests: [
                {
                  id: RuntimeRequestId.make("req-high"),
                  nodeId: NodeId.make("node-high"),
                  providerTurnId: null,
                  nativeRequestRef: null,
                  kind: "command" as const,
                  status: "pending" as const,
                  responseCapability: { type: "message" as const },
                  createdAt: now,
                  resolvedAt: null,
                },
              ],
              turnItems: [
                {
                  id: "item-cmd-high" as never,
                  nodeId: NodeId.make("node-high"),
                  type: "command_execution" as const,
                  status: "waiting" as const,
                  ordinal: 0,
                  input: "rm -rf /tmp/demo",
                  createdAt: now,
                  updatedAt: now,
                },
                {
                  id: "item-app-high" as never,
                  nodeId: NodeId.make("node-high"),
                  type: "approval_request" as const,
                  status: "waiting" as const,
                  ordinal: 1,
                  requestId: RuntimeRequestId.make("req-high"),
                  requestKind: "command" as const,
                  prompt: "rm -rf /tmp/demo",
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            });
          }) as never,
        });

        const baseLayer = Layer.mergeAll(
          ServerSettings.ServerSettingsService.layerTest({
            approvalGateway: {
              enabled: true,
              webhookUrl: "https://hooks.example.com/orbis",
              webhookFormat: "generic-json",
              minRiskLevel: "medium",
              requireConfirmForHighRisk: true,
            },
          }),
          MilestoneHub.layer,
          mockThreads,
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) => {
              if (request.body._tag === "Uint8Array") {
                dispatchedPayloads.push(
                  JSON.parse(new TextDecoder().decode(request.body.body)) as {
                    readonly riskLevel: string;
                    readonly summary: string;
                    readonly deepLink?: string;
                  },
                );
              }
              return Deferred.succeed(highDelivered, undefined).pipe(
                Effect.ignore,
                Effect.andThen(
                  Effect.succeed(
                    HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
                  ),
                ),
              );
            }),
          ),
        );
        const layer = ApprovalGatewayService.layerWithoutHttpClient.pipe(
          Layer.provideMerge(baseLayer),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* ApprovalGatewayService.ApprovalGatewayService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* service.startMilestoneSubscriber;

            // Low-risk request should be filtered out by minRiskLevel="medium".
            yield* hub.publish({
              id: MilestoneId.make("m-low"),
              type: "thread.needs_input",
              occurredAt: "2026-12-06T04:00:00.000Z",
              projectId: ProjectId.make("proj-1"),
              threadId: ThreadId.make("thread-low"),
              parentThreadId: null,
              actor: { type: "agent", label: "Codex" },
              isSubagentChild: false,
              requestId: RuntimeRequestId.make("req-low"),
              kind: "approval",
            });

            // High-risk request should pass and include classified risk and deep link.
            yield* hub.publish({
              id: MilestoneId.make("m-high"),
              type: "thread.needs_input",
              occurredAt: "2026-12-06T04:00:01.000Z",
              projectId: ProjectId.make("proj-1"),
              threadId: ThreadId.make("thread-high"),
              parentThreadId: null,
              actor: { type: "agent", label: "Codex" },
              isSubagentChild: false,
              requestId: RuntimeRequestId.make("req-high"),
              kind: "approval",
            });

            yield* Deferred.await(highDelivered);
            expect(dispatchedPayloads).toHaveLength(1);
            expect(dispatchedPayloads[0]?.riskLevel).toBe("high");
            expect(dispatchedPayloads[0]?.summary).toContain("rm -rf /tmp/demo");
            expect(dispatchedPayloads[0]?.deepLink).toBe("t3code://threads/local/thread-high");
          }),
        ).pipe(Effect.provide(layer));
      }),
  );
});
