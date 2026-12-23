import {
  DEFAULT_SERVER_SETTINGS,
  OsControlActionRequest,
  OsControlActionResult,
  OsControlError,
} from "@t3tools/contracts";
import type { OsControlConfig } from "@t3tools/contracts/settings";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { parseUrl } from "@t3tools/shared/url";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";

import {
  classifyOsControlRiskTier,
  evaluateOsControlAction,
  isBlockedPrivateOrMetadataUrl,
} from "../../../../packages/shared/src/autonomyPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";

const EXECUTOR_TIMEOUT = Duration.seconds(15);
const MAX_RUN_COUNTERS = 512;
const MAX_SUMMARY_CHARS = 200;
const MAX_ERROR_CHARS = 500;
const utf8Encoder = new TextEncoder();

const encodeUnknownJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export interface OsControlServiceTestOptions {
  readonly httpClient?: HttpClient.HttpClient | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly port?: number | string | undefined;
  readonly secret?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export interface BrowseWebCheckInput {
  readonly url: string;
  readonly visible?: boolean | undefined;
  readonly threadId?: string | undefined;
  readonly runId?: string | undefined;
  readonly isRemote?: boolean | undefined;
  readonly source?: string | undefined;
}

export class OsControlService extends Context.Service<
  OsControlService,
  {
    readonly execute: (request: OsControlActionRequest) => Effect.Effect<OsControlActionResult>;
    readonly checkAndAuditBrowseWeb: (
      input: BrowseWebCheckInput,
    ) => Effect.Effect<OsControlActionResult>;
    readonly abortAll: () => Effect.Effect<{ readonly aborted: boolean }>;
    readonly resetAbort: () => Effect.Effect<{ readonly aborted: boolean }>;
    readonly isAborted: () => Effect.Effect<boolean>;
    readonly validateVisionEndpoint: (rawUrl: string) => Effect.Effect<string, OsControlError>;
  }
>()("t3/osControl/OsControlService") {}

interface ExecutorConfig {
  readonly port: number;
  readonly secret: string;
}

function resolveExecutorConfig(options?: OsControlServiceTestOptions): ExecutorConfig | null {
  const rawPort =
    options?.port !== undefined
      ? String(options.port)
      : options?.env !== undefined
        ? options.env.ORBIS_OS_CONTROL_PORT
        : process.env.ORBIS_OS_CONTROL_PORT;
  const rawSecret =
    options?.secret !== undefined
      ? options.secret
      : options?.env !== undefined
        ? options.env.ORBIS_OS_CONTROL_SECRET
        : process.env.ORBIS_OS_CONTROL_SECRET;

  const trimmedPort = rawPort?.trim() ?? "";
  const trimmedSecret = rawSecret?.trim() ?? "";
  if (trimmedPort.length === 0 || trimmedSecret.length === 0) {
    return null;
  }
  const port = Number.parseInt(trimmedPort, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    return null;
  }
  return { port, secret: trimmedSecret };
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 3))}...`;
}

function summarizeTarget(request: OsControlActionRequest): string {
  if (request.action === "type_text") {
    const appSuffix = request.appName?.trim() ? ` in ${request.appName.trim()}` : "";
    return truncateText(
      `type_text (len=${request.text?.length ?? 0})${appSuffix}`,
      MAX_SUMMARY_CHARS,
    );
  }
  if (request.action === "press_key") {
    const mods =
      request.modifiers && request.modifiers.length > 0 ? ` [${request.modifiers.join("+")}]` : "";
    return truncateText(`key=${request.key ?? ""}${mods}`, MAX_SUMMARY_CHARS);
  }
  if (request.action === "open_url" || request.action === "browse_web") {
    const parsed = parseUrl((request.url ?? "").trim());
    const safeUrl =
      parsed !== null ? `${parsed.protocol}//${parsed.host}${parsed.pathname}` : "(invalid url)";
    return truncateText(safeUrl, MAX_SUMMARY_CHARS);
  }
  if (request.action === "close_app") {
    const app = request.appName?.trim();
    return truncateText(app ? `close:${app}` : "close_app", MAX_SUMMARY_CHARS);
  }
  if (
    request.action === "lock_screen" ||
    request.action === "sleep_device" ||
    request.action === "shutdown_device" ||
    request.action === "restart_device"
  ) {
    return request.delaySeconds !== undefined
      ? `${request.action} (delay=${request.delaySeconds}s)`
      : request.action;
  }
  if (request.action === "click") {
    return `click (${request.x ?? "?"}, ${request.y ?? "?"})`;
  }
  if (request.action === "scroll") {
    return `scroll (deltaY=${request.deltaY ?? 0})`;
  }
  if (request.action === "run_shortcut") {
    return truncateText(`shortcut:${request.shortcutName ?? ""}`, MAX_SUMMARY_CHARS);
  }
  const parts = [request.appName, request.windowTitle]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map((value) => value.trim());
  return truncateText(parts.length > 0 ? parts.join(" | ") : request.action, MAX_SUMMARY_CHARS);
}

function buildExecutorPayload(
  request: OsControlActionRequest,
  policy: OsControlConfig,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    action: request.action,
    extraBlockedApps: [...policy.blockedApps],
  };
  if (request.appName !== undefined) payload.appName = request.appName;
  if (request.windowTitle !== undefined) payload.windowTitle = request.windowTitle;
  if (request.url !== undefined) payload.url = request.url;
  if (request.text !== undefined) payload.text = request.text;
  if (request.key !== undefined) payload.key = request.key;
  if (request.modifiers !== undefined) payload.modifiers = request.modifiers;
  if (request.x !== undefined) payload.x = request.x;
  if (request.y !== undefined) payload.y = request.y;
  if (request.deltaY !== undefined) payload.deltaY = request.deltaY;
  if (request.shortcutName !== undefined) payload.shortcutName = request.shortcutName;
  if (request.confirmPowerAction !== undefined) {
    payload.confirmPowerAction = request.confirmPowerAction;
  }
  if (request.delaySeconds !== undefined) payload.delaySeconds = request.delaySeconds;
  return payload;
}

function extractExecutorError(
  body: unknown,
  status: number,
): {
  readonly code: string | undefined;
  readonly message: string;
} {
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    const code = typeof record.code === "string" ? record.code : undefined;
    const errText =
      typeof record.error === "string" && record.error.trim().length > 0
        ? record.error.trim()
        : typeof record.message === "string" && record.message.trim().length > 0
          ? record.message.trim()
          : `Executor returned HTTP ${status}.`;
    return { code, message: truncateText(errText, MAX_ERROR_CHARS) };
  }
  return { code: undefined, message: `Executor returned HTTP ${status}.` };
}

function isExecutorSuccessBody(body: unknown): boolean {
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if (record.ok === false) return false;
  }
  return true;
}

const makeLayer = (options?: OsControlServiceTestOptions) =>
  Layer.effect(
    OsControlService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const secureRandom = yield* SecureRandom.SecureRandom;
      const mac = yield* Mac.Mac;
      const http = yield* HttpClient.HttpClient;

      const abortedRef = yield* Ref.make(false);
      const stepCountersRef = yield* Ref.make(new Map<string, number>());

      const nextStepIndex = (runKey: string): Effect.Effect<number> =>
        Ref.modify(stepCountersRef, (current) => {
          const next = new Map(current);
          const count = (next.get(runKey) ?? 0) + 1;
          next.delete(runKey);
          next.set(runKey, count);
          while (next.size > MAX_RUN_COUNTERS) {
            const oldest = next.keys().next().value;
            if (oldest === undefined) break;
            next.delete(oldest);
          }
          return [count, next] as const;
        });

      const recordAudit = Effect.fn("OsControlService.recordAudit")(function* (entry: {
        readonly request: OsControlActionRequest;
        readonly stepIndex: number;
        readonly riskTier: OsControlActionResult["riskTier"];
        readonly decision: OsControlActionResult["decision"];
        readonly outcome: OsControlActionResult["outcome"];
        readonly errorMessage: string | null;
      }) {
        const uuid = yield* secureRandom.uuidV4();
        const id = `osa_${uuid.replace(/-/g, "").slice(0, 12)}`;
        const now = yield* DateTime.now;
        const createdAt = DateTime.formatIso(now);
        const targetSummary = summarizeTarget(entry.request);
        const errorMessage =
          entry.errorMessage !== null ? truncateText(entry.errorMessage, MAX_ERROR_CHARS) : null;

        yield* sql`
          INSERT INTO os_control_audit_log (
            id,
            thread_id,
            run_id,
            step_index,
            action,
            risk_tier,
            decision,
            target_summary,
            outcome,
            error_message,
            source,
            created_at
          )
          VALUES (
            ${id},
            ${entry.request.threadId ?? null},
            ${entry.request.runId ?? null},
            ${entry.stepIndex},
            ${entry.request.action},
            ${entry.riskTier},
            ${entry.decision},
            ${targetSummary},
            ${entry.outcome},
            ${errorMessage},
            ${entry.request.source ?? "server"},
            ${createdAt}
          )
        `.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Failed to write os_control_audit_log row", { cause }),
          ),
        );
      });

      const postSigned = Effect.fn("OsControlService.postSigned")(function* (input: {
        readonly config: ExecutorConfig;
        readonly path: string;
        readonly body: string;
      }) {
        const nowMs = yield* Clock.currentTimeMillis;
        const timestamp = String(Math.floor(nowMs / 1000));
        const key = yield* Mac.key(Mac.hmacSha256, utf8Encoder.encode(input.config.secret));
        const signatureBytes = yield* mac.sign(
          key,
          utf8Encoder.encode(`${timestamp}\n${input.body}`),
        );
        const signature = Hex.encode(signatureBytes);

        // Send both X-Orbis-Os-* (contract) and X-Orbis-* (desktop-tauri executor) HMAC headers.
        const request = HttpClientRequest.post(
          `http://127.0.0.1:${input.config.port}${input.path}`,
        ).pipe(
          HttpClientRequest.setHeader("content-type", "application/json"),
          HttpClientRequest.setHeader("x-orbis-os-timestamp", timestamp),
          HttpClientRequest.setHeader("x-orbis-os-signature", signature),
          HttpClientRequest.setHeader("x-orbis-timestamp", timestamp),
          HttpClientRequest.setHeader("x-orbis-signature", signature),
          HttpClientRequest.bodyText(input.body, "application/json"),
        );

        const response = yield* http.execute(request).pipe(Effect.timeout(EXECUTOR_TIMEOUT));
        const rawBody = yield* response.text;
        const parsedBody =
          rawBody.trim().length > 0
            ? Option.getOrUndefined(decodeUnknownJsonOption(rawBody))
            : undefined;
        return {
          status: response.status,
          body: parsedBody,
        };
      });

      const evaluateAndGate = Effect.fn("OsControlService.evaluateAndGate")(function* (
        request: OsControlActionRequest,
      ) {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
        );
        const policy = settings.osControl;
        const actionRiskTier = classifyOsControlRiskTier(request.action);

        if (yield* Ref.get(abortedRef)) {
          const message = "OS control is aborted via emergency kill-switch.";
          yield* recordAudit({
            request,
            stepIndex: 0,
            riskTier: actionRiskTier,
            decision: "deny",
            outcome: "aborted",
            errorMessage: message,
          });
          return {
            allowed: false as const,
            result: {
              ok: false,
              outcome: "aborted",
              riskTier: actionRiskTier,
              decision: "deny",
              reason: message,
              message,
              stepIndex: 0,
            } satisfies OsControlActionResult,
          };
        }

        const runKey = request.runId ?? request.threadId ?? "default";
        const stepIndex = yield* nextStepIndex(runKey);
        if (stepIndex > policy.maxStepsPerRun) {
          const reason = `OS control step limit exceeded (${stepIndex}/${policy.maxStepsPerRun}).`;
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: actionRiskTier,
            decision: "deny",
            outcome: "denied",
            errorMessage: reason,
          });
          return {
            allowed: false as const,
            result: {
              ok: false,
              outcome: "denied",
              riskTier: actionRiskTier,
              decision: "deny",
              reason,
              message: reason,
              stepIndex,
            } satisfies OsControlActionResult,
          };
        }

        const evaluation = evaluateOsControlAction({
          action: request.action,
          targetApp: request.appName,
          windowTitle: request.windowTitle,
          url: request.url,
          isSecureField: request.isSecureField,
          isRemote: request.isRemote,
          confirmPowerAction: request.confirmPowerAction,
          policy,
        });

        if (evaluation.decision === "deny") {
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: evaluation.riskTier,
            decision: "deny",
            outcome: "denied",
            errorMessage: evaluation.reason,
          });
          return {
            allowed: false as const,
            result: {
              ok: false,
              outcome: "denied",
              riskTier: evaluation.riskTier,
              decision: "deny",
              reason: evaluation.reason,
              message: evaluation.reason,
              stepIndex,
            } satisfies OsControlActionResult,
          };
        }

        if (evaluation.decision === "ask") {
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: evaluation.riskTier,
            decision: "ask",
            outcome: "needs_approval",
            errorMessage: null,
          });
          return {
            allowed: false as const,
            result: {
              ok: false,
              outcome: "needs_approval",
              riskTier: evaluation.riskTier,
              decision: "ask",
              reason: evaluation.reason,
              message: evaluation.reason,
              stepIndex,
            } satisfies OsControlActionResult,
          };
        }

        return {
          allowed: true as const,
          policy,
          stepIndex,
          evaluation,
        };
      });

      const execute = Effect.fn("OsControlService.execute")(function* (
        request: OsControlActionRequest,
      ) {
        const gate = yield* evaluateAndGate(request);
        if (!gate.allowed) {
          return gate.result;
        }
        const { policy, stepIndex, evaluation } = gate;

        const executor = resolveExecutorConfig(options);
        if (executor === null) {
          const message = "Desktop OS control executor is not connected.";
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: evaluation.riskTier,
            decision: "allow",
            outcome: "failed",
            errorMessage: message,
          });
          return {
            ok: false,
            outcome: "failed",
            riskTier: evaluation.riskTier,
            decision: "allow",
            reason: evaluation.reason,
            message,
            stepIndex,
          } satisfies OsControlActionResult;
        }

        const bodyResult = yield* Effect.result(
          encodeUnknownJson(buildExecutorPayload(request, policy)),
        );
        if (bodyResult._tag === "Failure") {
          const message = "Failed to serialize OS control action payload.";
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: evaluation.riskTier,
            decision: "allow",
            outcome: "failed",
            errorMessage: message,
          });
          return {
            ok: false,
            outcome: "failed",
            riskTier: evaluation.riskTier,
            decision: "allow",
            reason: evaluation.reason,
            message,
            stepIndex,
          } satisfies OsControlActionResult;
        }

        const responseResult = yield* Effect.result(
          postSigned({
            config: executor,
            path: "/execute",
            body: bodyResult.success,
          }),
        );
        if (responseResult._tag === "Failure") {
          const message = truncateText(
            responseResult.failure instanceof Error
              ? responseResult.failure.message
              : "Failed to reach desktop OS control executor.",
            MAX_ERROR_CHARS,
          );
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: evaluation.riskTier,
            decision: "allow",
            outcome: "failed",
            errorMessage: message,
          });
          return {
            ok: false,
            outcome: "failed",
            riskTier: evaluation.riskTier,
            decision: "allow",
            reason: evaluation.reason,
            message,
            stepIndex,
          } satisfies OsControlActionResult;
        }

        const { status, body } = responseResult.success;
        if (status >= 200 && status < 300 && isExecutorSuccessBody(body)) {
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: evaluation.riskTier,
            decision: "allow",
            outcome: "executed",
            errorMessage: null,
          });
          return {
            ok: true,
            outcome: "executed",
            riskTier: evaluation.riskTier,
            decision: "allow",
            reason: evaluation.reason,
            ...(body !== undefined ? { data: body } : {}),
            stepIndex,
          } satisfies OsControlActionResult;
        }

        const extracted = extractExecutorError(body, status);
        if (status === 423 && extracted.code === "ABORTED") {
          yield* Ref.set(abortedRef, true);
          yield* recordAudit({
            request,
            stepIndex,
            riskTier: evaluation.riskTier,
            decision: "allow",
            outcome: "aborted",
            errorMessage: extracted.message,
          });
          return {
            ok: false,
            outcome: "aborted",
            riskTier: evaluation.riskTier,
            decision: "allow",
            reason: extracted.message,
            message: extracted.message,
            ...(body !== undefined ? { data: body } : {}),
            stepIndex,
          } satisfies OsControlActionResult;
        }

        yield* recordAudit({
          request,
          stepIndex,
          riskTier: evaluation.riskTier,
          decision: "allow",
          outcome: "failed",
          errorMessage: extracted.message,
        });
        return {
          ok: false,
          outcome: "failed",
          riskTier: evaluation.riskTier,
          decision: "allow",
          reason: evaluation.reason,
          message: extracted.message,
          ...(body !== undefined ? { data: body } : {}),
          stepIndex,
        } satisfies OsControlActionResult;
      });

      const checkAndAuditBrowseWeb = Effect.fn("OsControlService.checkAndAuditBrowseWeb")(
        function* (input: BrowseWebCheckInput) {
          const request: OsControlActionRequest = {
            action: "browse_web",
            url: input.url,
            ...(input.visible !== undefined ? { visible: input.visible } : {}),
            ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
            ...(input.runId !== undefined ? { runId: input.runId } : {}),
            ...(input.isRemote !== undefined ? { isRemote: input.isRemote } : {}),
            ...(input.source !== undefined ? { source: input.source } : {}),
          };
          const gate = yield* evaluateAndGate(request);
          if (!gate.allowed) {
            return gate.result;
          }
          yield* recordAudit({
            request,
            stepIndex: gate.stepIndex,
            riskTier: gate.evaluation.riskTier,
            decision: "allow",
            outcome: "executed",
            errorMessage: null,
          });
          return {
            ok: true,
            outcome: "executed",
            riskTier: gate.evaluation.riskTier,
            decision: "allow",
            reason: gate.evaluation.reason,
            stepIndex: gate.stepIndex,
          } satisfies OsControlActionResult;
        },
      );

      const abortAll = Effect.fn("OsControlService.abortAll")(function* () {
        yield* Ref.set(abortedRef, true);
        const executor = resolveExecutorConfig(options);
        if (executor !== null) {
          yield* postSigned({
            config: executor,
            path: "/abort",
            body: "",
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to notify desktop OS control executor of abort", { cause }),
            ),
          );
        }
        return { aborted: true };
      });

      const resetAbort = Effect.fn("OsControlService.resetAbort")(function* () {
        yield* Ref.set(abortedRef, false);
        const executor = resolveExecutorConfig(options);
        if (executor !== null) {
          yield* postSigned({
            config: executor,
            path: "/reset-abort",
            body: "",
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Failed to notify desktop OS control executor of reset-abort", {
                cause,
              }),
            ),
          );
        }
        return { aborted: false };
      });

      const isAborted = Effect.fn("OsControlService.isAborted")(function* () {
        return yield* Ref.get(abortedRef);
      });

      const validateVisionEndpoint = Effect.fn("OsControlService.validateVisionEndpoint")(
        function* (rawUrl: string) {
          const trimmed = rawUrl.trim();
          if (trimmed.length === 0) {
            return yield* new OsControlError({
              message: "Vision endpoint URL must not be empty.",
            });
          }
          const parsed = parseUrl(trimmed);
          if (parsed === null) {
            return yield* new OsControlError({
              message: "Invalid vision endpoint URL.",
            });
          }
          if (parsed.username.length > 0 || parsed.password.length > 0) {
            return yield* new OsControlError({
              message: "Vision endpoint URL must not include embedded credentials.",
            });
          }
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            return yield* new OsControlError({
              message: "Vision endpoint URL must use https: or loopback http:.",
            });
          }
          if (isBlockedPrivateOrMetadataUrl(trimmed, true)) {
            return yield* new OsControlError({
              message: "Vision endpoint URL cannot target private or metadata addresses.",
            });
          }
          if (parsed.protocol === "http:" && !isLocalLoopbackHost(parsed.hostname)) {
            return yield* new OsControlError({
              message: "Non-loopback vision endpoint URLs must use https:.",
            });
          }
          return parsed.toString();
        },
      );

      return OsControlService.of({
        execute,
        checkAndAuditBrowseWeb,
        abortAll,
        resetAbort,
        isAborted,
        validateVisionEndpoint,
      });
    }),
  );

export const layer = makeLayer().pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeCrypto.layer),
);

export const makeLayerForTest = (options?: OsControlServiceTestOptions) => {
  const httpLayer = options?.httpClient
    ? Layer.succeed(HttpClient.HttpClient, options.httpClient)
    : options?.fetch
      ? FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch, options.fetch)),
        )
      : FetchHttpClient.layer;

  return makeLayer(options).pipe(Layer.provide(Layer.mergeAll(httpLayer, NodeCrypto.layer)));
};
