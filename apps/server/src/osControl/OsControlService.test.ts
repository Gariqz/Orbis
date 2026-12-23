import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { OsControlConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as OsControlService from "./OsControlService.ts";

const AuditRowSchema = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.NullOr(Schema.String),
  run_id: Schema.NullOr(Schema.String),
  step_index: Schema.Number,
  action: Schema.String,
  risk_tier: Schema.String,
  decision: Schema.String,
  target_summary: Schema.String,
  outcome: Schema.String,
  error_message: Schema.NullOr(Schema.String),
  source: Schema.String,
  created_at: Schema.String,
});
const decodeAuditRows = Schema.decodeUnknownEffect(Schema.Array(AuditRowSchema));

interface RecordedFetchRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

function makeMockFetch(
  handler?: (
    url: string,
    init: RequestInit | undefined,
    recorded: Array<RecordedFetchRequest>,
  ) => Response | Promise<Response>,
) {
  const requests: Array<RecordedFetchRequest> = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    if (init?.headers) {
      const h = new Headers(init.headers);
      h.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    }
    const body =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : "";
    requests.push({
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers,
      body,
    });
    if (handler) {
      return handler(url, init, requests);
    }
    return new Response(JSON.stringify({ ok: true, frontmost: { appName: "Notes" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchFn, requests };
}

function buildTestLayer(options?: {
  readonly osControl?: Partial<OsControlConfig>;
  readonly testOptions?: OsControlService.OsControlServiceTestOptions;
}) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest(
      options?.osControl !== undefined ? { osControl: options.osControl } : {},
    ),
    NodeServices.layer,
    EffectNodeCrypto.layer,
  );
  return OsControlService.makeLayerForTest(options?.testOptions).pipe(
    Layer.provideMerge(baseLayer),
  );
}

describe("OsControlService", () => {
  it.effect("refuses OS control when disabled by default and records audit row", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T03:00:00.000Z"));
      const testLayer = buildTestLayer();

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;
        const sql = yield* SqlClient.SqlClient;

        const result = yield* svc.execute({
          action: "get_frontmost_app",
          threadId: "thread-1",
          runId: "run-1",
          source: "mcp",
        });

        expect(result.ok).toBe(false);
        expect(result.outcome).toBe("denied");
        expect(result.decision).toBe("deny");
        expect(result.riskTier).toBe("read");
        expect(result.reason).toContain("disabled");

        const rows = yield* sql`SELECT * FROM os_control_audit_log`.pipe(
          Effect.flatMap(decodeAuditRows),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          thread_id: "thread-1",
          run_id: "run-1",
          step_index: 1,
          action: "get_frontmost_app",
          risk_tier: "read",
          decision: "deny",
          outcome: "denied",
          source: "mcp",
        });
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("blocks sensitive apps and secure fields", () =>
    Effect.gen(function* () {
      const { fetchFn, requests } = makeMockFetch();
      const testLayer = buildTestLayer({
        osControl: { enabled: true, autoApproveSafeMutations: true },
        testOptions: { fetch: fetchFn, port: 49_123, secret: "super-secret" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;

        const passwordManagerRes = yield* svc.execute({
          action: "open_app",
          appName: "1Password",
          runId: "run-sensitive",
        });
        expect(passwordManagerRes.ok).toBe(false);
        expect(passwordManagerRes.outcome).toBe("denied");
        expect(passwordManagerRes.reason).toContain("sensitive");

        const bankRes = yield* svc.execute({
          action: "open_url",
          url: "https://klikbca.com/login",
          runId: "run-sensitive",
        });
        expect(bankRes.ok).toBe(false);
        expect(bankRes.outcome).toBe("denied");

        const secureFieldRes = yield* svc.execute({
          action: "type_text",
          appName: "Safari",
          text: "my-secret-password",
          isSecureField: true,
          runId: "run-sensitive",
        });
        expect(secureFieldRes.ok).toBe(false);
        expect(secureFieldRes.outcome).toBe("denied");
        expect(secureFieldRes.reason).toContain("secure");

        expect(requests).toHaveLength(0);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("enforces the default 15-step per-run cap", () =>
    Effect.gen(function* () {
      const { fetchFn, requests } = makeMockFetch();
      const testLayer = buildTestLayer({
        osControl: { enabled: true },
        testOptions: { fetch: fetchFn, port: 49_124, secret: "cap-secret" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;

        for (let i = 1; i <= 15; i++) {
          const res = yield* svc.execute({
            action: "get_frontmost_app",
            runId: "run-cap",
          });
          expect(res.ok).toBe(true);
          expect(res.outcome).toBe("executed");
          expect(res.stepIndex).toBe(i);
        }

        const sixteenth = yield* svc.execute({
          action: "get_frontmost_app",
          runId: "run-cap",
        });
        expect(sixteenth.ok).toBe(false);
        expect(sixteenth.outcome).toBe("denied");
        expect(sixteenth.stepIndex).toBe(16);
        expect(sixteenth.reason).toContain("16/15");
        expect(requests).toHaveLength(15);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("enforces remote trigger gate and autoApproveSafeMutations terminal escalation", () =>
    Effect.gen(function* () {
      const { fetchFn, requests } = makeMockFetch();
      const blockedRemoteLayer = buildTestLayer({
        osControl: { enabled: true, allowRemoteTrigger: false },
        testOptions: { fetch: fetchFn, port: 49_125, secret: "sec-1" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;
        const remoteRes = yield* svc.execute({
          action: "get_frontmost_app",
          isRemote: true,
          runId: "run-remote-off",
        });
        expect(remoteRes.ok).toBe(false);
        expect(remoteRes.outcome).toBe("denied");
        expect(remoteRes.reason).toContain("Remote");
        expect(requests).toHaveLength(0);
      }).pipe(Effect.provide(blockedRemoteLayer));

      const autoApproveLayer = buildTestLayer({
        osControl: {
          enabled: true,
          allowRemoteTrigger: true,
          autoApproveSafeMutations: true,
        },
        testOptions: { fetch: fetchFn, port: 49_125, secret: "sec-1" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;
        const sql = yield* SqlClient.SqlClient;

        const safeMutation = yield* svc.execute({
          action: "type_text",
          appName: "Notes",
          text: "super-sensitive-note-secret",
          runId: "run-auto",
        });
        expect(safeMutation.ok).toBe(true);
        expect(safeMutation.outcome).toBe("executed");

        const terminalMutation = yield* svc.execute({
          action: "type_text",
          appName: "iTerm2",
          text: "rm -rf /",
          runId: "run-auto",
        });
        expect(terminalMutation.ok).toBe(false);
        expect(terminalMutation.outcome).toBe("needs_approval");
        expect(terminalMutation.decision).toBe("ask");
        expect(terminalMutation.reason).toContain("Terminal");

        const remoteMutation = yield* svc.execute({
          action: "click",
          appName: "Notes",
          x: 100,
          y: 200,
          isRemote: true,
          runId: "run-auto",
        });
        expect(remoteMutation.ok).toBe(false);
        expect(remoteMutation.outcome).toBe("needs_approval");

        const rows = yield* sql`SELECT * FROM os_control_audit_log ORDER BY step_index ASC`.pipe(
          Effect.flatMap(decodeAuditRows),
        );
        expect(rows).toHaveLength(3);
        expect(rows[0]!.target_summary).not.toContain("super-sensitive-note-secret");
        expect(rows[0]!.target_summary).toContain("len=27");
        expect(rows[1]!.outcome).toBe("needs_approval");
      }).pipe(Effect.provide(autoApproveLayer));
    }),
  );

  it.effect(
    "signs /execute requests with exact HMAC-SHA256 headers and handles unset executor",
    () =>
      Effect.gen(function* () {
        const secret = "hmac-test-secret-key";
        const port = 49_333;
        const { fetchFn, requests } = makeMockFetch();

        const connectedLayer = buildTestLayer({
          osControl: { enabled: true },
          testOptions: { fetch: fetchFn, port, secret },
        });

        yield* Effect.gen(function* () {
          yield* TestClock.setTime(1_735_000_123_456);
          const svc = yield* OsControlService.OsControlService;
          const res = yield* svc.execute({
            action: "open_app",
            appName: "Finder",
            runId: "run-hmac",
          });
          expect(res.ok).toBe(true);
          expect(res.outcome).toBe("executed");
          expect(requests).toHaveLength(1);

          const req = requests[0]!;
          expect(req.url).toBe(`http://127.0.0.1:${port}/execute`);
          expect(req.method).toBe("POST");
          expect(req.headers["x-orbis-os-timestamp"]).toBe("1735000123");

          const expectedSig = yield* Effect.promise(async () => {
            const key = await globalThis.crypto.subtle.importKey(
              "raw",
              new TextEncoder().encode(secret),
              { name: "HMAC", hash: "SHA-256" },
              false,
              ["sign"],
            );
            const sigBuffer = await globalThis.crypto.subtle.sign(
              "HMAC",
              key,
              new TextEncoder().encode(`1735000123\n${req.body}`),
            );
            return Array.from(new Uint8Array(sigBuffer))
              .map((b) => b.toString(16).padStart(2, "0"))
              .join("");
          });
          expect(req.headers["x-orbis-os-signature"]).toBe(expectedSig);
          expect(req.headers["x-orbis-timestamp"]).toBe("1735000123");
          expect(req.headers["x-orbis-signature"]).toBe(expectedSig);
        }).pipe(Effect.provide(connectedLayer));

        const disconnectedLayer = buildTestLayer({
          osControl: { enabled: true },
          testOptions: { env: {} },
        });

        yield* Effect.gen(function* () {
          const svc = yield* OsControlService.OsControlService;
          const sql = yield* SqlClient.SqlClient;

          const res = yield* svc.execute({
            action: "get_frontmost_app",
            runId: "run-disconnected",
          });
          expect(res.ok).toBe(false);
          expect(res.outcome).toBe("failed");
          expect(res.message).toBe("Desktop OS control executor is not connected.");

          const rows = yield* sql`SELECT * FROM os_control_audit_log`.pipe(
            Effect.flatMap(decodeAuditRows),
          );
          expect(rows).toHaveLength(1);
          expect(rows[0]!.outcome).toBe("failed");
        }).pipe(Effect.provide(disconnectedLayer));
      }),
  );

  it.effect("abortAll stops subsequent actions immediately and resetAbort restores execution", () =>
    Effect.gen(function* () {
      const { fetchFn, requests } = makeMockFetch();
      const testLayer = buildTestLayer({
        osControl: { enabled: true },
        testOptions: { fetch: fetchFn, port: 49_444, secret: "abort-secret" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;
        const sql = yield* SqlClient.SqlClient;

        const beforeAbort = yield* svc.execute({
          action: "get_frontmost_app",
          runId: "run-abort",
        });
        expect(beforeAbort.ok).toBe(true);

        const abortRes = yield* svc.abortAll();
        expect(abortRes.aborted).toBe(true);
        expect(yield* svc.isAborted()).toBe(true);

        const blockedAfterAbort = yield* svc.execute({
          action: "open_app",
          appName: "Notes",
          runId: "run-abort",
        });
        expect(blockedAfterAbort.ok).toBe(false);
        expect(blockedAfterAbort.outcome).toBe("aborted");

        const resetRes = yield* svc.resetAbort();
        expect(resetRes.aborted).toBe(false);
        expect(yield* svc.isAborted()).toBe(false);

        const afterReset = yield* svc.execute({
          action: "get_frontmost_app",
          runId: "run-abort",
        });
        expect(afterReset.ok).toBe(true);

        expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
          "/execute",
          "/abort",
          "/reset-abort",
          "/execute",
        ]);

        const rows = yield* sql`SELECT outcome FROM os_control_audit_log ORDER BY rowid ASC`.pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ outcome: Schema.String }))),
          ),
        );
        expect(rows.map((r) => r.outcome)).toEqual(["executed", "aborted", "executed"]);
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("validateVisionEndpoint enforces https or loopback http and blocks SSRF targets", () =>
    Effect.gen(function* () {
      const testLayer = buildTestLayer();

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;

        expect(yield* svc.validateVisionEndpoint("https://api.openai.com/v1/chat")).toBe(
          "https://api.openai.com/v1/chat",
        );
        expect(yield* svc.validateVisionEndpoint("http://127.0.0.1:11434/v1")).toBe(
          "http://127.0.0.1:11434/v1",
        );
        expect(yield* svc.validateVisionEndpoint("http://localhost:8080/vision")).toBe(
          "http://localhost:8080/vision",
        );
        expect(yield* svc.validateVisionEndpoint("http://[::1]:8080/vision")).toBe(
          "http://[::1]:8080/vision",
        );

        const invalidUrls = [
          "",
          "not-a-url",
          "http://example.com/v1",
          "https://169.254.169.254/latest/meta-data",
          "https://metadata.google.internal/computeMetadata/v1",
          "https://10.0.0.1/v1",
          "https://192.168.1.1/v1",
          "https://user:pass@api.example.com/v1",
          "file:///etc/passwd",
        ];

        for (const candidate of invalidUrls) {
          const exit = yield* Effect.exit(svc.validateVisionEndpoint(candidate));
          expect(exit._tag).toBe("Failure");
        }
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect(
    "forwards extraBlockedApps in signed /execute JSON and blocks SSRF open_url before executor",
    () =>
      Effect.gen(function* () {
        const { fetchFn, requests } = makeMockFetch();
        const testLayer = buildTestLayer({
          osControl: { enabled: true, blockedApps: ["1Password", "CorporateVault"] },
          testOptions: { fetch: fetchFn, port: 49_555, secret: "ssrf-secret" },
        });

        yield* Effect.gen(function* () {
          const svc = yield* OsControlService.OsControlService;

          const ssrfRes = yield* svc.execute({
            action: "open_url",
            url: "http://169.254.169.254/latest/meta-data/",
            runId: "run-ssrf",
          });
          expect(ssrfRes.ok).toBe(false);
          expect(ssrfRes.outcome).toBe("denied");
          expect(requests).toHaveLength(0);

          const openRes = yield* svc.execute({
            action: "open_app",
            appName: "Notes",
            runId: "run-ssrf",
          });
          expect(openRes.ok).toBe(true);
          expect(requests).toHaveLength(1);
          const sentPayload = JSON.parse(requests[0]!.body) as {
            extraBlockedApps?: Array<string>;
          };
          expect(sentPayload.extraBlockedApps).toEqual(["1Password", "CorporateVault"]);
        }).pipe(Effect.provide(testLayer));
      }),
  );

  it.effect("requires both allowPowerActions and confirmPowerAction for shutdown_device", () =>
    Effect.gen(function* () {
      const { fetchFn, requests } = makeMockFetch();
      const disabledLayer = buildTestLayer({
        osControl: {
          enabled: true,
          allowPowerActions: false,
          autoApproveSafeMutations: true,
        },
        testOptions: { fetch: fetchFn, port: 49_556, secret: "power-secret" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;
        const res = yield* svc.execute({
          action: "shutdown_device",
          confirmPowerAction: true,
          delaySeconds: 10,
          runId: "run-power-off",
        });
        expect(res.ok).toBe(false);
        expect(res.outcome).toBe("denied");
        expect(requests).toHaveLength(0);
      }).pipe(Effect.provide(disabledLayer));

      const enabledLayer = buildTestLayer({
        osControl: {
          enabled: true,
          allowPowerActions: true,
          autoApproveSafeMutations: true,
        },
        testOptions: { fetch: fetchFn, port: 49_556, secret: "power-secret" },
      });

      yield* Effect.gen(function* () {
        const svc = yield* OsControlService.OsControlService;
        const unconfirmed = yield* svc.execute({
          action: "shutdown_device",
          runId: "run-power-on",
        });
        expect(unconfirmed.ok).toBe(false);
        expect(unconfirmed.outcome).toBe("needs_approval");
        expect(unconfirmed.decision).toBe("ask");
        expect(requests).toHaveLength(0);

        const confirmed = yield* svc.execute({
          action: "shutdown_device",
          confirmPowerAction: true,
          delaySeconds: 15,
          runId: "run-power-on",
        });
        expect(confirmed.ok).toBe(true);
        expect(confirmed.outcome).toBe("executed");
        expect(requests).toHaveLength(1);
        expect(JSON.parse(requests[0]!.body)).toMatchObject({
          action: "shutdown_device",
          confirmPowerAction: true,
          delaySeconds: 15,
        });
      }).pipe(Effect.provide(enabledLayer));
    }),
  );

  it.effect(
    "checkAndAuditBrowseWeb blocks banking/private/loopback URLs and audits public URLs",
    () =>
      Effect.gen(function* () {
        const testLayer = buildTestLayer({
          osControl: { enabled: true },
        });

        yield* Effect.gen(function* () {
          const svc = yield* OsControlService.OsControlService;
          const sql = yield* SqlClient.SqlClient;

          const bankRes = yield* svc.checkAndAuditBrowseWeb({
            url: "https://klikbca.com/login?token=secret",
            threadId: "thread-browse",
            runId: "run-browse",
          });
          expect(bankRes.ok).toBe(false);
          expect(bankRes.outcome).toBe("denied");

          const loopbackRes = yield* svc.checkAndAuditBrowseWeb({
            url: "http://127.0.0.1:3000/local",
            threadId: "thread-browse",
            runId: "run-browse",
          });
          expect(loopbackRes.ok).toBe(false);
          expect(loopbackRes.outcome).toBe("denied");

          const privateRes = yield* svc.checkAndAuditBrowseWeb({
            url: "http://10.0.0.5/internal",
            threadId: "thread-browse",
            runId: "run-browse",
          });
          expect(privateRes.ok).toBe(false);
          expect(privateRes.outcome).toBe("denied");

          const publicRes = yield* svc.checkAndAuditBrowseWeb({
            url: "https://example.com/docs?api_key=should_not_appear",
            visible: true,
            threadId: "thread-browse",
            runId: "run-browse",
            source: "mcp",
          });
          expect(publicRes.ok).toBe(true);
          expect(publicRes.outcome).toBe("executed");
          expect(publicRes.decision).toBe("allow");

          const rows = yield* sql`SELECT * FROM os_control_audit_log ORDER BY rowid ASC`.pipe(
            Effect.flatMap(decodeAuditRows),
          );
          expect(rows).toHaveLength(4);
          expect(rows[3]).toMatchObject({
            action: "browse_web",
            outcome: "executed",
            decision: "allow",
            target_summary: "https://example.com/docs",
            source: "mcp",
          });
          expect(rows[3]!.target_summary).not.toContain("should_not_appear");
        }).pipe(Effect.provide(testLayer));
      }),
  );
});
