import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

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
