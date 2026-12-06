import {
  ApprovalGatewayError,
  type ApprovalGatewayTestInput,
  type ApprovalGatewayTestResult,
  type ApprovalRiskLevel,
} from "@t3tools/contracts";
import {
  formatApprovalGatewayPayload,
  meetsApprovalRiskThreshold,
  validateApprovalGatewayUrl,
  type ApprovalGatewayPayload,
} from "@t3tools/shared/approvalGateway";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ServerSettings from "../serverSettings.ts";

const WEBHOOK_TIMEOUT_MS = 8_000;

export interface ApprovalGatewayNotificationInput {
  readonly title: string;
  readonly summary: string;
  readonly riskLevel: ApprovalRiskLevel;
  readonly threadId?: string | null | undefined;
  readonly requestId?: string | null | undefined;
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
    const payload = formatApprovalGatewayPayload({
      format: config.webhookFormat,
      title: input.title,
      summary: input.summary,
      riskLevel: input.riskLevel,
      threadId: input.threadId,
      requestId: input.requestId,
      occurredAt: input.occurredAt ?? DateTime.formatIso(now),
    });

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

  const startMilestoneSubscriber: ApprovalGatewayService["Service"]["startMilestoneSubscriber"] =
    Effect.gen(function* () {
      const events = yield* milestoneHub.subscribe({ types: ["thread.needs_input"] });
      yield* events.pipe(
        Stream.runForEach((event) => {
          if (event.type !== "thread.needs_input" || event.kind !== "approval") {
            return Effect.void;
          }
          const title = event.actor.label
            ? `Approval required (${event.actor.label})`
            : "Approval required";
          const summary = event.threadId
            ? `Thread ${event.threadId} is waiting for approval (request ${event.requestId}).`
            : `Agent is waiting for approval (request ${event.requestId}).`;
          return dispatchNotification({
            title,
            summary,
            riskLevel: "high",
            threadId: event.threadId,
            requestId: event.requestId,
            occurredAt: event.occurredAt,
          }).pipe(Effect.asVoid);
        }),
        Effect.forkScoped,
      );
    }).pipe(Effect.withSpan("ApprovalGatewayService.startMilestoneSubscriber"));

  return ApprovalGatewayService.of({
    dispatchNotification,
    testGateway,
    startMilestoneSubscriber,
  });
});

export const layerWithoutHttpClient = Layer.effect(ApprovalGatewayService, make);

export const layer = layerWithoutHttpClient.pipe(Layer.provide(FetchHttpClient.layer));
