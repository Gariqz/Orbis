import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as VerificationRunner from "./VerificationRunner.ts";

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(VerificationRunner.layer),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.fn("makeTempDir")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-verification-runner-",
  });
});

it.layer(layerTest)("VerificationRunner", (it) => {
  describe("runGates", () => {
    it.effect("runs enabled passing commands and skips disabled commands", () =>
      Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        const cwd = yield* makeTempDir();

        const result = yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "pass",
              label: "Echo pass",
              command: "node -e \"console.log('ok-stdout')\"",
              enabled: true,
            },
            {
              id: "disabled",
              label: "Disabled check",
              command: 'node -e "process.exit(1)"',
              enabled: false,
            },
            {
              id: "blank",
              label: "Blank check",
              command: "   ",
              enabled: true,
            },
          ],
        });

        expect(result.passed).toBe(true);
        expect(result.totalDurationMs).toBeGreaterThanOrEqual(0);
        expect(result.results).toHaveLength(3);

        expect(result.results[0]).toMatchObject({
          id: "pass",
          label: "Echo pass",
          status: "passed",
          exitCode: 0,
        });
        expect(result.results[0]?.durationMs).toBeGreaterThanOrEqual(0);
        expect(result.results[0]?.output).toContain("ok-stdout");

        expect(result.results[1]).toEqual({
          id: "disabled",
          label: "Disabled check",
          command: 'node -e "process.exit(1)"',
          status: "skipped",
          exitCode: null,
          durationMs: 0,
          output: "",
        });

        expect(result.results[2]).toEqual({
          id: "blank",
          label: "Blank check",
          command: "   ",
          status: "skipped",
          exitCode: null,
          durationMs: 0,
          output: "",
        });
      }),
    );

    it.effect("captures stderr and non-zero exit code when a command fails", () =>
      Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        const cwd = yield* makeTempDir();

        const result = yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "fail",
              label: "Failing gate",
              command: "node -e \"console.error('boom-stderr'); process.exit(2)\"",
              enabled: true,
            },
          ],
        });

        expect(result.passed).toBe(false);
        expect(result.results).toHaveLength(1);
        expect(result.results[0]).toMatchObject({
          id: "fail",
          label: "Failing gate",
          status: "failed",
          exitCode: 2,
        });
        expect(result.results[0]?.output).toContain("boom-stderr");
      }),
    );

    it.effect("marks a command as timed_out when it exceeds timeoutMs", () =>
      Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        const cwd = yield* makeTempDir();

        const result = yield* runner.runGates({
          cwd,
          timeoutMs: 1_000,
          commands: [
            {
              id: "slow",
              label: "Slow gate",
              command: 'node -e "setTimeout(() => {}, 10000)"',
              enabled: true,
            },
          ],
        });

        expect(result.passed).toBe(false);
        expect(result.results).toHaveLength(1);
        expect(result.results[0]).toMatchObject({
          id: "slow",
          label: "Slow gate",
          status: "timed_out",
        });
      }),
    );

    it.effect("fails with VerificationRunnerError for missing or non-directory cwd", () =>
      Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir();

        const missingCwd = path.join(cwd, "does-not-exist");
        const missingError = yield* runner
          .runGates({
            cwd: missingCwd,
            commands: [],
          })
          .pipe(Effect.flip);

        expect(missingError._tag).toBe("VerificationRunnerError");
        expect(missingError.message).toContain(missingCwd);

        const fileCwd = path.join(cwd, "not-a-dir.txt");
        yield* fileSystem.writeFileString(fileCwd, "hello");
        const notDirError = yield* runner
          .runGates({
            cwd: fileCwd,
            commands: [],
          })
          .pipe(Effect.flip);

        expect(notDirError._tag).toBe("VerificationRunnerError");
        expect(notDirError.message).toContain("not a directory");
      }),
    );
  });
});

it.layer(NodeServices.layer)("VerificationRunner http gates", (it) => {
  const runWithMockHttp = (
    handler: Parameters<typeof HttpClient.make>[0],
    commands: Parameters<
      VerificationRunner.VerificationRunner["Service"]["runGates"]
    >[0]["commands"],
    timeoutMs?: number,
  ) =>
    Effect.gen(function* () {
      const runner = yield* VerificationRunner.VerificationRunner;
      const cwd = yield* makeTempDir();
      return yield* runner.runGates({
        cwd,
        commands,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
    }).pipe(
      Effect.provide(
        VerificationRunner.layerWithoutHttpClient.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, HttpClient.make(handler))),
        ),
      ),
    );

  it.effect("passes when HTTP response returns 2xx by default", () =>
    Effect.gen(function* () {
      const result = yield* runWithMockHttp(
        (request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("<html>ok</html>", { status: 200 })),
          ),
        [
          {
            id: "app-health",
            label: "App health",
            command: "http://localhost:5733/health",
            enabled: true,
            kind: "http",
          },
        ],
      );

      expect(result.passed).toBe(true);
      expect(result.results).toHaveLength(1);
      expect(result.results[0]).toMatchObject({
        id: "app-health",
        label: "App health",
        status: "passed",
        exitCode: 200,
      });
      expect(result.results[0]?.durationMs).toBeGreaterThanOrEqual(0);
      expect(result.results[0]?.output).toContain("HTTP 200 http://localhost:5733/health");
      expect(result.results[0]?.output).toContain("15 chars");
    }),
  );

  it.effect("fails when HTTP status mismatches expectedStatus", () =>
    Effect.gen(function* () {
      const result = yield* runWithMockHttp(
        (request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response("Internal Server Error", { status: 500 }),
            ),
          ),
        [
          {
            id: "api-status",
            label: "API status",
            command: "http://localhost:5733/api",
            enabled: true,
            kind: "http",
            expectedStatus: 204,
          },
        ],
      );

      expect(result.passed).toBe(false);
      expect(result.results).toHaveLength(1);
      expect(result.results[0]).toMatchObject({
        id: "api-status",
        status: "failed",
        exitCode: 500,
      });
      expect(result.results[0]?.output).toContain("Expected HTTP 204, received HTTP 500");
      expect(result.results[0]?.output).toContain("Internal Server Error");
    }),
  );

  it.effect("fails when response body matches forbidText case-insensitively", () =>
    Effect.gen(function* () {
      const result = yield* runWithMockHttp(
        (request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response("<html>Fatal Application Error occurred</html>", { status: 200 }),
            ),
          ),
        [
          {
            id: "ui-check",
            label: "UI check",
            command: "https://example.test/app",
            enabled: true,
            kind: "http",
            expectedStatus: 200,
            forbidText: "application error",
          },
        ],
      );

      expect(result.passed).toBe(false);
      expect(result.results).toHaveLength(1);
      expect(result.results[0]).toMatchObject({
        id: "ui-check",
        status: "failed",
        exitCode: 200,
      });
      expect(result.results[0]?.output).toContain('matched forbidden text "application error"');
      expect(result.results[0]?.output).toContain("Fatal Application Error occurred");
    }),
  );

  it.effect("fails cleanly for invalid protocol or URL and HTTP transport errors", () =>
    Effect.gen(function* () {
      const result = yield* runWithMockHttp(
        (request) =>
          Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error("ECONNREFUSED"),
              }),
            }),
          ),
        [
          {
            id: "bad-url",
            label: "Bad URL",
            command: "not a url",
            enabled: true,
            kind: "http",
          },
          {
            id: "bad-protocol",
            label: "Bad protocol",
            command: "ftp://localhost:21/file",
            enabled: true,
            kind: "http",
          },
          {
            id: "conn-refused",
            label: "Connection refused",
            command: "http://localhost:5999",
            enabled: true,
            kind: "http",
          },
        ],
      );

      expect(result.passed).toBe(false);
      expect(result.results).toHaveLength(3);
      expect(result.results[0]).toMatchObject({
        id: "bad-url",
        status: "failed",
        exitCode: null,
      });
      expect(result.results[0]?.output).toContain("Invalid HTTP gate URL");

      expect(result.results[1]).toMatchObject({
        id: "bad-protocol",
        status: "failed",
        exitCode: null,
      });
      expect(result.results[1]?.output).toContain("Unsupported URL protocol");

      expect(result.results[2]).toMatchObject({
        id: "conn-refused",
        status: "failed",
        exitCode: null,
      });
      expect(result.results[2]?.output).toContain("HTTP request failed");
    }),
  );
});
