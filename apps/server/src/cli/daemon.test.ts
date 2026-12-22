// @effect-diagnostics nodeBuiltinImport:off -- Uses a temporary local HTTP server fixture for /api/health reachability tests.
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { afterEach, vi } from "vite-plus/test";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import {
  daemonCommand,
  extractTailLines,
  formatDaemonStatus,
  type DaemonStatusSnapshot,
} from "./daemon.ts";

afterEach(() => vi.restoreAllMocks());

const installedStatus: BootService.BootServiceStatus = {
  supported: true,
  installed: true,
  current: true,
  installedVersion: packageJson.version,
  unitPath: "/home/me/.config/systemd/user/t3code.service",
  logPath: "/home/me/.t3/userdata/logs/boot-service.log",
};

function makeTestService(
  serviceStatus: BootService.BootServiceStatus,
  restartOutcome: "restarted" | "queued" | "skipped" = "restarted",
) {
  const installOptions: Array<Parameters<BootService.BootService["Service"]["install"]>[0]> = [];
  const restarts: Array<true> = [];
  const uninstalls: Array<true> = [];
  const service = BootService.BootService.of({
    status: Effect.succeed(serviceStatus),
    withStopped: (operation) => operation,
    restart: Effect.sync(() => {
      restarts.push(true);
      return serviceStatus.installed ? restartOutcome : "skipped";
    }),
    install: (options) =>
      Effect.sync(() => {
        installOptions.push(options);
        return {
          program: ["/test/t3/runtime/versions/1.0.0/t3", "__service-launcher"],
          baseDir: "/test/t3",
          unitPath: serviceStatus.unitPath,
          logPath: serviceStatus.logPath,
        };
      }),
    uninstall: Effect.sync(() => {
      uninstalls.push(true);
      return serviceStatus.installed;
    }),
  });
  return { service, installOptions, restarts, uninstalls };
}

it("extractTailLines returns the last N lines and redacts secrets", () => {
  const lines = Array.from({ length: 10 }, (_, index) => `line-${index + 1}`);
  lines[7] = "auth Bearer secret-bearer-token-1234567890";
  lines[8] = "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456";
  lines[9] = "url=https://alice:hunter2@example.com/hook";

  const tail = extractTailLines(`${lines.join("\r\n")}\r\n`, 4);
  expect(tail.split("\n")).toEqual([
    "line-7",
    "auth [REDACTED]",
    "OPENAI_API_KEY=[REDACTED]",
    "url=https://[REDACTED]@example.com/hook",
  ]);
  expect(extractTailLines("", 80)).toBe("");
  expect(extractTailLines("only-one-line", 80)).toBe("only-one-line");
});

it("extractTailLines redacts multiline PEM private keys near the tail", () => {
  const contents = [
    "booting daemon",
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEAsecretkeymaterial",
    "moresecretmaterial==",
    "-----END RSA PRIVATE KEY-----",
    "ready on 127.0.0.1:3773",
  ].join("\n");

  const tail = extractTailLines(contents, 3);
  expect(tail).not.toContain("MIIEowIBAAKCAQEAsecretkeymaterial");
  expect(tail).not.toContain("moresecretmaterial");
  expect(tail).toContain("[REDACTED]");
  expect(tail).toContain("ready on 127.0.0.1:3773");
});

it("formatDaemonStatus formats stopped vs running snapshots clearly", () => {
  const stoppedSnapshot: DaemonStatusSnapshot = {
    supported: true,
    installed: true,
    running: false,
    current: false,
    installedVersion: "0.1.13",
    cliVersion: "0.1.13",
    logsDir: "/home/me/.t3/userdata/logs",
    logPath: "/home/me/.t3/userdata/logs/boot-service.log",
    unitPath: "/home/me/.config/systemd/user/t3code.service",
    problems: ["service-stopped"],
    commands: {
      install: "t3 daemon install",
      restart: "t3 daemon restart",
      start: "t3 daemon start",
      update: "t3 update 0.1.13",
    },
  };
  const stoppedText = formatDaemonStatus(stoppedSnapshot);
  expect(stoppedText).toContain("Installed: yes (t3@0.1.13)");
  expect(stoppedText).toContain("Running: no");
  expect(stoppedText).toContain("Health (/api/health): stopped (not checked)");
  expect(stoppedText).toContain("Logs dir: /home/me/.t3/userdata/logs");
  expect(stoppedText).toContain("Next: Run `t3 daemon start`.");

  const runningSnapshot: DaemonStatusSnapshot = {
    supported: true,
    installed: true,
    running: true,
    current: true,
    installedVersion: "0.1.13",
    cliVersion: "0.1.13",
    pid: 4242,
    origin: "http://127.0.0.1:3773",
    rssBytes: 64 * 1024 * 1024,
    health: { reachable: true, statusCode: 200 },
    logsDir: "/home/me/.t3/userdata/logs",
    logPath: "/home/me/.t3/userdata/logs/boot-service.log",
    unitPath: "/home/me/.config/systemd/user/t3code.service",
    problems: [],
    commands: {
      install: "t3 daemon install",
      restart: "t3 daemon restart",
      start: "t3 daemon start",
      update: "t3 update 0.1.13",
    },
  };
  const runningText = formatDaemonStatus(runningSnapshot);
  expect(runningText).toContain("Installed: yes (t3@0.1.13)");
  expect(runningText).toContain("Running: yes");
  expect(runningText).toContain("PID: 4242");
  expect(runningText).toContain("RSS memory: 64.0 MiB");
  expect(runningText).toContain(
    "Health (/api/health): reachable (HTTP 200) at http://127.0.0.1:3773/api/health",
  );
  expect(runningText).toContain("Logs dir: /home/me/.t3/userdata/logs");
});

it.layer(Layer.mergeAll(NodeServices.layer, NetService.layer))("daemon commands", (it) => {
  it.effect("daemon status reports live /api/health reachability and RSS when running", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-daemon-status-live-" });
      const stateDir = path.join(baseDir, "userdata");
      const logsDir = path.join(stateDir, "logs");
      yield* fs.makeDirectory(logsDir, { recursive: true });

      const server = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const httpServer = NodeHttp.createServer((request, response) => {
            if (request.url === "/api/health") {
              response.writeHead(200, { "content-type": "application/json" });
              response.end(JSON.stringify({ ok: true, rssBytes: 48 * 1024 * 1024 }));
              return;
            }
            response.writeHead(404).end();
          });
          await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
          return httpServer;
        }),
        (httpServer) =>
          Effect.promise(() => new Promise<void>((resolve) => httpServer.close(() => resolve()))),
      );
      const address = server.address();
      expect(address !== null && typeof address !== "string").toBe(true);
      if (address === null || typeof address === "string") return;

      yield* persistServerRuntimeState({
        path: path.join(stateDir, "server-runtime.json"),
        state: yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: address.port,
        }),
      });

      vi.spyOn(BootService, "layer").mockReturnValue(
        Layer.succeed(
          BootService.BootService,
          makeTestService({ ...installedStatus, logPath: path.join(logsDir, "boot-service.log") })
            .service,
        ),
      );

      const output = yield* Command.runWith(daemonCommand, { version: packageJson.version })([
        "status",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      expect(output).toContain("Running: yes");
      expect(output).toContain(`PID: ${process.pid}`);
      expect(output).toContain("RSS memory: 48.0 MiB");
      expect(output).toContain(
        `Health (/api/health): reachable (HTTP 200) at http://127.0.0.1:${address.port}/api/health`,
      );
      expect(output).toContain(`Logs dir: ${logsDir}`);
    }),
  );

  it.effect("daemon status fails gracefully when stopped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-daemon-status-stopped-" });
      const logsDir = path.join(baseDir, "userdata", "logs");
      yield* fs.makeDirectory(logsDir, { recursive: true });

      vi.spyOn(BootService, "layer").mockReturnValue(
        Layer.succeed(
          BootService.BootService,
          makeTestService({
            ...installedStatus,
            current: false,
            problems: ["service-stopped"],
            logPath: path.join(logsDir, "boot-service.log"),
          }).service,
        ),
      );

      const output = yield* Command.runWith(daemonCommand, { version: packageJson.version })([
        "status",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      expect(output).toContain("Installed: yes");
      expect(output).toContain("Running: no");
      expect(output).toContain("Health (/api/health): stopped (not checked)");
      expect(output).toContain(`Logs dir: ${logsDir}`);
    }),
  );

  it.effect("daemon logs tails the latest log file and redacts secrets", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-daemon-logs-" });
      const logsDir = path.join(baseDir, "userdata", "logs");
      yield* fs.makeDirectory(logsDir, { recursive: true });

      const serviceLog = path.join(logsDir, "boot-service.log");
      const lines = Array.from({ length: 100 }, (_, index) => `entry-${index + 1}`);
      lines[98] = "token ghp_1234567890abcdef1234567890abcdef1234";
      lines[99] = "daemon healthy";
      yield* fs.writeFileString(serviceLog, `${lines.join("\n")}\n`);

      vi.spyOn(BootService, "layer").mockReturnValue(
        Layer.succeed(
          BootService.BootService,
          makeTestService({ ...installedStatus, logPath: serviceLog }).service,
        ),
      );

      const output = yield* Command.runWith(daemonCommand, { version: packageJson.version })([
        "logs",
        "--lines",
        "3",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((logLines) => logLines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      expect(output).toContain(serviceLog);
      expect(output).not.toContain("entry-97");
      expect(output).toContain("entry-98");
      expect(output).toContain("token [REDACTED]");
      expect(output).not.toContain("ghp_1234567890abcdef1234567890abcdef1234");
      expect(output).toContain("daemon healthy");
    }),
  );

  it.effect("daemon start, stop, restart, and uninstall delegate cleanly", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-daemon-lifecycle-" });
      const { service, restarts } = makeTestService({
        ...installedStatus,
        current: false,
        problems: ["service-stopped"],
      });
      vi.spyOn(BootService, "layer").mockReturnValue(
        Layer.succeed(BootService.BootService, service),
      );

      const startOutput = yield* Command.runWith(daemonCommand, { version: packageJson.version })([
        "start",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(startOutput).toContain("Started the T3 Code daemon");
      expect(restarts).toHaveLength(1);

      const stopCommands: Array<{ command: string; args: ReadonlyArray<string> }> = [];
      const runningMock = makeTestService(installedStatus);
      vi.spyOn(BootService, "layer").mockReturnValue(
        Layer.succeed(BootService.BootService, runningMock.service),
      );
      vi.spyOn(ProcessRunner, "layer", "get").mockReturnValue(
        Layer.succeed(
          ProcessRunner.ProcessRunner,
          ProcessRunner.ProcessRunner.of({
            run: (request) =>
              Effect.sync(() => {
                stopCommands.push({ command: request.command, args: request.args });
                return {
                  stdout: "",
                  stderr: "",
                  code: 0 as never,
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                };
              }),
          }),
        ),
      );

      const stopOutput = yield* Command.runWith(daemonCommand, { version: packageJson.version })([
        "stop",
        "--base-dir",
        baseDir,
      ]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.UserId, 1000),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(stopOutput).toContain("Stopped the T3 Code daemon.");
      expect(stopCommands).toEqual([
        { command: "systemctl", args: ["--user", "stop", BootService.BOOT_SERVICE_UNIT_FILE] },
      ]);

      const restartOutput = yield* Command.runWith(daemonCommand, {
        version: packageJson.version,
      })(["restart", "--base-dir", baseDir]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(restartOutput).toContain("Restarted the T3 Code daemon");
      expect(runningMock.restarts).toHaveLength(1);

      const uninstallOutput = yield* Command.runWith(daemonCommand, {
        version: packageJson.version,
      })(["uninstall", "--base-dir", baseDir]).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provideService(HostProcess.Environment, {}),
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
      expect(uninstallOutput).toContain("Removed the T3 Code daemon.");
      expect(runningMock.uninstalls).toHaveLength(1);
    }),
  );
});
