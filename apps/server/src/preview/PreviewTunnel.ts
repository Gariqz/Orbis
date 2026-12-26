// Carries a remote desktop's preview traffic to this machine's loopback ports, one TCP
// connection per WebSocket. Raw bytes, so pages keep their own origin, HMR sockets and TLS.
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import { allowsPreviewTunnel, AuthTerminalOperateScope } from "@t3tools/contracts";
import type * as NodeNet from "node:net";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type * as Socket from "effect/socket/Socket";

import { authenticateMediaRequest } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { requestUrl } from "../requestUrl.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const PREVIEW_TUNNEL_ROUTE = "/api/preview/tunnel";
/**
 * Marks a refusal about the port itself, so a client can tell "nothing listens there" from a proxy
 * in front of the environment answering 502 because the environment is down.
 */
export const PREVIEW_TUNNEL_PORT_REFUSED_HEADER = "x-t3-tunnel-port-refused";
/** Marks a refusal because the tunnel is switched off here, by the setting or by policy. */
export const PREVIEW_TUNNEL_DISABLED_HEADER = "x-t3-tunnel-disabled";

const CONNECT_TIMEOUT = "5 seconds";
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const WHITESPACE_PATTERN = /\s/;
const NUMERIC_PORT_PATTERN = /^\d+$/;
const ALLOWED_TARGET_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:"]);

export interface PreviewTunnelTarget {
  readonly host: "127.0.0.1" | "localhost" | "::1";
  readonly port: number;
}

export interface PreviewTunnelTargetInput {
  readonly host?: string | undefined;
  readonly port?: number | string | undefined;
  readonly target?: string | undefined;
}

class PreviewTunnelInvalidTargetError extends Schema.TaggedError<PreviewTunnelInvalidTargetError>()(
  "PreviewTunnelInvalidTargetError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

function rejectInvalidTarget(
  reason: string,
): Effect.Effect<never, PreviewTunnelInvalidTargetError> {
  return Effect.fail(new PreviewTunnelInvalidTargetError({ reason }));
}

function hasUnsafeTargetChars(value: string): boolean {
  return CONTROL_CHAR_PATTERN.test(value) || WHITESPACE_PATTERN.test(value);
}

function parseTunnelPort(
  rawPort: number | string | undefined,
): Effect.Effect<number, PreviewTunnelInvalidTargetError> {
  if (typeof rawPort === "number") {
    return Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65_535
      ? Effect.succeed(rawPort)
      : rejectInvalidTarget("Tunnel port must be an integer between 1 and 65535.");
  }
  if (typeof rawPort === "string") {
    if (hasUnsafeTargetChars(rawPort) || !NUMERIC_PORT_PATTERN.test(rawPort)) {
      return rejectInvalidTarget("Tunnel port must be a valid numeric TCP port (1..65535).");
    }
    const port = Number(rawPort);
    return Number.isInteger(port) && port >= 1 && port <= 65_535
      ? Effect.succeed(port)
      : rejectInvalidTarget("Tunnel port must be between 1 and 65535.");
  }
  return rejectInvalidTarget("Tunnel port is required.");
}

function parseLoopbackHost(
  rawHost: string,
): Effect.Effect<PreviewTunnelTarget["host"], PreviewTunnelInvalidTargetError> {
  if (rawHost.length === 0 || hasUnsafeTargetChars(rawHost)) {
    return rejectInvalidTarget("Tunnel host contains empty, whitespace, or control characters.");
  }
  if (
    rawHost.includes("@") ||
    rawHost.includes("/") ||
    rawHost.includes("?") ||
    rawHost.includes("#") ||
    rawHost.includes("\\")
  ) {
    return rejectInvalidTarget("Tunnel host must not include credentials, paths, or queries.");
  }
  const normalized = rawHost.toLowerCase();
  if (normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1") {
    return Effect.succeed(normalized);
  }
  if (normalized === "[::1]") {
    return Effect.succeed("::1");
  }
  return rejectInvalidTarget(
    `Tunnel host "${rawHost}" is refused; only loopback targets (127.0.0.1, localhost, ::1) are allowed.`,
  );
}

function splitAuthorityHostPort(
  authority: string,
): Effect.Effect<
  { readonly rawHost: string; readonly rawPort: string },
  PreviewTunnelInvalidTargetError
> {
  if (authority.includes("@") || hasUnsafeTargetChars(authority)) {
    return rejectInvalidTarget("Tunnel target must not contain credentials or control characters.");
  }
  if (authority.startsWith("[")) {
    const closeBracket = authority.indexOf("]");
    if (closeBracket === -1 || authority.slice(closeBracket + 1, closeBracket + 2) !== ":") {
      return rejectInvalidTarget("Tunnel IPv6 target must use [::1]:<port> format.");
    }
    return Effect.succeed({
      rawHost: authority.slice(0, closeBracket + 1),
      rawPort: authority.slice(closeBracket + 2),
    });
  }
  const firstColon = authority.indexOf(":");
  const lastColon = authority.lastIndexOf(":");
  if (firstColon === -1 || firstColon !== lastColon) {
    return rejectInvalidTarget("Tunnel target must specify <host>:<port>.");
  }
  return Effect.succeed({
    rawHost: authority.slice(0, firstColon),
    rawPort: authority.slice(firstColon + 1),
  });
}

const validatePreviewTunnelTarget = Effect.fnUntraced(function* (
  input: PreviewTunnelTargetInput,
): Effect.fn.Return<PreviewTunnelTarget, PreviewTunnelInvalidTargetError> {
  if (input.target !== undefined) {
    const rawTarget = input.target;
    if (rawTarget.length === 0 || hasUnsafeTargetChars(rawTarget) || rawTarget.includes("@")) {
      return yield* rejectInvalidTarget(
        "Tunnel target must not contain credentials, whitespace, or control characters.",
      );
    }
    let authority = rawTarget;
    const schemeIdx = rawTarget.indexOf("://");
    if (schemeIdx !== -1) {
      const parsed = URL.parse(rawTarget);
      if (parsed === null || !ALLOWED_TARGET_PROTOCOLS.has(parsed.protocol)) {
        return yield* rejectInvalidTarget("Tunnel target URL has an invalid scheme or syntax.");
      }
      if (parsed.username !== "" || parsed.password !== "") {
        return yield* rejectInvalidTarget("Tunnel target URL must not contain credentials.");
      }
      if (
        (parsed.pathname !== "" && parsed.pathname !== "/") ||
        parsed.search !== "" ||
        parsed.hash !== ""
      ) {
        return yield* rejectInvalidTarget(
          "Tunnel target URL must not include a path, query, or fragment.",
        );
      }
      const afterScheme = rawTarget.slice(schemeIdx + 3);
      const slashIdx = afterScheme.indexOf("/");
      authority = slashIdx === -1 ? afterScheme : afterScheme.slice(0, slashIdx);
    } else if (
      rawTarget.includes("/") ||
      rawTarget.includes("?") ||
      rawTarget.includes("#") ||
      rawTarget.includes("\\")
    ) {
      return yield* rejectInvalidTarget("Tunnel target must not include paths or queries.");
    }
    const { rawHost, rawPort } = yield* splitAuthorityHostPort(authority);
    const host = yield* parseLoopbackHost(rawHost);
    const port = yield* parseTunnelPort(rawPort);
    if (input.host !== undefined && (yield* parseLoopbackHost(input.host)) !== host) {
      return yield* rejectInvalidTarget("Tunnel host does not match target host.");
    }
    if (input.port !== undefined && (yield* parseTunnelPort(input.port)) !== port) {
      return yield* rejectInvalidTarget("Tunnel port does not match target port.");
    }
    return { host, port };
  }
  const host = input.host === undefined ? "127.0.0.1" : yield* parseLoopbackHost(input.host);
  const port = yield* parseTunnelPort(input.port);
  return { host, port };
});

export class PreviewTunnelPortRefusedError extends Schema.TaggedError<PreviewTunnelPortRefusedError>()(
  "PreviewTunnelPortRefusedError",
  { port: Schema.Number },
) {
  override get message(): string {
    return `Port ${this.port} is this T3 Code server's own port.`;
  }
}

export class PreviewTunnelDisabledError extends Schema.TaggedError<PreviewTunnelDisabledError>()(
  "PreviewTunnelDisabledError",
  {},
) {
  override get message(): string {
    return "The preview tunnel is turned off on this T3 Code server.";
  }
}

export class PreviewTunnelConnectError extends Schema.TaggedError<PreviewTunnelConnectError>()(
  "PreviewTunnelConnectError",
  { port: Schema.Number, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Nothing accepted a connection on loopback port ${this.port}.`;
  }
}

export class PreviewTunnel extends Context.Service<
  PreviewTunnel,
  {
    /** Validates a loopback tunnel target (`127.0.0.1`, `localhost`, `::1`) and TCP port (`1..65535`). */
    readonly validateTarget: (
      input: PreviewTunnelTargetInput,
    ) => Effect.Effect<PreviewTunnelTarget, PreviewTunnelInvalidTargetError>;
    /** Connects to a loopback port. `servedPort` is the port the request arrived on. */
    readonly connect: (input: {
      readonly host?: string | undefined;
      readonly port: number;
      readonly servedPort: number | undefined;
    }) => Effect.Effect<
      { readonly reader: Socket.Reader; readonly writer: Socket.Writer },
      | PreviewTunnelDisabledError
      | PreviewTunnelPortRefusedError
      | PreviewTunnelConnectError
      | PreviewTunnelInvalidTargetError,
      Scope.Scope
    >;
    /**
     * Subscribes now, before `connect` reads the setting, so a switch-off during dialling isn't
     * missed. The returned effect completes once the tunnel is switched off.
     */
    readonly watchTurnedOff: Effect.Effect<Effect.Effect<void>, never, Scope.Scope>;
  }
>()("t3/preview/PreviewTunnel") {}

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettingsService;
  const managedPolicy = serverSettings.managedPolicy;
  const allowedBy = (settings: { readonly enablePreviewTunnel: boolean }) =>
    allowsPreviewTunnel({ settings, managedPolicy });
  // Unreadable settings fail closed: the tunnel is raw TCP into the host.
  const enabled = serverSettings.getSettings.pipe(
    Effect.map(allowedBy),
    Effect.orElseSucceed(() => false),
  );
  const watchTurnedOff = serverSettings.subscribeChanges.pipe(
    Effect.map((changes) =>
      changes.pipe(
        Stream.filter((settings) => !allowedBy(settings)),
        Stream.runHead,
        // A change stream that ends without switching the tunnel off never does.
        Effect.flatMap((change) => (Option.isSome(change) ? Effect.void : Effect.never)),
      ),
    ),
  );

  const dial = Effect.fnUntraced(function* (host: string, port: number) {
    const socket = yield* NodeSocket.makeNet({ host, port, openTimeout: CONNECT_TIMEOUT });
    return { reader: yield* socket.reader, writer: yield* socket.writer };
  });

  const validateTarget: PreviewTunnel["Service"]["validateTarget"] = Effect.fn(
    "PreviewTunnel.validateTarget",
  )(function* (input) {
    return yield* validatePreviewTunnelTarget(input);
  });

  const connect: PreviewTunnel["Service"]["connect"] = Effect.fn("PreviewTunnel.connect")(
    function* ({ host, port, servedPort }) {
      const target = yield* validatePreviewTunnelTarget({ host, port });
      yield* Effect.annotateCurrentSpan({ port: target.port, host: target.host });
      if (!(yield* enabled)) return yield* new PreviewTunnelDisabledError();
      // Tunnelling to this server would hand the page an unauthenticated loopback client.
      if (target.port === servedPort) {
        return yield* new PreviewTunnelPortRefusedError({ port: target.port });
      }
      const dialEffect =
        host === undefined || target.host === "localhost"
          ? dial("127.0.0.1", target.port).pipe(Effect.catch(() => dial("::1", target.port)))
          : dial(target.host, target.port);
      return yield* dialEffect.pipe(
        Effect.mapError((cause) => new PreviewTunnelConnectError({ port: target.port, cause })),
      );
    },
  );

  return PreviewTunnel.of({ validateTarget, connect, watchTurnedOff });
});

export const layer = Layer.effect(PreviewTunnel, make);

const SEND_HIGH_WATER_BYTES = 1024 * 1024;

// Effect's WebSocket writer never waits for its send buffer, so a slow client would queue a
// whole response in memory. `ws` writes its frames to the upgraded TCP socket; wait on that.
const drained = (connection: NodeNet.Socket) =>
  Effect.callback<void>((resume) => {
    if (connection.writableLength <= SEND_HIGH_WATER_BYTES || connection.destroyed) {
      return resume(Effect.void);
    }
    const stopWaiting = () => connection.off("drain", done).off("close", done);
    const done = () => {
      stopWaiting();
      resume(Effect.void);
    };
    connection.on("drain", done).on("close", done);
    return Effect.sync(stopWaiting);
  });

const pump =
  /* Runs for the life of the connection; a span per direction adds no diagnostic value. */
  Effect.fnUntraced(function* (
    reader: Socket.Reader,
    writer: Socket.Writer,
    backpressure: Effect.Effect<void> = Effect.void,
  ) {
    while (true) {
      yield* writer.writeAll(yield* reader.pull);
      yield* backpressure;
    }
  });

const handler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.upgrade?.toLowerCase() !== "websocket") {
    return HttpServerResponse.text("Bad Request", { status: 400 });
  }
  const url = requestUrl(request);
  const searchParams = Option.getOrUndefined(url)?.searchParams;
  const hostParam = searchParams?.get("host") ?? undefined;
  const portParam = searchParams?.get("port") ?? undefined;
  const targetParam = searchParams?.get("target") ?? undefined;
  const tunnel = yield* PreviewTunnel;
  const validated = yield* tunnel
    .validateTarget({
      ...(hostParam === undefined ? {} : { host: hostParam }),
      ...(portParam === undefined ? {} : { port: portParam }),
      ...(targetParam === undefined ? {} : { target: targetParam }),
    })
    .pipe(Effect.option);
  if (Option.isNone(validated)) {
    return HttpServerResponse.text("Bad Request", { status: 400 });
  }
  const session = yield* authenticateMediaRequest(AuthTerminalOperateScope);
  const sessions = yield* SessionStore.SessionStore;
  const connection = NodeHttpServerRequest.toIncomingMessage(request).socket;
  const servedPort = connection.localPort;
  return yield* Effect.gen(function* () {
    const turnedOff = yield* tunnel.watchTurnedOff;
    // Dialled before the upgrade so a dead port fails the handshake instead of an open socket.
    const upstream = yield* tunnel.connect({
      ...(hostParam === undefined && targetParam === undefined
        ? {}
        : { host: validated.value.host }),
      port: validated.value.port,
      servedPort,
    });
    const client = yield* request.upgrade;
    const clientReader = yield* client.reader;
    const clientWriter = yield* client.writer;
    // A tunnel is raw TCP into the host, so it closes with its session like the RPC socket.
    // So does switching the tunnel off.
    yield* Effect.raceFirst(
      Effect.raceFirst(
        pump(upstream.reader, clientWriter, drained(connection)),
        pump(clientReader, upstream.writer),
      ),
      Effect.raceFirst(
        sessions.awaitInvalidation(session.sessionId, session.proofKeyThumbprint),
        turnedOff,
      ),
    ).pipe(Effect.ignoreCause);
    return HttpServerResponse.empty();
  }).pipe(
    Effect.scoped,
    Effect.catchTags({
      PreviewTunnelInvalidTargetError: (error) =>
        Effect.succeed(HttpServerResponse.text(error.message, { status: 400 })),
      PreviewTunnelDisabledError: (error) =>
        Effect.succeed(
          HttpServerResponse.text(error.message, { status: 403, headers: DISABLED_HEADERS }),
        ),
      PreviewTunnelPortRefusedError: (error) =>
        Effect.succeed(
          HttpServerResponse.text(error.message, { status: 403, headers: PORT_REFUSED_HEADERS }),
        ),
      // Not 502: Cloudflare, in front of T3 Connect, swaps an origin 502 for its own page.
      PreviewTunnelConnectError: (error) =>
        Effect.succeed(
          HttpServerResponse.text(error.message, { status: 403, headers: PORT_REFUSED_HEADERS }),
        ),
    }),
  );
});

const PORT_REFUSED_HEADERS = { [PREVIEW_TUNNEL_PORT_REFUSED_HEADER]: "1" };
const DISABLED_HEADERS = { [PREVIEW_TUNNEL_DISABLED_HEADER]: "1" };

export const routeLayer = HttpRouter.add("GET", PREVIEW_TUNNEL_ROUTE, handler);
