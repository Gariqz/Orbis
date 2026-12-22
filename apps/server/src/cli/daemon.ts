import * as HostProcess from "@t3tools/shared/HostProcess";
import { PositiveInt } from "@t3tools/contracts";
import { redactMemorySecrets } from "@t3tools/shared/selfImprovingMemory";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { Command, Flag, GlobalFlag } from "effect/cli";
import { FetchHttpClient, HttpClient } from "effect/http";

import packageJson from "../../package.json" with { type: "json" };
import * as BootService from "../cloud/bootService.ts";
import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  readLiveServerRuntimeState,
  type PersistedServerRuntimeState,
} from "../serverRuntimeState.ts";
import {
  serviceLauncherLockPath,
  serviceTaskName,
  waitForServiceLauncherExit,
} from "../serviceLauncher.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { resolveEntryPath, resolveHostCliHint } from "./invocation.ts";
import * as CliService from "./service.ts";

const DEFAULT_LOG_LINES = 80;
const HEALTH_PROBE_TIMEOUT = Duration.seconds(2);
const STOP_STEP_TIMEOUT = Duration.seconds(120);
const REDACTION_CONTEXT_LINE_FLOOR = 200;

export interface DaemonHealthStatus {
  readonly reachable: boolean;
  readonly statusCode?: number;
  readonly error?: string;
  readonly rssBytes?: number;
}

export interface DaemonStatusSnapshot {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly running: boolean;
  readonly current: boolean;
  readonly installedVersion?: string;
  readonly cliVersion: string;
  readonly otherBaseDir?: string;
  readonly pid?: number;
  readonly origin?: string;
  readonly rssBytes?: number;
  readonly health?: DaemonHealthStatus;
  readonly logsDir: string;
  readonly logPath: string;
  readonly unitPath: string;
  readonly problems: ReadonlyArray<NonNullable<BootService.BootServiceStatus["problems"]>[number]>;
  readonly commands: {
    readonly install: string;
    readonly restart: string;
    readonly start: string;
    readonly update: string;
  };
}

const formatMemoryBytes = (bytes: number): string => {
  if (bytes < 1024 ** 2) {
    return `${Math.ceil(bytes / 1024)} KiB`;
  }
  if (bytes < 1024 ** 3) {
    return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  }
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
};

const HealthResponsePayload = Schema.Struct({
  rssBytes: Schema.optional(Schema.Finite),
  memoryRssBytes: Schema.optional(Schema.Finite),
  rss: Schema.optional(Schema.Finite),
  memoryMb: Schema.optional(Schema.Finite),
  memory: Schema.optional(
    Schema.Struct({
      rss: Schema.optional(Schema.Finite),
      rssBytes: Schema.optional(Schema.Finite),
    }),
  ),
});
const decodeHealthResponsePayload = Schema.decodeUnknownEffect(HealthResponsePayload);

const extractHealthRssBytes = (payload: Schema.Schema.Type<typeof HealthResponsePayload>) => {
  const byteCandidates = [
    payload.rssBytes,
    payload.memoryRssBytes,
    payload.rss,
    payload.memory?.rssBytes,
    payload.memory?.rss,
  ];
  for (const candidate of byteCandidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      return candidate;
    }
  }
  if (
    typeof payload.memoryMb === "number" &&
    Number.isFinite(payload.memoryMb) &&
    payload.memoryMb > 0
  ) {
    return Math.round(payload.memoryMb * 1024 * 1024);
  }
  return undefined;
};

const probeDaemonHealth = Effect.fn("cli.daemon.probe_health")(function* (origin: string) {
  const httpClient = yield* HttpClient.HttpClient;
  const endpoint = `${origin.replace(/\/+$/, "")}/api/health`;
  const result = yield* httpClient.get(endpoint).pipe(
    Effect.timeout(HEALTH_PROBE_TIMEOUT),
    Effect.flatMap((response) =>
      Effect.gen(function* () {
        if (response.status < 200 || response.status >= 300) {
          return { reachable: false, statusCode: response.status } satisfies DaemonHealthStatus;
        }
        const json = yield* response.json.pipe(
          Effect.flatMap(decodeHealthResponsePayload),
          Effect.option,
        );
        const rssBytes = Option.isSome(json) ? extractHealthRssBytes(json.value) : undefined;
        return {
          reachable: true,
          statusCode: response.status,
          ...(rssBytes === undefined ? {} : { rssBytes }),
        } satisfies DaemonHealthStatus;
      }),
    ),
    Effect.catch((cause) =>
      Effect.succeed({
        reachable: false,
        error: cause instanceof Error ? cause.message : String(cause),
      } satisfies DaemonHealthStatus),
    ),
  );
  return result;
});

const inspectPidRssBytes = Effect.fn("cli.daemon.inspect_pid_rss")(function* (pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  const platform = yield* HostProcess.Platform;
  const processRunner = yield* ProcessRunner.ProcessRunner;

  if (platform === "win32") {
    const result = yield* processRunner
      .run({
        command: "powershell.exe",
        args: ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).WorkingSet64`],
        timeout: HEALTH_PROBE_TIMEOUT,
      })
      .pipe(Effect.option);
    if (Option.isNone(result) || result.value.code !== 0) return undefined;
    const parsed = Number.parseInt(result.value.stdout.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }

  const result = yield* processRunner
    .run({
      command: "ps",
      args: ["-o", "rss=", "-p", String(pid)],
      timeout: HEALTH_PROBE_TIMEOUT,
    })
    .pipe(Effect.option);
  if (Option.isNone(result) || result.value.code !== 0) return undefined;
  const rssKiB = Number.parseInt(result.value.stdout.trim(), 10);
  return Number.isFinite(rssKiB) && rssKiB > 0 ? rssKiB * 1024 : undefined;
});

const formatHealthSummary = (snapshot: DaemonStatusSnapshot): string => {
  if (!snapshot.running || snapshot.health === undefined) {
    return "stopped (not checked)";
  }
  const endpoint = snapshot.origin
    ? `${snapshot.origin.replace(/\/+$/, "")}/api/health`
    : "/api/health";
  if (snapshot.health.reachable) {
    return `reachable (HTTP ${snapshot.health.statusCode ?? 200}) at ${endpoint}`;
  }
  if (snapshot.health.statusCode !== undefined) {
    return `unreachable (HTTP ${snapshot.health.statusCode}) at ${endpoint}`;
  }
  return snapshot.health.error
    ? `unreachable (${snapshot.health.error}) at ${endpoint}`
    : `unreachable at ${endpoint}`;
};

export function formatDaemonStatus(snapshot: DaemonStatusSnapshot): string {
  if (snapshot.otherBaseDir !== undefined) {
    return [
      "T3 Code daemon",
      `  Installed: yes (other T3 home: ${snapshot.otherBaseDir})`,
      `  Running: ${snapshot.running ? "yes" : "no"}`,
      `  Logs dir: ${snapshot.logsDir}`,
      `  Next: Pass \`${BootService.formatBootServiceBaseDirOption(snapshot.otherBaseDir)}\` to manage it.`,
    ].join("\n");
  }

  const installedLabel = !snapshot.supported
    ? "unsupported on this machine"
    : snapshot.installed
      ? `yes (t3@${snapshot.installedVersion ?? snapshot.cliVersion})`
      : "no";

  const lines: Array<string> = [
    "T3 Code daemon",
    `  Installed: ${installedLabel}`,
    `  Running: ${snapshot.running ? "yes" : "no"}`,
  ];

  if (snapshot.pid !== undefined) {
    lines.push(`  PID: ${snapshot.pid}`);
  }
  if (snapshot.rssBytes !== undefined) {
    lines.push(`  RSS memory: ${formatMemoryBytes(snapshot.rssBytes)}`);
  }
  lines.push(`  Health (/api/health): ${formatHealthSummary(snapshot)}`);
  lines.push(`  Logs dir: ${snapshot.logsDir}`);
  if (snapshot.installed && snapshot.unitPath !== "") {
    lines.push(`  Unit: ${snapshot.unitPath}`);
  }
  if (snapshot.logPath !== "") {
    lines.push(`  Service log: ${snapshot.logPath}`);
  }

  for (const problem of snapshot.problems) {
    lines.push(
      `  [${problem}] ${BootService.formatBootServiceProblem(problem, snapshot.commands)}`,
    );
  }

  if (!snapshot.supported) {
    lines.push(
      "  Supported on: Linux with systemd, macOS with launchd, Windows with Task Scheduler",
    );
  } else if (!snapshot.installed) {
    lines.push(`  Next: Run \`${snapshot.commands.install}\`.`);
  } else if (snapshot.problems.includes("service-stopped") && !snapshot.running) {
    lines.push(`  Next: Run \`${snapshot.commands.start}\`.`);
  } else if (snapshot.problems.includes("restart-pending")) {
    lines.push(`  Next: Run \`${snapshot.commands.restart}\`.`);
  }

  return lines.join("\n");
}

export function extractTailLines(contents: string, lineCount: number): string {
  if (lineCount <= 0 || contents.length === 0) {
    return "";
  }
  const normalized = contents.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  if (lines.length === 0) {
    return "";
  }
  // Redact with a small line buffer above the requested tail so multiline secrets near the boundary are caught.
  const redactionSlice = lines.slice(-Math.max(lineCount, REDACTION_CONTEXT_LINE_FLOOR)).join("\n");
  const redactedLines = redactMemorySecrets(redactionSlice).split("\n");
  return redactedLines.slice(-lineCount).join("\n");
}

const logCandidatePriority = (fileName: string): number => {
  if (fileName === BootService.BOOT_SERVICE_LOG_FILE) return 4;
  if (/^server(?:-child)?(?:[.-].*)?\.log$/i.test(fileName)) return 3;
  if (/^(?:boot-service|server(?:-child)?)(?:[.-].*)?\.log(?:\.\d+)?$/i.test(fileName)) return 2;
  if (/\.log$/i.test(fileName)) return 1;
  return 0;
};

const findLatestLogFile = Effect.fn("cli.daemon.find_latest_log")(function* (
  logsDir: string,
  preferredLogPath?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const entries = yield* fs.readDirectory(logsDir).pipe(Effect.orElseSucceed(() => []));
  const candidates = new Set<string>();

  for (const entry of entries) {
    if (/\.log(?:\.\d+)?$/i.test(entry)) {
      candidates.add(path.resolve(logsDir, entry));
    }
  }
  if (preferredLogPath && preferredLogPath.trim().length > 0) {
    candidates.add(path.resolve(preferredLogPath));
  }

  const inspected = yield* Effect.forEach(
    [...candidates],
    (filePath) =>
      fs.stat(filePath).pipe(
        Effect.map((info) =>
          info.type === "File"
            ? {
                filePath,
                fileName: path.basename(filePath),
                priority: logCandidatePriority(path.basename(filePath)),
                mtimeMs: Option.match(info.mtime, {
                  onNone: () => 0,
                  onSome: (date) => date.getTime(),
                }),
              }
            : null,
        ),
        Effect.orElseSucceed(() => null),
      ),
    { concurrency: "unbounded" },
  );

  const files = inspected.filter(Predicate.isNotNull);
  if (files.length === 0) {
    return Option.none<string>();
  }

  const hasPreferredServerOrService = files.some((file) => file.priority >= 2);
  const scoped = hasPreferredServerOrService ? files.filter((file) => file.priority >= 2) : files;

  scoped.sort(
    (left, right) =>
      right.mtimeMs - left.mtimeMs ||
      right.priority - left.priority ||
      right.fileName.localeCompare(left.fileName),
  );
  return Option.fromUndefinedOr(scoped[0]?.filePath);
});

const stopInstalledBootService = Effect.fn("cli.daemon.stop_installed")(function* (
  baseDir: string,
) {
  const platform = yield* HostProcess.Platform;
  const uid = yield* HostProcess.UserId;
  const runner = yield* ProcessRunner.ProcessRunner;

  if (platform === "linux") {
    const step = "stopping the installed service";
    const result = yield* runner
      .run({
        command: "systemctl",
        args: ["--user", "stop", BootService.BOOT_SERVICE_UNIT_FILE],
        timeout: STOP_STEP_TIMEOUT,
      })
      .pipe(Effect.mapError((cause) => new BootService.BootServiceCommandError({ step, cause })));
    if (result.code !== 0) {
      return yield* new BootService.BootServiceCommandError({
        step,
        exitCode: Number(result.code),
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
      });
    }
    return;
  }

  if (platform === "darwin") {
    if (uid === undefined) {
      return yield* new BootService.BootServiceUnsupportedError({ platform });
    }
    const step = "stopping the installed launch agent";
    // `bootout --wait` matches BootService's stop step and waits through ExitTimeOut.
    const result = yield* runner
      .run({
        command: "launchctl",
        args: ["bootout", "--wait", `gui/${uid}/${BootService.BOOT_SERVICE_LAUNCHD_LABEL}`],
        timeout: STOP_STEP_TIMEOUT,
      })
      .pipe(Effect.mapError((cause) => new BootService.BootServiceCommandError({ step, cause })));
    // launchctl returns 3/113 when the service is already unloaded.
    if (result.code !== 0 && result.code !== 3 && result.code !== 113) {
      return yield* new BootService.BootServiceCommandError({
        step,
        exitCode: Number(result.code),
        stdoutLength: result.stdout.length,
        stderrLength: result.stderr.length,
      });
    }
    return;
  }

  if (platform === "win32") {
    const userDomain = yield* Config.String("USERDOMAIN").pipe(Config.withDefault(""));
    const userName = yield* Config.String("USERNAME").pipe(Config.withDefault(""));
    const taskName = serviceTaskName(userDomain, userName);
    const env = yield* HostProcess.Environment;
    const schtasks = windowsSystem32Path(env, "schtasks.exe");
    const disableResult = yield* runner
      .run({
        command: schtasks,
        args: ["/Change", "/TN", taskName, "/DISABLE"],
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new BootService.BootServiceCommandError({
              step: "disabling the scheduled task",
              cause,
            }),
        ),
      );
    if (disableResult.code !== 0) {
      return yield* new BootService.BootServiceCommandError({
        step: "disabling the scheduled task",
        exitCode: Number(disableResult.code),
        stdoutLength: disableResult.stdout.length,
        stderrLength: disableResult.stderr.length,
      });
    }
    yield* runner
      .run({
        command: schtasks,
        args: ["/End", "/TN", taskName],
      })
      .pipe(Effect.ignore);
    yield* Effect.tryPromise({
      try: (signal) => waitForServiceLauncherExit(serviceLauncherLockPath(baseDir), signal),
      catch: (cause) =>
        new BootService.BootServiceCommandError({
          step: "stopping the installed service",
          cause,
        }),
    });
    return;
  }

  return yield* new BootService.BootServiceUnsupportedError({ platform });
});

const formatDaemonStatusJson = (snapshot: DaemonStatusSnapshot): string =>
  JSON.stringify(snapshot, null, 2);

const runDaemonCommand = Effect.fn("cli.daemon.run")(function* <A, E, R>(
  flags: { readonly baseDir: Parameters<typeof resolveCliAuthConfig>[0]["baseDir"] },
  run: (config: ServerConfig.ServerConfig["Service"]) => Effect.Effect<A, E, R>,
  options?: { readonly quietLogs?: boolean },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  const serviceLayer = Layer.mergeAll(
    CliService.layer(config),
    ServerConfig.layer(config),
    ProcessRunner.layer,
    FetchHttpClient.layer,
  );
  return yield* run(config).pipe(Effect.provide(serviceLayer));
});

const daemonInstallFlags = {
  ...projectLocationFlags,
  allowDowngrade: Flag.Boolean("allow-downgrade").pipe(
    Flag.withDescription("Allow replacing a newer installed daemon with this older CLI version."),
    Flag.withDefault(false),
  ),
};

const daemonInstallCommand = Command.make("install", daemonInstallFlags).pipe(
  Command.withDescription("Install T3 Code as a headless background daemon."),
  Command.withHandler((flags) =>
    runDaemonCommand(flags, () =>
      Effect.gen(function* () {
        const result = yield* CliService.reconcileService({ allowDowngrade: flags.allowDowngrade });
        if (!result.changed) {
          yield* Console.log(
            `T3 Code daemon is already installed with t3@${packageJson.version} (${yield* resolveEntryPath}).`,
          );
          return;
        }
        yield* Console.log(CliService.formatServiceChange(result));
        if (!result.previouslyInstalled) {
          const upCommand = yield* resolveHostCliHint("up", flags.baseDir);
          yield* Console.log(`Run \`${upCommand}\` to choose how your other devices reach it.`);
        }
      }),
    ),
  ),
);

const daemonStartCommand = Command.make("start", projectLocationFlags).pipe(
  Command.withDescription("Start the installed T3 Code background daemon."),
  Command.withHandler((flags) =>
    runDaemonCommand(flags, (config) =>
      Effect.gen(function* () {
        const service = yield* BootService.BootService;
        const status = yield* service.status;
        if (!status.supported) {
          yield* Console.log(
            "T3 Code daemon is unavailable on this machine.\nSupported on: Linux with systemd, macOS with launchd, Windows with Task Scheduler",
          );
          return;
        }
        if (status.otherBaseDir !== undefined) {
          yield* Console.log(
            `The T3 Code daemon serves ${status.otherBaseDir}, so it was not started. Pass \`${BootService.formatBootServiceBaseDirOption(status.otherBaseDir)}\` to manage it.`,
          );
          return;
        }
        if (!status.installed) {
          const installHint = yield* resolveHostCliHint("daemon install", flags.baseDir);
          yield* Console.log(`T3 Code daemon is not installed. Run \`${installHint}\` first.`);
          return;
        }
        const liveState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
        if (!status.problems?.includes("service-stopped")) {
          yield* Console.log(
            Option.isSome(liveState)
              ? `T3 Code daemon is already running (PID ${liveState.value.pid}).`
              : "T3 Code daemon is already running.",
          );
          return;
        }
        const outcome = yield* service.restart;
        const onVersion =
          status.installedVersion === undefined ? "" : ` on t3@${status.installedVersion}`;
        yield* Console.log(
          outcome === "restarted"
            ? `Started the T3 Code daemon${onVersion}.`
            : outcome === "queued"
              ? `Queued a start of the T3 Code daemon${onVersion}.\nLogs: ${status.logPath}`
              : `Could not start the T3 Code daemon. Check ${status.unitPath}.`,
        );
      }),
    ),
  ),
);

const daemonStopCommand = Command.make("stop", projectLocationFlags).pipe(
  Command.withDescription("Stop the running T3 Code background daemon without uninstalling it."),
  Command.withHandler((flags) =>
    runDaemonCommand(flags, (config) =>
      Effect.gen(function* () {
        const service = yield* BootService.BootService;
        const status = yield* service.status;
        if (!status.supported) {
          yield* Console.log("T3 Code daemon is unavailable on this machine.");
          return;
        }
        if (status.otherBaseDir !== undefined) {
          yield* Console.log(
            `The T3 Code daemon serves ${status.otherBaseDir}, so it was not stopped. Pass \`${BootService.formatBootServiceBaseDirOption(status.otherBaseDir)}\` to manage it.`,
          );
          return;
        }
        if (!status.installed) {
          yield* Console.log("T3 Code daemon is not installed.");
          return;
        }
        const liveState = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
        if (status.problems?.includes("service-stopped") && Option.isNone(liveState)) {
          yield* Console.log("T3 Code daemon is already stopped.");
          return;
        }
        yield* stopInstalledBootService(config.baseDir);
        yield* Console.log("Stopped the T3 Code daemon.");
      }),
    ),
  ),
);

const daemonRestartCommand = Command.make("restart", projectLocationFlags).pipe(
  Command.withDescription("Restart the T3 Code background daemon."),
  Command.withHandler((flags) =>
    runDaemonCommand(flags, () =>
      Effect.gen(function* () {
        const service = yield* BootService.BootService;
        const status = yield* service.status;
        const outcome = yield* service.restart;
        const onVersion =
          status.installedVersion === undefined ? "" : ` on t3@${status.installedVersion}`;
        yield* Console.log(
          outcome === "restarted"
            ? `Restarted the T3 Code daemon${onVersion}.`
            : outcome === "queued"
              ? `Queued a restart of the T3 Code daemon${onVersion}. This session disconnects while it restarts.\nLogs: ${status.logPath}`
              : status.otherBaseDir !== undefined
                ? `The T3 Code daemon serves ${status.otherBaseDir}, so it was not restarted. Pass \`${BootService.formatBootServiceBaseDirOption(status.otherBaseDir)}\` to restart it.`
                : status.installed
                  ? `A T3 Code daemon definition was found, but its T3 home could not be determined, so it was not restarted. Check ${status.unitPath}.`
                  : "T3 Code daemon is not installed.",
        );
      }),
    ),
  ),
);

const daemonUninstallCommand = Command.make("uninstall", projectLocationFlags).pipe(
  Command.withDescription("Stop and remove the T3 Code background daemon."),
  Command.withHandler((flags) =>
    runDaemonCommand(flags, () =>
      Effect.gen(function* () {
        const service = yield* BootService.BootService;
        const otherBaseDir = yield* service.status.pipe(
          Effect.map((status) => status.otherBaseDir),
          Effect.orElseSucceed(() => undefined),
        );
        if (otherBaseDir !== undefined) {
          yield* Console.log(
            `The T3 Code daemon serves ${otherBaseDir}, so it was not removed. Pass \`${BootService.formatBootServiceBaseDirOption(otherBaseDir)}\` to remove it.`,
          );
          return;
        }
        const removed = yield* service.uninstall;
        yield* Console.log(
          removed ? "Removed the T3 Code daemon." : "T3 Code daemon is not installed.",
        );
      }),
    ),
  ),
);

const collectDaemonStatus = Effect.fn("cli.daemon.collect_status")(function* (input: {
  readonly baseDir: Parameters<typeof resolveCliAuthConfig>[0]["baseDir"];
  readonly config: ServerConfig.ServerConfig["Service"];
}) {
  const service = yield* BootService.BootService;
  const bootStatus = yield* service.status;
  const liveState: Option.Option<PersistedServerRuntimeState> =
    bootStatus.otherBaseDir !== undefined
      ? Option.none()
      : yield* readLiveServerRuntimeState(input.config.serverRuntimeStatePath);

  const livePid = Option.map(liveState, (state) => state.pid);
  const liveOrigin = Option.map(liveState, (state) => state.origin);
  const serviceStopped = bootStatus.problems?.includes("service-stopped") === true;
  const running =
    Option.isSome(liveState) ||
    (bootStatus.installed && bootStatus.otherBaseDir === undefined && !serviceStopped);

  const health =
    Option.isSome(liveOrigin) && running ? yield* probeDaemonHealth(liveOrigin.value) : undefined;

  const healthRssBytes = health?.reachable ? health.rssBytes : undefined;
  const inspectedRss =
    healthRssBytes !== undefined
      ? healthRssBytes
      : Option.isSome(livePid)
        ? yield* inspectPidRssBytes(livePid.value)
        : undefined;

  const commands = {
    install: yield* resolveHostCliHint("daemon install", input.baseDir),
    restart: yield* resolveHostCliHint("daemon restart", input.baseDir),
    start: yield* resolveHostCliHint("daemon start", input.baseDir),
    update: yield* resolveHostCliHint("update", input.baseDir, [
      bootStatus.installedVersion ?? packageJson.version,
    ]),
  };

  return {
    supported: bootStatus.supported,
    installed: bootStatus.installed,
    running,
    current: bootStatus.current,
    ...(bootStatus.installedVersion === undefined
      ? {}
      : { installedVersion: bootStatus.installedVersion }),
    cliVersion: packageJson.version,
    ...(bootStatus.otherBaseDir === undefined ? {} : { otherBaseDir: bootStatus.otherBaseDir }),
    ...(Option.isSome(livePid) ? { pid: livePid.value } : {}),
    ...(Option.isSome(liveOrigin) ? { origin: liveOrigin.value } : {}),
    ...(inspectedRss === undefined ? {} : { rssBytes: inspectedRss }),
    ...(health === undefined ? {} : { health }),
    logsDir: input.config.logsDir,
    logPath: bootStatus.logPath,
    unitPath: bootStatus.unitPath,
    problems: bootStatus.problems ?? [],
    commands,
  } satisfies DaemonStatusSnapshot;
});

const daemonStatusCommand = Command.make("status", {
  ...projectLocationFlags,
  json: Flag.Boolean("json").pipe(
    Flag.withDescription("Print daemon status as JSON."),
    Flag.withDefault(false),
  ),
}).pipe(
  Command.withDescription("Show T3 Code daemon install state, PID, RSS memory, logs, and health."),
  Command.withHandler((flags) =>
    runDaemonCommand(
      flags,
      (config) =>
        Effect.gen(function* () {
          const snapshot = yield* collectDaemonStatus({ baseDir: flags.baseDir, config });
          yield* Console.log(
            flags.json ? formatDaemonStatusJson(snapshot) : formatDaemonStatus(snapshot),
          );
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const daemonLogsCommand = Command.make("logs", {
  ...projectLocationFlags,
  lines: Flag.Int("lines").pipe(
    Flag.withAlias("n"),
    Flag.withSchema(PositiveInt),
    Flag.withDescription("Number of trailing log lines to print."),
    Flag.withDefault(DEFAULT_LOG_LINES),
  ),
}).pipe(
  Command.withDescription(
    "Print the latest T3 Code server/service log lines with secrets redacted.",
  ),
  Command.withHandler((flags) =>
    runDaemonCommand(
      flags,
      (config) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const service = yield* BootService.BootService;
          const status = yield* service.status.pipe(Effect.orElseSucceed(() => undefined));
          const latest = yield* findLatestLogFile(config.logsDir, status?.logPath);
          if (Option.isNone(latest)) {
            yield* Console.log(`No server or service log files found in ${config.logsDir}.`);
            return;
          }
          const contents = yield* fs.readFileString(latest.value);
          const tail = extractTailLines(contents, flags.lines);
          yield* Console.log(`==> ${latest.value} <==`);
          if (tail.length === 0) {
            yield* Console.log("(log file is empty)");
            return;
          }
          yield* Console.log(tail);
        }),
      { quietLogs: true },
    ),
  ),
);

export const daemonCommand = Command.make("daemon").pipe(
  Command.withDescription("Manage the T3 Code headless background daemon."),
  Command.withSubcommands([
    daemonInstallCommand,
    daemonStartCommand,
    daemonStopCommand,
    daemonRestartCommand,
    daemonStatusCommand,
    daemonUninstallCommand,
    daemonLogsCommand,
  ]),
);
