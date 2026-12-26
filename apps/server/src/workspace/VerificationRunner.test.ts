import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { decodePngRgba, encodeRgbaPng } from "@t3tools/shared/visualDiff";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSettings from "../serverSettings.ts";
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

function makeNoisyPng(width: number, height: number, mutateFirstPixel: boolean): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  let state = 0x12345678;
  for (let i = 0; i < rgba.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    rgba[i] = (state >>> 24) & 0xff;
    rgba[i + 1] = (state >>> 16) & 0xff;
    rgba[i + 2] = (state >>> 8) & 0xff;
    rgba[i + 3] = 255;
  }
  if (mutateFirstPixel) {
    rgba[0] = (rgba[0]! + 128) & 0xff;
  }
  return encodeRgbaPng(width, height, rgba);
}

it.layer(NodeServices.layer)("VerificationRunner visual capture and diff overlay", (it) => {
  it.effect(
    "captures screenshot from captureUrl, writes actual PNG, and auto-creates baseline",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir();
        const capturedPng = makeSolidPng(8, 6, 12, 34, 56);
        const calls: Array<{ url: string; width: number; height: number; timeoutMs: number }> = [];

        const capturer: VerificationRunner.CaptureVisualScreenshotFn = (input) => {
          calls.push(input);
          return Effect.succeed(capturedPng);
        };

        const result = yield* Effect.gen(function* () {
          const runner = yield* VerificationRunner.VerificationRunner;
          return yield* runner.runGates({
            cwd,
            timeoutMs: 15_000,
            commands: [
              {
                id: "visual-capture",
                label: "Visual capture",
                command: ".orbis/actual/usage.png",
                baselinePath: ".orbis/baselines/usage.png",
                captureUrl: "http://localhost:5733/usage",
                viewportWidth: 1440,
                viewportHeight: 900,
                kind: "visual",
                enabled: true,
              },
            ],
          });
        }).pipe(Effect.provide(VerificationRunner.makeLayerWithVisualCapturer(capturer)));

        expect(calls).toEqual([
          {
            url: "http://localhost:5733/usage",
            width: 1440,
            height: 900,
            timeoutMs: 15_000,
          },
        ]);
        expect(result.passed).toBe(true);
        expect(result.results[0]).toMatchObject({
          id: "visual-capture",
          status: "passed",
          exitCode: 0,
        });
        expect(result.results[0]?.output).toBe(
          "Created visual baseline .orbis/baselines/usage.png (8x6)",
        );

        const writtenActual = yield* fileSystem.readFile(path.join(cwd, ".orbis/actual/usage.png"));
        const writtenBaseline = yield* fileSystem.readFile(
          path.join(cwd, ".orbis/baselines/usage.png"),
        );
        expect(Array.from(writtenActual)).toEqual(Array.from(capturedPng));
        expect(Array.from(writtenBaseline)).toEqual(Array.from(capturedPng));
      }),
  );

  it.effect(
    "writes .diff.png overlay and attaches diffImagePath + diffImageDataUrl on failure",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir();

        const baselineRel = ".orbis/baselines/home.png";
        const actualRel = ".orbis/actual/home.png";
        const baselinePng = makeSolidPng(4, 4, 100, 100, 100);
        const actualRgba = new Uint8Array(4 * 4 * 4);
        for (let i = 0; i < actualRgba.length; i += 4) {
          actualRgba[i] = 100;
          actualRgba[i + 1] = 100;
          actualRgba[i + 2] = 100;
          actualRgba[i + 3] = 255;
        }
        actualRgba[0] = 240;
        const actualPng = encodeRgbaPng(4, 4, actualRgba);

        yield* fileSystem.makeDirectory(path.join(cwd, ".orbis/baselines"), { recursive: true });
        yield* fileSystem.writeFile(path.join(cwd, baselineRel), baselinePng);

        const capturer: VerificationRunner.CaptureVisualScreenshotFn = () =>
          Effect.succeed(actualPng);

        const result = yield* Effect.gen(function* () {
          const runner = yield* VerificationRunner.VerificationRunner;
          return yield* runner.runGates({
            cwd,
            commands: [
              {
                id: "visual-diff",
                label: "Visual diff",
                command: actualRel,
                baselinePath: baselineRel,
                captureUrl: "https://example.test/home",
                maxDiffPercent: 0,
                kind: "visual",
                enabled: true,
              },
            ],
          });
        }).pipe(Effect.provide(VerificationRunner.makeLayerWithVisualCapturer(capturer)));

        expect(result.passed).toBe(false);
        const gateResult = result.results[0];
        expect(gateResult?.status).toBe("failed");
        expect(gateResult?.exitCode).toBe(1);
        expect(gateResult?.diffImagePath).toBe(".orbis/baselines/home.diff.png");
        expect(gateResult?.diffImageDataUrl?.startsWith("data:image/png;base64,")).toBe(true);

        const diffFileBytes = yield* fileSystem.readFile(
          path.join(cwd, ".orbis/baselines/home.diff.png"),
        );
        const decodedOverlay = decodePngRgba(diffFileBytes);
        expect(decodedOverlay.width).toBe(4);
        expect(decodedOverlay.height).toBe(4);
        expect(Array.from(decodedOverlay.rgba.subarray(0, 4))).toEqual([255, 45, 115, 255]);
      }),
  );

  it.effect("keeps diffImagePath and omits diffImageDataUrl when overlay exceeds 150 KiB", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir();

      const baselineRel = "large-base.png";
      const actualRel = "large-actual.png";
      const baselinePng = makeNoisyPng(550, 550, false);
      const actualPng = makeNoisyPng(550, 550, true);

      yield* fileSystem.writeFile(path.join(cwd, baselineRel), baselinePng);
      yield* fileSystem.writeFile(path.join(cwd, actualRel), actualPng);

      const result = yield* Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        return yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "visual-large",
              label: "Visual large",
              command: actualRel,
              baselinePath: baselineRel,
              maxDiffPercent: 0,
              kind: "visual",
              enabled: true,
            },
          ],
        });
      }).pipe(Effect.provide(VerificationRunner.layer));

      expect(result.passed).toBe(false);
      const gateResult = result.results[0];
      expect(gateResult?.status).toBe("failed");
      expect(gateResult?.diffImagePath).toBe("large-base.diff.png");
      expect(gateResult?.diffImageDataUrl).toBeUndefined();

      const diffBytes = yield* fileSystem.readFile(path.join(cwd, "large-base.diff.png"));
      expect(diffBytes.byteLength).toBeGreaterThan(150 * 1024);
    }),
  );

  it.effect("rejects invalid captureUrl and formats capturer errors cleanly", () =>
    Effect.gen(function* () {
      const cwd = yield* makeTempDir();
      let called = false;
      const failingCapturer: VerificationRunner.CaptureVisualScreenshotFn = () => {
        called = true;
        return Effect.fail(
          "Playwright Chromium capture failed (Executable doesn't exist). Install Playwright Chromium or provide a pre-captured PNG path.",
        );
      };

      const result = yield* Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        return yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "bad-capture-url",
              label: "Bad capture URL",
              command: "actual.png",
              baselinePath: "baseline.png",
              captureUrl: "file:///etc/passwd",
              kind: "visual",
              enabled: true,
            },
            {
              id: "malformed-capture-url",
              label: "Malformed capture URL",
              command: "actual.png",
              baselinePath: "baseline.png",
              captureUrl: "not a url",
              kind: "visual",
              enabled: true,
            },
            {
              id: "capturer-failure",
              label: "Capturer failure",
              command: "actual.png",
              baselinePath: "baseline.png",
              captureUrl: "http://localhost:5733/usage",
              kind: "visual",
              enabled: true,
            },
          ],
        });
      }).pipe(Effect.provide(VerificationRunner.makeLayerWithVisualCapturer(failingCapturer)));

      expect(called).toBe(true);
      expect(result.passed).toBe(false);
      expect(result.results[0]?.status).toBe("failed");
      expect(result.results[0]?.output).toContain("Unsupported URL protocol");
      expect(result.results[1]?.status).toBe("failed");
      expect(result.results[1]?.output).toContain("Invalid visual capture URL");
      expect(result.results[2]?.status).toBe("failed");
      expect(result.results[2]?.output).toContain("Playwright Chromium capture failed");
      expect(result.results[2]?.output).toContain("Install Playwright Chromium");
    }),
  );
});

it.layer(NodeServices.layer)("VerificationRunner autonomy policy and symlink confinement", (it) => {
  it.effect(
    "enforces blockPrivateNetworkHttp and metadata blocking on HTTP and visual capture gates",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir();
        let httpCalls = 0;
        let visualCalls = 0;

        const mockHttp = HttpClient.make((request) => {
          httpCalls += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("ok", { status: 200 })),
          );
        });
        const capturer: VerificationRunner.CaptureVisualScreenshotFn = () => {
          visualCalls += 1;
          return Effect.succeed(makeSolidPng(2, 2, 1, 2, 3));
        };

        const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
          autonomyPolicy: {
            enabled: true,
            blockPrivateNetworkHttp: true,
          },
        });

        const httpResult = yield* Effect.gen(function* () {
          const runner = yield* VerificationRunner.VerificationRunner;
          return yield* runner.runGates({
            cwd,
            commands: [
              {
                id: "imds",
                label: "AWS metadata",
                command: "http://169.254.169.254/latest/meta-data/",
                kind: "http",
                enabled: true,
              },
              {
                id: "lan",
                label: "Private LAN",
                command: "http://10.0.0.5:8080/health",
                kind: "http",
                enabled: true,
              },
              {
                id: "local-dev",
                label: "Local dev",
                command: "http://localhost:5733/health",
                kind: "http",
                enabled: true,
              },
            ],
          });
        }).pipe(
          Effect.provide(
            VerificationRunner.layerWithoutHttpClient.pipe(
              Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttp)),
              Layer.provide(settingsLayer),
            ),
          ),
        );

        expect(httpCalls).toBe(1);
        expect(httpResult.passed).toBe(false);
        expect(httpResult.results[0]?.status).toBe("failed");
        expect(httpResult.results[0]?.output).toContain("Blocked HTTP gate URL by autonomy policy");
        expect(httpResult.results[1]?.status).toBe("failed");
        expect(httpResult.results[1]?.output).toContain("Blocked HTTP gate URL by autonomy policy");
        expect(httpResult.results[2]?.status).toBe("passed");

        const visualResult = yield* Effect.gen(function* () {
          const runner = yield* VerificationRunner.VerificationRunner;
          return yield* runner.runGates({
            cwd,
            commands: [
              {
                id: "visual-imds",
                label: "Visual metadata",
                command: "actual.png",
                baselinePath: "baseline.png",
                captureUrl: "http://metadata.google.internal/computeMetadata/v1/",
                kind: "visual",
                enabled: true,
              },
              {
                id: "visual-local",
                label: "Visual local",
                command: "actual-local.png",
                baselinePath: "baseline-local.png",
                captureUrl: "http://127.0.0.1:5733/preview",
                kind: "visual",
                enabled: true,
              },
            ],
          });
        }).pipe(
          Effect.provide(
            VerificationRunner.makeLayerWithVisualCapturer(capturer).pipe(
              Layer.provide(settingsLayer),
            ),
          ),
        );

        expect(visualCalls).toBe(1);
        expect(visualResult.passed).toBe(false);
        expect(visualResult.results[0]?.status).toBe("failed");
        expect(visualResult.results[0]?.output).toContain(
          "Blocked visual capture URL by autonomy policy",
        );
        expect(visualResult.results[1]?.status).toBe("passed");
      }),
  );

  it.effect("blocks shell gates matching deny or ask patterns when autonomyPolicy is enabled", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir();
      const markerPath = path.join(cwd, "ran.txt");

      const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
        autonomyPolicy: {
          enabled: true,
          denyCommandPatterns: ["marker-deny"],
          askCommandPatterns: ["marker-ask"],
        },
      });

      const result = yield* Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        return yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "denied-shell",
              label: "Denied shell",
              command: `node -e "require('node:fs').writeFileSync('${markerPath.replaceAll("\\", "\\\\")}', 'deny')" && echo marker-deny`,
              enabled: true,
            },
            {
              id: "asked-shell",
              label: "Asked shell",
              command: `node -e "require('node:fs').writeFileSync('${markerPath.replaceAll("\\", "\\\\")}', 'ask')" && echo marker-ask`,
              enabled: true,
            },
            {
              id: "allowed-shell",
              label: "Allowed shell",
              command: "node -e \"console.log('allowed')\"",
              enabled: true,
            },
          ],
        });
      }).pipe(Effect.provide(VerificationRunner.layer.pipe(Layer.provide(settingsLayer))));

      expect(result.passed).toBe(false);
      expect(result.results[0]?.status).toBe("failed");
      expect(result.results[0]?.output).toContain("blocked by autonomy policy (deny");
      expect(result.results[1]?.status).toBe("failed");
      expect(result.results[1]?.output).toContain("blocked by autonomy policy (ask");
      expect(result.results[2]?.status).toBe("passed");
      expect(yield* fileSystem.exists(markerPath)).toBe(false);
    }),
  );

  it.effect("rejects visual baseline and actual paths that escape cwd through symlinks", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir();
      const outsideDir = yield* makeTempDir();
      const outsidePng = path.join(outsideDir, "secret.png");
      yield* fileSystem.writeFile(outsidePng, makeSolidPng(2, 2, 10, 20, 30));
      yield* fileSystem.writeFile(path.join(cwd, "actual.png"), makeSolidPng(2, 2, 10, 20, 30));

      const symlinkDir = path.join(cwd, "escaped-dir");
      yield* fileSystem.symlink(outsideDir, symlinkDir);

      const result = yield* Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        return yield* runner.runGates({
          cwd,
          commands: [
            {
              id: "symlink-baseline",
              label: "Symlink baseline",
              command: "actual.png",
              baselinePath: "escaped-dir/secret.png",
              kind: "visual",
              enabled: true,
            },
            {
              id: "symlink-actual",
              label: "Symlink actual",
              command: "escaped-dir/secret.png",
              baselinePath: "baseline.png",
              kind: "visual",
              enabled: true,
            },
          ],
        });
      }).pipe(Effect.provide(VerificationRunner.layer));

      expect(result.passed).toBe(false);
      expect(result.results[0]?.status).toBe("failed");
      expect(result.results[0]?.output).toContain("inside workspace cwd");
      expect(result.results[1]?.status).toBe("failed");
      expect(result.results[1]?.output).toContain("inside workspace cwd");
    }),
  );

  it.effect("terminates the entire Unix process tree when a shell gate times out", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* makeTempDir();
      const pidFile = path.join(cwd, "child.pid");
      const scriptFile = path.join(cwd, "spawn-tree.mjs");
      yield* fileSystem.writeFileString(
        scriptFile,
        [
          'import * as fs from "node:fs";',
          'import * as cp from "node:child_process";',
          'const child = cp.spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });',
          `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
          "setTimeout(() => {}, 30000);",
        ].join("\n"),
      );

      const result = yield* Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        return yield* runner.runGates({
          cwd,
          timeoutMs: 1_000,
          commands: [
            {
              id: "spawn-tree",
              label: "Spawn child tree",
              command: `node ${JSON.stringify(scriptFile)}`,
              enabled: true,
            },
          ],
        });
      }).pipe(Effect.provide(VerificationRunner.layer));

      expect(result.passed).toBe(false);
      expect(result.results[0]?.status).toBe("timed_out");

      const pidExists = yield* fileSystem.exists(pidFile);
      expect(pidExists).toBe(true);
      const grandchildPid = Number.parseInt((yield* fileSystem.readFileString(pidFile)).trim(), 10);
      expect(Number.isInteger(grandchildPid)).toBe(true);
      expect(isProcessAlive(grandchildPid)).toBe(false);
    }),
  );

  it.effect(
    "strips secret host environment variables and still runs shell gates under default workspace-write",
    () =>
      Effect.gen(function* () {
        const cwd = yield* makeTempDir();
        const result = yield* Effect.gen(function* () {
          const runner = yield* VerificationRunner.VerificationRunner;
          return yield* runner.runGates({
            cwd,
            commands: [
              {
                id: "env-scrub-check",
                label: "Env scrub check",
                command:
                  'node -e "console.log(JSON.stringify({ pathSet: Boolean(process.env.PATH), aws: process.env.AWS_SECRET_ACCESS_KEY ?? null, gh: process.env.GITHUB_TOKEN ?? null, orbis: process.env.ORBIS_INTERNAL_KEY ?? null, apiKey: process.env.OPENAI_API_KEY ?? null }))"',
                enabled: true,
              },
            ],
          });
        }).pipe(
          Effect.provide(VerificationRunner.layer),
          Effect.provideService(HostProcess.Environment, {
            ...process.env,
            AWS_SECRET_ACCESS_KEY: "aws-super-secret",
            GITHUB_TOKEN: "ghp_super_secret",
            ORBIS_INTERNAL_KEY: "orbis-secret",
            OPENAI_API_KEY: "sk-secret",
          }),
        );

        expect(result.passed).toBe(true);
        expect(result.results[0]?.status).toBe("passed");
        const parsed = JSON.parse(result.results[0]?.output.trim() ?? "{}");
        expect(parsed).toEqual({
          pathSet: true,
          aws: null,
          gh: null,
          orbis: null,
          apiKey: null,
        });
      }),
  );
});

it.layer(layerTest)("VerificationRunner tiered verification", (it) => {
  describe("runTieredVerification", () => {
    it.effect("orders fast_lint gates before targeted_test and full_build", () =>
      Effect.gen(function* () {
        const runner = yield* VerificationRunner.VerificationRunner;
        const cwd = yield* makeTempDir();

        const result = yield* runner.runTieredVerification({
          cwd,
          commands: [
            {
              id: "build",
              label: "Build",
              command: "node -e \"console.log('tier-build')\"",
              enabled: true,
            },
            {
              id: "test",
              label: "Unit test",
              command: "node -e \"console.log('tier-test')\"",
              enabled: true,
            },
            {
              id: "lint",
              label: "Lint",
              command: "node -e \"console.log('tier-lint')\"",
              enabled: true,
            },
          ],
        });

        expect(result.passed).toBe(true);
        expect(result.results.map((entry) => entry.id)).toEqual(["lint", "test", "build"]);
      }),
    );

    it.effect(
      "filters gates by requested tiers and skips higher tiers when stopOnTierFailure is true",
      () =>
        Effect.gen(function* () {
          const runner = yield* VerificationRunner.VerificationRunner;
          const cwd = yield* makeTempDir();

          const filtered = yield* runner.runTieredVerification({
            cwd,
            tiers: ["fast_lint", "targeted_test"],
            commands: [
              {
                id: "build",
                label: "Build",
                command: 'node -e "process.exit(1)"',
                enabled: true,
              },
              {
                id: "test",
                label: "Unit test",
                command: "node -e \"console.log('ok-test')\"",
                enabled: true,
              },
              {
                id: "typecheck",
                label: "Typecheck",
                command: "node -e \"console.log('ok-typecheck')\"",
                enabled: true,
              },
            ],
          });

          expect(filtered.passed).toBe(true);
          expect(filtered.results.map((entry) => entry.id)).toEqual(["typecheck", "test"]);

          const stoppedEarly = yield* runner.runTieredVerification({
            cwd,
            stopOnTierFailure: true,
            commands: [
              {
                id: "build",
                label: "Build",
                command: "node -e \"console.log('should-not-run')\"",
                enabled: true,
              },
              {
                id: "lint",
                label: "Lint",
                command: 'node -e "process.exit(1)"',
                enabled: true,
              },
              {
                id: "typecheck",
                label: "Typecheck",
                command: "node -e \"console.log('same-tier-runs')\"",
                enabled: true,
              },
              {
                id: "test",
                label: "Unit test",
                command: "node -e \"console.log('should-not-run')\"",
                enabled: true,
              },
            ],
          });

          expect(stoppedEarly.passed).toBe(false);
          expect(stoppedEarly.results.map((entry) => [entry.id, entry.status])).toEqual([
            ["lint", "failed"],
            ["typecheck", "passed"],
            ["test", "skipped"],
            ["build", "skipped"],
          ]);
          expect(stoppedEarly.results[2]?.output).toContain("fast_lint");
        }),
    );
  });
});

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
