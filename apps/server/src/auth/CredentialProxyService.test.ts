// @effect-diagnostics globalFetchInEffect:off nodeBuiltinImport:off -- Exercises live loopback HTTP proxy requests, POSIX permissions, and subprocess askpass execution.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as CredentialProxyService from "./CredentialProxyService.ts";
import {
  acquireGitAskPassShim,
  createGitAskPassShim,
  validateLoopbackProxyUrl,
} from "./gitAskPassShim.ts";

function runAskPassProcess(
  executable: string,
  prompt: string,
  env: Readonly<Record<string, string>>,
): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      executable,
      [prompt],
      {
        env: {
          PATH: process.env.PATH ?? "",
          ...env,
        },
        timeout: 5_000,
      },
      (error, stdout, stderr) => {
        if (error && typeof (error as NodeJS.ErrnoException).code === "string") {
          reject(error);
          return;
        }
        const exitCode =
          error && typeof (error as { code?: unknown }).code === "number"
            ? (error as { code: number }).code
            : 0;
        resolve({ code: exitCode, stdout, stderr });
      },
    );
  });
}

function canConnectLoopbackPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = NodeNet.createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

const liveProxyLayer = Layer.mergeAll(NodeServices.layer, CredentialProxyService.layer);

describe("CredentialProxyService & gitAskPassShim", () => {
  it.live(
    "binds strictly to 127.0.0.1:0, issues leases without exposing secrets, and authenticates bearer tokens",
    () =>
      Effect.gen(function* () {
        const proxy = yield* CredentialProxyService.CredentialProxyService;
        assert.isNull(proxy.url);
        assert.isNull(proxy.port);

        const fakeSecret = "ghp_fake_orbis_secret_token_987654321";
        const lease = yield* proxy.issueLease({
          turnId: "turn-1",
          allowedHosts: ["GitHub.com", "gitlab.example.com."],
          username: "x-access-token",
          secret: fakeSecret,
        });

        assert.match(lease.proxyUrl, /^http:\/\/127\.0\.0\.1:\d+$/u);
        assert.strictEqual(lease.proxyUrl, proxy.url);
        assert.isNotNull(proxy.port);
        assert.isAbove(proxy.port!, 0);
        assert.deepStrictEqual(lease.allowedHosts, ["github.com", "gitlab.example.com"]);
        assert.isTrue(Buffer.from(lease.token, "base64url").length === 32);
        assert.notInclude(JSON.stringify(lease), fakeSecret);

        // Valid bearer + allowlisted host succeeds.
        const okResponse = yield* Effect.promise(() =>
          fetch(`${proxy.url}/git-credentials`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${lease.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ url: "https://x-access-token@github.com/org/repo.git" }),
          }),
        );
        assert.strictEqual(okResponse.status, 200);
        assert.strictEqual(okResponse.headers.get("cache-control"), "no-store");
        const okPayload = (yield* Effect.promise(() => okResponse.json())) as {
          username: string;
          secret: string;
        };
        assert.deepStrictEqual(okPayload, {
          username: "x-access-token",
          secret: fakeSecret,
        });

        // Missing, wrong-length, and equal-length mismatched bearer tokens are rejected.
        const missingAuth = yield* Effect.promise(() =>
          fetch(`${proxy.url}/git-credentials`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ url: "https://github.com/org/repo.git" }),
          }),
        );
        assert.strictEqual(missingAuth.status, 401);

        const shortAuth = yield* Effect.promise(() =>
          fetch(`${proxy.url}/git-credentials`, {
            method: "POST",
            headers: {
              authorization: "Bearer short",
              "content-type": "application/json",
            },
            body: JSON.stringify({ url: "https://github.com/org/repo.git" }),
          }),
        );
        assert.strictEqual(shortAuth.status, 401);

        const firstChar = lease.token[0] === "a" ? "b" : "a";
        const sameLengthWrongToken = `${firstChar}${lease.token.slice(1)}`;
        const wrongSameLenAuth = yield* Effect.promise(() =>
          fetch(`${proxy.url}/git-credentials`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${sameLengthWrongToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ url: "https://github.com/org/repo.git" }),
          }),
        );
        assert.strictEqual(wrongSameLenAuth.status, 401);
        const wrongText = yield* Effect.promise(() => wrongSameLenAuth.text());
        assert.notInclude(wrongText, fakeSecret);
        assert.notInclude(wrongText, lease.token);
      }).pipe(Effect.provide(liveProxyLayer)),
  );

  it.live("supports dynamic secret getters without leaking values on failure", () =>
    Effect.gen(function* () {
      const proxy = yield* CredentialProxyService.CredentialProxyService;
      let counter = 0;
      const lease = yield* proxy.issueLease({
        turnId: "turn-dynamic",
        allowedHosts: ["github.com"],
        getSecret: () => {
          counter += 1;
          return `dynamic-fake-token-${counter}`;
        },
      });

      const res = yield* Effect.promise(() =>
        fetch(`${proxy.url}/git-credentials`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${lease.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ protocol: "https", host: "github.com" }),
        }),
      );
      assert.strictEqual(res.status, 200);
      assert.deepStrictEqual(yield* Effect.promise(() => res.json()), {
        username: "x-access-token",
        secret: "dynamic-fake-token-1",
      });

      const failingLease = yield* proxy.issueLease({
        turnId: "turn-failing-getter",
        allowedHosts: ["github.com"],
        getSecret: () => {
          throw new Error("internal_secret_provider_boom_supersecret");
        },
      });
      const failRes = yield* Effect.promise(() =>
        fetch(`${proxy.url}/git-credentials`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${failingLease.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ url: "https://github.com/org/repo.git" }),
        }),
      );
      assert.strictEqual(failRes.status, 500);
      const failBody = yield* Effect.promise(() => failRes.text());
      assert.notInclude(failBody, "supersecret");
    }).pipe(Effect.provide(liveProxyLayer)),
  );

  it.effect("rejects expired leases when the clock advances past TTL", () =>
    Effect.gen(function* () {
      const proxy = yield* CredentialProxyService.CredentialProxyService;
      const lease = yield* proxy.issueLease({
        turnId: "turn-expiring",
        allowedHosts: ["github.com"],
        secret: "fake-expiring-token",
        ttlMs: 60_000,
      });
      // Keep a longer-lived lease active so the proxy stays bound when probing the expired lease.
      const keepAliveLease = yield* proxy.issueLease({
        turnId: "turn-keepalive",
        allowedHosts: ["github.com"],
        secret: "fake-keepalive-token",
        ttlMs: 120_000,
      });
      const boundPort = proxy.port!;
      assert.strictEqual(yield* proxy.activeLeaseCount(), 2);

      yield* TestClock.adjust(Duration.millis(60_000));
      assert.strictEqual(yield* proxy.activeLeaseCount(), 1);

      const expiredResponse = yield* Effect.promise(() =>
        fetch(`${lease.proxyUrl}/git-credentials`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${lease.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ url: "https://github.com/org/repo.git" }),
        }),
      );
      assert.strictEqual(expiredResponse.status, 401);

      // Once the final lease expires and is pruned, the loopback listener closes.
      yield* TestClock.adjust(Duration.millis(60_000));
      assert.strictEqual(yield* proxy.activeLeaseCount(), 0);
      assert.isNull(proxy.url);
      assert.isNull(proxy.port);
      assert.isTrue(keepAliveLease.proxyUrl.endsWith(`:${boundPort}`));
    }).pipe(Effect.provide(CredentialProxyService.layer)),
  );

  it.live(
    "rejects invalid lease inputs, non-allowlisted hosts, non-HTTPS targets, SSRF metadata hosts, control chars, and oversized bodies",
    () =>
      Effect.gen(function* () {
        const proxy = yield* CredentialProxyService.CredentialProxyService;

        // Reject empty, wildcard, IP-literal, loopback, and metadata host entries in issueLease.
        for (const badHosts of [
          [],
          ["*.github.com"],
          ["*"],
          ["169.254.169.254"],
          ["127.0.0.1"],
          ["localhost"],
          ["metadata.google.internal"],
          ["[::1]"],
          ["[::ffff:169.254.169.254]"],
          ["2852039166"],
          ["github.com:443"],
          ["https://github.com"],
          ["github.com\n"],
        ]) {
          const result = yield* Effect.exit(
            proxy.issueLease({
              turnId: "turn-bad-host",
              allowedHosts: badHosts,
              secret: "fake-token",
            }),
          );
          assert.strictEqual(result._tag, "Failure");
        }

        const lease = yield* proxy.issueLease({
          turnId: "turn-validation",
          allowedHosts: ["github.com"],
          secret: "fake-validation-token",
        });

        // Non-allowlisted exact host checks (including subdomains & lookalikes).
        for (const forbiddenUrl of [
          "https://gitlab.com/org/repo.git",
          "https://sub.github.com/org/repo.git",
          "https://evil-github.com/org/repo.git",
          "https://169.254.169.254/latest/meta-data/",
          "https://[::ffff:169.254.169.254]/latest/meta-data/",
          "https://metadata.google.internal/computeMetadata/v1/",
          "https://127.0.0.1/repo.git",
          "https://localhost/repo.git",
          "https://10.0.0.1/repo.git",
        ]) {
          const res = yield* Effect.promise(() =>
            fetch(`${proxy.url}/git-credentials`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${lease.token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ url: forbiddenUrl }),
            }),
          );
          assert.strictEqual(res.status, 403, `Expected 403 for ${forbiddenUrl}`);
        }

        // Non-HTTPS targets and control characters rejected with 400.
        for (const badBody of [
          JSON.stringify({ url: "http://github.com/org/repo.git" }),
          JSON.stringify({ url: "ssh://git@github.com/org/repo.git" }),
          JSON.stringify({ url: "file:///etc/passwd" }),
          JSON.stringify({ host: "github.com", protocol: "http" }),
          JSON.stringify({ host: "github.com" }),
          JSON.stringify({ url: "https://github.com/org\n/repo.git" }),
          `{"url":"https://github.com/org/repo.git"}\u0000`,
        ]) {
          const res = yield* Effect.promise(() =>
            fetch(`${proxy.url}/git-credentials`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${lease.token}`,
                "content-type": "application/json",
              },
              body: badBody,
            }),
          );
          assert.strictEqual(res.status, 400, `Expected 400 for body ${badBody}`);
        }

        // Oversized body (> 64 KiB) rejected with 413.
        const oversizedPayload = JSON.stringify({
          url: "https://github.com/org/repo.git",
          padding: "x".repeat(70 * 1024),
        });
        const oversizedRes = yield* Effect.promise(() =>
          fetch(`${proxy.url}/git-credentials`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${lease.token}`,
              "content-type": "application/json",
            },
            body: oversizedPayload,
          }),
        );
        assert.strictEqual(oversizedRes.status, 413);
      }).pipe(Effect.provide(liveProxyLayer)),
  );

  it.live("revokes leases via revokeTurn and /revoke without affecting other turns", () =>
    Effect.gen(function* () {
      const proxy = yield* CredentialProxyService.CredentialProxyService;

      const leaseA1 = yield* proxy.issueLease({
        turnId: "turn-a",
        allowedHosts: ["github.com"],
        secret: "fake-a1",
      });
      const leaseA2 = yield* proxy.issueLease({
        turnId: "turn-a",
        allowedHosts: ["gitlab.com"],
        secret: "fake-a2",
      });
      const leaseB = yield* proxy.issueLease({
        turnId: "turn-b",
        allowedHosts: ["github.com"],
        secret: "fake-b",
      });

      assert.strictEqual(yield* proxy.activeLeaseCount(), 3);
      assert.strictEqual(yield* proxy.revokeTurn("turn-a"), 2);
      assert.strictEqual(yield* proxy.activeLeaseCount(), 1);

      // Revoked turn-a leases fail immediately.
      for (const token of [leaseA1.token, leaseA2.token]) {
        const res = yield* Effect.promise(() =>
          fetch(`${proxy.url}/git-credentials`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ url: "https://github.com/org/repo.git" }),
          }),
        );
        assert.strictEqual(res.status, 401);
      }

      // Lease B cannot revoke another leaseId.
      const crossRevoke = yield* Effect.promise(() =>
        fetch(`${proxy.url}/revoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${leaseB.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ leaseId: leaseA1.leaseId }),
        }),
      );
      assert.strictEqual(crossRevoke.status, 403);

      // Lease B can still authenticate, then self-revokes via /revoke.
      const stillValid = yield* Effect.promise(() =>
        fetch(`${proxy.url}/git-credentials`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${leaseB.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ url: "https://github.com/org/repo.git" }),
        }),
      );
      assert.strictEqual(stillValid.status, 200);

      const selfRevokeUrl = proxy.url!;
      const selfRevokePort = proxy.port!;
      const selfRevoke = yield* Effect.promise(() =>
        fetch(`${selfRevokeUrl}/revoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${leaseB.token}`,
          },
        }),
      );
      assert.strictEqual(selfRevoke.status, 200);
      assert.strictEqual(yield* proxy.activeLeaseCount(), 0);
      assert.isNull(proxy.url);
      assert.isNull(proxy.port);
      assert.isFalse(yield* Effect.promise(() => canConnectLoopbackPort(selfRevokePort)));
    }).pipe(Effect.provide(liveProxyLayer)),
  );

  it.live("auto-revokes leases and closes the HTTP server when its Scope exits", () =>
    Effect.gen(function* () {
      let capturedPort = 0;

      yield* Effect.scoped(
        Effect.gen(function* () {
          const proxy = yield* CredentialProxyService.CredentialProxyService;
          assert.isNull(proxy.port);
          assert.isNull(proxy.url);
          yield* proxy.issueLease({
            turnId: "turn-scope",
            allowedHosts: ["github.com"],
            secret: "fake-scope-secret",
          });
          capturedPort = proxy.port!;
          assert.isTrue(yield* Effect.promise(() => canConnectLoopbackPort(capturedPort)));
        }).pipe(Effect.provide(CredentialProxyService.layer)),
      );

      assert.isAbove(capturedPort, 0);
      assert.isFalse(yield* Effect.promise(() => canConnectLoopbackPort(capturedPort)));
    }),
  );

  it.live(
    "does not bind a TCP port on layer initialization, shares a single listener across concurrent issueLease calls, and closes when all leases are revoked",
    () =>
      Effect.gen(function* () {
        const proxy = yield* CredentialProxyService.CredentialProxyService;
        assert.isNull(proxy.url);
        assert.isNull(proxy.port);
        assert.isNull(yield* proxy.getProxyUrl());

        // Concurrent issueLease calls share one bound loopback listener via single-flight lock.
        const [lease1, lease2] = yield* Effect.all(
          [
            proxy.issueLease({
              turnId: "turn-concurrent",
              allowedHosts: ["github.com"],
              secret: "fake-concurrent-1",
            }),
            proxy.issueLease({
              turnId: "turn-concurrent",
              allowedHosts: ["gitlab.com"],
              secret: "fake-concurrent-2",
            }),
          ],
          { concurrency: "unbounded" },
        );

        assert.strictEqual(lease1.proxyUrl, lease2.proxyUrl);
        const boundPort = proxy.port!;
        assert.isAbove(boundPort, 0);
        assert.isTrue(yield* Effect.promise(() => canConnectLoopbackPort(boundPort)));

        // Revoking one lease keeps the listener bound for the remaining lease.
        assert.isTrue(yield* proxy.revokeLease(lease1.leaseId));
        assert.strictEqual(proxy.port, boundPort);
        assert.isTrue(yield* Effect.promise(() => canConnectLoopbackPort(boundPort)));

        // Revoking the final lease closes the TCP listener cleanly.
        assert.isTrue(yield* proxy.revokeLease(lease2.leaseId));
        assert.isNull(proxy.url);
        assert.isNull(proxy.port);
        assert.isNull(yield* proxy.getProxyUrl());
        assert.isFalse(yield* Effect.promise(() => canConnectLoopbackPort(boundPort)));

        // Subsequent issueLease rebinds cleanly on demand.
        const lease3 = yield* proxy.issueLease({
          turnId: "turn-rebind",
          allowedHosts: ["github.com"],
          secret: "fake-rebind",
        });
        assert.isNotNull(proxy.port);
        assert.strictEqual(lease3.proxyUrl, proxy.url);
        assert.isTrue(yield* Effect.promise(() => canConnectLoopbackPort(proxy.port!)));
      }).pipe(Effect.provide(liveProxyLayer)),
  );

  it.live(
    "validates loopback proxy URLs, builds POSIX/Windows shims without secrets, and executes end-to-end against the proxy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;

        // Reject non-loopback or malformed proxy URLs.
        for (const badUrl of [
          "",
          "http://localhost:8080",
          "http://0.0.0.0:8080",
          "https://127.0.0.1:8080",
          "http://169.254.169.254:80",
          "http://127.0.0.1:8080/extra",
          "http://user@127.0.0.1:8080",
          "http://127.0.0.1",
          "http://127.0.0.1:99999",
        ]) {
          const result = yield* Effect.exit(validateLoopbackProxyUrl(badUrl));
          assert.strictEqual(result._tag, "Failure", `Expected failure for ${badUrl}`);
        }

        // Windows launcher generation check (in temp dir, cleaned up automatically).
        const windowsShim = yield* createGitAskPassShim({
          proxyUrl: "http://127.0.0.1:43210",
          leaseToken: "lease-token-win",
        }).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.ExecutablePath, "C:\\Program Files\\nodejs\\node.exe"),
          Effect.provideService(HostProcess.IsExecutable, false),
        );
        assert.isTrue(windowsShim.shimPath.endsWith("\\git-askpass.cmd"));
        assert.strictEqual(windowsShim.env.GIT_ASKPASS, windowsShim.shimPath);
        assert.strictEqual(windowsShim.env.GIT_TERMINAL_PROMPT, "0");
        assert.include(
          yield* fs.readFileString(windowsShim.shimPath),
          '"C:\\Program Files\\nodejs\\node.exe"',
        );
        yield* windowsShim.cleanup();
        assert.isFalse(yield* fs.exists(windowsShim.directory));

        // Live end-to-end POSIX execution through CredentialProxyService + acquireGitAskPassShim.
        const proxy = yield* CredentialProxyService.CredentialProxyService;
        const fakeToken = "fake-orbis-e2e-git-token-xyz";
        const lease = yield* proxy.issueLease({
          turnId: "turn-e2e",
          allowedHosts: ["github.com"],
          username: "x-access-token",
          secret: fakeToken,
        });

        let shimDir = "";
        yield* Effect.scoped(
          Effect.gen(function* () {
            const shim = yield* acquireGitAskPassShim({
              proxyUrl: lease.proxyUrl,
              leaseToken: lease.token,
            });
            shimDir = shim.directory;

            assert.strictEqual(shim.env.GIT_TERMINAL_PROMPT, "0");
            assert.strictEqual(shim.env.ORBIS_CRED_PROXY_URL, lease.proxyUrl);
            assert.strictEqual(shim.env.ORBIS_CRED_PROXY_LEASE_TOKEN, lease.token);
            assert.notInclude(JSON.stringify(shim.env), fakeToken);

            if ((yield* HostProcess.Platform) !== "win32") {
              const stat = yield* fs.stat(shim.shimPath);
              assert.strictEqual(stat.mode & 0o777, 0o700);
            }

            const scriptDiskContents = yield* fs.readFileString(shim.scriptPath);
            const shimDiskContents = yield* fs.readFileString(shim.shimPath);
            assert.notInclude(scriptDiskContents, fakeToken);
            assert.notInclude(shimDiskContents, fakeToken);

            // Username prompt
            const userResult = yield* Effect.promise(() =>
              runAskPassProcess(
                shim.env.GIT_ASKPASS,
                "Username for 'https://github.com': ",
                shim.env,
              ),
            );
            assert.strictEqual(userResult.code, 0);
            assert.strictEqual(userResult.stdout, "x-access-token\n");

            // Password prompt
            const passResult = yield* Effect.promise(() =>
              runAskPassProcess(
                shim.env.GIT_ASKPASS,
                "Password for 'https://x-access-token@github.com': ",
                shim.env,
              ),
            );
            assert.strictEqual(passResult.code, 0);
            assert.strictEqual(passResult.stdout, `${fakeToken}\n`);

            // Non-allowlisted host fails closed without leaking token
            const deniedResult = yield* Effect.promise(() =>
              runAskPassProcess(
                shim.env.GIT_ASKPASS,
                "Password for 'https://gitlab.com/org/repo.git': ",
                shim.env,
              ),
            );
            assert.notStrictEqual(deniedResult.code, 0);
            assert.strictEqual(deniedResult.stdout, "");
            assert.notInclude(deniedResult.stderr, fakeToken);
            assert.notInclude(deniedResult.stderr, lease.token);

            // Non-HTTPS prompt fails closed
            const httpResult = yield* Effect.promise(() =>
              runAskPassProcess(
                shim.env.GIT_ASKPASS,
                "Password for 'http://github.com/org/repo.git': ",
                shim.env,
              ),
            );
            assert.notStrictEqual(httpResult.code, 0);
            assert.strictEqual(httpResult.stdout, "");

            // Revoking turn immediately blocks subsequent askpass calls
            yield* proxy.revokeTurn("turn-e2e");
            const revokedResult = yield* Effect.promise(() =>
              runAskPassProcess(
                shim.env.GIT_ASKPASS,
                "Password for 'https://github.com/org/repo.git': ",
                shim.env,
              ),
            );
            assert.notStrictEqual(revokedResult.code, 0);
            assert.strictEqual(revokedResult.stdout, "");
          }),
        );

        assert.isFalse(yield* fs.exists(shimDir));
      }).pipe(Effect.provide(liveProxyLayer)),
  );
});
