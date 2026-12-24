# Orbis `v0.5.1` Systems Benchmark Report

Companion summary to the formal US-Letter technical report [`docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf`](../benchmarks/Orbis-Systems-Benchmark-2026.pdf) (`ORBIS-TR-2026-01`), the interactive web paper (`/paper`), and the reproducible measurement harness [`scripts/bench-orbis.sh`](../../scripts/bench-orbis.sh).

<p align="center">
  <a href="https://gariqz.github.io/Orbis/#benchmarks"><strong>▶ Open Interactive Benchmark Studio</strong></a> &nbsp;·&nbsp;
  <a href="https://gariqz.github.io/Orbis/paper"><strong>Read Formal Research Paper</strong></a> &nbsp;·&nbsp;
  <a href="../benchmarks/Orbis-Systems-Benchmark-2026.pdf"><strong>Download US-Letter PDF</strong></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../.github/readme/benchmarks/bench-kpi-strip-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../.github/readme/benchmarks/bench-kpi-strip-light.svg" />
    <img src="../../.github/readme/benchmarks/bench-kpi-strip-light.svg" width="100%" alt="Orbis v0.5.1 key performance indicators: 68.5 MiB Rust shell, 217.3 MiB settled standby, 0 MiB UI WebView in tray, 804 ms warm cold start, 170.4 MiB macOS arm64 DMG" />
  </picture>
</p>

---

## Hardware &amp; Runtime Configuration

- **Release Evaluated:** Orbis **`v0.5.1`** ([`Gariqz/Orbis` releases](https://github.com/Gariqz/Orbis/releases/latest))
- **Primary Empirical Testbed:** Apple M4 (`arm64`, 10-core, `16 GiB` RAM), `macOS 27.2.1 (26B131)`, bundled Node `v26.13.1`
- **Wave 1 Runtime Optimizations (Default Shipped Behavior):**
  - **Tray WebView Auto-Unload:** `tray_sleep_mode = "auto-unload"` with a `180s` idle grace period evicts `WKWebView` (macOS) / `WebView2` (Windows) to **`0 MiB` UI RAM** while keeping the native Rust tray, Node orchestrator, and voice daemon alive.
  - **Bounded Node V8 &amp; Thread Pool:** Orchestrator launches with `--max-old-space-size=768` (configurable via `ORBIS_SERVER_MAX_OLD_SPACE_MB`) and `UV_THREADPOOL_SIZE=4`.
  - **Bounded SQLite Storage:** `PRAGMA cache_size = -8000` (`8 MiB` page cache cap) and `WAL_SIZE_LIMIT_BYTES = 32 MiB` (reduced from `128 MiB`).
  - **Lazy Subsystem Loading:** Workspace search index (`@ff-labs/fff-node`) and Claude Agent SDK load on demand rather than blocking boot.

---

## Cross-Platform Footprint &amp; Startup Comparison

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../.github/readme/benchmarks/bench-memory-comparison-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../.github/readme/benchmarks/bench-memory-comparison-light.svg" />
    <img src="../../.github/readme/benchmarks/bench-memory-comparison-light.svg" width="100%" alt="Orbis Rust Tauri v2 vs Electron AI coding workstations memory comparison on macOS Apple Silicon M4 and Windows 11" />
  </picture>
</p>

**Source Classification:**

- **Measured (Apple M4):** Directly captured on the Apple M4 testbed using [`scripts/bench-orbis.sh`](../../scripts/bench-orbis.sh) and live `/Applications/Orbis.app` inspection.
- **Exact CI Artifact:** Exact byte sizes of published `Gariqz/Orbis` release installers.
- **Estimated Shared-WebView2 Range (Windows):** Projected Windows 11 footprint combining exact Windows CI artifacts, bounded `--max-old-space-size=768` orchestrator behavior, and OS-shared WebView2 auto-unload.
- **Typical Electron Range:** Published and commonly observed multi-process Electron ranges; **not** measured simultaneously in a single side-by-side M4 capture.

### macOS Apple Silicon (`arm64`)

| Application        | Runtime                         | Installer / DMG                                            | Idle / Background RSS                                     | Active Session RSS                                           | Cold Start (HTTP 200 Ready)               | Tray Standby UI                     | Source                    |
| ------------------ | ------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------- | ----------------------------------- | ------------------------- |
| **Orbis `v0.5.1`** | **Rust Tauri v2 + `WKWebView`** | **`170.4 MiB`** (`178,699,726` bytes; `344 MiB` installed) | **`217.3 MiB`** (`68.5` shell + `148.8` Node; `0.1%` CPU) | **`446.5 MiB`** (`71.8` shell + `374.7` Node; 3 ACP bridges) | **`804 ms`** warm-FS (`1,015 ms` cold-V8) | **`0 MiB` UI** (`180s` auto-unload) | Measured / Exact Artifact |
| Cursor             | Electron (Chromium + Node)      | `240–290 MiB`                                              | `520–780 MiB`                                             | `1.1–2.4 GiB`                                                | `1,400–2,600 ms`                          | Full Chromium resident              | Typical Electron Range    |
| Windsurf           | Electron (Chromium + Node)      | `230–280 MiB`                                              | `500–760 MiB`                                             | `1.0–2.2 GiB`                                                | `1,350–2,500 ms`                          | Full Chromium resident              | Typical Electron Range    |
| VS Code + AI       | Electron + Extension Host       | `210–245 MiB`                                              | `460–720 MiB`                                             | `0.95–2.0 GiB`                                               | `1,100–2,100 ms`                          | Full Chromium resident              | Typical Electron Range    |
| Claude Desktop     | Electron (Chromium + Node)      | `190–235 MiB`                                              | `380–620 MiB`                                             | `0.70–1.3 GiB`                                               | `1,200–2,200 ms`                          | Full Chromium resident              | Typical Electron Range    |

### Windows 11 (`x64` &amp; `arm64`)

| Application               | Runtime                    | Installer (`.exe`)                                                                                     | Idle / Background RSS | Active Session RSS | Cold Start (Ready) | Tray Standby UI                     | Source                                      |
| ------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------- | ------------------ | ------------------ | ----------------------------------- | ------------------------------------------- |
| **Orbis (Rust Tauri v2)** | **Rust + Shared WebView2** | **`158.4 MiB`** (`arm64`, `166,061,278` B) / **`185.7 MiB`** (`x64`, `194,754,103` B), per-user no UAC | **`210–260 MiB`**     | **`380–490 MiB`**  | **`850–1,150 ms`** | **`0 MiB` UI** (`180s` auto-unload) | Exact Artifact / Est. Shared-WebView2 Range |
| Cursor                    | Electron (Chromium + Node) | `195–240 MiB`                                                                                          | `540–820 MiB`         | `1.1–2.5 GiB`      | `1,500–2,800 ms`   | Full Chromium resident              | Typical Electron Range                      |
| Windsurf                  | Electron (Chromium + Node) | `190–235 MiB`                                                                                          | `510–790 MiB`         | `1.0–2.3 GiB`      | `1,400–2,600 ms`   | Full Chromium resident              | Typical Electron Range                      |
| VS Code + AI              | Electron + Extension Host  | `160–205 MiB`                                                                                          | `480–750 MiB`         | `0.98–2.1 GiB`     | `1,200–2,200 ms`   | Full Chromium resident              | Typical Electron Range                      |
| Claude Desktop            | Electron (Chromium + Node) | `150–195 MiB`                                                                                          | `410–650 MiB`         | `0.72–1.35 GiB`    | `1,300–2,300 ms`   | Full Chromium resident              | Typical Electron Range                      |

---

## Voice Pipeline Latency &amp; Standby Egress

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../.github/readme/benchmarks/bench-installer-voice-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../.github/readme/benchmarks/bench-installer-voice-light.svg" />
    <img src="../../.github/readme/benchmarks/bench-installer-voice-light.svg" width="100%" alt="Orbis installer artifact sizes across macOS arm64 DMG and Windows arm64/x64 NSIS alongside hands-free voice pipeline latency and standby egress" />
  </picture>
</p>

| Platform Path                                 | Speech Engine &amp; AEC                                                                              | Model Download                                                                | Wake Latency                          | Standby Network Egress                    | Notes                                                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **macOS Desktop (`v0.5.0+`)**                 | In-process Objective-C `SFSpeechRecognizer` + `AVAudioEngine` hardware AEC                           | **`0 MB`**                                                                    | **`<150 ms`**                         | **`0 bytes`**                             | On-device `"Orbis"` wake word (`en-US`), hardware barge-in, automatic mic teardown when muted or locked, `0%` idle GPU Orb HUD           |
| **Windows / Web / iOS `16.4+` PWA / Android** | Zero-key **Cloudflare Workers AI** relay (`@cf/openai/whisper-large-v3-turbo`) or BYO provider reuse | **`0 MB`** (cloud relay) / optional local `Qwen3-ASR-0.6B` or `Whisper Small` | `<400 ms` `/ws/orbis-voice` fast-path | **`0 bytes`** in `localOnly` standby gate | Automatic fallback across `Groq Whisper v3 Turbo`, `OpenAI`, `Gemini 2.5 Flash-Lite`, `OpenRouter`, and `xAI`, plus bilingual neural TTS |

---

## Empirical Measurements (`scripts/bench-orbis.sh --json`)

### Isolated Cold-Start &amp; Fresh-DB Migration (`N=5` per Batch, 131 SQLite Migrations)

Each run boots the bundled Node `v26.13.1` orchestrator against an isolated temporary directory (`0` shared state with live user data), polls readiness until HTTP `200`, and samples RSS and CPU delta across a `2s` post-boot settle window.

| Batch       | Condition                       | Runs (`N`) | Cold Start Median | Cold Start IQR |             p25 / p75 |             Min / Max |    2s Post-Boot Pre-GC RSS Median (IQR) | 2s Settle CPU Delta Median |
| ----------- | ------------------------------- | ---------: | ----------------: | -------------: | --------------------: | --------------------: | --------------------------------------: | -------------------------: |
| **Batch 1** | Warm filesystem cache           |        `5` |      **`804 ms`** |         `3 ms` |   `803 ms` / `806 ms` | `794 ms` / `1,137 ms` | **`432.2–432.4 MiB`** (`0.27–0.69 MiB`) |              `2.43%–2.45%` |
| **Batch 2** | Post-rebuild cold V8 code cache |        `5` |    **`1,015 ms`** |       `145 ms` | `893 ms` / `1,038 ms` | `851 ms` / `1,066 ms` | **`432.2–432.4 MiB`** (`0.27–0.69 MiB`) |              `2.43%–2.45%` |

### Live `/Applications/Orbis.app` Process Snapshots

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../.github/readme/benchmarks/bench-tray-unload-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../.github/readme/benchmarks/bench-tray-unload-light.svg" />
    <img src="../../.github/readme/benchmarks/bench-tray-unload-light.svg" width="100%" alt="Orbis 180-second tray auto-unload memory curve showing UI WebView eviction to 0 MiB while keeping the Rust shell, Node orchestrator, and voice daemon alive" />
  </picture>
</p>

| Workload State                      | Rust Tauri v2 Shell                      | Node Orchestrator (`v26.13.1`)             | Core Combined RSS | UI WebView (`WKWebView`)                 | Notes                                                                      |
| ----------------------------------- | ---------------------------------------- | ------------------------------------------ | ----------------: | ---------------------------------------- | -------------------------------------------------------------------------- |
| **Settled Steady-State Background** | **`68.5 MiB`** (`68.47 MiB`, `0.0%` CPU) | **`148.8 MiB`** (`148.81 MiB`, `0.1%` CPU) |   **`217.3 MiB`** | **`0 MiB`** (evicted after `180s` grace) | Post-GC steady state with native tray, backend, and voice standby active   |
| **Live Active Multi-Agent Session** | **`71.8 MiB`** (`0.0%` CPU)              | **`374.7 MiB`**                            |   **`446.5 MiB`** | Active window                            | Excludes `3` external user-launched ACP child bridges totaling `216.8 MiB` |

### Exact Disk &amp; Release Artifact Sizes (`Gariqz/Orbis`)

| Artifact                           | Platform / Target              | Exact Size                            | Notes                                                         |
| ---------------------------------- | ------------------------------ | ------------------------------------- | ------------------------------------------------------------- |
| `/Applications/Orbis.app`          | macOS `arm64` installed bundle | **`344 MiB`** (`352,256 KiB`)         | Complete signed/local app bundle with bundled Node `v26.13.1` |
| `Orbis-Rust-0.5.1-arm64.dmg`       | macOS `arm64` installer        | **`170.4 MiB`** (`178,699,726` bytes) | Drag-to-Applications DMG                                      |
| `Orbis-Rust-0.4.2-arm64-setup.exe` | Windows `arm64` NSIS           | **`158.4 MiB`** (`166,061,278` bytes) | Per-user installer, no admin UAC required                     |
| `Orbis-Rust-0.4.2-x64-setup.exe`   | Windows `x64` NSIS             | **`185.7 MiB`** (`194,754,103` bytes) | Per-user installer, no admin UAC required                     |

---

## Methodology, Provenance &amp; Limitations

1. **Isolation &amp; Safety:** [`scripts/bench-orbis.sh`](../../scripts/bench-orbis.sh) provisions a fresh temporary directory per run, dynamically binds an ephemeral localhost port, and terminates only the PID it spawned via `cleanup()`. It never reads, writes, or kills external user sessions.
2. **Pre-GC vs. Steady-State RSS:** Isolated cold-start runs measure RSS `2s` after HTTP `200` readiness while initial SQLite migrations (`131` schemas) and module imports are still pre-GC (`432.2–432.4 MiB`). Once settled in live `/Applications/Orbis.app` usage, post-GC orchestrator RSS drops to **`148.8 MiB`** (`217.3 MiB` combined with the `68.5 MiB` Rust shell).
3. **External Agent Child Processes:** Active multi-agent core RSS (**`446.5 MiB`**) covers the Orbis Rust shell and Node orchestrator. External user-launched provider/ACP child processes scale independently (`216.8 MiB` across `3` concurrent ACP bridges in the live snapshot).
4. **Cross-Platform &amp; Peer Comparability:** macOS Orbis figures are direct Apple M4 empirical measurements and CI artifact sizes. Windows Orbis runtime memory and startup figures are estimated shared-WebView2 ranges paired with exact Windows NSIS installer sizes. Competitor rows represent typical published/observed multi-process Electron ranges rather than simultaneous M4 captures.

---

## Reproduce Locally

Run the read-only benchmark suite from the repository root:

**macOS / Linux:**

```bash
# Human-readable Markdown summary
bash scripts/bench-orbis.sh

# Machine-readable JSON output
bash scripts/bench-orbis.sh --json
```

Optional flag: `--runs N` adjusts the number of isolated cold-start iterations (default: `5`).

**Windows 11 (`x64` &amp; `arm64`, PowerShell):**

```powershell
# Human-readable Markdown summary
powershell -ExecutionPolicy Bypass -File scripts/bench-orbis.ps1

# Machine-readable JSON output
pwsh -File scripts/bench-orbis.ps1 -Json
```

Because the Windows 11 runtime figures above are currently estimated shared-WebView2 ranges (`Est. Shared-WebView2 Range`), contributors on Windows 11 can use `scripts/bench-orbis.ps1` to capture and submit physical measurements.
