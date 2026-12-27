import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { RELAY_HOOK_DELIVERY_TYP, signRelayJwt } from "@t3tools/shared/relayJwt";
import {
  EnvironmentHttpApi,
  EnvironmentId,
  ScheduledTaskWebhookDeliveryId,
  ScheduledTaskError,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  ScheduledTaskService,
  type WebhookTriggerRequest,
  type WebhookTriggerResult,
} from "./ScheduledTaskService.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { CLOUD_MINT_PUBLIC_KEY, RELAY_ISSUER_SECRET } from "../cloud/config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as RelayDeliveryProof from "./RelayDeliveryProof.ts";
import {
  FLOW_WEBHOOK_MAX_BODY_BYTES,
  SENTRY_WEBHOOK_MAX_BODY_BYTES,
  WEBHOOK_MAX_BODY_BYTES,
} from "./webhookRoute.ts";
import * as WebhookRoute from "./webhookRoute.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as AutomationFlowService from "../automations/AutomationFlowService.ts";
import * as FolderWatchTriggerService from "../automations/FolderWatchTriggerService.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as RuntimeRequestService from "../orchestration-v2/RuntimeRequestService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ApprovalGatewayService from "../workspace/ApprovalGatewayService.ts";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

class WebhookTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.webhooks) {}

const environmentId = EnvironmentId.make("env-1");
const relayIssuer = "https://relay.example.test";
const mintKeys = NodeCrypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { format: "pem", type: "pkcs8" },
  publicKeyEncoding: { format: "pem", type: "spki" },
});
const linkedSecrets: ReadonlyMap<string, string> = new Map([
  [CLOUD_MINT_PUBLIC_KEY, mintKeys.publicKey],
  [RELAY_ISSUER_SECRET, relayIssuer],
]);

const relayProof = Effect.fn("relayProof")(function* (claims: {
  readonly deliveryId: string;
  readonly receivedAt: string;
  readonly hookId: string;
  readonly privateKey?: string;
}) {
  const now = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
  return yield* signRelayJwt({
    privateKey: claims.privateKey ?? mintKeys.privateKey,
    typ: RELAY_HOOK_DELIVERY_TYP,
    payload: {
      iss: relayIssuer,
      aud: `t3-env:${environmentId}`,
      sub: environmentId,
      jti: `proof:${claims.deliveryId}`,
      iat: now,
      exp: now + 3_600,
      environmentId,
      deliveryId: claims.deliveryId,
      receivedAt: claims.receivedAt,
      hookId: claims.hookId,
    },
  }).pipe(Effect.provide(PlatformNodeCrypto.layerSignature));
});

const workflowDeliveries: Array<Parameters<Workflows.Workflows["Service"]["deliver"]>[0]> = [];
const hooks = Layer.mock(Workflows.Workflows)({
  deliver: (delivery) =>
    Effect.sync(() => {
      workflowDeliveries.push(delivery);
      return delivery.token === "tok" ? Option.some({ runId: "run-1" }) : Option.none();
    }).pipe(
      Effect.filterOrFail(
        () => delivery.token !== "busy",
        () => new Workflows.WorkflowHookBusyError({ hook: "push" }),
      ),
    ),
});

const handlerFor = (
  trigger: (
    request: WebhookTriggerRequest,
  ) => Effect.Effect<WebhookTriggerResult, ScheduledTaskError>,
  secrets: ReadonlyMap<string, string> = linkedSecrets,
) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(WebhookTestApi).pipe(
      Layer.provide(WebhookRoute.layer),
      Layer.provide(RelayDeliveryProof.layer),
      Layer.provide(Layer.mock(ScheduledTaskService)({ triggerWebhook: trigger })),
      Layer.provide([hooks, ManagedPolicy.layerTest()]),
      Layer.provide(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: (name) =>
            Effect.succeed(
              Option.map(Option.fromUndefinedOr(secrets.get(name)), (value) =>
                new TextEncoder().encode(value),
              ),
            ),
        }),
      ),
      Layer.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide([NodeServices.layer, PlatformNodeCrypto.layerSignature]),
    ),
    { disableLogger: true },
  );

const post = (
  path: string,
  body: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) => new Request(`http://env.local${path}`, { method: "POST", body, headers });

describe("webhook route", () => {
  it.live("a workflow's hook starts a run and never reaches the scheduled tasks", () =>
    Effect.gen(function* () {
      let tasks = 0;
      const { handler, dispose } = handlerFor(() => {
        tasks += 1;
        return Effect.succeed({ _tag: "not_found" });
      });
      const send = (token: string) =>
        Effect.promise(() =>
          handler(post(`/api/hooks/wf-inbound.push/${token}?a=1`, "hello", { "X-Delivery": "d1" })),
        );
      const accepted = yield* send("tok");
      expect(accepted.status).toBe(202);
      expect(yield* Effect.promise(() => accepted.json())).toEqual({ runId: "run-1" });
      expect((yield* send("wrong")).status).toBe(404);
      const busy = yield* send("busy");
      expect([busy.status, busy.headers.get("retry-after")]).toEqual([429, "60"]);
      expect(yield* Effect.promise(() => busy.json())).toEqual({ error: "rate_limited" });
      expect(tasks).toBe(0);
      expect(workflowDeliveries[0]).toMatchObject({
        hookId: "wf-inbound.push",
        request: { method: "POST", query: "a=1", body: "hello", headers: { "x-delivery": "d1" } },
      });
      yield* Effect.promise(dispose);
    }),
  );

  it.live("trusts the relay's delivery id and receive time only with its signed proof", () =>
    Effect.gen(function* () {
      const received: Array<WebhookTriggerRequest> = [];
      const { handler, dispose } = handlerFor((request) => {
        received.push(request);
        return Effect.succeed({
          _tag: "accepted",
          deliveryId: ScheduledTaskWebhookDeliveryId.make("delivery:1"),
          outcome: "accepted",
        });
      });
      const send = (path: string, headers: Record<string, string>) =>
        Effect.promise(() => handler(post(path, "{}", headers)));
      const receivedAt = "2026-10-04T10:00:00.000Z";
      const relayHeaders = {
        "x-t3-relay-delivery-id": "relay-1",
        "x-t3-relay-received-at": receivedAt,
      };
      const forged = NodeCrypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      });
      const proof = yield* relayProof({ deliveryId: "relay-1", receivedAt, hookId: "id" });
      const forgedProof = yield* relayProof({
        deliveryId: "relay-1",
        receivedAt,
        hookId: "id",
        privateKey: forged.privateKey,
      });
      yield* send("/api/hooks/id/tok", { ...relayHeaders, "x-t3-relay-delivery": proof });
      yield* send("/api/hooks/id/tok", relayHeaders);
      yield* send("/api/hooks/id/tok", { ...relayHeaders, "x-t3-relay-delivery": forgedProof });
      yield* send("/api/hooks/id/tok", {
        ...relayHeaders,
        "x-t3-relay-delivery-id": "relay-2",
        "x-t3-relay-delivery": proof,
      });
      yield* send("/api/hooks/other/tok", { ...relayHeaders, "x-t3-relay-delivery": proof });
      yield* Effect.promise(() => dispose());
      expect(received.map((request) => request.relayDeliveryId)).toEqual([
        "relay-1",
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(received[0]?.receivedAt).toBe(receivedAt);
      expect(received.slice(1).every((request) => request.receivedAt === undefined)).toBe(true);
    }),
  );

  it.live("trusts no relay headers on an environment not linked to T3 Connect", () =>
    Effect.gen(function* () {
      const received: Array<WebhookTriggerRequest> = [];
      const { handler, dispose } = handlerFor((request) => {
        received.push(request);
        return Effect.succeed({ _tag: "not_found" });
      }, new Map());
      const receivedAt = "2026-10-04T10:00:00.000Z";
      const proof = yield* relayProof({ deliveryId: "relay-1", receivedAt, hookId: "id" });
      yield* Effect.promise(() =>
        handler(
          post("/api/hooks/id/tok", "{}", {
            "x-t3-relay-delivery-id": "relay-1",
            "x-t3-relay-received-at": receivedAt,
            "x-t3-relay-delivery": proof,
          }),
        ),
      );
      yield* Effect.promise(() => dispose());
      expect(received[0]?.relayDeliveryId).toBeUndefined();
    }),
  );

  it("keeps a browser's session cookie out of the request a task reads", async () => {
    const received: Array<WebhookTriggerRequest> = [];
    const { handler, dispose } = handlerFor((request) => {
      received.push(request);
      return Effect.succeed({
        _tag: "accepted",
        deliveryId: ScheduledTaskWebhookDeliveryId.make("delivery:1"),
        outcome: "accepted",
      });
    });
    try {
      const response = await handler(
        new Request("http://env.local/api/hooks/id/tok", {
          headers: { Cookie: "t3_session=session-secret", "x-github-event": "push" },
        }),
      );
      expect(response.status).toBe(202);
      expect(received[0]?.headers).not.toHaveProperty("cookie");
      expect(received[0]?.headers["x-github-event"]).toBe("push");
    } finally {
      await dispose();
    }
  });

  it("maps service outcomes to status codes and names each outcome for the relay", async () => {
    const deliveryId = ScheduledTaskWebhookDeliveryId.make("delivery:1");
    const cases: ReadonlyArray<[WebhookTriggerResult, number, string]> = [
      [{ _tag: "accepted", deliveryId, outcome: "accepted" }, 202, "accepted"],
      [{ _tag: "accepted", deliveryId, outcome: "duplicate" }, 202, "duplicate"],
      [{ _tag: "accepted", deliveryId, outcome: "prompt_too_long" }, 202, "prompt_too_long"],
      [{ _tag: "accepted", deliveryId, outcome: "filtered" }, 202, "filtered"],
      [{ _tag: "not_found" }, 404, "not_found"],
      [{ _tag: "rejected_signature" }, 401, "rejected_signature"],
      [{ _tag: "disabled" }, 409, "disabled"],
      [{ _tag: "blocked_by_policy" }, 403, "blocked_by_policy"],
      [{ _tag: "rate_limited", outcome: "rate_limited" }, 429, "rate_limited"],
      [{ _tag: "rate_limited", outcome: "queue_full" }, 429, "queue_full"],
      [{ _tag: "expired" }, 410, "expired"],
    ];
    for (const [result, status, outcome] of cases) {
      const { handler, dispose } = handlerFor(() => Effect.succeed(result));
      try {
        const response = await handler(post("/api/hooks/id/tok", "{}"));
        expect(response.status).toBe(status);
        expect(response.headers.get("x-t3-hook-outcome")).toBe(outcome);
        if (status === 429) expect(await response.json()).toEqual({ error: outcome });
      } finally {
        await dispose();
      }
    }
  });

  it("rejects oversized bodies and malformed paths before reaching the service", async () => {
    let calls = 0;
    const { handler, dispose } = handlerFor(() => {
      calls += 1;
      return Effect.succeed({ _tag: "not_found" });
    });
    try {
      const big = new Uint8Array(WEBHOOK_MAX_BODY_BYTES + 1);
      expect((await handler(post("/api/hooks/id/tok", big))).status).toBe(413);
      expect((await handler(post("/api/hooks/id", "{}"))).status).toBe(404);
      expect((await handler(post("/api/hooks/id/tok/extra", "{}"))).status).toBe(404);
      expect((await handler(post("/api/hooks/%E0/tok", "{}"))).status).toBe(404);
      const chunked = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let sent = 0; sent <= WEBHOOK_MAX_BODY_BYTES; sent += 64 * 1024) {
            controller.enqueue(new Uint8Array(64 * 1024));
          }
          controller.close();
        },
      });
      const streamed = await handler(
        new Request("http://env.local/api/hooks/id/tok", {
          method: "POST",
          body: chunked,
          // Node's fetch needs duplex for streamed bodies.
          duplex: "half",
        }),
      );
      expect(streamed.status).toBe(413);
      expect(calls).toBe(0);
    } finally {
      await dispose();
    }
  });

  it("refuses HEAD probes without triggering the hook", async () => {
    let calls = 0;
    const { handler, dispose } = handlerFor(() => {
      calls += 1;
      return Effect.succeed({
        _tag: "accepted",
        deliveryId: ScheduledTaskWebhookDeliveryId.make("delivery:1"),
        outcome: "accepted",
      });
    });
    try {
      const response = await handler(
        new Request("http://env.local/api/hooks/id/tok", { method: "HEAD" }),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST, PUT, PATCH");
      expect(response.headers.get("x-t3-hook-outcome")).toBe("method_not_allowed");
      expect(calls).toBe(0);
      const get = await handler(new Request("http://env.local/api/hooks/id/tok"));
      expect(get.status).toBe(202);
      expect(calls).toBe(1);
    } finally {
      await dispose();
    }
  });

  it("hides service failures and defects behind a fixed 500", async () => {
    const failures = [
      Effect.fail(new ScheduledTaskError({ message: "database locked" })),
      Effect.die(new Error("database exploded")),
    ];
    for (const failure of failures) {
      const { handler, dispose } = handlerFor(() => failure);
      try {
        const response = await handler(post("/api/hooks/id/tok", "{}"));
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: "internal_error" });
      } finally {
        await dispose();
      }
    }
  });
});

const sentryHandlerFor = (
  automationLayer: Layer.Layer<AutomationFlowService.AutomationFlowService>,
) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(WebhookTestApi).pipe(
      Layer.provide(WebhookRoute.layer),
      Layer.provide(RelayDeliveryProof.layer),
      Layer.provide(
        Layer.mock(ScheduledTaskService)({
          triggerWebhook: () => Effect.succeed({ _tag: "not_found" }),
        }),
      ),
      Layer.provide([hooks, ManagedPolicy.layerTest()]),
      Layer.provide(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: () => Effect.succeedNone,
        }),
      ),
      Layer.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
      Layer.provide(automationLayer),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide([NodeServices.layer, PlatformNodeCrypto.layerSignature]),
    ),
    { disableLogger: true },
  );

describe("sentry webhook route", () => {
  const buildSentryAutomationLayer = () => {
    const baseLayer = Layer.mergeAll(
      SqlitePersistence.layerMemory,
      ServerSettings.ServerSettingsService.layerTest(),
      NodeServices.layer,
      PlatformNodeCrypto.layer,
    );
    return AutomationFlowService.makeLayerForTest().pipe(
      Layer.provideMerge(FolderWatchTriggerService.layer),
      Layer.provideMerge(baseLayer),
    );
  };

  it.live(
    "verifies HMAC signatures, rejects invalid HMAC (401), oversized bodies (413), and unknown flows (404)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const secret = "sentry-route-secret-123";
          const automationLayer = buildSentryAutomationLayer();
          const ctx = yield* Layer.build(automationLayer);
          const service = Context.get(ctx, AutomationFlowService.AutomationFlowService);
          const created = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Sentry Route Flow"),
            description: "Handles Sentry webhooks over HTTP",
            enabled: true,
            trigger: {
              kind: "webhook",
              hookId: TrimmedNonEmptyString.make("sentry-http-route"),
              secretToken: secret,
            },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_cond"),
                kind: "condition",
                field: "trigger.title",
                operator: "exists",
                value: "",
              },
            ],
          });
          const flowId = created.flow.id;

          const { handler, dispose } = sentryHandlerFor(
            Layer.succeed(AutomationFlowService.AutomationFlowService, service),
          );
          try {
            const payload = JSON.stringify({
              action: "created",
              data: {
                issue: {
                  id: "42",
                  shortId: "ORB-42",
                  title: "Unhandled error in worker",
                  culprit: "apps/server/src/ws.ts",
                  level: "error",
                  project: { slug: "t3code" },
                },
              },
            });
            const validSig = NodeCrypto.createHmac("sha256", secret).update(payload).digest("hex");

            // 1. Unknown flow -> 404
            const unknownRes = yield* Effect.promise(() =>
              handler(
                post("/api/webhooks/sentry/missing-flow-id", payload, {
                  "sentry-hook-signature": validSig,
                }),
              ),
            );
            expect(unknownRes.status).toBe(404);

            // 2. Invalid HMAC -> 401
            const invalidSigRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/sentry/${flowId}`, payload, {
                  "sentry-hook-signature": "0".repeat(64),
                }),
              ),
            );
            expect(invalidSigRes.status).toBe(401);

            // 3. Oversized payload (> 256 KiB) -> 413
            const big = new Uint8Array(SENTRY_WEBHOOK_MAX_BODY_BYTES + 1);
            const oversizedRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/sentry/${flowId}`, big, {
                  "sentry-hook-signature": validSig,
                }),
              ),
            );
            expect(oversizedRes.status).toBe(413);

            // Streamed oversized payload without content-length -> 413
            const chunked = new ReadableStream<Uint8Array>({
              start(controller) {
                for (let sent = 0; sent <= SENTRY_WEBHOOK_MAX_BODY_BYTES; sent += 64 * 1024) {
                  controller.enqueue(new Uint8Array(64 * 1024));
                }
                controller.close();
              },
            });
            const streamedOversized = yield* Effect.promise(() =>
              handler(
                new Request(`http://env.local/api/webhooks/sentry/${flowId}`, {
                  method: "POST",
                  body: chunked,
                  headers: { "sentry-hook-signature": validSig },
                  duplex: "half",
                }),
              ),
            );
            expect(streamedOversized.status).toBe(413);

            // 4. Malformed JSON -> 400
            const malformedRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/sentry/${flowId}`, "{not-json", {
                  "sentry-hook-signature": validSig,
                }),
              ),
            );
            expect(malformedRes.status).toBe(400);

            // 5. Valid HMAC -> 202
            const validRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/sentry/${flowId}`, payload, {
                  "sentry-hook-signature": validSig,
                  "sentry-hook-resource": "issue",
                }),
              ),
            );
            expect(validRes.status).toBe(202);
            const body = yield* Effect.promise(() => validRes.json());
            expect(body).toMatchObject({
              accepted: true,
            });
          } finally {
            yield* Effect.promise(() => dispose());
          }
        }),
      ),
  );
});

describe("flow webhook route", () => {
  const buildFlowAutomationLayer = () => {
    const baseLayer = Layer.mergeAll(
      SqlitePersistence.layerMemory,
      ServerSettings.ServerSettingsService.layerTest(),
      NodeServices.layer,
      PlatformNodeCrypto.layer,
    );
    return AutomationFlowService.makeLayerForTest().pipe(
      Layer.provideMerge(FolderWatchTriggerService.layer),
      Layer.provideMerge(baseLayer),
    );
  };

  it.live(
    "dispatches generic flow webhook on valid HMAC/Bearer auth, rejects invalid auth (401), oversized bodies (413), and unknown flows (404)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const secret = "flow-webhook-secret-xyz";
          const automationLayer = buildFlowAutomationLayer();
          const ctx = yield* Layer.build(automationLayer);
          const service = Context.get(ctx, AutomationFlowService.AutomationFlowService);
          const created = yield* service.upsertFlow({
            name: TrimmedNonEmptyString.make("Generic Flow Webhook"),
            description: "Triggered via POST /api/webhooks/flows/:flowId",
            enabled: true,
            trigger: {
              kind: "webhook",
              hookId: TrimmedNonEmptyString.make("generic-hook"),
              secretToken: secret,
            },
            steps: [
              {
                id: TrimmedNonEmptyString.make("step_cond"),
                kind: "condition",
                field: "trigger.action",
                operator: "equals",
                value: "deploy",
              },
            ],
          });
          const flowId = created.flow.id;

          const { handler, dispose } = sentryHandlerFor(
            Layer.succeed(AutomationFlowService.AutomationFlowService, service),
          );
          try {
            const payload = JSON.stringify({ action: "deploy", ref: "main" });
            const validHmac = NodeCrypto.createHmac("sha256", secret).update(payload).digest("hex");

            // 1. Unknown flow -> 404
            const unknownRes = yield* Effect.promise(() =>
              handler(
                post("/api/webhooks/flows/missing-flow-id", payload, {
                  authorization: `Bearer ${secret}`,
                }),
              ),
            );
            expect(unknownRes.status).toBe(404);

            // 2. Missing / invalid auth -> 401
            const missingAuthRes = yield* Effect.promise(() =>
              handler(post(`/api/webhooks/flows/${flowId}`, payload)),
            );
            expect(missingAuthRes.status).toBe(401);

            const badBearerRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/flows/${flowId}`, payload, {
                  authorization: "Bearer wrong-secret",
                }),
              ),
            );
            expect(badBearerRes.status).toBe(401);

            const badHmacRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/flows/${flowId}`, payload, {
                  "x-orbis-signature-256": `sha256=${"0".repeat(64)}`,
                }),
              ),
            );
            expect(badHmacRes.status).toBe(401);

            // 3. Oversized payload (> 256 KiB) -> 413
            const big = new Uint8Array(FLOW_WEBHOOK_MAX_BODY_BYTES + 1);
            const oversizedRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/flows/${flowId}`, big, {
                  authorization: `Bearer ${secret}`,
                }),
              ),
            );
            expect(oversizedRes.status).toBe(413);

            // 4. Valid HMAC signature -> 202
            const hmacRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/flows/${flowId}`, payload, {
                  "x-orbis-signature-256": `sha256=${validHmac}`,
                }),
              ),
            );
            expect(hmacRes.status).toBe(202);
            const hmacJson = yield* Effect.promise(() => hmacRes.json());
            expect(hmacJson).toMatchObject({
              accepted: true,
              matchedFlowCount: 1,
            });

            // 5. Valid Bearer token -> 202
            const bearerRes = yield* Effect.promise(() =>
              handler(
                post(`/api/webhooks/flows/${flowId}`, payload, {
                  authorization: `Bearer ${secret}`,
                }),
              ),
            );
            expect(bearerRes.status).toBe(202);
            const bearerJson = yield* Effect.promise(() => bearerRes.json());
            expect(bearerJson).toMatchObject({
              accepted: true,
              matchedFlowCount: 1,
            });
          } finally {
            yield* Effect.promise(() => dispose());
          }
        }),
      ),
  );
});

describe("approval respond route", () => {
  const approvalHandlerFor = (
    approvalGatewayLayer: Layer.Layer<ApprovalGatewayService.ApprovalGatewayService>,
    runtimeRequestLayer: Layer.Layer<RuntimeRequestService.RuntimeRequestServiceV2>,
  ) =>
    HttpRouter.toWebHandler(
      HttpApiBuilder.layer(WebhookTestApi).pipe(
        Layer.provide(WebhookRoute.layer),
        Layer.provide(RelayDeliveryProof.layer),
        Layer.provide(
          Layer.mock(ScheduledTaskService)({
            triggerWebhook: () => Effect.succeed({ _tag: "not_found" }),
          }),
        ),
        Layer.provide([hooks, ManagedPolicy.layerTest()]),
        Layer.provide(
          Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: () => Effect.succeedNone,
          }),
        ),
        Layer.provide(
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
        Layer.provide(approvalGatewayLayer),
        Layer.provide(runtimeRequestLayer),
        Layer.provide(
          HttpPlatform.layer.pipe(
            Layer.provideMerge(NodeServices.layer),
            Layer.provideMerge(Etag.layerWeak),
          ),
        ),
        Layer.provide([NodeServices.layer, PlatformNodeCrypto.layerSignature]),
      ),
      { disableLogger: true },
    );

  it.live(
    "verifies signed one-time tokens, invokes RuntimeRequestService.respond on valid approve, and rejects invalid sig (401), expired (403), and replay (409)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const gatewayBaseLayer = Layer.mergeAll(
            ServerSettings.ServerSettingsService.layerTest(),
            MilestoneHub.layer,
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.succeed(
                  HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
                ),
              ),
            ),
          );
          const approvalGatewayLayer = ApprovalGatewayService.layerWithoutHttpClient.pipe(
            Layer.provideMerge(gatewayBaseLayer),
          );
          const gatewayCtx = yield* Layer.build(approvalGatewayLayer);
          const gateway = Context.get(gatewayCtx, ApprovalGatewayService.ApprovalGatewayService);

          const calls: Array<
            Parameters<RuntimeRequestService.RuntimeRequestServiceV2["Service"]["respond"]>[0]
          > = [];
          const runtimeRequestLayer = Layer.mock(RuntimeRequestService.RuntimeRequestServiceV2)({
            respond: (input) =>
              Effect.sync(() => {
                calls.push(input);
              }),
          });

          const { handler, dispose } = approvalHandlerFor(
            Layer.succeed(ApprovalGatewayService.ApprovalGatewayService, gateway),
            runtimeRequestLayer,
          );

          try {
            const validToken = yield* gateway.mintApprovalActionToken({
              threadId: "thread-1",
              requestId: "req-1",
              decision: "accept",
              providerSessionId: "session-1",
            });
            const expiredToken = yield* gateway.mintApprovalActionToken({
              threadId: "thread-1",
              requestId: "req-2",
              decision: "accept",
              providerSessionId: "session-1",
              ttlMs: -5_000,
            });
            const [payloadPart, sigPart] = validToken.split(".");
            const tamperedSig = `${sigPart!.slice(0, -1)}${sigPart!.endsWith("A") ? "B" : "A"}`;
            const invalidSigToken = `${payloadPart}.${tamperedSig}`;

            // 1. Invalid signature -> 401
            const invalidRes = yield* Effect.promise(() =>
              handler(
                post("/api/approvals/respond", JSON.stringify({ token: invalidSigToken }), {
                  "content-type": "application/json",
                }),
              ),
            );
            expect(invalidRes.status).toBe(401);
            expect(calls).toHaveLength(0);

            // 2. Expired token -> 403
            const expiredRes = yield* Effect.promise(() =>
              handler(
                post("/api/approvals/respond", JSON.stringify({ token: expiredToken }), {
                  "content-type": "application/json",
                }),
              ),
            );
            expect(expiredRes.status).toBe(403);
            expect(calls).toHaveLength(0);

            // 3. Valid approve -> 200 and calls RuntimeRequestService.respond
            const okRes = yield* Effect.promise(() =>
              handler(
                post("/api/approvals/respond", JSON.stringify({ token: validToken }), {
                  "content-type": "application/json",
                }),
              ),
            );
            expect(okRes.status).toBe(200);
            const okBody = yield* Effect.promise(() => okRes.json());
            expect(okBody).toEqual({
              ok: true,
              threadId: "thread-1",
              requestId: "req-1",
              decision: "accept",
            });
            expect(calls).toHaveLength(1);
            expect(calls[0]).toEqual({
              threadId: "thread-1",
              requestId: "req-1",
              decision: "accept",
              providerSessionId: "session-1",
            });

            // 4. Replay same token -> 409 and does NOT invoke respond again
            const replayRes = yield* Effect.promise(() =>
              handler(
                post("/api/approvals/respond", JSON.stringify({ token: validToken }), {
                  "content-type": "application/json",
                }),
              ),
            );
            expect(replayRes.status).toBe(409);
            expect(calls).toHaveLength(1);
          } finally {
            yield* Effect.promise(() => dispose());
          }
        }),
      ),
  );
});
