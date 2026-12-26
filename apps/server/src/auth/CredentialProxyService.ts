// @effect-diagnostics nodeBuiltinImport:off -- Loopback proxy requires Node's http server, net IP checks, and crypto.randomBytes/timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { isLocalLoopbackHost, normalizeHostname } from "@t3tools/shared/hostClassification";
import { parseUrl } from "@t3tools/shared/url";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  isBlockedPrivateOrMetadataUrl,
  isCloudMetadataUrl,
} from "../../../../packages/shared/src/autonomyPolicy.ts";

const DEFAULT_LEASE_TTL_MS = 15 * 60_000;
const MAX_LEASE_TTL_MS = 24 * 60 * 60_000;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const DEFAULT_GIT_USERNAME = "x-access-token";

// Reject ASCII control characters inside decoded fields, tokens, and secrets.
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;
// Allow standard JSON whitespace (\t, \n, \r) in the raw request body while blocking NUL and other controls.
const RAW_BODY_CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const NUMERIC_OR_HEX_LABEL_PATTERN = /^(?:\d+|0x[\da-f]+)$/u;

const METADATA_HOSTNAMES = new Set([
  "metadata",
  "metadata.goog",
  "metadata.google.internal",
  "instance-data",
]);

export class CredentialProxyBindError extends Schema.TaggedError<
  CredentialProxyBindError,
  { readonly brand: unique symbol }
>()("CredentialProxyBindError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to bind loopback credential proxy server.";
  }
}

export class CredentialProxyInvalidLeaseError extends Schema.TaggedError<
  CredentialProxyInvalidLeaseError,
  { readonly brand: unique symbol }
>()("CredentialProxyInvalidLeaseError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return `Invalid credential lease request (${this.reason}).`;
  }
}

export const CredentialProxyError = Schema.Union([
  CredentialProxyBindError,
  CredentialProxyInvalidLeaseError,
]);
export type CredentialProxyError = typeof CredentialProxyError.Type;

export interface IssueCredentialLeaseInput {
  readonly turnId: string;
  readonly allowedHosts: ReadonlyArray<string>;
  readonly username?: string | undefined;
  readonly secret?: string | undefined;
  readonly getSecret?: (() => string | Promise<string>) | undefined;
  readonly ttlMs?: number | undefined;
}

export interface IssuedCredentialLease {
  readonly leaseId: string;
  readonly token: string;
  readonly turnId: string;
  readonly allowedHosts: ReadonlyArray<string>;
  readonly expiresAtMs: number;
  readonly proxyUrl: string;
}

interface StoredLease {
  readonly leaseId: string;
  readonly token: string;
  readonly turnId: string;
  readonly allowedHosts: ReadonlySet<string>;
  readonly username: string;
  readonly resolveSecret: () => Promise<string>;
  readonly expiresAtMs: number;
}

interface BoundServer {
  readonly server: NodeHttp.Server;
  readonly port: number;
  readonly proxyUrl: string;
}

export class CredentialProxyService extends Context.Service<
  CredentialProxyService,
  {
    readonly url: string | null;
    readonly port: number | null;
    readonly getProxyUrl: () => Effect.Effect<string | null>;
    readonly issueLease: (
      input: IssueCredentialLeaseInput,
    ) => Effect.Effect<IssuedCredentialLease, CredentialProxyError>;
    readonly revokeLease: (leaseId: string) => Effect.Effect<boolean>;
    readonly revokeTurn: (turnId: string) => Effect.Effect<number>;
    readonly activeLeaseCount: () => Effect.Effect<number>;
  }
>()("t3/auth/CredentialProxyService") {}

function timingSafeEqualUtf8(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return NodeCrypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function isDisallowedMetadataHostname(normalizedHost: string): boolean {
  return (
    METADATA_HOSTNAMES.has(normalizedHost) ||
    normalizedHost.endsWith(".metadata.google.internal") ||
    normalizedHost.endsWith(".instance-data")
  );
}

function validateRemoteHostname(rawHost: string): string | null {
  if (typeof rawHost !== "string" || CONTROL_CHAR_PATTERN.test(rawHost)) {
    return null;
  }
  const trimmed = rawHost.trim();
  if (
    trimmed.length === 0 ||
    /\s/u.test(trimmed) ||
    /[*:/?#@[\\\]]/u.test(trimmed) ||
    trimmed.endsWith("..")
  ) {
    return null;
  }

  const normalized = normalizeHostname(trimmed);
  if (normalized.length === 0 || normalized.length > 253) {
    return null;
  }
  if (
    NodeNet.isIP(normalized) !== 0 ||
    isLocalLoopbackHost(normalized) ||
    normalized.endsWith(".localhost") ||
    isDisallowedMetadataHostname(normalized)
  ) {
    return null;
  }

  const labels = normalized.split(".");
  if (labels.length < 2) {
    return null;
  }
  if (labels.some((label) => !DNS_LABEL_PATTERN.test(label))) {
    return null;
  }
  // Reject integer/octal/hex obfuscated IPv4 literals (real DNS TLDs are never purely numeric/hex).
  const tld = labels.at(-1)!;
  if (NUMERIC_OR_HEX_LABEL_PATTERN.test(tld)) {
    return null;
  }

  if (isBlockedPrivateOrMetadataUrl(`https://${normalized}`, false)) {
    return null;
  }

  return normalized;
}

function extractBearerToken(authorizationHeader: string | string[] | undefined): string | null {
  if (typeof authorizationHeader !== "string") {
    return null;
  }
  const match = /^bearer\s+(\S+)$/iu.exec(authorizationHeader.trim());
  if (!match) {
    return null;
  }
  const token = match[1]!;
  if (token.length === 0 || CONTROL_CHAR_PATTERN.test(token)) {
    return null;
  }
  return token;
}

function sendJson(
  response: NodeHttp.ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
  extraHeaders?: Readonly<Record<string, string>>,
  onFinished?: () => void,
): void {
  if (response.writableEnded) {
    onFinished?.();
    return;
  }
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    pragma: "no-cache",
    "x-content-type-options": "nosniff",
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload, "utf8"),
    ...extraHeaders,
  });
  response.end(payload, onFinished);
}

type BodyReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

function readBoundedBody(request: NodeHttp.IncomingMessage): Promise<BodyReadResult> {
  return new Promise((resolve) => {
    const rawContentLength = request.headers["content-length"];
    if (rawContentLength !== undefined) {
      const parsedLength =
        typeof rawContentLength === "string" && /^\d+$/u.test(rawContentLength.trim())
          ? Number(rawContentLength.trim())
          : Number.NaN;
      if (!Number.isFinite(parsedLength) || parsedLength < 0) {
        resolve({ ok: false, status: 400, error: "invalid_content_length" });
        return;
      }
      if (parsedLength > MAX_REQUEST_BODY_BYTES) {
        request.pause();
        resolve({ ok: false, status: 413, error: "payload_too_large" });
        return;
      }
    }

    const chunks: Array<Buffer> = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (result: BodyReadResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    request.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      totalBytes += buffer.length;
      if (totalBytes > MAX_REQUEST_BODY_BYTES) {
        request.pause();
        finish({ ok: false, status: 413, error: "payload_too_large" });
        return;
      }
      chunks.push(buffer);
    });

    request.on("end", () => {
      if (settled) return;
      finish({ ok: true, text: Buffer.concat(chunks, totalBytes).toString("utf8") });
    });

    request.on("error", () => {
      finish({ ok: false, status: 400, error: "request_stream_error" });
    });

    request.on("aborted", () => {
      finish({ ok: false, status: 400, error: "request_aborted" });
    });
  });
}

type ParsedCredentialTarget =
  | { readonly ok: true; readonly host: string }
  | { readonly ok: false; readonly status: 400 | 403; readonly error: string };

function parseCredentialTarget(payload: Record<string, unknown>): ParsedCredentialTarget {
  const rawUrl = payload.url;
  const rawHost = payload.host;
  const rawProtocol = payload.protocol;

  if (rawUrl !== undefined) {
    if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
      return { ok: false, status: 400, error: "invalid_target_url" };
    }
    if (CONTROL_CHAR_PATTERN.test(rawUrl)) {
      return { ok: false, status: 400, error: "control_characters_rejected" };
    }
    const parsed = parseUrl(rawUrl.trim());
    if (parsed === null) {
      return { ok: false, status: 400, error: "invalid_target_url" };
    }
    if (parsed.protocol !== "https:") {
      return { ok: false, status: 400, error: "non_https_target" };
    }
    if (isCloudMetadataUrl(rawUrl) || isBlockedPrivateOrMetadataUrl(rawUrl, false)) {
      return { ok: false, status: 403, error: "disallowed_host" };
    }
    const host = validateRemoteHostname(parsed.hostname);
    if (host === null) {
      return { ok: false, status: 403, error: "disallowed_host" };
    }
    return { ok: true, host };
  }

  if (rawHost !== undefined) {
    if (typeof rawHost !== "string" || rawHost.trim().length === 0) {
      return { ok: false, status: 400, error: "invalid_target_host" };
    }
    if (
      CONTROL_CHAR_PATTERN.test(rawHost) ||
      (typeof rawProtocol === "string" && CONTROL_CHAR_PATTERN.test(rawProtocol))
    ) {
      return { ok: false, status: 400, error: "control_characters_rejected" };
    }
    if (typeof rawProtocol !== "string") {
      return { ok: false, status: 400, error: "non_https_target" };
    }
    const normalizedProtocol = rawProtocol.trim().toLowerCase().replace(/:$/u, "");
    if (normalizedProtocol !== "https") {
      return { ok: false, status: 400, error: "non_https_target" };
    }
    const host = validateRemoteHostname(rawHost);
    if (host === null) {
      return { ok: false, status: 403, error: "disallowed_host" };
    }
    return { ok: true, host };
  }

  return { ok: false, status: 400, error: "missing_target" };
}

const make = Effect.gen(function* () {
  const clock = yield* Clock.clockWith((resolved) => Effect.succeed(resolved));
  const leases = new Map<string, StoredLease>();

  const authenticateBearer = (
    authorizationHeader: string | string[] | undefined,
    nowMs: number,
  ): StoredLease | null => {
    const presented = extractBearerToken(authorizationHeader);
    if (presented === null) {
      return null;
    }

    let matched: StoredLease | null = null;
    for (const lease of leases.values()) {
      if (timingSafeEqualUtf8(presented, lease.token)) {
        matched = lease;
      }
    }

    if (matched === null) {
      return null;
    }

    if (nowMs >= matched.expiresAtMs) {
      leases.delete(matched.leaseId);
      return null;
    }

    return matched;
  };

  let boundServer: BoundServer | null = null;
  let bindPromise: Promise<BoundServer> | null = null;
  let closePromise: Promise<void> | null = null;
  let pendingIssues = 0;
  let disposed = false;

  const closeHttpServer = (httpServer: NodeHttp.Server, forceAll: boolean): Promise<void> =>
    new Promise((resolve) => {
      if (forceAll) {
        httpServer.closeAllConnections();
      } else {
        httpServer.closeIdleConnections();
      }
      httpServer.close(() => resolve());
    });

  const closeBoundServer = (forceAll = false): Promise<void> => {
    if (closePromise !== null) {
      return closePromise;
    }
    const target = boundServer;
    if (target === null) {
      return Promise.resolve();
    }
    boundServer = null;
    const closing = closeHttpServer(target.server, forceAll).finally(() => {
      if (closePromise === closing) {
        closePromise = null;
      }
    });
    closePromise = closing;
    return closing;
  };

  const closeIfIdle = (): Promise<void> => {
    if (leases.size === 0 && pendingIssues === 0) {
      return closeBoundServer(false);
    }
    return Promise.resolve();
  };

  const handleRequest = async (
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
  ): Promise<void> => {
    const requestUrl = parseUrl(request.url ?? "/", "http://127.0.0.1");
    const pathname = requestUrl?.pathname;
    if (pathname !== "/git-credentials" && pathname !== "/revoke") {
      sendJson(response, 404, { error: "not_found" });
      return;
    }

    if (request.method !== "POST") {
      sendJson(response, 405, { error: "method_not_allowed" }, { allow: "POST" });
      return;
    }

    const lease = authenticateBearer(
      request.headers.authorization,
      clock.currentTimeMillisUnsafe(),
    );
    if (lease === null) {
      sendJson(response, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" }, () => {
        if (leases.size === 0 && pendingIssues === 0) {
          setImmediate(() => void closeIfIdle());
        }
      });
      return;
    }

    const bodyResult = await readBoundedBody(request);
    if (!bodyResult.ok) {
      sendJson(
        response,
        bodyResult.status,
        { error: bodyResult.error },
        { connection: "close" },
        () => request.destroy(),
      );
      return;
    }

    if (RAW_BODY_CONTROL_CHAR_PATTERN.test(bodyResult.text)) {
      sendJson(response, 400, { error: "control_characters_rejected" });
      return;
    }

    if (pathname === "/revoke") {
      if (bodyResult.text.trim().length > 0) {
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(bodyResult.text);
        } catch {
          sendJson(response, 400, { error: "invalid_json" });
          return;
        }
        if (typeof parsedBody !== "object" || parsedBody === null || Array.isArray(parsedBody)) {
          sendJson(response, 400, { error: "invalid_payload" });
          return;
        }
        const requestedLeaseId = (parsedBody as Record<string, unknown>).leaseId;
        if (requestedLeaseId !== undefined) {
          if (typeof requestedLeaseId !== "string" || CONTROL_CHAR_PATTERN.test(requestedLeaseId)) {
            sendJson(response, 400, { error: "invalid_lease_id" });
            return;
          }
          if (requestedLeaseId !== lease.leaseId) {
            sendJson(response, 403, { error: "forbidden_lease" });
            return;
          }
        }
      }

      leases.delete(lease.leaseId);
      sendJson(response, 200, { revoked: true, leaseId: lease.leaseId }, undefined, () => {
        if (leases.size === 0 && pendingIssues === 0) {
          setImmediate(() => void closeIfIdle());
        }
      });
      return;
    }

    if (bodyResult.text.trim().length === 0) {
      sendJson(response, 400, { error: "missing_payload" });
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(bodyResult.text);
    } catch {
      sendJson(response, 400, { error: "invalid_json" });
      return;
    }

    if (typeof parsedBody !== "object" || parsedBody === null || Array.isArray(parsedBody)) {
      sendJson(response, 400, { error: "invalid_payload" });
      return;
    }

    const target = parseCredentialTarget(parsedBody as Record<string, unknown>);
    if (!target.ok) {
      sendJson(response, target.status, { error: target.error });
      return;
    }

    if (!lease.allowedHosts.has(target.host)) {
      sendJson(response, 403, { error: "host_not_allowed" });
      return;
    }

    let secret: string;
    try {
      secret = await lease.resolveSecret();
    } catch {
      sendJson(response, 500, { error: "credential_unavailable" });
      return;
    }

    if (
      !leases.has(lease.leaseId) ||
      clock.currentTimeMillisUnsafe() >= lease.expiresAtMs ||
      typeof secret !== "string" ||
      secret.length === 0 ||
      CONTROL_CHAR_PATTERN.test(secret)
    ) {
      leases.delete(lease.leaseId);
      sendJson(response, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" }, () => {
        if (leases.size === 0 && pendingIssues === 0) {
          setImmediate(() => void closeIfIdle());
        }
      });
      return;
    }

    sendJson(response, 200, {
      username: lease.username,
      secret,
    });
  };

  const bindLoopbackServer = (): Promise<BoundServer> =>
    new Promise<BoundServer>((resolve, reject) => {
      const httpServer = NodeHttp.createServer((request, response) => {
        void handleRequest(request, response).catch(() => {
          sendJson(response, 500, { error: "internal_error" });
        });
      });
      httpServer.requestTimeout = 10_000;
      httpServer.headersTimeout = 5_000;
      httpServer.once("error", reject);
      httpServer.listen(0, "127.0.0.1", () => {
        httpServer.off("error", reject);
        const address = httpServer.address();
        if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
          void closeHttpServer(httpServer, true).finally(() => {
            reject(new Error("Loopback credential proxy failed to bind to 127.0.0.1."));
          });
          return;
        }
        resolve({
          server: httpServer,
          port: address.port,
          proxyUrl: `http://127.0.0.1:${address.port}`,
        });
      });
    });

  const ensureBound = async (): Promise<BoundServer> => {
    while (true) {
      if (disposed) {
        throw new Error("CredentialProxyService has been disposed.");
      }
      if (closePromise !== null) {
        await closePromise;
        continue;
      }
      if (boundServer !== null) {
        return boundServer;
      }
      if (bindPromise === null) {
        const pendingBind = bindLoopbackServer()
          .then(async (bound) => {
            if (disposed) {
              await closeHttpServer(bound.server, true);
              throw new Error("CredentialProxyService has been disposed.");
            }
            boundServer = bound;
            return bound;
          })
          .finally(() => {
            if (bindPromise === pendingBind) {
              bindPromise = null;
            }
          });
        bindPromise = pendingBind;
      }
      return await bindPromise;
    }
  };

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      disposed = true;
      leases.clear();
      if (bindPromise !== null) {
        try {
          await bindPromise;
        } catch {
          // Ignore bind failure during shutdown.
        }
      }
      await closeBoundServer(true);
    }),
  );

  const issueLease = Effect.fn("CredentialProxyService.issueLease")(function* (
    input: IssueCredentialLeaseInput,
  ) {
    if (typeof input.turnId !== "string" || CONTROL_CHAR_PATTERN.test(input.turnId)) {
      return yield* new CredentialProxyInvalidLeaseError({ reason: "invalid_turn_id" });
    }
    const turnId = input.turnId.trim();
    if (turnId.length === 0) {
      return yield* new CredentialProxyInvalidLeaseError({ reason: "invalid_turn_id" });
    }

    if (input.allowedHosts.length === 0) {
      return yield* new CredentialProxyInvalidLeaseError({ reason: "empty_allowed_hosts" });
    }

    const normalizedHosts = new Set<string>();
    for (const rawHost of input.allowedHosts) {
      const normalizedHost = validateRemoteHostname(rawHost);
      if (normalizedHost === null) {
        return yield* new CredentialProxyInvalidLeaseError({ reason: "invalid_allowed_host" });
      }
      normalizedHosts.add(normalizedHost);
    }

    const username = input.username ?? DEFAULT_GIT_USERNAME;
    if (typeof username !== "string" || CONTROL_CHAR_PATTERN.test(username)) {
      return yield* new CredentialProxyInvalidLeaseError({ reason: "invalid_username" });
    }

    let resolveSecret: () => Promise<string>;
    if (input.getSecret !== undefined) {
      const getter = input.getSecret;
      resolveSecret = async () => await getter();
    } else if (
      typeof input.secret === "string" &&
      input.secret.length > 0 &&
      !CONTROL_CHAR_PATTERN.test(input.secret)
    ) {
      const fixedSecret = input.secret;
      resolveSecret = async () => fixedSecret;
    } else {
      return yield* new CredentialProxyInvalidLeaseError({ reason: "missing_or_invalid_secret" });
    }

    const ttlMs = input.ttlMs ?? DEFAULT_LEASE_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_LEASE_TTL_MS) {
      return yield* new CredentialProxyInvalidLeaseError({ reason: "invalid_ttl" });
    }

    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        pendingIssues += 1;
        const bound = yield* restore(
          Effect.tryPromise({
            try: () => ensureBound(),
            catch: (cause) => new CredentialProxyBindError({ cause }),
          }),
        );
        const nowMs = yield* Clock.currentTimeMillis;
        const leaseId = NodeCrypto.randomBytes(16).toString("base64url");
        const token = NodeCrypto.randomBytes(32).toString("base64url");
        const expiresAtMs = nowMs + ttlMs;

        leases.set(leaseId, {
          leaseId,
          token,
          turnId,
          allowedHosts: normalizedHosts,
          username,
          resolveSecret,
          expiresAtMs,
        });

        return {
          leaseId,
          token,
          turnId,
          allowedHosts: [...normalizedHosts],
          expiresAtMs,
          proxyUrl: bound.proxyUrl,
        };
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            pendingIssues = Math.max(0, pendingIssues - 1);
            if (leases.size === 0 && pendingIssues === 0) {
              return Effect.promise(() => closeIfIdle());
            }
            return Effect.void;
          }),
        ),
      ),
    );
  });

  const revokeLease = Effect.fn("CredentialProxyService.revokeLease")(function* (leaseId: string) {
    const removed = leases.delete(leaseId);
    if (removed && leases.size === 0 && pendingIssues === 0) {
      yield* Effect.promise(() => closeIfIdle());
    }
    return removed;
  });

  const revokeTurn = Effect.fn("CredentialProxyService.revokeTurn")(function* (turnId: string) {
    let removed = 0;
    for (const [leaseId, lease] of leases.entries()) {
      if (lease.turnId === turnId) {
        leases.delete(leaseId);
        removed += 1;
      }
    }
    if (removed > 0 && leases.size === 0 && pendingIssues === 0) {
      yield* Effect.promise(() => closeIfIdle());
    }
    return removed;
  });

  const activeLeaseCount = Effect.fn("CredentialProxyService.activeLeaseCount")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    let pruned = false;
    for (const [leaseId, lease] of leases.entries()) {
      if (nowMs >= lease.expiresAtMs) {
        leases.delete(leaseId);
        pruned = true;
      }
    }
    if (pruned && leases.size === 0 && pendingIssues === 0) {
      yield* Effect.promise(() => closeIfIdle());
    }
    return leases.size;
  });

  const getProxyUrl = Effect.fn("CredentialProxyService.getProxyUrl")(() =>
    Effect.sync(() => boundServer?.proxyUrl ?? null),
  );

  return CredentialProxyService.of({
    get url() {
      return boundServer?.proxyUrl ?? null;
    },
    get port() {
      return boundServer?.port ?? null;
    },
    getProxyUrl,
    issueLease,
    revokeLease,
    revokeTurn,
    activeLeaseCount,
  });
});

export const layer = Layer.effect(CredentialProxyService, make);
