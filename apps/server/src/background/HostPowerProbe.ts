import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostPowerMonitor from "./HostPowerMonitor.ts";

export interface HostPowerProbeState {
  readonly onBattery: boolean;
  readonly lowPower: boolean;
  readonly batteryPercent: number | null;
}

export interface LinuxPowerSupplyEntry {
  readonly name?: string;
  readonly type?: string | null;
  readonly status?: string | null;
  readonly capacity?: string | null;
  readonly online?: string | null;
}

export const NOMINAL_HOST_POWER: HostPowerProbeState = {
  onBattery: false,
  lowPower: false,
  batteryPercent: null,
};

const PROBE_COMMAND_TIMEOUT = "2 seconds";
const LINUX_POWER_SUPPLY_DIR = "/sys/class/power_supply";

function parsePercent(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!/^\d{1,3}$/u.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return parsed >= 0 && parsed <= 100 ? parsed : null;
}

export function parsePmsetBattOutput(stdout: string): HostPowerProbeState {
  const drawingAc = /drawing from ['"]AC Power['"]/i.test(stdout);
  const drawingBattery = /drawing from ['"]Battery Power['"]/i.test(stdout);
  const onBattery = drawingBattery && !drawingAc;

  const internalMatch = /InternalBattery[^\n]*?\b(\d{1,3})%/i.exec(stdout);
  const anyMatch = /\b(\d{1,3})%/u.exec(stdout);
  const batteryPercent = parsePercent(internalMatch?.[1] ?? anyMatch?.[1]);

  const lowPower =
    /\blowpowermode\s*(?:=|:)?\s*1\b/i.test(stdout) ||
    /\blow\s*power\s*mode\s*(?:=|:)?\s*(?:1|true|on|enabled)\b/i.test(stdout);

  return { onBattery, lowPower, batteryPercent };
}

export function parseLinuxPowerSupply(
  entries: ReadonlyArray<LinuxPowerSupplyEntry>,
): HostPowerProbeState {
  let anyDischarging = false;
  let anyChargingOrFull = false;
  let mainsOnline = false;
  let mainsOffline = false;
  const capacities: Array<number> = [];

  for (const entry of entries) {
    const supplyType = entry.type?.trim().toLowerCase();
    if (supplyType === "mains") {
      const online = entry.online?.trim();
      if (online === "1") mainsOnline = true;
      else if (online === "0") mainsOffline = true;
      continue;
    }

    const isBattery =
      supplyType === "battery" ||
      (supplyType === undefined && (entry.status != null || entry.capacity != null));
    if (!isBattery) continue;

    const status = entry.status?.trim().toLowerCase();
    if (status === "discharging") anyDischarging = true;
    else if (status === "charging" || status === "full") anyChargingOrFull = true;

    const capacity = parsePercent(entry.capacity);
    if (capacity !== null) capacities.push(capacity);
  }

  const onBattery = anyDischarging
    ? true
    : anyChargingOrFull
      ? false
      : mainsOffline && !mainsOnline;
  const batteryPercent = capacities.length > 0 ? Math.max(...capacities) : null;

  return {
    onBattery,
    lowPower: false,
    batteryPercent,
  };
}

const monitorFallback = Effect.gen(function* () {
  const monitorOpt = yield* Effect.serviceOption(HostPowerMonitor.HostPowerMonitor);
  if (Option.isNone(monitorOpt)) return null;
  const snapshot = yield* monitorOpt.value.snapshot;
  if (snapshot.stale) return null;
  return {
    onBattery: snapshot.onBattery === "true",
    lowPower: snapshot.lowPowerMode === "true",
    batteryPercent: null,
  } satisfies HostPowerProbeState;
});

const runCommandOptional = Effect.fn("HostPowerProbe.runCommandOptional")(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const spawnerOpt = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  if (Option.isNone(spawnerOpt)) return null;
  return yield* spawnerOpt.value
    .string(ChildProcess.make(command, args, { stdin: "ignore", stderr: "ignore" }))
    .pipe(
      Effect.timeout(PROBE_COMMAND_TIMEOUT),
      Effect.map((output) => output),
      Effect.orElseSucceed(() => null),
    );
});

const readOptionalFile = (fs: FileSystem.FileSystem, filePath: string) =>
  fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => null));

const probeLinux = Effect.gen(function* () {
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isNone(fsOpt)) return null;
  const fs = fsOpt.value;
  const pathOpt = yield* Effect.serviceOption(Path.Path);
  const joinPath = Option.isSome(pathOpt)
    ? (dir: string, ...parts: Array<string>) => pathOpt.value.join(dir, ...parts)
    : (dir: string, ...parts: Array<string>) => [dir, ...parts].join("/");

  const names = yield* fs
    .readDirectory(LINUX_POWER_SUPPLY_DIR)
    .pipe(Effect.orElseSucceed(() => null));
  if (names === null || names.length === 0) return null;

  const entries = yield* Effect.forEach(
    names,
    (name) =>
      Effect.all({
        name: Effect.succeed(name),
        type: readOptionalFile(fs, joinPath(LINUX_POWER_SUPPLY_DIR, name, "type")),
        status: readOptionalFile(fs, joinPath(LINUX_POWER_SUPPLY_DIR, name, "status")),
        capacity: readOptionalFile(fs, joinPath(LINUX_POWER_SUPPLY_DIR, name, "capacity")),
        online: readOptionalFile(fs, joinPath(LINUX_POWER_SUPPLY_DIR, name, "online")),
      }),
    { concurrency: 4 },
  );
  return parseLinuxPowerSupply(entries);
});

export const probeHostPower: Effect.Effect<HostPowerProbeState> = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const monitor = yield* monitorFallback;

  if (platform === "darwin") {
    const [battOut, settingsOut] = yield* Effect.all(
      [runCommandOptional("pmset", ["-g", "batt"]), runCommandOptional("pmset", ["-g"])],
      { concurrency: 2 },
    );
    if (battOut === null && settingsOut === null) {
      return monitor ?? NOMINAL_HOST_POWER;
    }
    const parsed = parsePmsetBattOutput(`${battOut ?? ""}\n${settingsOut ?? ""}`);
    return {
      ...parsed,
      lowPower: parsed.lowPower || monitor?.lowPower === true,
    };
  }

  if (platform === "linux") {
    const parsed = yield* probeLinux;
    if (parsed === null) {
      return monitor ?? NOMINAL_HOST_POWER;
    }
    return {
      ...parsed,
      lowPower: parsed.lowPower || monitor?.lowPower === true,
    };
  }

  return monitor ?? NOMINAL_HOST_POWER;
});

export class HostPowerProbe extends Context.Service<
  HostPowerProbe,
  {
    readonly probe: Effect.Effect<HostPowerProbeState>;
  }
>()("t3/background/HostPowerProbe") {}
