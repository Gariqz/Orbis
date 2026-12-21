import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import * as HostPowerMonitor from "./HostPowerMonitor.ts";
import * as HostPowerProbe from "./HostPowerProbe.ts";

describe("HostPowerProbe.parsePmsetBattOutput", () => {
  it("parses battery power and percentage", () => {
    const output = [
      "Now drawing from 'Battery Power'",
      " -InternalBattery-0 (id=23265379)\t14%; discharging; 0:42 remaining present: true",
    ].join("\n");
    expect(HostPowerProbe.parsePmsetBattOutput(output)).toEqual({
      onBattery: true,
      lowPower: false,
      batteryPercent: 14,
    });
  });

  it("parses AC power and lowpowermode flag", () => {
    const output = [
      "Now drawing from 'AC Power'",
      " -InternalBattery-0 (id=23265379)\t85%; charging; 0:25 remaining present: true",
      " lowpowermode         1",
    ].join("\n");
    expect(HostPowerProbe.parsePmsetBattOutput(output)).toEqual({
      onBattery: false,
      lowPower: true,
      batteryPercent: 85,
    });
  });

  it("fails open on empty or unrecognized output", () => {
    expect(HostPowerProbe.parsePmsetBattOutput("")).toEqual(HostPowerProbe.NOMINAL_HOST_POWER);
  });
});

describe("HostPowerProbe.parseLinuxPowerSupply", () => {
  it("parses discharging battery capacity", () => {
    expect(
      HostPowerProbe.parseLinuxPowerSupply([
        { name: "ACAD", type: "Mains\n", online: "0\n" },
        { name: "BAT0", type: "Battery\n", status: "Discharging\n", capacity: "12\n" },
      ]),
    ).toEqual({
      onBattery: true,
      lowPower: false,
      batteryPercent: 12,
    });
  });

  it("parses charging battery on AC mains", () => {
    expect(
      HostPowerProbe.parseLinuxPowerSupply([
        { name: "ACAD", type: "Mains\n", online: "1\n" },
        { name: "BAT0", type: "Battery\n", status: "Charging\n", capacity: "10\n" },
      ]),
    ).toEqual({
      onBattery: false,
      lowPower: false,
      batteryPercent: 10,
    });
  });

  it("uses highest capacity across multiple batteries and fails open when empty", () => {
    expect(
      HostPowerProbe.parseLinuxPowerSupply([
        { status: "Discharging", capacity: "8" },
        { status: "Discharging", capacity: "64" },
      ]),
    ).toEqual({
      onBattery: true,
      lowPower: false,
      batteryPercent: 64,
    });
    expect(HostPowerProbe.parseLinuxPowerSupply([])).toEqual(HostPowerProbe.NOMINAL_HOST_POWER);
  });
});

describe("HostPowerProbe.probeHostPower", () => {
  it.effect("uses HostPowerMonitor fallback on non-darwin/non-linux platforms when fresh", () =>
    Effect.gen(function* () {
      const monitor = yield* HostPowerMonitor.make({
        source: "electron-main",
        idle: "false",
        idleSeconds: 0,
        locked: "false",
        suspended: false,
        onBattery: "true",
        lowPowerMode: "true",
        thermalState: "nominal",
        stale: false,
        updatedAt: DateTime.makeUnsafe("2026-08-01T00:00:00.000Z"),
      });
      const result = yield* HostPowerProbe.probeHostPower.pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostPowerMonitor.HostPowerMonitor, monitor),
      );
      expect(result).toEqual({
        onBattery: true,
        lowPower: true,
        batteryPercent: null,
      });
    }),
  );

  it.effect("fails open when HostPowerMonitor and platform probes are unavailable", () =>
    Effect.gen(function* () {
      const result = yield* HostPowerProbe.probeHostPower.pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
      );
      expect(result).toEqual(HostPowerProbe.NOMINAL_HOST_POWER);
    }),
  );

  it.effect("invokes pmset on demand on darwin", () =>
    Effect.gen(function* () {
      const spawner = ChildProcessSpawner.make((command) => {
        const args = command._tag === "StandardCommand" ? command.args : [];
        const text =
          args[1] === "batt"
            ? "Now drawing from 'Battery Power'\n -InternalBattery-0\t11%; discharging\n"
            : " lowpowermode         1\n";
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: { write: () => Effect.void, end: () => Effect.void } as never,
            stdout: Stream.succeed(new TextEncoder().encode(text)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => ({ write: () => Effect.void, end: () => Effect.void }) as never,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        );
      });
      const result = yield* HostPowerProbe.probeHostPower.pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
      expect(result).toEqual({
        onBattery: true,
        lowPower: true,
        batteryPercent: 11,
      });
    }),
  );

  it.effect("reads /sys/class/power_supply on linux", () =>
    Effect.gen(function* () {
      const files: Record<string, string> = {
        "/sys/class/power_supply/BAT0/type": "Battery\n",
        "/sys/class/power_supply/BAT0/status": "Discharging\n",
        "/sys/class/power_supply/BAT0/capacity": "15\n",
      };
      const fsLayer = FileSystem.layerNoop({
        readDirectory: (path) =>
          path === "/sys/class/power_supply" ? Effect.succeed(["BAT0"]) : Effect.succeed([]),
        readFileString: (path) =>
          files[path] !== undefined
            ? Effect.succeed(files[path])
            : Effect.fail(new Error(`ENOENT: ${path}`) as never),
      });
      const result = yield* HostPowerProbe.probeHostPower.pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provide(fsLayer),
      );
      expect(result).toEqual({
        onBattery: true,
        lowPower: false,
        batteryPercent: 15,
      });
    }),
  );
});
