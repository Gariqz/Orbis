// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off globalJsonInEffect:off
import * as NodeOS from "node:os";

import type {
  OllamaHardwareProfileResult,
  OllamaPullModelInput,
  OllamaPullModelResult,
} from "@t3tools/contracts";
import { isCloudMetadataUrl } from "@t3tools/shared/autonomyPolicy";
import { normalizeHostname } from "@t3tools/shared/hostClassification";
import { parseUrl } from "@t3tools/shared/url";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const SAFE_MODEL_TAG_PATTERN = /^[A-Za-z0-9._:/-]+$/;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "::1"]);
const BLOCKED_METADATA_HOSTS: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.azure.com",
  "100.100.100.200",
  "fd00:ec2::254",
]);

export function getHostHardwareProfile(): OllamaHardwareProfileResult {
  return {
    totalRamGiB: Math.round((NodeOS.totalmem() / 1024 ** 3) * 10) / 10,
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Synchronous hardware profile helper runs outside Effect services.
    platform: NodeOS.platform(),
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Synchronous hardware profile helper runs outside Effect services.
    arch: NodeOS.arch(),
    cpuCores: NodeOS.cpus().length,
  };
}

export function isAllowedOllamaBaseUrl(raw: string): boolean {
  const parsed = parseUrl(raw.trim());
  if (parsed === null) return false;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  const normalizedHost = normalizeHostname(parsed.hostname);
  if (normalizedHost.length === 0) return false;

  if (
    isCloudMetadataUrl(parsed.toString()) ||
    BLOCKED_METADATA_HOSTS.has(normalizedHost) ||
    normalizedHost.endsWith(".metadata.google.internal") ||
    normalizedHost.endsWith(".metadata.azure.com")
  ) {
    return false;
  }

  if (parsed.protocol === "http:") {
    return LOOPBACK_HOSTS.has(normalizedHost);
  }

  return true;
}

const safeErrorMessage = (cause: unknown): string => {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (singleLine.length === 0) return "Ollama request failed.";
  return singleLine.length > 240 ? `${singleLine.slice(0, 237)}...` : singleLine;
};

export const pullOllamaModel = Effect.fn("OllamaModelPull.pullOllamaModel")(function* (
  input: OllamaPullModelInput,
): Effect.fn.Return<OllamaPullModelResult> {
  const model = input.model.trim();
  if (model.length === 0 || !SAFE_MODEL_TAG_PATTERN.test(model)) {
    return {
      ok: false,
      model,
      status: "error",
      error: "Invalid Ollama model tag.",
    } satisfies OllamaPullModelResult;
  }

  const rawBaseUrl = input.baseUrl?.trim();
  const baseUrl = rawBaseUrl && rawBaseUrl.length > 0 ? rawBaseUrl : DEFAULT_OLLAMA_BASE_URL;
  if (!isAllowedOllamaBaseUrl(baseUrl)) {
    return {
      ok: false,
      model,
      status: "error",
      error: "Disallowed or invalid Ollama base URL.",
    } satisfies OllamaPullModelResult;
  }

  const pullUrl = `${baseUrl.replace(/\/+$/u, "")}/api/pull`;

  const responseResult = yield* Effect.tryPromise({
    try: (signal) =>
      fetch(pullUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: model, stream: false }),
        signal,
      }),
    catch: (cause) => safeErrorMessage(cause),
  }).pipe(Effect.result);

  if (Result.isFailure(responseResult)) {
    return {
      ok: false,
      model,
      status: "error",
      error: responseResult.failure,
    } satisfies OllamaPullModelResult;
  }

  const response = responseResult.success;
  const textResult = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: (cause) => safeErrorMessage(cause),
  }).pipe(Effect.result);

  if (Result.isFailure(textResult)) {
    return {
      ok: false,
      model,
      status: "error",
      error: textResult.failure,
    } satisfies OllamaPullModelResult;
  }

  const rawText = textResult.success.trim();
  const parsedBody = rawText.length > 0 ? Option.getOrUndefined(decodeJson(rawText)) : undefined;

  const bodyRecord = Predicate.isObject(parsedBody) ? parsedBody : null;
  const bodyError =
    bodyRecord !== null &&
    typeof bodyRecord.error === "string" &&
    bodyRecord.error.trim().length > 0
      ? bodyRecord.error.trim()
      : undefined;

  if (!response.ok) {
    return {
      ok: false,
      model,
      status: "error",
      error: bodyError ?? `Ollama responded with HTTP ${response.status}.`,
    } satisfies OllamaPullModelResult;
  }

  if (bodyError !== undefined) {
    return {
      ok: false,
      model,
      status: "error",
      error: bodyError,
    } satisfies OllamaPullModelResult;
  }

  const status =
    bodyRecord !== null &&
    typeof bodyRecord.status === "string" &&
    bodyRecord.status.trim().length > 0
      ? bodyRecord.status.trim()
      : "success";
  const totalBytes =
    bodyRecord !== null && typeof bodyRecord.total === "number" && Number.isFinite(bodyRecord.total)
      ? bodyRecord.total
      : bodyRecord !== null &&
          typeof bodyRecord.totalBytes === "number" &&
          Number.isFinite(bodyRecord.totalBytes)
        ? bodyRecord.totalBytes
        : undefined;
  const digest =
    bodyRecord !== null &&
    typeof bodyRecord.digest === "string" &&
    bodyRecord.digest.trim().length > 0
      ? bodyRecord.digest.trim()
      : undefined;

  return {
    ok: true,
    model,
    status,
    ...(totalBytes === undefined ? {} : { totalBytes }),
    ...(digest === undefined ? {} : { digest }),
  } satisfies OllamaPullModelResult;
});
