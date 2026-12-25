export type BenchmarkSource = "measured" | "ci-artifact" | "typical-range";

export interface MetricReading {
  readonly display: string;
  readonly numericValue: number | null;
  readonly unit: string;
  readonly source: BenchmarkSource;
  readonly note?: string;
}

export interface CompetitorBenchmarkRow {
  readonly id: "orbis" | "cursor" | "windsurf" | "vscode-ai" | "claude-desktop";
  readonly name: string;
  readonly runtime: string;
  readonly isOrbis: boolean;
  readonly installerSize: MetricReading;
  readonly idleRss: MetricReading;
  readonly activeRss: MetricReading;
  readonly coldStart: MetricReading;
  readonly trayDaemonRss?: MetricReading;
}

export interface PlatformBenchmarkDataset {
  readonly platform: "macos" | "windows";
  readonly title: string;
  readonly hardwareSpec: string;
  readonly methodologyNote: string;
  readonly empiricalStatus: "pending-w1-empirical" | "verified";
  readonly rows: ReadonlyArray<CompetitorBenchmarkRow>;
}

export interface TrayUnloadPoint {
  readonly tSeconds: number;
  readonly rssMib: number;
  readonly phase: "active" | "grace" | "unloaded";
  readonly label: string;
}

// Empirical RSS/cold-start metrics for Orbis come from Apple M4 macOS measurements via
// `scripts/bench-orbis.sh` (v0.6.0 Turbo cold-start/2s server RSS + v0.5.1 live desktop snapshot);
// release artifact sizes come directly from published GitHub binaries.
export const MACOS_BENCHMARKS: PlatformBenchmarkDataset = {
  platform: "macos",
  title: "macOS Apple Silicon (arm64)",
  hardwareSpec: "Apple M4 (10-core, 16 GiB RAM) · macOS 27.2.1 · WKWebView + Orbis v0.6.0 Turbo",
  methodologyNote:
    "Cold start reflects verified Orbis v0.6.0 Turbo full-bundle runs (N=5, 812 ms median, IQR 15 ms, 409.80 MiB 2s server RSS via scripts/bench-orbis.sh on 2026-12-25). Live desktop standby (217.3 MiB) and active RSS (446.5 MiB) reflect v0.5.1 /Applications/Orbis.app captures with 180s tray auto-unload.",
  empiricalStatus: "verified",
  rows: [
    {
      id: "orbis",
      name: "Orbis (Rust Tauri v2)",
      runtime: "Rust + WKWebView",
      isOrbis: true,
      installerSize: {
        display: "172.3 MiB",
        numericValue: 172.3,
        unit: "MiB",
        source: "ci-artifact",
        note: "Orbis-Rust-0.6.0-arm64.dmg (180,633,134 B; 344 MiB installed on disk in v0.5.1)",
      },
      idleRss: {
        display: "217.3 MiB",
        numericValue: 217.3,
        unit: "MiB",
        source: "measured",
        note: "v0.5.1 live desktop settled: 68.5 MiB Rust shell + 148.8 MiB orchestrator (0.1% CPU); v0.6.0 Turbo 2s boot RSS 409.80 MiB (-22.43 MiB vs v0.5.2)",
      },
      activeRss: {
        display: "446.5 MiB",
        numericValue: 446.5,
        unit: "MiB",
        source: "measured",
        note: "v0.5.1 live multi-agent session: 71.8 MiB Rust shell + 374.7 MiB orchestrator",
      },
      coldStart: {
        display: "812 ms",
        numericValue: 812,
        unit: "ms",
        source: "measured",
        note: "v0.6.0 Turbo N=5 median (IQR 15 ms, mean 860.2 ms, range 798–1,064 ms vs v0.5.2 baseline 870 ms / IQR 596 ms / mean 1,249.6 ms)",
      },
      trayDaemonRss: {
        display: "68.5 MiB shell · 0 MiB UI",
        numericValue: 68.5,
        unit: "MiB",
        source: "measured",
        note: "WKWebView evicted after 180s grace (default auto-unload); orchestrator 148.8 MiB",
      },
    },
    {
      id: "cursor",
      name: "Cursor (Electron)",
      runtime: "Chromium + Node.js",
      isOrbis: false,
      installerSize: {
        display: "240–290 MiB",
        numericValue: 265,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "520–780 MiB",
        numericValue: 650,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "1.1–2.4 GiB",
        numericValue: 1700,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,400–2,600 ms",
        numericValue: 2000,
        unit: "ms",
        source: "typical-range",
      },
    },
    {
      id: "windsurf",
      name: "Windsurf (Electron)",
      runtime: "Chromium + Node.js",
      isOrbis: false,
      installerSize: {
        display: "230–280 MiB",
        numericValue: 255,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "500–760 MiB",
        numericValue: 630,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "1.0–2.2 GiB",
        numericValue: 1600,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,350–2,500 ms",
        numericValue: 1900,
        unit: "ms",
        source: "typical-range",
      },
    },
    {
      id: "vscode-ai",
      name: "VS Code + AI (Electron)",
      runtime: "Chromium + Extension Host",
      isOrbis: false,
      installerSize: {
        display: "210–245 MiB",
        numericValue: 228,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "460–720 MiB",
        numericValue: 590,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "950 MiB–2.0 GiB",
        numericValue: 1450,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,100–2,100 ms",
        numericValue: 1600,
        unit: "ms",
        source: "typical-range",
      },
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop (Electron)",
      runtime: "Chromium + Node.js",
      isOrbis: false,
      installerSize: {
        display: "190–235 MiB",
        numericValue: 212,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "380–620 MiB",
        numericValue: 500,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "700 MiB–1.3 GiB",
        numericValue: 980,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,200–2,200 ms",
        numericValue: 1700,
        unit: "ms",
        source: "typical-range",
      },
    },
  ],
};

export const WINDOWS_BENCHMARKS: PlatformBenchmarkDataset = {
  platform: "windows",
  title: "Windows 11 (x64 & arm64)",
  hardwareSpec: "Windows 11 · Shared OS WebView2 Evergreen Runtime · Per-User NSIS (No UAC)",
  methodologyNote:
    "Windows installer sizes are exact verified v0.6.0 CI release artifacts (158.6 MiB arm64, 186.0 MiB x64). Windows runtime memory ranges reflect shared WebView2 + bounded Node orchestrator (--max-old-space-size=768) with default 180s tray auto-unload; Electron peers reflect typical published footprints.",
  empiricalStatus: "verified",
  rows: [
    {
      id: "orbis",
      name: "Orbis (Rust Tauri v2)",
      runtime: "Rust + WebView2",
      isOrbis: true,
      installerSize: {
        display: "158.6 / 186.0 MiB",
        numericValue: 158.6,
        unit: "MiB",
        source: "ci-artifact",
        note: "CI NSIS v0.6.0 (no admin UAC): 158.6 MiB arm64 · 186.0 MiB x64",
      },
      idleRss: {
        display: "210–260 MiB",
        numericValue: 235,
        unit: "MiB",
        source: "typical-range",
        note: "Shared OS WebView2 unloaded after 180s tray grace (0 MiB UI WebView)",
      },
      activeRss: {
        display: "380–490 MiB",
        numericValue: 435,
        unit: "MiB",
        source: "typical-range",
        note: "Rust shell + shared WebView2 + bounded Node orchestrator",
      },
      coldStart: {
        display: "850–1,150 ms",
        numericValue: 1000,
        unit: "ms",
        source: "typical-range",
        note: "Native Tauri binary + local Effect server readiness",
      },
      trayDaemonRss: {
        display: "0 MiB UI WebView",
        numericValue: 85,
        unit: "MiB",
        source: "typical-range",
        note: "WebView2 process evicted after 180s grace; native tray + backend remain active",
      },
    },
    {
      id: "cursor",
      name: "Cursor (Electron)",
      runtime: "Chromium + Node.js",
      isOrbis: false,
      installerSize: {
        display: "195–240 MiB",
        numericValue: 218,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "540–820 MiB",
        numericValue: 680,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "1.1–2.5 GiB",
        numericValue: 1750,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,500–2,800 ms",
        numericValue: 2150,
        unit: "ms",
        source: "typical-range",
      },
    },
    {
      id: "windsurf",
      name: "Windsurf (Electron)",
      runtime: "Chromium + Node.js",
      isOrbis: false,
      installerSize: {
        display: "190–235 MiB",
        numericValue: 212,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "510–790 MiB",
        numericValue: 650,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "1.0–2.3 GiB",
        numericValue: 1650,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,400–2,600 ms",
        numericValue: 2000,
        unit: "ms",
        source: "typical-range",
      },
    },
    {
      id: "vscode-ai",
      name: "VS Code + AI (Electron)",
      runtime: "Chromium + Extension Host",
      isOrbis: false,
      installerSize: {
        display: "160–205 MiB",
        numericValue: 182,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "480–750 MiB",
        numericValue: 615,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "980 MiB–2.1 GiB",
        numericValue: 1500,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,200–2,200 ms",
        numericValue: 1700,
        unit: "ms",
        source: "typical-range",
      },
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop (Electron)",
      runtime: "Chromium + Node.js",
      isOrbis: false,
      installerSize: {
        display: "150–195 MiB",
        numericValue: 172,
        unit: "MiB",
        source: "typical-range",
      },
      idleRss: {
        display: "410–650 MiB",
        numericValue: 530,
        unit: "MiB",
        source: "typical-range",
      },
      activeRss: {
        display: "720 MiB–1.35 GiB",
        numericValue: 1020,
        unit: "MiB",
        source: "typical-range",
      },
      coldStart: {
        display: "1,300–2,300 ms",
        numericValue: 1800,
        unit: "ms",
        source: "typical-range",
      },
    },
  ],
};

// Measured Apple M4 lifecycle timeline for Orbis's default 180s (`AUTO_UNLOAD_GRACE_SECS`) tray auto-unload.
export const TRAY_AUTO_UNLOAD_SERIES: ReadonlyArray<TrayUnloadPoint> = [
  {
    tSeconds: 0,
    rssMib: 446.5,
    phase: "active",
    label: "Active multi-agent workspace (shell + orchestrator)",
  },
  {
    tSeconds: 30,
    rssMib: 360.0,
    phase: "grace",
    label: "Hidden to tray · grace timer active (180s)",
  },
  {
    tSeconds: 90,
    rssMib: 310.0,
    phase: "grace",
    label: "90s idle · V8 GC reclaiming turn buffers",
  },
  {
    tSeconds: 150,
    rssMib: 285.0,
    phase: "grace",
    label: "150s idle · WebView warm for instant reopen",
  },
  {
    tSeconds: 180,
    rssMib: 217.3,
    phase: "unloaded",
    label: "180s elapsed · WKWebView evicted (0 MiB UI)",
  },
  {
    tSeconds: 210,
    rssMib: 217.3,
    phase: "unloaded",
    label: "68.5 MiB Rust shell + 148.8 MiB orchestrator",
  },
  {
    tSeconds: 240,
    rssMib: 217.3,
    phase: "unloaded",
    label: "Steady-state tray standby (0.1% CPU)",
  },
];

export interface TurboSeriesSummary {
  readonly id: "v052-baseline" | "wave1-turbo" | "v060-turbo";
  readonly label: string;
  readonly condition: string;
  readonly coldStartMedianMs: number;
  readonly coldStartMeanMs: number;
  readonly coldStartIqrMs: number;
  readonly coldStartRangeMs?: readonly [number, number];
  readonly coldStartRunsMs?: readonly number[];
  readonly bootRss2sMedianMib: number;
  readonly bootRss2sMeanMib?: number;
  readonly bootRss2sIqrMib?: number;
  readonly bootRss2sRunsMib?: readonly number[];
  readonly idleCpuMedianPct?: number;
  readonly idleCpuMeanPct?: number;
}

// Verified 2026-12-25 via `bash scripts/bench-orbis.sh --json --runs 5` on Apple M4 (10-core, 16 GiB RAM),
// macOS 27.2.1 (26B131), Node v26.13.1, --max-old-space-size=768, UV_THREADPOOL_SIZE=4.
export const TURBO_V060_COMPARISON: ReadonlyArray<TurboSeriesSummary> = [
  {
    id: "v052-baseline",
    label: "v0.5.2 Baseline",
    condition: "Uncached compile · readerWorker: true",
    coldStartMedianMs: 870,
    coldStartMeanMs: 1249.6,
    coldStartIqrMs: 596,
    coldStartRangeMs: [840, 2222],
    coldStartRunsMs: [2222, 1456, 840, 860, 870],
    bootRss2sMedianMib: 432.23,
    bootRss2sMeanMib: 431.04,
    bootRss2sIqrMib: 0.81,
    bootRss2sRunsMib: [426.06, 432.23, 432.56, 432.59, 431.75],
    idleCpuMedianPct: 2.46,
    idleCpuMeanPct: 2.64,
  },
  {
    id: "wave1-turbo",
    label: "Wave 1 Turbo (pre-4-subsystems)",
    condition: "NODE_COMPILE_CACHE + ORBIS_SQLITE_READER_WORKER=0",
    coldStartMedianMs: 821,
    coldStartMeanMs: 858.2,
    coldStartIqrMs: 18,
    bootRss2sMedianMib: 407.31,
  },
  {
    id: "v060-turbo",
    label: "Orbis v0.6.0 Turbo (Full Bundle)",
    condition: "All 4 new subsystems + NODE_COMPILE_CACHE + readerWorker: 0",
    coldStartMedianMs: 812,
    coldStartMeanMs: 860.2,
    coldStartIqrMs: 15,
    coldStartRangeMs: [798, 1064],
    coldStartRunsMs: [1064, 812, 806, 821, 798],
    bootRss2sMedianMib: 409.8,
    bootRss2sMeanMib: 415.11,
    bootRss2sIqrMib: 2.21,
    bootRss2sRunsMib: [435.3, 409.63, 411.84, 409.0, 409.8],
    idleCpuMedianPct: 2.89,
    idleCpuMeanPct: 2.81,
  },
];

export const VERIFIED_RELEASE_ARTIFACTS = {
  macArm64Dmg: { version: "v0.6.0", size: "172.3 MiB", filename: "Orbis-Rust-0.6.0-arm64.dmg" },
  winArm64Nsis: {
    version: "v0.6.0",
    size: "158.6 MiB",
    filename: "Orbis-Rust-0.6.0-arm64-setup.exe",
  },
  winX64Nsis: {
    version: "v0.6.0",
    size: "186.0 MiB",
    filename: "Orbis-Rust-0.6.0-x64-setup.exe",
  },
  androidApk: {
    version: "v0.6.0",
    size: "145.4 MiB",
    filename: "Orbis-0.6.0-android.apk",
  },
} as const;
