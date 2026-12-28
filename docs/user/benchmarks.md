# Orbis `v1.0.0` GA Systems Benchmark Report (`ORBIS-TR-2026-03`)

Companion empirical report for Orbis **`v1.0.0` GA ("Ultra-Lean, Local AI, Diff 3.0 &amp; Signed Supply Chain")**, updating [`docs/benchmarks/orbis-systems-benchmark-paper.tex`](../benchmarks/orbis-systems-benchmark-paper.tex) (`ORBIS-TR-2026-03`) and [`scripts/bench-orbis.sh`](../../scripts/bench-orbis.sh).

Every number in Tables 1–3 below was measured directly on real hardware or taken verbatim from exact release artifact byte counts. Non-local framework figures are never mixed into empirical rows and appear strictly separated in Table 4 (**Published Literature Context**).

---

## Testbed &amp; Measurement Configuration

- **Hardware &amp; OS:** Apple M4 (`arm64`, `10`-core CPU, `16 GiB` unified RAM), `macOS 27.2.1 (26B131)`.
- **Runtime:** Bundled Node `v26.13.1` (`/Applications/Orbis.app/Contents/Resources/server/node`), `--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`.
- **`v1.0.0` GA Runtime &amp; Bundle Configuration:**
  - `apps/web/dist` (`40.81 MiB`, `42,793,609` bytes, `653` files): adds Diff 3.0 Impact Map &amp; per-file revert, Live MCP Probe &amp; per-tool toggles, Ollama Hardware Advisor &amp; 1-click Pull, Pipeline Studio &amp; trace export, and Project Brain popover (`+0.14 MiB` vs `v0.9.0`; `-78.4%` vs `v0.7.0` `188.96 MiB`).
  - `apps/server/dist` (`32.70 MiB`, `34,283,256` bytes, `88` files): `simd.wasm` only (`32.67 MiB` in `v0.9.0`, `33.78 MiB` in `v0.8.0`).
  - Server flags: `NODE_COMPILE_CACHE` enabled, `ORBIS_SQLITE_READER_WORKER=0`, `checkpointWorker: false`.
  - Packaging: `native/desktop-tauri` built with Cargo `LTO=true` and `ULFO` (`LZFSE`) DMG compression (`Orbis-Rust-1.0.0-arm64.dmg`, `78.41 MiB`, `82,220,255` bytes).

---

## 1. Longitudinal Isolated Server Benchmark (`N=5`, Apple M4)

Measured via `bash scripts/bench-orbis.sh --json --runs 5` against an isolated temporary directory and ephemeral port, polling until HTTP `200` and sampling RSS and CPU delta after a `2s` settle window.

| Release                               | Condition                                                                                                                               | Cold Start Median | Cold Start Mean | Cold Start IQR |            Min / Max |             2s Server RSS Median (Mean / IQR) | Idle CPU Median (Mean) |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------: | --------------: | -------------: | -------------------: | --------------------------------------------: | ---------------------: |
| `v0.5.2` Baseline (`2026-12-25`)      | Uncached compile · `readerWorker: true` · `checkpointWorker: true`                                                                      |          `870 ms` |    `1,249.6 ms` |       `596 ms` |   `840` / `2,222 ms` |          `432.23 MiB` (`431.04` / `0.81 MiB`) |      `2.46%` (`2.64%`) |
| `v0.6.0` Turbo (`2026-12-25`)         | `NODE_COMPILE_CACHE` · `readerWorker: 0` · `checkpointWorker: true`                                                                     |          `812 ms` |      `860.2 ms` |        `15 ms` |   `798` / `1,064 ms` |          `409.80 MiB` (`415.11` / `2.21 MiB`) |      `2.89%` (`2.81%`) |
| `v0.8.0` Featherweight (`2026-12-26`) | `55.65 MiB` web bundle · `NODE_COMPILE_CACHE` · `readerWorker: 0`                                                                       |          `854 ms` |      `847.6 ms` |        `59 ms` |     `807` / `888 ms` |           `410.44 MiB` (&mdash; / `2.50 MiB`) |                &mdash; |
| `v0.9.0` Ultra-Lean (`2026-12-27`)    | `40.67 MiB` web bundle · `checkpointWorker: false` · `readerWorker: 0` · `NODE_COMPILE_CACHE`                                           |          `851 ms` |      `917.2 ms` |         `6 ms` |   `833` / `1,196 ms` |          `409.30 MiB` (`414.00` / `0.46 MiB`) |      `2.44%` (`2.44%`) |
| **`v1.0.0` GA (`2026-12-27`)**        | `40.81 MiB` web bundle · Diff 3.0 · Live MCP Probe · Ollama Pull · `checkpointWorker: false` · `readerWorker: 0` · `NODE_COMPILE_CACHE` |      **`824 ms`** |  **`835.6 ms`** |    **`46 ms`** | **`786` / `900 ms`** | **`409.23 MiB`** (`396.13`* / **`1.72 MiB`**) |  **`1.96%`** (`1.85%`) |

- **`v1.0.0` Raw Runs (`N=5`):** Cold start `[786, 824, 857, 811, 900] ms`; 2s RSS `[343.95*, 409.23, 409.95, 409.63, 407.91] MiB`.
- **\*Run 1 Sleep/Wake Footnote:** Run 1 experienced a macOS sleep/wake pause during the `2s` settle window (`wallSettleMs=922097`, allowing V8 GC to settle to `343.95 MiB`); runs 2–5 settled in `2042–2075 ms` at `407.91–409.95 MiB`.
- **vs. `v0.5.2` Baseline:** Cold-start mean drops `-33.1%` (`1,249.6 ms` &rarr; `835.6 ms`), median drops `-46 ms` (`870 ms` &rarr; `824 ms`), IQR tightens `13.0x` (`596 ms` &rarr; `46 ms`), and 2s median server RSS drops `-23.00 MiB` (`-5.3%`).

---

## 2. Direct Head-to-Head Desktop Measurement (Apple M4)

**Methodology:** Isolated fresh profile, single small workspace file, `15s` settled idle, all helper, renderer, and WebKit XPC processes summed via `ps(1)` RSS and `du -sk` disk footprint on the same Apple M4 (`10`-core, `16 GiB` RAM, `macOS 27.2.1`).

| Application                                                      | Runtime                          |                   Process Count |                             Core / Shell+Node RSS |                      WebView / Renderer RSS |               Total Settled Idle RSS |                       Installed App Disk Size |
| ---------------------------------------------------------------- | -------------------------------- | ------------------------------: | ------------------------------------------------: | ------------------------------------------: | -----------------------------------: | --------------------------------------------: |
| **Orbis `v0.9.0` (Cold Active UI)**                              | Rust Tauri v2 + `WKWebView`      | `5` (`2` core + `3` WebKit XPC) | **`537.73 MiB`** (`118.69` shell + `419.05` Node) | `301.25 MiB` (`32.02` + `253.28` + `15.95`) |                     **`838.98 MiB`** |              **`242.38 MiB`** (`248,196 KiB`) |
| **Orbis `v1.0.0` Live Standby Host** (`/Applications/Orbis.app`) | Rust Tauri v2 (no active window) |      `2` core (`+1` ACP bridge) |  **`316.19 MiB`** (`44.72` shell + `271.47` Node) |                          `0 MiB` (unloaded) |  **`316.19 MiB`** (`+65.77 MiB` ACP) |              **`243.35 MiB`** (`249,188 KiB`) |
| **VS Code `1.147.0`**                                            | Electron (Chromium + Node)       |                            `11` |                                           &mdash; |                                     &mdash; | **`1,674.11 MiB`** (`2.00x` cold UI) | **`1,010.66 MiB`** (`1,034,912 KiB`, `4.17x`) |
| **Antigravity `2.38.0`** (disk-only)                             | Electron (Chromium + Node)       |                         &mdash; |                                           &mdash; |                                     &mdash; |        Omitted (active host session) |     **`516.31 MiB`** (`528,700 KiB`, `2.13x`) |

- **Orbis `v1.0.0` Staged `.app` Disk Breakdown (`242.46 MiB` / `248,284 KiB`):** Rust shell binary `20.46 MiB` + staged server directory `221.24 MiB` (Node binary `140.54 MiB`, `node_modules` `47.80 MiB`, compiled `dist` `32.89 MiB`) — `4.17x` smaller than VS Code `1.147.0` (`1,010.66 MiB`) and `2.13x` smaller than Antigravity `2.38.0` (`516.31 MiB`). (`v0.9.0` staged `.app` was `242.38 MiB` / `248,196 KiB`.)

---

## 3. Verified Release Artifacts &amp; Bundle Diet

Exact byte counts from local `v1.0.0` packaging (`Orbis-Rust-1.0.0-arm64.dmg`) and `Gariqz/Orbis` GitHub Release CI builds (`v0.5.2`–`v0.9.0`).

| Version      | Artifact / Surface                                                          | Platform / Format             |                                    Exact Size | Notes                                                                                |
| ------------ | --------------------------------------------------------------------------- | ----------------------------- | --------------------------------------------: | ------------------------------------------------------------------------------------ |
| **`v1.0.0`** | `Orbis-Rust-1.0.0-arm64.dmg` (local build)                                  | macOS `arm64` ULFO (LZFSE)    |              **`78.41 MiB`** (`82,220,255` B) | Cargo `LTO=true`; `-54.5%` vs `v0.6.0` (`172.27 MiB`), `-54.6%` vs `v0.7.0`          |
| **`v1.0.0`** | `apps/web/dist` (no `.map`)                                                 | Embedded web UI (`653` files) |              **`40.81 MiB`** (`42,793,609` B) | `+0.14 MiB` vs `v0.9.0` (`40.67 MiB`); `-78.4%` vs `v0.7.0` (`188.96 MiB`)           |
| **`v1.0.0`** | `apps/server/dist` (no `.map`)                                              | Bundled server (`88` files)   |              **`32.70 MiB`** (`34,283,256` B) | `simd.wasm` only (`32.67 MiB` in `v0.9.0`, `33.78 MiB` in `v0.8.0`)                  |
| **`v0.9.0`** | `Orbis-Rust-0.9.0-arm64-setup.exe` / `.msi` (CI)                            | Windows `arm64` NSIS / MSI    |                 **`51.48 MiB`** / `69.65 MiB` | `53,978,694` / `73,032,659` B (`-67.6%` vs `v0.7.0` `158.80 MiB`)                    |
| **`v0.9.0`** | `Orbis-Rust-0.9.0-x64-setup.exe` / `.msi` (CI)                              | Windows `x64` NSIS / MSI      |                 **`65.54 MiB`** / `96.94 MiB` | `68,723,229` / `101,651,928` B (`-64.8%` vs `v0.7.0`; `2.49x` smaller than Electron) |
| **`v0.9.0`** | `Orbis-Rust-0.9.0-arm64.dmg` (CI)                                           | macOS `arm64` DMG             |                  `79.71 MiB` (`83,583,954` B) | CI DMG (`78.41 MiB` local ULFO in `v0.9.0` and `v1.0.0`)                             |
| **`v0.9.0`** | `Orbis-0.9.0-android.apk` (CI)                                              | Android `arm64-v8a` APK       |                `102.82 MiB` (`107,817,761` B) | `arm64-v8a` + R8/ProGuard shrinking                                                  |
| `v0.8.0`     | `Orbis-Rust-0.8.0-arm64.dmg` (CI)                                           | macOS `arm64` DMG             |                  `85.64 MiB` (`89,800,269` B) | &mdash;                                                                              |
| `v0.8.0`     | `Orbis-Rust-0.8.0-arm64-setup.exe` / `.msi` (CI)                            | Windows `arm64` NSIS / MSI    |                     `72.41 MiB` / `72.95 MiB` | `75,923,971` / `76,494,051` B                                                        |
| `v0.8.0`     | `Orbis-Rust-0.8.0-x64-setup.exe` / `.msi` (CI)                              | Windows `x64` NSIS / MSI      |                **`99.76 MiB`** / `100.24 MiB` | `104,606,152` / `105,109,224` B (`-38.8%` vs Electron `163.09 MiB`)                  |
| `v0.8.0`     | `Orbis-0.8.0-x64.exe` (CI Electron ref)                                     | Windows `x64` Electron        |                `163.09 MiB` (`171,008,809` B) | Electron baseline comparison build                                                   |
| `v0.8.0`     | `Orbis-0.8.0-android.apk` (CI)                                              | Android `arm64-v8a` APK       |                `102.74 MiB` (`107,727,217` B) | R8/ProGuard shrinking                                                                |
| `v0.7.0`     | `Orbis-Rust-0.7.0-{arm64.dmg, arm64-setup.exe, x64-setup.exe, android.apk}` | Multi-OS CI artifacts         | `172.66` / `158.80` / `186.13` / `145.57 MiB` | Pre-bundle-diet baseline (`apps/web/dist` `188.96 MiB`)                              |
| `v0.6.0`     | `Orbis-Rust-0.6.0-{arm64.dmg, arm64-setup.exe, x64-setup.exe, android.apk}` | Multi-OS CI artifacts         | `172.27` / `158.63` / `185.98` / `145.35 MiB` | Pre-bundle-diet baseline                                                             |
| `v0.5.2`     | `Orbis-Rust-0.5.2-{arm64.dmg, arm64-setup.exe, x64-setup.exe, android.apk}` | Multi-OS CI artifacts         | `172.10` / `158.40` / `185.78` / `145.19 MiB` | Initial baseline                                                                     |

---

## 4. Published Literature Context (Non-Local Baselines)

The figures below come from published architectural literature and vendor documentation rather than local execution on this testbed. They provide architectural context only and are not direct head-to-head runs against Orbis `v1.0.0`.

| System                    | Runtime                    | Published Baseline Metric                                                                         | Citation                                                                                        |
| ------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Tauri v2 (empty base app) | Rust + OS WebView          | `30-80 MiB` idle RSS, `3-10 MiB` installer (base shell, no sidecar)                               | Tauri v2 Architecture &amp; Comparative Engineering Literature (`tauri.app`; `rustify.rs` 2025) |
| Electron (base app)       | Chromium + Node.js         | `150-400 MiB` idle RSS, `120-200 MiB` installer (base shell)                                      | Reis et al., USENIX Security 2009 / Electron Process Model Docs                                 |
| Zed (native editor)       | Rust + GPUI (GPU-rendered) | `120-200 MiB` idle RSS, `&lt;200 ms` cold startup (editor only, no multi-agent Node orchestrator) | Zed Engineering Blog (`zed.dev`)                                                                |

---

## Threats to Validity

1. **Single-Host Sample (`Apple M4`, `N=5`):** Isolated server cold-start and head-to-head desktop captures were collected on one Apple M4 machine (`16 GiB` RAM, `macOS 27.2.1`). In `v1.0.0`, Run 1 experienced a macOS sleep/wake pause during the `2s` settle window (`wallSettleMs=922097`), allowing V8 GC to settle to `343.95 MiB`, while Runs 2–5 settled in `2042–2075 ms` at `407.91–409.95 MiB`.
2. **Local vs. CI Artifact Provenance for `v1.0.0`:** `Orbis-Rust-1.0.0-arm64.dmg` (`78.41 MiB`) and the `v1.0.0` web/server bundle sizes were measured from the local Apple Silicon release build; Windows `x64`/`arm64` (`65.54` / `51.48 MiB`), macOS CI DMG (`79.71 MiB`), and Android APK (`102.82 MiB`) figures reflect verified `v0.9.0` release CI artifacts until `v1.0.0` release CI completes.
3. **Host-Active Antigravity RSS Omission:** Antigravity `2.38.0` (`516.31 MiB` on disk) was excluded from live RSS comparison because an active Antigravity session was orchestrating the benchmark run on the host; measuring it under an active workload would confound idle comparison.
4. **Pre-GC Boot RSS vs. Live Standby:** `scripts/bench-orbis.sh` records server RSS `2s` after boot (`409.23 MiB` median in `v1.0.0`), before V8 completes post-startup garbage collection. Long-lived tray standby (`271.47 MiB` Node + `44.72 MiB` Rust shell = `316.19 MiB` in the live `/Applications/Orbis.app` snapshot, plus `65.77 MiB` for 1 ACP bridge) settles lower once the WebView is unloaded.
5. **Cross-Architecture &amp; OS Differences:** `WKWebView` XPC memory (`301.25 MiB` across 3 XPC helpers in `v0.9.0` cold UI) is owned by macOS WebKit and varies with OS version and shared WebView2 behavior on Windows.

---

## Reproduce Locally

**macOS / Linux:**

```bash
# Machine-readable JSON output across N=5 isolated cold-start runs
bash scripts/bench-orbis.sh --json --runs 5

# Human-readable Markdown summary
bash scripts/bench-orbis.sh
```

**Windows 11 (`x64` &amp; `arm64`, PowerShell):**

```powershell
pwsh -File scripts/bench-orbis.ps1 -Json
```
