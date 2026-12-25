# Orbis `v0.6.0` Systems Benchmark Report

Companion reference to the US-Letter technical report [`docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf`](../benchmarks/Orbis-Systems-Benchmark-2026.pdf) (`ORBIS-TR-2026-01`, `v0.6.0`, citing 16 verified IEEE/ACM/IETF references), the interactive web paper (`/paper`), and the reproducible harness [`scripts/bench-orbis.sh`](../../scripts/bench-orbis.sh).

<p align="center">
  <a href="https://gariqz.github.io/Orbis/#benchmarks"><strong>▶ Open Interactive Benchmark Studio</strong></a> &nbsp;·&nbsp;
  <a href="https://gariqz.github.io/Orbis/paper"><strong>Read Formal Research Paper</strong></a> &nbsp;·&nbsp;
  <a href="../benchmarks/Orbis-Systems-Benchmark-2026.pdf"><strong>Download US-Letter PDF</strong></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../.github/readme/benchmarks/bench-kpi-strip-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../.github/readme/benchmarks/bench-kpi-strip-light.svg" />
    <img src="../../.github/readme/benchmarks/bench-kpi-strip-light.svg" width="100%" alt="Orbis key performance indicators: 68.5 MiB Rust shell, 217.3 MiB settled desktop standby (v0.5.1), 0 MiB UI WebView in tray, 812 ms v0.6.0 Turbo cold start median (IQR 15 ms, -31.2% mean)" />
  </picture>
</p>

---

## Hardware &amp; Runtime Configuration

- **Testbed:** Apple M4 (`arm64`, 10-core, `16 GiB` RAM), `macOS 27.2.1 (26B131)`, bundled Node `v26.13.1`.
- **Releases Covered:** Orbis **`v0.6.0`** isolated server suite (`2026-12-25`), **`v0.5.2`** CI release artifacts ([`Gariqz/Orbis` releases](https://github.com/Gariqz/Orbis/releases/latest)), and **`v0.5.1`** live `/Applications/Orbis.app` desktop capture (`2026-12-24`).
- **`v0.6.0` Turbo Changes:**
  - `NODE_COMPILE_CACHE` removes repeat JS parse/compile variance (`596 ms` IQR &rarr; `15 ms` IQR, `-31.2%` mean boot).
  - `ORBIS_SQLITE_READER_WORKER=0` drops the extra single-user reader thread while keeping `writerWorker: true` non-blocking.
  - Lazy `orbis-hud` pre-warm with `60s` idle destroy in `ptt` mode, plus removal of the dead Inter font import from the main UI bundle.
  - Zero-idle subsystems: WhatsApp AI Auto-Responder, Zero-Docker DAG Automation Studio (`playwright-core` loaded lazily), SkillForge (`agentskills.io`, top-3 progressive loading), and `node:tls` Email Gateway (`0 MiB` &amp; zero network I/O when disabled).
- **Preserved Wave 1 Bounds:** `tray_sleep_mode = "auto-unload"` (`180s` grace), `--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`, SQLite `8 MiB` page cache / `32 MiB` WAL cap, and lazy loading for `@ff-labs/fff-node` and the Claude Agent SDK.

---

## Cross-Platform Footprint &amp; Startup Comparison

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../.github/readme/benchmarks/bench-memory-comparison-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../.github/readme/benchmarks/bench-memory-comparison-light.svg" />
    <img src="../../.github/readme/benchmarks/bench-memory-comparison-light.svg" width="100%" alt="Orbis Rust Tauri v2 vs Electron AI coding workstations memory comparison on macOS Apple Silicon M4 and Windows 11" />
  </picture>
</p>

**Provenance Legend:**

- `[Measured]` — Direct Apple M4 empirical capture via [`scripts/bench-orbis.sh`](../../scripts/bench-orbis.sh) or live `/Applications/Orbis.app` inspection.
- `[Artifact]` — Exact `Gariqz/Orbis` CI release artifact size.
- `[Est. WebView2]` — Projected Windows 11 range combining shared WebView2 with `--max-old-space-size=768` and `180s` tray auto-unload.
- `[Electron Range]` — Typical published/observed multi-process Electron range (not captured simultaneously on M4).

### macOS Apple Silicon (`arm64`)

| Application                                               | Runtime                         | Installer / DMG                                            | Idle / Background RSS                                                    | Active Session RSS                                                          | Cold Start (HTTP 200 Ready)                       | Tray Standby UI                     | Source                      |
| --------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------- | --------------------------- |
| **Orbis (`v0.6.0` Turbo / `v0.5.1` shell / `v0.5.2` CI)** | **Rust Tauri v2 + `WKWebView`** | **`172.1 MiB`** (`v0.5.2` DMG; `344 MiB` `v0.5.1` on disk) | **`217.3 MiB`** (`v0.5.1` live: `68.5` shell + `148.8` Node; `0.1%` CPU) | **`446.5 MiB`** (`v0.5.1` live: `71.8` shell + `374.7` Node; 3 ACP bridges) | **`812 ms`** (`v0.6.0` Turbo median, `15 ms` IQR) | **`0 MiB` UI** (`180s` auto-unload) | `[Measured]` / `[Artifact]` |
| Cursor                                                    | Electron (Chromium + Node)      | `240–290 MiB`                                              | `520–780 MiB`                                                            | `1.1–2.4 GiB`                                                               | `1,400–2,600 ms`                                  | Full Chromium resident              | `[Electron Range]`          |
| Windsurf                                                  | Electron (Chromium + Node)      | `230–280 MiB`                                              | `500–760 MiB`                                                            | `1.0–2.2 GiB`                                                               | `1,350–2,500 ms`                                  | Full Chromium resident              | `[Electron Range]`          |
| VS Code + AI                                              | Electron + Extension Host       | `210–245 MiB`                                              | `460–720 MiB`                                                            | `0.95–2.0 GiB`                                                              | `1,100–2,100 ms`                                  | Full Chromium resident              | `[Electron Range]`          |
| Claude Desktop                                            | Electron (Chromium + Node)      | `190–235 MiB`                                              | `380–620 MiB`                                                            | `0.70–1.3 GiB`                                                              | `1,200–2,200 ms`                                  | Full Chromium resident              | `[Electron Range]`          |

### Windows 11 (`x64` &amp; `arm64`)

| Application               | Runtime                    | Installer (`.exe`)                                                    | Idle / Background RSS | Active Session RSS | Cold Start (Ready) | Tray Standby UI                     | Source                           |
| ------------------------- | -------------------------- | --------------------------------------------------------------------- | --------------------- | ------------------ | ------------------ | ----------------------------------- | -------------------------------- |
| **Orbis (Rust Tauri v2)** | **Rust + Shared WebView2** | **`158.4 MiB`** (`arm64`) / **`185.8 MiB`** (`x64`), `v0.5.2`, no UAC | **`210–260 MiB`**     | **`380–490 MiB`**  | **`850–1,150 ms`** | **`0 MiB` UI** (`180s` auto-unload) | `[Artifact]` / `[Est. WebView2]` |
| Cursor                    | Electron (Chromium + Node) | `195–240 MiB`                                                         | `540–820 MiB`         | `1.1–2.5 GiB`      | `1,500–2,800 ms`   | Full Chromium resident              | `[Electron Range]`               |
| Windsurf                  | Electron (Chromium + Node) | `190–235 MiB`                                                         | `510–790 MiB`         | `1.0–2.3 GiB`      | `1,400–2,600 ms`   | Full Chromium resident              | `[Electron Range]`               |
| VS Code + AI              | Electron + Extension Host  | `160–205 MiB`                                                         | `480–750 MiB`         | `0.98–2.1 GiB`     | `1,200–2,200 ms`   | Full Chromium resident              | `[Electron Range]`               |
| Claude Desktop            | Electron (Chromium + Node) | `150–195 MiB`                                                         | `410–650 MiB`         | `0.72–1.35 GiB`    | `1,300–2,300 ms`   | Full Chromium resident              | `[Electron Range]`               |

---

## Voice Pipeline Latency &amp; Standby Egress

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../../.github/readme/benchmarks/bench-installer-voice-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../../.github/readme/benchmarks/bench-installer-voice-light.svg" />
    <img src="../../.github/readme/benchmarks/bench-installer-voice-light.svg" width="100%" alt="Orbis installer artifact sizes across macOS arm64 DMG and Windows arm64/x64 NSIS alongside hands-free voice pipeline latency and standby egress" />
  </picture>
</p>

| Platform Path                                 | Speech Engine &amp; AEC                                                                              | Model Download                                                         | Wake Latency                          | Standby Network Egress                    | Notes                                                                                                                  |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **macOS Desktop (`v0.5.0+`)**                 | In-process `SFSpeechRecognizer` + `AVAudioEngine` hardware AEC                                       | **`0 MB`**                                                             | **`<150 ms`**                         | **`0 bytes`**                             | On-device `"Orbis"` wake word (`en-US`), hardware barge-in, auto mic teardown when muted/locked, `0%` idle GPU Orb HUD |
| **Windows / Web / iOS `16.4+` PWA / Android** | Zero-key **Cloudflare Workers AI** relay (`@cf/openai/whisper-large-v3-turbo`) or BYO provider reuse | **`0 MB`** (relay) / optional local `Qwen3-ASR-0.6B` / `Whisper-Small` | `<400 ms` `/ws/orbis-voice` fast-path | **`0 bytes`** in `localOnly` standby gate | Fallback across `Groq Whisper v3 Turbo`, `OpenAI`, `Gemini 2.5 Flash-Lite`, `OpenRouter`, and `xAI` + neural TTS       |

---

## Empirical Measurements (`scripts/bench-orbis.sh --json --runs 5`)

### `v0.6.0` Turbo vs. Wave 1 Turbo vs. `v0.5.2` Baseline (`2026-12-25`, Isolated Server)

Each run boots an isolated temporary workspace and fresh DB, polls until HTTP `200`, and samples RSS and CPU delta over a `2s` settle window (`--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`).

| Configuration                                                  | Runs (`N`) |                 Cold Start Median |                         Cold Start Mean |                Cold Start IQR |                Min / p25 / p75 / Max |                    2s Settled Server RSS Median (Mean / IQR) | Idle CPU Median (Mean) |
| -------------------------------------------------------------- | ---------: | --------------------------------: | --------------------------------------: | ----------------------------: | -----------------------------------: | -----------------------------------------------------------: | ---------------------: |
| **`v0.5.2` Baseline** (uncached compile, `readerWorker: true`) |        `5` |                          `870 ms` |                            `1,249.6 ms` |                      `596 ms` | `840` / `860` / `1,456` / `2,222 ms` |                     `432.23 MiB` (`431.04 MiB` / `0.81 MiB`) |      `2.46%` (`2.64%`) |
| **Wave 1 Turbo** (pre-4-subsystems)                            |        `5` |                          `821 ms` |                              `858.2 ms` |                       `18 ms` |                              &mdash; |                      `407.31 MiB` (`-24.92 MiB` vs baseline) |                &mdash; |
| **`Orbis v0.6.0` Turbo (Full Bundle, 4 new subsystems)**       |        `5` | **`812 ms`** (`-58 ms` / `-6.7%`) | **`860.2 ms`** (`-389.4 ms` / `-31.2%`) | **`15 ms`** (`39.7x` tighter) |   `798` / `806` / `821` / `1,064 ms` | **`409.80 MiB`** (`-22.43 MiB` / `-5.2%`; `415.11` / `2.21`) |      `2.89%` (`2.81%`) |

- **`v0.5.2` Baseline Runs:** Cold start `[2222, 1456, 840, 860, 870] ms`; 2s RSS `[426.06, 432.23, 432.56, 432.59, 431.75] MiB`.
- **`v0.6.0` Turbo Runs:** Cold start `[1064, 812, 806, 821, 798] ms`; 2s RSS `[435.30, 409.63, 411.84, 409.00, 409.80] MiB` (Run 1 warms `NODE_COMPILE_CACHE`; Runs 2–5 settle at `798–821 ms` and `409.00–411.84 MiB`).

### Historical `v0.5.1` Isolated Cold-Start Reference (`2026-12-24`, `N=5` per Batch, 131 Migrations)

| Batch       | Condition                       | Runs (`N`) | Cold Start Median | Cold Start IQR |             p25 / p75 |             Min / Max |    2s Post-Boot Pre-GC RSS Median (IQR) | 2s Settle CPU Delta Median |
| ----------- | ------------------------------- | ---------: | ----------------: | -------------: | --------------------: | --------------------: | --------------------------------------: | -------------------------: |
| **Batch 1** | Warm filesystem cache           |        `5` |      **`804 ms`** |         `3 ms` |   `803 ms` / `806 ms` | `794 ms` / `1,137 ms` | **`432.2–432.4 MiB`** (`0.27–0.69 MiB`) |              `2.43%–2.45%` |
| **Batch 2** | Post-rebuild cold V8 code cache |        `5` |    **`1,015 ms`** |       `145 ms` | `893 ms` / `1,038 ms` | `851 ms` / `1,066 ms` | **`432.2–432.4 MiB`** (`0.27–0.69 MiB`) |              `2.43%–2.45%` |

### Live `/Applications/Orbis.app` Process Snapshots (`v0.5.1` Desktop Capture)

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

### Verified Release Artifacts &amp; Disk Footprint (`Gariqz/Orbis`)

| Artifact                               | Platform / Target               | Size                                  | Source       | Notes                                                    |
| -------------------------------------- | ------------------------------- | ------------------------------------- | ------------ | -------------------------------------------------------- |
| `Orbis-Rust-<version>-arm64.dmg`       | macOS `arm64` DMG (`v0.5.2`)    | **`172.1 MiB`** (`180,455,880` bytes) | `[Artifact]` | Drag-to-Applications DMG with bundled Node `v26.13.1`    |
| `Orbis-Rust-<version>-arm64-setup.exe` | Windows `arm64` NSIS (`v0.5.2`) | **`158.4 MiB`**                       | `[Artifact]` | Per-user installer, no admin UAC required                |
| `Orbis-Rust-<version>-x64-setup.exe`   | Windows `x64` NSIS (`v0.5.2`)   | **`185.8 MiB`**                       | `[Artifact]` | Per-user installer, no admin UAC required                |
| `Orbis-<version>-android.apk`          | Android APK (`v0.5.2`)          | **`145.2 MiB`**                       | `[Artifact]` | Companion mobile APK over Orbis Tunnel / Tailscale / LAN |
| `/Applications/Orbis.app` (`v0.5.1`)   | macOS `arm64` installed bundle  | **`344 MiB`** (`352,256 KiB`)         | `[Measured]` | Unpacked app bundle on disk with bundled Node `v26.13.1` |

---

## Methodology, Provenance &amp; Limitations

1. **Isolation &amp; Safety:** [`scripts/bench-orbis.sh`](../../scripts/bench-orbis.sh) creates a fresh temp directory per run, binds an ephemeral localhost port, and terminates only its spawned PID. It never touches external user state.
2. **Pre-GC Server Boot vs. Settled Desktop Shell:** `scripts/bench-orbis.sh` samples standalone server RSS `2s` post-boot while migrations and imports are pre-GC (`432.23 MiB` baseline vs. `409.80 MiB` `v0.6.0` Turbo). Live desktop standby (`v0.5.1`) drops post-GC to `217.3 MiB` (`68.5` Rust shell + `148.8` Node).
3. **External ACP Child Bridges:** Active core RSS (`446.5 MiB`) excludes external user-launched provider bridges (`216.8 MiB` across `3` concurrent ACP bridges in the `v0.5.1` live snapshot).
4. **Cross-Platform Scope:** macOS values are direct M4 measurements and exact CI artifact sizes; Windows runtime numbers are `[Est. WebView2]` projections paired with exact `v0.5.2` CI installer sizes (`158.4 MiB` `arm64`, `185.8 MiB` `x64`), and competitor rows are `[Electron Range]` baselines.

---

## Reproduce Locally

**macOS / Linux:**

```bash
# Human-readable Markdown summary (--runs N overrides default N=5)
bash scripts/bench-orbis.sh

# Machine-readable JSON output
bash scripts/bench-orbis.sh --json
```

**Windows 11 (`x64` &amp; `arm64`, PowerShell):**

```powershell
powershell -ExecutionPolicy Bypass -File scripts/bench-orbis.ps1
pwsh -File scripts/bench-orbis.ps1 -Json
```
