// @effect-diagnostics nodeBuiltinImport:off -- Uses node:crypto HMAC-SHA256, timingSafeEqual, and CSPRNG key/nonce generation for one-time approval tokens.
import * as NodeCrypto from "node:crypto";

import {
  type ApprovalGatewayConfig,
  ApprovalGatewayError,
  type ApprovalGatewayTestInput,
  type ApprovalGatewayTestResult,
  type ApprovalRiskLevel,
} from "@t3tools/contracts";
import {
  classifyApprovalRisk,
  formatApprovalGatewayPayload,
  meetsApprovalRiskThreshold,
  validateApprovalGatewayUrl,
  type ApprovalGatewayPayload,
} from "@t3tools/shared/approvalGateway";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as DirectEndpoints from "../environment/DirectEndpoints.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";

const WEBHOOK_TIMEOUT_MS = 8_000;
const APPROVAL_ACTION_TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_TRACKED_APPROVAL_NONCES = 10_000;
const APPROVAL_SIGNING_SECRET_NAME = "approvalGatewaySigningKey";

export type ApprovalActionDecision = "accept" | "decline";

export interface ApprovalActionTokenClaims {
  readonly v: 1;
  readonly threadId: string;
  readonly requestId: string;
  readonly decision: ApprovalActionDecision;
  readonly providerSessionId?: string | undefined;
  readonly nonce: string;
  readonly iat: number;
  readonly exp: number;
}

export interface MintApprovalActionTokenInput {
  readonly threadId: string;
  readonly requestId: string;
  readonly decision: ApprovalActionDecision;
  readonly providerSessionId?: string | null | undefined;
  readonly ttlMs?: number | undefined;
}

export type ApprovalActionTokenErrorReason =
  | "invalid_signature"
  | "invalid_token"
  | "expired"
  | "replayed";

export class ApprovalActionTokenError extends Schema.TaggedError<ApprovalActionTokenError>()(
  "ApprovalActionTokenError",
  {
    reason: Schema.Literals(["invalid_signature", "invalid_token", "expired", "replayed"]),
    message: Schema.String,
  },
) {}

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown);
const encodeUnknownJson = Schema.encodeUnknownEffect(UnknownJsonSchema);
const decodeUnknownJson = Schema.decodeUnknownEffect(UnknownJsonSchema);

function evictExpiredNonces(usedNonces: Map<string, number>, nowMs: number): void {
  for (const [nonce, exp] of usedNonces) {
    if (exp <= nowMs) {
      usedNonces.delete(nonce);
    }
  }
}

function recordConsumedNonce(
  usedNonces: Map<string, number>,
  nonce: string,
  exp: number,
  nowMs: number,
): void {
  evictExpiredNonces(usedNonces, nowMs);
  if (usedNonces.size >= MAX_TRACKED_APPROVAL_NONCES) {
    const oldest = usedNonces.keys().next().value;
    if (oldest !== undefined) {
      usedNonces.delete(oldest);
    }
  }
  usedNonces.set(nonce, exp);
}

function parseApprovalTokenClaims(raw: unknown): ApprovalActionTokenClaims | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return null;
  if (typeof obj.threadId !== "string" || obj.threadId.trim().length === 0) return null;
  if (typeof obj.requestId !== "string" || obj.requestId.trim().length === 0) return null;
  if (obj.decision !== "accept" && obj.decision !== "decline") return null;
  if (typeof obj.nonce !== "string" || obj.nonce.trim().length === 0) return null;
  if (typeof obj.iat !== "number" || !Number.isFinite(obj.iat)) return null;
  if (typeof obj.exp !== "number" || !Number.isFinite(obj.exp)) return null;
  if (
    obj.providerSessionId !== undefined &&
    (typeof obj.providerSessionId !== "string" || obj.providerSessionId.trim().length === 0)
  ) {
    return null;
  }
  return {
    v: 1,
    threadId: obj.threadId,
    requestId: obj.requestId,
    decision: obj.decision,
    ...(obj.providerSessionId !== undefined ? { providerSessionId: obj.providerSessionId } : {}),
    nonce: obj.nonce,
    iat: obj.iat,
    exp: obj.exp,
  };
}

function createApprovalActionTokenHelpers(signingKey: Uint8Array) {
  const usedNonces = new Map<string, number>();

  const mintApprovalActionToken = Effect.fn("ApprovalGatewayService.mintApprovalActionToken")(
    function* (input: MintApprovalActionTokenInput): Effect.fn.Return<string> {
      const iat = yield* Clock.currentTimeMillis;
      const ttlMs = input.ttlMs ?? APPROVAL_ACTION_TOKEN_TTL_MS;
      const exp = iat + ttlMs;
      const nonce = NodeCrypto.randomBytes(16).toString("base64url");
      const claims: ApprovalActionTokenClaims = {
        v: 1,
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
        ...(input.providerSessionId ? { providerSessionId: input.providerSessionId } : {}),
        nonce,
        iat,
        exp,
      };
      const payloadJson = yield* encodeUnknownJson(claims).pipe(Effect.orDie);
      const payloadB64 = Buffer.from(payloadJson, "utf8").toString("base64url");
      const sigB64 = NodeCrypto.createHmac("sha256", signingKey)
        .update(payloadB64)
        .digest("base64url");
      return `${payloadB64}.${sigB64}`;
    },
  );

  const consumeApprovalActionToken = Effect.fn("ApprovalGatewayService.consumeApprovalActionToken")(
    function* (
      rawToken: string,
    ): Effect.fn.Return<ApprovalActionTokenClaims, ApprovalActionTokenError> {
      const token = rawToken.trim();
      const parts = token.split(".");
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return yield* new ApprovalActionTokenError({
          reason: "invalid_token",
          message: "Malformed approval action token.",
        });
      }
      const [payloadB64, sigB64] = parts;
      const expectedSig = NodeCrypto.createHmac("sha256", signingKey).update(payloadB64).digest();
      const providedSig = Buffer.from(sigB64, "base64url");
      if (
        expectedSig.length !== providedSig.length ||
        !NodeCrypto.timingSafeEqual(expectedSig, providedSig)
      ) {
        return yield* new ApprovalActionTokenError({
          reason: "invalid_signature",
          message: "Invalid approval action token signature.",
        });
      }

      const decodedPayload = yield* decodeUnknownJson(
        Buffer.from(payloadB64, "base64url").toString("utf8"),
      ).pipe(Effect.option);
      if (Option.isNone(decodedPayload)) {
        return yield* new ApprovalActionTokenError({
          reason: "invalid_token",
          message: "Invalid approval action token payload.",
        });
      }
      const claims = parseApprovalTokenClaims(decodedPayload.value);
      if (claims === null) {
        return yield* new ApprovalActionTokenError({
          reason: "invalid_token",
          message: "Invalid approval action token claims.",
        });
      }

      const nowMs = yield* Clock.currentTimeMillis;
      if (nowMs > claims.exp) {
        return yield* new ApprovalActionTokenError({
          reason: "expired",
          message: "Approval action token has expired.",
        });
      }

      evictExpiredNonces(usedNonces, nowMs);
      if (usedNonces.has(claims.nonce)) {
        return yield* new ApprovalActionTokenError({
          reason: "replayed",
          message: "Approval action token has already been used.",
        });
      }
      recordConsumedNonce(usedNonces, claims.nonce, claims.exp, nowMs);
      return claims;
    },
  );

  return { mintApprovalActionToken, consumeApprovalActionToken } as const;
}

export interface ApprovalGatewayNotificationInput {
  readonly title: string;
  readonly summary: string;
  readonly riskLevel: ApprovalRiskLevel;
  readonly threadId?: string | null | undefined;
  readonly requestId?: string | null | undefined;
  readonly providerSessionId?: string | null | undefined;
  readonly publicBaseUrl?: string | null | undefined;
  readonly occurredAt?: string | undefined;
}

export interface ApprovalGatewayDispatchResult {
  readonly delivered: boolean;
  readonly status: number | null;
  readonly reason?: string;
}

export class ApprovalGatewayService extends Context.Service<
  ApprovalGatewayService,
  {
    readonly dispatchNotification: (
      input: ApprovalGatewayNotificationInput,
    ) => Effect.Effect<ApprovalGatewayDispatchResult>;
    readonly testGateway: (
      input: ApprovalGatewayTestInput,
    ) => Effect.Effect<ApprovalGatewayTestResult, ApprovalGatewayError>;
    readonly startMilestoneSubscriber: Effect.Effect<void, never, Scope.Scope>;
    readonly mintApprovalActionToken: (
      input: MintApprovalActionTokenInput,
    ) => Effect.Effect<string>;
    readonly consumeApprovalActionToken: (
      token: string,
    ) => Effect.Effect<ApprovalActionTokenClaims, ApprovalActionTokenError>;
  }
>()("t3/workspace/ApprovalGatewayService") {}

type WebhookSendOutcome =
  | { readonly kind: "response"; readonly status: number }
  | { readonly kind: "timeout" }
  | { readonly kind: "error"; readonly message: string };

const sendWebhook = Effect.fn("ApprovalGatewayService.sendWebhook")(function* (
  httpClient: HttpClient.HttpClient,
  url: string,
  payload: ApprovalGatewayPayload,
): Effect.fn.Return<WebhookSendOutcome> {
  const request = HttpClientRequest.post(url).pipe(
    HttpClientRequest.setHeaders(payload.headers),
    HttpClientRequest.bodyText(payload.body, payload.contentType),
  );

  return yield* Effect.gen(function* () {
    const response = yield* httpClient.execute(request);
    yield* response.text.pipe(Effect.ignore);
    return response.status;
  }).pipe(
    Effect.timeoutOption(WEBHOOK_TIMEOUT_MS),
    Effect.map((maybeStatus): WebhookSendOutcome =>
      Option.isNone(maybeStatus)
        ? { kind: "timeout" }
        : { kind: "response", status: maybeStatus.value },
    ),
    Effect.catch((error) =>
      Effect.succeed<WebhookSendOutcome>({
        kind: "error",
        message: error instanceof Error ? error.message : "Webhook request failed.",
      }),
    ),
  );
});

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const httpClient = yield* HttpClient.HttpClient;
  const milestoneHub = yield* MilestoneHub.MilestoneHub;
  const hostEnv = yield* HostProcess.Environment;
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  const envIdentityOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironmentIdentity);
  const secretStoreOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const directEndpointsOpt = yield* Effect.serviceOption(DirectEndpoints.DirectEndpoints);

  let signingKey: Uint8Array | null = null;
  if (Option.isSome(secretStoreOpt)) {
    const persisted = yield* secretStoreOpt.value
      .get(APPROVAL_SIGNING_SECRET_NAME)
      .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
    if (Option.isSome(persisted) && persisted.value.byteLength >= 32) {
      signingKey = persisted.value;
    }
  }
  if (signingKey === null) {
    const envSecret =
      hostEnv.ORBIS_APPROVAL_SIGNING_SECRET?.trim() ||
      hostEnv.T3CODE_APPROVAL_SIGNING_SECRET?.trim() ||
      "";
    if (envSecret.length > 0) {
      signingKey = NodeCrypto.createHash("sha256").update(envSecret, "utf8").digest();
    } else {
      signingKey = NodeCrypto.randomBytes(32);
    }
  }
  const { mintApprovalActionToken, consumeApprovalActionToken } =
    createApprovalActionTokenHelpers(signingKey);

  const normalizePublicBaseUrl = (raw: string | null | undefined): string | null => {
    const trimmed = raw?.trim() ?? "";
    if (trimmed.length === 0) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return null;
      }
      return parsed.toString().replace(/\/+$/u, "");
    } catch {
      return null;
    }
  };

  const resolvePublicBaseUrl = Effect.fnUntraced(function* (
    inputBaseUrl: string | null | undefined,
    config: ApprovalGatewayConfig,
  ): Effect.fn.Return<string | null> {
    const explicit = normalizePublicBaseUrl(inputBaseUrl);
    if (explicit !== null) return explicit;
    const configured = normalizePublicBaseUrl(
      (config as { readonly publicBaseUrl?: string | undefined }).publicBaseUrl,
    );
    if (configured !== null) return configured;
    const envUrl = normalizePublicBaseUrl(
      hostEnv.ORBIS_PUBLIC_URL ?? hostEnv.T3CODE_PUBLIC_URL ?? hostEnv.APPROVAL_GATEWAY_PUBLIC_URL,
    );
    if (envUrl !== null) return envUrl;
    if (Option.isSome(directEndpointsOpt)) {
      const endpoints = yield* directEndpointsOpt.value
        .resolveAvailable()
        .pipe(Effect.orElseSucceed(() => []));
      const httpsTailnet = endpoints.find(
        (entry) => entry.kind === "tailnet" && entry.httpBaseUrl.startsWith("https://"),
      );
      if (httpsTailnet !== undefined) {
        return normalizePublicBaseUrl(httpsTailnet.httpBaseUrl);
      }
    }
    return null;
  });

  const buildThreadDeepLink = Effect.fnUntraced(function* (
    threadId: string | null | undefined,
  ): Effect.fn.Return<string | null> {
    if (!threadId) return null;
    const envId = Option.isSome(envIdentityOpt)
      ? yield* envIdentityOpt.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => "local"))
      : "local";
    return `t3code://threads/${encodeURIComponent(envId)}/${encodeURIComponent(threadId)}`;
  });

  interface OutgoingApprovalActions {
    readonly respondUrl: string;
    readonly approveUrl: string;
    readonly denyUrl: string;
    readonly approveToken: string;
    readonly denyToken: string;
  }

  const enrichPayloadWithExtras = (
    format: ServerSettings.ServerSettingsService["Service"] extends never
      ? never
      : Parameters<typeof formatApprovalGatewayPayload>[0]["format"],
    payload: ApprovalGatewayPayload,
    deepLink: string | null,
    actions: OutgoingApprovalActions | null,
  ): ApprovalGatewayPayload => {
    if ((deepLink === null && actions === null) || format !== "generic-json") {
      return payload;
    }
    try {
      const parsed = JSON.parse(payload.body) as Record<string, unknown>;
      return {
        ...payload,
        body: JSON.stringify({
          ...parsed,
          ...(deepLink !== null ? { deepLink } : {}),
          ...(actions !== null
            ? {
                actions: {
                  respondUrl: actions.respondUrl,
                  approveUrl: actions.approveUrl,
                  denyUrl: actions.denyUrl,
                  approve: {
                    method: "POST",
                    url: actions.respondUrl,
                    body: { token: actions.approveToken },
                  },
                  deny: {
                    method: "POST",
                    url: actions.respondUrl,
                    body: { token: actions.denyToken },
                  },
                },
              }
            : {}),
        }),
      };
    } catch {
      return payload;
    }
  };

  const dispatchNotification: ApprovalGatewayService["Service"]["dispatchNotification"] = Effect.fn(
    "ApprovalGatewayService.dispatchNotification",
  )(function* (input) {
    const settingsResult = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => ({ ok: true as const, settings })),
      Effect.orElseSucceed(() => ({ ok: false as const })),
    );
    if (!settingsResult.ok) {
      return {
        delivered: false,
        status: null,
        reason: "Could not read server settings.",
      };
    }

    const config = settingsResult.settings.approvalGateway;
    if (!config.enabled) {
      return {
        delivered: false,
        status: null,
        reason: "Approval gateway is disabled.",
      };
    }

    if (!meetsApprovalRiskThreshold(input.riskLevel, config.minRiskLevel)) {
      return {
        delivered: false,
        status: null,
        reason: `Risk level "${input.riskLevel}" is below threshold "${config.minRiskLevel}".`,
      };
    }

    const validation = validateApprovalGatewayUrl(config.webhookUrl);
    if (!validation.ok) {
      return {
        delivered: false,
        status: null,
        reason: validation.reason,
      };
    }

    const now = yield* DateTime.now;
    const deepLink = yield* buildThreadDeepLink(input.threadId);
    const publicBaseUrl = yield* resolvePublicBaseUrl(input.publicBaseUrl, config);
    let actions: OutgoingApprovalActions | null = null;
    if (publicBaseUrl !== null && input.threadId && input.requestId) {
      const [approveToken, denyToken] = yield* Effect.all([
        mintApprovalActionToken({
          threadId: input.threadId,
          requestId: input.requestId,
          decision: "accept",
          providerSessionId: input.providerSessionId,
        }),
        mintApprovalActionToken({
          threadId: input.threadId,
          requestId: input.requestId,
          decision: "decline",
          providerSessionId: input.providerSessionId,
        }),
      ]);
      const respondUrl = `${publicBaseUrl}/api/approvals/respond`;
      actions = {
        respondUrl,
        approveUrl: `${respondUrl}?token=${encodeURIComponent(approveToken)}`,
        denyUrl: `${respondUrl}?token=${encodeURIComponent(denyToken)}`,
        approveToken,
        denyToken,
      };
    }
    const summaryParts = [
      input.summary,
      ...(deepLink !== null ? [`Open: ${deepLink}`] : []),
      ...(actions !== null ? [`Approve: ${actions.approveUrl}`, `Deny: ${actions.denyUrl}`] : []),
    ];
    const basePayload = formatApprovalGatewayPayload({
      format: config.webhookFormat,
      title: input.title,
      summary: summaryParts.join("\n"),
      riskLevel: input.riskLevel,
      threadId: input.threadId,
      requestId: input.requestId,
      occurredAt: input.occurredAt ?? DateTime.formatIso(now),
    });
    const payload = enrichPayloadWithExtras(config.webhookFormat, basePayload, deepLink, actions);

    const outcome = yield* sendWebhook(httpClient, validation.url, payload);
    switch (outcome.kind) {
      case "timeout":
        return {
          delivered: false,
          status: null,
          reason: `Webhook request timed out after ${WEBHOOK_TIMEOUT_MS}ms.`,
        };
      case "error":
        return {
          delivered: false,
          status: null,
          reason: outcome.message,
        };
      case "response": {
        const delivered = outcome.status >= 200 && outcome.status < 300;
        return delivered
          ? { delivered: true, status: outcome.status }
          : {
              delivered: false,
              status: outcome.status,
              reason: `Webhook returned HTTP ${outcome.status}.`,
            };
      }
    }
  });

  const testGateway: ApprovalGatewayService["Service"]["testGateway"] = Effect.fn(
    "ApprovalGatewayService.testGateway",
  )(function* (input) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () => new ApprovalGatewayError({ message: "Could not read server settings." }),
      ),
    );
    const rawUrl = input.webhookUrl ?? settings.approvalGateway.webhookUrl;
    const format = input.webhookFormat ?? settings.approvalGateway.webhookFormat;
    const validation = validateApprovalGatewayUrl(rawUrl);
    if (!validation.ok) {
      return yield* new ApprovalGatewayError({ message: validation.reason });
    }

    const now = yield* DateTime.now;
    const payload = formatApprovalGatewayPayload({
      format,
      title: "Orbis Approval Gateway Test",
      summary: "Orbis Approval Gateway Test",
      riskLevel: "high",
      occurredAt: DateTime.formatIso(now),
    });

    const outcome = yield* sendWebhook(httpClient, validation.url, payload);
    switch (outcome.kind) {
      case "timeout":
        return {
          ok: false,
          status: null,
          message: `Webhook request timed out after ${WEBHOOK_TIMEOUT_MS}ms.`,
        };
      case "error":
        return {
          ok: false,
          status: null,
          message: outcome.message,
        };
      case "response": {
        const ok = outcome.status >= 200 && outcome.status < 300;
        return {
          ok,
          status: outcome.status,
          message: ok
            ? `Test notification delivered (HTTP ${outcome.status}).`
            : `Webhook returned HTTP ${outcome.status}.`,
        };
      }
    }
  });

  const resolveMilestoneApprovalInfo = Effect.fnUntraced(function* (event: {
    readonly threadId: import("@t3tools/contracts").ThreadId | null;
    readonly requestId: import("@t3tools/contracts").RuntimeRequestId;
    readonly actor: { readonly label?: string | undefined };
  }) {
    const baseTitle = event.actor.label
      ? `Approval required (${event.actor.label})`
      : "Approval required";
    let command: string | null = null;
    let detail: string | null = null;
    let requestKind: string | null = null;
    let providerSessionId: string | null = null;
    let pushHooks: unknown;

    if (event.threadId !== null && Option.isSome(threadsOpt)) {
      const records = yield* threadsOpt.value
        .getThreadRecords(event.threadId, ["runtimeRequests", "turnItems"], {
          turnItemTypes: ["approval_request", "command_execution", "file_change"],
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (records !== null) {
        const approvalItem = records.turnItems.find(
          (item) => item.type === "approval_request" && item.requestId === event.requestId,
        );
        const runtimeRequest = records.runtimeRequests.find((req) => req.id === event.requestId);
        if (runtimeRequest?.responseCapability.type === "live") {
          providerSessionId = runtimeRequest.responseCapability.providerSessionId;
        }
        const relatedCommand = records.turnItems.findLast(
          (item) =>
            item.type === "command_execution" &&
            (approvalItem === undefined || item.nodeId === approvalItem.nodeId),
        );
        const relatedFile = records.turnItems.findLast(
          (item) =>
            item.type === "file_change" &&
            (approvalItem === undefined || item.nodeId === approvalItem.nodeId),
        );
        if (relatedCommand?.type === "command_execution") {
          command = relatedCommand.input;
        }
        if (approvalItem?.type === "approval_request") {
          requestKind = approvalItem.requestKind;
          pushHooks = approvalItem.pushHooks;
          detail =
            approvalItem.prompt ??
            approvalItem.reason ??
            (relatedFile?.type === "file_change" ? relatedFile.fileName : null);
        } else if (relatedFile?.type === "file_change") {
          detail = relatedFile.fileName;
        }
        if (requestKind === null && runtimeRequest !== undefined) {
          requestKind = runtimeRequest.kind;
        }
      }
    }

    const hasInspectableDetails =
      (command !== null && command.trim().length > 0) ||
      (detail !== null && detail.trim().length > 0) ||
      Boolean(pushHooks);
    const assessment = hasInspectableDetails
      ? classifyApprovalRisk({ command, detail, requestKind, pushHooks })
      : { level: "medium" as const, reasons: [] as ReadonlyArray<string> };

    const detailLines = [
      event.threadId
        ? `Thread ${event.threadId} is waiting for approval (request ${event.requestId}).`
        : `Agent is waiting for approval (request ${event.requestId}).`,
      ...(command ? [`Command: ${command}`] : []),
      ...(detail ? [`Detail: ${detail}`] : []),
      ...(assessment.reasons.length > 0 ? [`Risk reasons: ${assessment.reasons.join("; ")}`] : []),
    ];

    return {
      title: baseTitle,
      summary: detailLines.join("\n"),
      riskLevel: assessment.level,
      providerSessionId,
    };
  });

  const startMilestoneSubscriber: ApprovalGatewayService["Service"]["startMilestoneSubscriber"] =
    Effect.gen(function* () {
      const events = yield* milestoneHub.subscribe({ types: ["thread.needs_input"] });
      yield* events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            if (event.type !== "thread.needs_input" || event.kind !== "approval") {
              return;
            }
            const info = yield* resolveMilestoneApprovalInfo(event);
            yield* dispatchNotification({
              title: info.title,
              summary: info.summary,
              riskLevel: info.riskLevel,
              threadId: event.threadId,
              requestId: event.requestId,
              providerSessionId: info.providerSessionId,
              occurredAt: event.occurredAt,
            }).pipe(Effect.asVoid);
          }),
        ),
        Effect.forkScoped,
      );
    }).pipe(Effect.withSpan("ApprovalGatewayService.startMilestoneSubscriber"));

  return ApprovalGatewayService.of({
    dispatchNotification,
    testGateway,
    startMilestoneSubscriber,
    mintApprovalActionToken,
    consumeApprovalActionToken,
  });
});

export const layerWithoutHttpClient = Layer.effect(ApprovalGatewayService, make);

export const layer = layerWithoutHttpClient.pipe(Layer.provide(FetchHttpClient.layer));
