export type BenchmarkSource = "measured" | "local-build" | "ci-artifact";

export interface BenchmarkEnvironment {
  readonly generatedAt: string;
  readonly version: string;
  readonly reportId: string;
  readonly os: string;
  readonly arch: string;
  readonly cpuBrand: string;
  readonly cpuCores: number;
  readonly totalRamBytes: number;
  readonly totalRamGiB: number;
  readonly nodeBinary: string;
  readonly nodeVersion: string;
  readonly serverEntry: string;
  readonly serverSource: string;
  readonly nodeFlags: readonly string[];
  readonly uvThreadpoolSize: string;
  readonly command: string;
}

export interface ServerLongitudinalRun {
  readonly id:
    | "v052-baseline"
    | "v060-turbo"
    | "v080-featherweight"
    | "v090-ultra-lean"
    | "v100-ga";
  readonly version: "v0.5.2" | "v0.6.0" | "v0.8.0" | "v0.9.0" | "v1.0.0";
  readonly label: string;
  readonly condition: string;
  readonly date: string;
  readonly coldStartRunsMs?: readonly number[];
  readonly coldStartMinMs: number;
  readonly coldStartMedianMs: number;
  readonly coldStartMaxMs: number;
  readonly coldStartIqrMs: number;
  readonly coldStartMeanMs: number;
  readonly bootRss2sRunsMib?: readonly number[];
  readonly bootRss2sMedianMib: number;
  readonly bootRss2sIqrMib: number;
  readonly bootRss2sMeanMib?: number;
  readonly idleCpuMedianPct?: number;
  readonly idleCpuMeanPct?: number;
  readonly note?: string;
}

export interface WebBundleVersion {
  readonly version: "v0.7.0" | "v0.8.0" | "v0.9.0" | "v1.0.0";
  readonly mib: number;
  readonly bytes?: number;
  readonly files?: number;
  readonly deltaVsV070Pct: number;
  readonly note: string;
}

export interface ServerDistSummary {
  readonly version: "v1.0.0";
  readonly serverOnlyMiB: number;
  readonly serverOnlyBytes: number;
  readonly serverOnlyFiles: number;
  readonly v090ServerOnlyMiB: number;
  readonly v080ServerOnlyMiB: number;
  readonly wasmFiles: readonly string[];
}

export interface DesktopHeadToHeadDataset {
  readonly methodology: string;
  readonly orbisV090Tauri: {
    readonly name: string;
    readonly runtime: string;
    readonly procsTree: number;
    readonly procsNewWebKit: number;
    readonly totalProcs: number;
    readonly shellRssMiB: number;
    readonly backendNodeRssMiB: number;
    readonly helperRssMiB: number;
    readonly webkitRssMiB: number;
    readonly webkitXpcBreakdownMiB: readonly [number, number, number];
    readonly coreTotalRssMiB: number;
    readonly totalWithWebKitRssMiB: number;
  };
  readonly orbisLiveStandbyHost: {
    readonly name: string;
    readonly appPath: string;
    readonly appDiskKiB: number;
    readonly appDiskMiB: number;
    readonly shellRssMiB: number;
    readonly shellCpuPct: number;
    readonly backendNodeRssMiB: number;
    readonly backendNodeCpuPct: number;
    readonly shellPlusNodeMiB: number;
    readonly acpBridgesCount: number;
    readonly acpBridgesTotalRssMiB: number;
  };
  readonly vscodeElectron: {
    readonly name: string;
    readonly runtime: string;
    readonly version: string;
    readonly procs: number;
    readonly totalIdleRssMiB: number;
    readonly totalCpuPct: number;
    readonly appDiskMiB: number;
    readonly rssRatioVsOrbisColdUi: number;
    readonly diskRatioVsOrbis: number;
    readonly note: string;
  };
  readonly antigravityDiskOnly: {
    readonly name: string;
    readonly version: string;
    readonly appDiskMiB: number;
    readonly diskRatioVsOrbis: number;
    readonly note: string;
  };
  readonly diskBreakdown: {
    readonly orbisV100AppMiB: number;
    readonly orbisV100AppKiB: number;
    readonly orbisV100ShellBinaryMiB: number;
    readonly orbisV100ServerDirMiB: number;
    readonly orbisV100ServerNodeMiB: number;
    readonly orbisV100ServerNodeModulesMiB: number;
    readonly orbisV100ServerDistMiB: number;
    readonly orbisV100DmgBytes: number;
    readonly orbisV100DmgMiB: number;
    readonly orbisV090AppMiB: number;
    readonly orbisV090AppKiB: number;
    readonly orbisV090ShellBinaryMiB: number;
    readonly orbisV090ServerDirMiB: number;
    readonly orbisV090ServerNodeMiB: number;
    readonly orbisV090ServerNodeModulesMiB: number;
    readonly orbisV090ServerDistMiB: number;
    readonly orbisV090DmgBytes: number;
    readonly orbisV090DmgMiB: number;
    readonly vscodeVersion: string;
    readonly vscodeAppMiB: number;
    readonly vscodeAppKiB: number;
    readonly antigravityVersion: string;
    readonly antigravityAppMiB: number;
    readonly antigravityAppKiB: number;
  };
}

export interface ArtifactEvolutionEntry {
  readonly version: string;
  readonly label: string;
  readonly source: "local-build" | "ci-artifact";
  readonly platform: string;
  readonly runtime: string;
  readonly filename: string;
  readonly mib: number;
  readonly bytes: number;
  readonly note?: string;
}

export interface PublishedLiteratureBaseline {
  readonly name: string;
  readonly runtime: string;
  readonly metric: string;
  readonly source: string;
}

export const BENCHMARK_ENV: BenchmarkEnvironment = {
  generatedAt: "2026-12-27T20:20:15.967Z",
  version: "1.0.0",
  reportId: "ORBIS-TR-2026-03",
  os: "macOS 27.2.1 (26B131)",
  arch: "arm64",
  cpuBrand: "Apple M4",
  cpuCores: 10,
  totalRamBytes: 17179869184,
  totalRamGiB: 16,
  nodeBinary: "/Applications/Orbis.app/Contents/Resources/server/node",
  nodeVersion: "v26.13.1",
  serverEntry: "apps/server/dist/bin.mjs",
  serverSource: "workspace",
  nodeFlags: ["--max-old-space-size=768"],
  uvThreadpoolSize: "4",
  command: "bash scripts/bench-orbis.sh --json --runs 5",
};

export const SERVER_LONGITUDINAL_N5: ReadonlyArray<ServerLongitudinalRun> = [
  {
    id: "v052-baseline",
    version: "v0.5.2",
    label: "v0.5.2 Baseline",
    condition: "Uncached compile · readerWorker: true · checkpointWorker: true",
    date: "2026-12-25",
    coldStartRunsMs: [2222, 1456, 840, 860, 870],
    coldStartMinMs: 840,
    coldStartMedianMs: 870,
    coldStartMaxMs: 2222,
    coldStartIqrMs: 596,
    coldStartMeanMs: 1249.6,
    bootRss2sRunsMib: [426.06, 432.23, 432.56, 432.59, 431.75],
    bootRss2sMedianMib: 432.23,
    bootRss2sIqrMib: 0.81,
    bootRss2sMeanMib: 431.04,
    idleCpuMedianPct: 2.46,
    idleCpuMeanPct: 2.64,
  },
  {
    id: "v060-turbo",
    version: "v0.6.0",
    label: "v0.6.0 Turbo",
    condition: "NODE_COMPILE_CACHE · readerWorker: 0 · checkpointWorker: true",
    date: "2026-12-25",
    coldStartRunsMs: [1064, 812, 806, 821, 798],
    coldStartMinMs: 798,
    coldStartMedianMs: 812,
    coldStartMaxMs: 1064,
    coldStartIqrMs: 15,
    coldStartMeanMs: 860.2,
    bootRss2sRunsMib: [435.3, 409.63, 411.84, 409.0, 409.8],
    bootRss2sMedianMib: 409.8,
    bootRss2sIqrMib: 2.21,
    bootRss2sMeanMib: 415.11,
    idleCpuMedianPct: 2.89,
    idleCpuMeanPct: 2.81,
  },
  {
    id: "v080-featherweight",
    version: "v0.8.0",
    label: "v0.8.0 Featherweight",
    condition: "55.65 MiB web bundle · NODE_COMPILE_CACHE · readerWorker: 0",
    date: "2026-12-26",
    coldStartMinMs: 807,
    coldStartMedianMs: 854,
    coldStartMaxMs: 888,
    coldStartIqrMs: 59,
    coldStartMeanMs: 847.6,
    bootRss2sMedianMib: 410.44,
    bootRss2sIqrMib: 2.5,
  },
  {
    id: "v090-ultra-lean",
    version: "v0.9.0",
    label: "v0.9.0 Ultra-Lean",
    condition:
      "40.67 MiB web bundle · checkpointWorker: false · readerWorker: 0 · NODE_COMPILE_CACHE",
    date: "2026-12-27",
    coldStartRunsMs: [1196, 856, 833, 851, 850],
    coldStartMinMs: 833,
    coldStartMedianMs: 851,
    coldStartMaxMs: 1196,
    coldStartIqrMs: 6,
    coldStartMeanMs: 917.2,
    bootRss2sRunsMib: [434.94, 407.16, 409.3, 409.52, 409.06],
    bootRss2sMedianMib: 409.3,
    bootRss2sIqrMib: 0.46,
    bootRss2sMeanMib: 414,
    idleCpuMedianPct: 2.44,
    idleCpuMeanPct: 2.44,
  },
  {
    id: "v100-ga",
    version: "v1.0.0",
    label: "v1.0.0 GA",
    condition:
      "40.81 MiB web bundle · Diff 3.0 · Live MCP Probe · Ollama Pull · checkpointWorker: false · readerWorker: 0 · NODE_COMPILE_CACHE",
    date: "2026-12-27",
    coldStartRunsMs: [786, 824, 857, 811, 900],
    coldStartMinMs: 786,
    coldStartMedianMs: 824,
    coldStartMaxMs: 900,
    coldStartIqrMs: 46,
    coldStartMeanMs: 835.6,
    bootRss2sRunsMib: [343.95, 409.23, 409.95, 409.63, 407.91],
    bootRss2sMedianMib: 409.23,
    bootRss2sIqrMib: 1.72,
    bootRss2sMeanMib: 396.13,
    idleCpuMedianPct: 1.96,
    idleCpuMeanPct: 1.85,
    note: "Run 1 experienced a macOS sleep/wake pause during the 2s settle window (wallSettleMs=922097, allowing V8 GC to settle to 343.95 MiB); runs 2-5 settled in 2042-2075 ms at 407.91-409.95 MiB.",
  },
];

export const DESKTOP_HEAD_TO_HEAD_M4: DesktopHeadToHeadDataset = {
  methodology:
    "Isolated fresh profile, single small workspace file, 15s settled idle, all helper/renderer/XPC processes included via ps(1) RSS and du -sk disk size on identical Apple M4 (10-core, 16 GiB RAM, macOS 27.2.1).",
  orbisV090Tauri: {
    name: "Orbis v0.9.0 (Cold Active UI, Tauri v2 + WKWebView)",
    runtime: "Rust shell + Node v26.13.1 + WKWebView XPC",
    procsTree: 2,
    procsNewWebKit: 3,
    totalProcs: 5,
    shellRssMiB: 118.69,
    backendNodeRssMiB: 419.05,
    helperRssMiB: 0.0,
    webkitRssMiB: 301.25,
    webkitXpcBreakdownMiB: [32.02, 253.28, 15.95],
    coreTotalRssMiB: 537.73,
    totalWithWebKitRssMiB: 838.98,
  },
  orbisLiveStandbyHost: {
    name: "Orbis v1.0.0 Live Standby Host",
    appPath: "/Applications/Orbis.app",
    appDiskKiB: 249188,
    appDiskMiB: 243.35,
    shellRssMiB: 44.72,
    shellCpuPct: 0,
    backendNodeRssMiB: 271.47,
    backendNodeCpuPct: 0.7,
    shellPlusNodeMiB: 316.19,
    acpBridgesCount: 1,
    acpBridgesTotalRssMiB: 65.77,
  },
  vscodeElectron: {
    name: "VS Code 1.147.0 (Electron, 0 extensions)",
    runtime: "Chromium + Electron Helper + Extension Host",
    version: "1.147.0",
    procs: 11,
    totalIdleRssMiB: 1674.11,
    totalCpuPct: 0.0,
    appDiskMiB: 1010.66,
    rssRatioVsOrbisColdUi: 2.0,
    diskRatioVsOrbis: 4.17,
    note: "0 extensions enabled; isolated user-data-dir after 15s idle",
  },
  antigravityDiskOnly: {
    name: "Antigravity IDE 2.38.0",
    version: "2.38.0",
    appDiskMiB: 516.31,
    diskRatioVsOrbis: 2.13,
    note: "Disk footprint measured directly; runtime RSS omitted to avoid perturbing the active host session.",
  },
  diskBreakdown: {
    orbisV100AppMiB: 242.46,
    orbisV100AppKiB: 248284,
    orbisV100ShellBinaryMiB: 20.46,
    orbisV100ServerDirMiB: 221.24,
    orbisV100ServerNodeMiB: 140.54,
    orbisV100ServerNodeModulesMiB: 47.8,
    orbisV100ServerDistMiB: 32.89,
    orbisV100DmgBytes: 82220255,
    orbisV100DmgMiB: 78.41,
    orbisV090AppMiB: 242.38,
    orbisV090AppKiB: 248196,
    orbisV090ShellBinaryMiB: 20.39,
    orbisV090ServerDirMiB: 221.21,
    orbisV090ServerNodeMiB: 140.54,
    orbisV090ServerNodeModulesMiB: 47.8,
    orbisV090ServerDistMiB: 32.87,
    orbisV090DmgBytes: 82222295,
    orbisV090DmgMiB: 78.41,
    vscodeVersion: "1.147.0",
    vscodeAppMiB: 1010.66,
    vscodeAppKiB: 1034912,
    antigravityVersion: "2.38.0",
    antigravityAppMiB: 516.31,
    antigravityAppKiB: 528700,
  },
};

export const WEB_BUNDLE_EVOLUTION: ReadonlyArray<WebBundleVersion> = [
  {
    version: "v0.7.0",
    mib: 188.96,
    deltaVsV070Pct: 0,
    note: "Baseline before bundle diet (@betteroffice WASM, CJK fonts, 3D GLBs, dead Shiki)",
  },
  {
    version: "v0.8.0",
    mib: 55.65,
    files: 1063,
    deltaVsV070Pct: -70.5,
    note: "Removed @betteroffice WASM, 3D GLBs, CJK .zst fonts; isolated voice-hud.html",
  },
  {
    version: "v0.9.0",
    mib: 40.67,
    bytes: 42650456,
    files: 649,
    deltaVsV070Pct: -78.5,
    note: "Stubbed dead Shiki backend (454 files), excluded en.json, trimmed pdfjs-dist",
  },
  {
    version: "v1.0.0",
    mib: 40.81,
    bytes: 42793609,
    files: 653,
    deltaVsV070Pct: -78.4,
    note: "Added Diff 3.0 Impact Map/Revert, Live MCP Probe & tool toggles, Ollama Advisor/Pull, Pipeline Studio, Project Brain (+0.14 MiB vs v0.9.0; -78.4% vs v0.7.0)",
  },
];

export const SERVER_DIST_V100: ServerDistSummary = {
  version: "v1.0.0",
  serverOnlyMiB: 32.7,
  serverOnlyBytes: 34283256,
  serverOnlyFiles: 88,
  v090ServerOnlyMiB: 32.67,
  v080ServerOnlyMiB: 33.78,
  wasmFiles: ["simd.wasm"],
};

export const ARTIFACT_EVOLUTION: ReadonlyArray<ArtifactEvolutionEntry> = [
  {
    version: "v1.0.0",
    label: "v1.0.0 Local macOS ULFO DMG",
    source: "local-build",
    platform: "macOS arm64",
    runtime: "Tauri v2 (ULFO LZFSE, Cargo LTO=true)",
    filename: "Orbis-Rust-1.0.0-arm64.dmg",
    mib: 78.41,
    bytes: 82220255,
    note: "-54.5% vs v0.6.0 DMG (172.27 MiB)",
  },
  {
    version: "v0.9.0",
    label: "v0.9.0 CI Win arm64 NSIS",
    source: "ci-artifact",
    platform: "Windows arm64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.9.0-arm64-setup.exe",
    mib: 51.48,
    bytes: 53978694,
    note: "-67.6% vs v0.7.0 Win arm64 NSIS (158.80 MiB)",
  },
  {
    version: "v0.9.0",
    label: "v0.9.0 CI Win x64 NSIS",
    source: "ci-artifact",
    platform: "Windows x64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.9.0-x64-setup.exe",
    mib: 65.54,
    bytes: 68723229,
    note: "-64.8% vs v0.7.0 (186.13 MiB); 2.49x smaller than Electron (163.09 MiB)",
  },
  {
    version: "v0.9.0",
    label: "v0.9.0 CI Win arm64 MSI",
    source: "ci-artifact",
    platform: "Windows arm64",
    runtime: "Tauri v2 + WebView2 (MSI)",
    filename: "Orbis-Rust-0.9.0-arm64.msi",
    mib: 69.65,
    bytes: 73032659,
  },
  {
    version: "v0.9.0",
    label: "v0.9.0 CI Win x64 MSI",
    source: "ci-artifact",
    platform: "Windows x64",
    runtime: "Tauri v2 + WebView2 (MSI)",
    filename: "Orbis-Rust-0.9.0-x64.msi",
    mib: 96.94,
    bytes: 101651928,
  },
  {
    version: "v0.9.0",
    label: "v0.9.0 CI macOS arm64 DMG",
    source: "ci-artifact",
    platform: "macOS arm64",
    runtime: "Tauri v2",
    filename: "Orbis-Rust-0.9.0-arm64.dmg",
    mib: 79.71,
    bytes: 83583954,
  },
  {
    version: "v0.9.0",
    label: "v0.9.0 CI Android APK",
    source: "ci-artifact",
    platform: "Android",
    runtime: "Capacitor / WebView",
    filename: "Orbis-0.9.0-android.apk",
    mib: 102.82,
    bytes: 107817761,
  },
  {
    version: "v0.8.0",
    label: "v0.8.0 CI macOS arm64 DMG",
    source: "ci-artifact",
    platform: "macOS arm64",
    runtime: "Tauri v2",
    filename: "Orbis-Rust-0.8.0-arm64.dmg",
    mib: 85.64,
    bytes: 89800269,
  },
  {
    version: "v0.8.0",
    label: "v0.8.0 CI Win x64 Tauri NSIS",
    source: "ci-artifact",
    platform: "Windows x64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.8.0-x64-setup.exe",
    mib: 99.76,
    bytes: 104606152,
    note: "-38.8% vs v0.8.0 Electron x64 ref (163.09 MiB)",
  },
  {
    version: "v0.8.0",
    label: "v0.8.0 CI Win x64 Electron Ref",
    source: "ci-artifact",
    platform: "Windows x64",
    runtime: "Electron (comparison build)",
    filename: "Orbis-0.8.0-x64.exe",
    mib: 163.09,
    bytes: 171008809,
    note: "Same-release Electron reference",
  },
  {
    version: "v0.8.0",
    label: "v0.8.0 CI Win arm64 NSIS",
    source: "ci-artifact",
    platform: "Windows arm64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.8.0-arm64-setup.exe",
    mib: 72.41,
    bytes: 75923971,
  },
  {
    version: "v0.8.0",
    label: "v0.8.0 CI Android APK",
    source: "ci-artifact",
    platform: "Android",
    runtime: "Capacitor / WebView",
    filename: "Orbis-0.8.0-android.apk",
    mib: 102.74,
    bytes: 107727217,
  },
  {
    version: "v0.7.0",
    label: "v0.7.0 CI macOS arm64 DMG",
    source: "ci-artifact",
    platform: "macOS arm64",
    runtime: "Tauri v2",
    filename: "Orbis-Rust-0.7.0-arm64.dmg",
    mib: 172.66,
    bytes: 181045873,
  },
  {
    version: "v0.7.0",
    label: "v0.7.0 CI Win x64 NSIS",
    source: "ci-artifact",
    platform: "Windows x64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.7.0-x64-setup.exe",
    mib: 186.13,
    bytes: 195174900,
  },
  {
    version: "v0.7.0",
    label: "v0.7.0 CI Win arm64 NSIS",
    source: "ci-artifact",
    platform: "Windows arm64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.7.0-arm64-setup.exe",
    mib: 158.8,
    bytes: 166509395,
  },
  {
    version: "v0.7.0",
    label: "v0.7.0 CI Android APK",
    source: "ci-artifact",
    platform: "Android",
    runtime: "Capacitor / WebView",
    filename: "Orbis-0.7.0-android.apk",
    mib: 145.57,
    bytes: 152638958,
  },
  {
    version: "v0.6.0",
    label: "v0.6.0 CI macOS arm64 DMG",
    source: "ci-artifact",
    platform: "macOS arm64",
    runtime: "Tauri v2",
    filename: "Orbis-Rust-0.6.0-arm64.dmg",
    mib: 172.27,
    bytes: 180633134,
  },
  {
    version: "v0.6.0",
    label: "v0.6.0 CI Win x64 NSIS",
    source: "ci-artifact",
    platform: "Windows x64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.6.0-x64-setup.exe",
    mib: 185.98,
    bytes: 195015617,
  },
  {
    version: "v0.6.0",
    label: "v0.6.0 CI Win arm64 NSIS",
    source: "ci-artifact",
    platform: "Windows arm64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.6.0-arm64-setup.exe",
    mib: 158.63,
    bytes: 166330242,
  },
  {
    version: "v0.6.0",
    label: "v0.6.0 CI Android APK",
    source: "ci-artifact",
    platform: "Android",
    runtime: "Capacitor / WebView",
    filename: "Orbis-0.6.0-android.apk",
    mib: 145.35,
    bytes: 152414446,
  },
  {
    version: "v0.5.2",
    label: "v0.5.2 CI macOS arm64 DMG",
    source: "ci-artifact",
    platform: "macOS arm64",
    runtime: "Tauri v2",
    filename: "Orbis-Rust-0.5.2-arm64.dmg",
    mib: 172.1,
    bytes: 180455880,
  },
  {
    version: "v0.5.2",
    label: "v0.5.2 CI Win x64 NSIS",
    source: "ci-artifact",
    platform: "Windows x64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.5.2-x64-setup.exe",
    mib: 185.78,
    bytes: 194799963,
  },
  {
    version: "v0.5.2",
    label: "v0.5.2 CI Win arm64 NSIS",
    source: "ci-artifact",
    platform: "Windows arm64",
    runtime: "Tauri v2 + WebView2",
    filename: "Orbis-Rust-0.5.2-arm64-setup.exe",
    mib: 158.4,
    bytes: 166097802,
  },
  {
    version: "v0.5.2",
    label: "v0.5.2 CI Android APK",
    source: "ci-artifact",
    platform: "Android",
    runtime: "Capacitor / WebView",
    filename: "Orbis-0.5.2-android.apk",
    mib: 145.19,
    bytes: 152243242,
  },
];

export const PUBLISHED_LITERATURE_BASELINES: ReadonlyArray<PublishedLiteratureBaseline> = [
  {
    name: "Tauri v2 (empty base app)",
    runtime: "Rust + OS WebView",
    metric: "30-80 MiB idle RSS, 3-10 MiB installer (base shell, no sidecar)",
    source:
      "Tauri v2 Architecture & Comparative Engineering Literature (tauri.app; rustify.rs 2025)",
  },
  {
    name: "Electron (base app)",
    runtime: "Chromium + Node.js",
    metric: "150-400 MiB idle RSS, 120-200 MiB installer (base shell)",
    source: "Reis et al., USENIX Security 2009 / Electron Process Model Docs",
  },
  {
    name: "Zed (native editor)",
    runtime: "Rust + GPUI (GPU-rendered)",
    metric:
      "120-200 MiB idle RSS, <200 ms cold startup (editor only, no multi-agent Node orchestrator)",
    source: "Zed Engineering Blog (zed.dev)",
  },
];

export const VERIFIED_RELEASE_ARTIFACTS = {
  macArm64Dmg: {
    version: "v1.0.0",
    size: "78.4 MiB",
    filename: "Orbis-Rust-1.0.0-arm64.dmg",
    source: "local-build",
    bytes: 82220255,
  },
  winArm64Nsis: {
    version: "v0.9.0 CI",
    size: "51.5 MiB",
    filename: "Orbis-Rust-0.9.0-arm64-setup.exe",
    source: "ci-artifact",
    bytes: 53978694,
  },
  winX64Nsis: {
    version: "v0.9.0 CI",
    size: "65.5 MiB",
    filename: "Orbis-Rust-0.9.0-x64-setup.exe",
    source: "ci-artifact",
    bytes: 68723229,
  },
  androidApk: {
    version: "v0.9.0 CI",
    size: "102.8 MiB",
    filename: "Orbis-0.9.0-android.apk",
    source: "ci-artifact",
    bytes: 107817761,
  },
} as const;
