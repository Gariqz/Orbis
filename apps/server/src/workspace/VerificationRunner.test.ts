import * as NodeServices from "@effect/platform-node/NodeServices";
import { encodeRgbaPng } from "@t3tools/shared/visualDiff";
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

function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
    rgba[i + 3] = 255;
  }
  return encodeRgbaPng(width, height, rgba);
}

it.layer(layerTest)("VerificationRunner visual gates", (it) => {
  it.effect("auto-creates missing baseline when updateBaseline is omitted and passes", () =>
    Effect.gen(function* () {
      const runner = yield* VerificationRunner.VerificationRunner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir();

      const actualRel = ".orbis/actual/home.png";
      const baselineRel = ".orbis/baselines/home.png";
      const actualAbs = path.join(cwd, actualRel);
      const baselineAbs = path.join(cwd, baselineRel);

      const png = makeSolidPng(4, 4, 10, 20, 30);
      yield* fileSystem.makeDirectory(path.dirname(actualAbs), { recursive: true });
      yield* fileSystem.writeFile(actualAbs, png);

      const result = yield* runner.runGates({
        cwd,
        commands: [
          {
            id: "visual-home",
            label: "Visual home diff",
            command: actualRel,
            baselinePath: baselineRel,
            maxDiffPercent: 1,
            kind: "visual",
            enabled: true,
          },
        ],
      });

      expect(result.passed).toBe(true);
      expect(result.results[0]).toMatchObject({
        id: "visual-home",
        status: "passed",
        exitCode: 0,
      });
      expect(result.results[0]?.output).toBe(`Created visual baseline ${baselineRel} (4x4)`);
      expect(yield* fileSystem.exists(baselineAbs)).toBe(true);
      const writtenBaseline = yield* fileSystem.readFile(baselineAbs);
      expect(Array.from(writtenBaseline)).toEqual(Array.from(png));
    }),
  );

  it.effect("fails when baseline is missing and updateBaseline is false", () =>
    Effect.gen(function* () {
      const runner = yield* VerificationRunner.VerificationRunner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir();

      const actualRel = "actual.png";
      const baselineRel = "baseline.png";
      yield* fileSystem.writeFile(path.join(cwd, actualRel), makeSolidPng(2, 2, 0, 0, 0));

      const result = yield* runner.runGates({
        cwd,
        commands: [
          {
            id: "visual-strict",
            label: "Visual strict",
            command: actualRel,
            baselinePath: baselineRel,
            kind: "visual",
            updateBaseline: false,
            enabled: true,
          },
        ],
      });

      expect(result.passed).toBe(false);
      expect(result.results[0]).toMatchObject({
        id: "visual-strict",
        status: "failed",
        exitCode: null,
      });
      expect(result.results[0]?.output).toBe(`Visual baseline not found at ${baselineRel}`);
    }),
  );

  it.effect(
    "passes within maxDiffPercent, fails above it, and overwrites when updateBaseline is true",
    () =>
      Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir();

        const actualRel = "actual.png";
        const baselineRel = "baseline.png";
        const baselineRgba = new Uint8Array(4 * 4 * 4).fill(255);
        const baselinePng = encodeRgbaPng(4, 4, baselineRgba);

        // 1 of 16 pixels changed = 6.25%
        const actualRgba = baselineRgba.slice();
        actualRgba[0] = 0;
        const actualPng = encodeRgbaPng(4, 4, actualRgba);

        yield* fileSystem.writeFile(path.join(cwd, baselineRel), baselinePng);
        yield* fileSystem.writeFile(path.join(cwd, actualRel), actualPng);

        // Fail at 5%
        const failed = yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "visual-fail",
              label: "Visual fail",
              command: actualRel,
              baselinePath: baselineRel,
              maxDiffPercent: 5,
              kind: "visual",
              enabled: true,
            },
          ],
        });
        expect(failed.passed).toBe(false);
        expect(failed.results[0]).toMatchObject({
          status: "failed",
          exitCode: 1,
        });
        expect(failed.results[0]?.output).toContain("1/16 pixels, 6.25%, max 5%, 4x4");

        // Pass at 10%
        const passed = yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "visual-pass",
              label: "Visual pass",
              command: actualRel,
              baselinePath: baselineRel,
              maxDiffPercent: 10,
              kind: "visual",
              enabled: true,
            },
          ],
        });
        expect(passed.passed).toBe(true);
        expect(passed.results[0]).toMatchObject({
          status: "passed",
          exitCode: 0,
        });

        // Override baseline when updateBaseline is true and diff fails
        const updated = yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "visual-update",
              label: "Visual update",
              command: actualRel,
              baselinePath: baselineRel,
              maxDiffPercent: 1,
              updateBaseline: true,
              kind: "visual",
              enabled: true,
            },
          ],
        });
        expect(updated.passed).toBe(true);
        expect(updated.results[0]).toMatchObject({
          status: "passed",
          exitCode: 0,
        });
        expect(updated.results[0]?.output).toBe(
          `Updated visual baseline ${baselineRel} (previous diff 6.25%)`,
        );
        const overwritten = yield* fileSystem.readFile(path.join(cwd, baselineRel));
        expect(Array.from(overwritten)).toEqual(Array.from(actualPng));
      }),
  );

  it.effect("rejects empty baselinePath and path traversal outside cwd", () =>
    Effect.gen(function* () {
      const runner = yield* VerificationRunner.VerificationRunner;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir();

      yield* fileSystem.writeFile(path.join(cwd, "actual.png"), makeSolidPng(2, 2, 1, 2, 3));

      const result = yield* runner.runGates({
        cwd,
        commands: [
          {
            id: "empty-baseline",
            label: "Empty baseline",
            command: "actual.png",
            baselinePath: "   ",
            kind: "visual",
            enabled: true,
          },
          {
            id: "escape-actual",
            label: "Escape actual",
            command: "../outside.png",
            baselinePath: "baseline.png",
            kind: "visual",
            enabled: true,
          },
          {
            id: "escape-baseline",
            label: "Escape baseline",
            command: "actual.png",
            baselinePath: "../outside-baseline.png",
            kind: "visual",
            enabled: true,
          },
          {
            id: "abs-outside",
            label: "Absolute outside",
            command: "actual.png",
            baselinePath: "/tmp/outside-baseline.png",
            kind: "visual",
            enabled: true,
          },
        ],
      });

      expect(result.passed).toBe(false);
      expect(result.results).toHaveLength(4);
      expect(result.results[0]?.status).toBe("failed");
      expect(result.results[0]?.output).toContain("non-empty baselinePath");
      expect(result.results[1]?.status).toBe("failed");
      expect(result.results[1]?.output).toContain("inside workspace cwd");
      expect(result.results[2]?.status).toBe("failed");
      expect(result.results[2]?.output).toContain("inside workspace cwd");
      expect(result.results[3]?.status).toBe("failed");
      expect(result.results[3]?.output).toContain("inside workspace cwd");
    }),
  );
});
