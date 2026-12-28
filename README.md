<p align="center">
  <img src="./assets/prod/logo.svg" width="80" height="80" alt="Orbis logo" />
</p>

<h1 align="center">Orbis</h1>

<p align="center">
  <strong>Local-first coding agent workstation for macOS, Windows, Linux, web, and mobile.</strong>
</p>

<p align="center">
  <a href="https://gariqz.github.io/Orbis">Website</a> ·
  <a href="https://gariqz.github.io/Orbis/download">Download</a> ·
  <a href="https://gariqz.github.io/Orbis/#benchmarks">Benchmarks</a> ·
  <a href="https://gariqz.github.io/Orbis/paper">IEEEtran Paper</a> ·
  <a href="./docs/user/benchmarks.md">Benchmark Report</a> ·
  <a href="./docs/benchmarks/orbis-systems-benchmark-paper.tex">LaTeX (.tex)</a> ·
  <a href="https://gariqz.github.io/Orbis/docs">Docs</a>
</p>

<p align="center">
  <img src="./.github/readme/hero.webp" width="100%" alt="Orbis workstation showing active coding agents, live timeline, and frosted glass interface" />
</p>

**Orbis `v1.0.0` GA ("Ultra-Lean, Local AI, Diff 3.0 &amp; Signed Supply Chain")** pairs a Rust **Tauri v2** shell with a **`40.81 MiB`** web bundle (`-78.4%` vs `188.96 MiB` in `v0.7.0`), a **`78.41 MiB`** local ULFO macOS DMG (`79.71 MiB` in `v0.9.0` CI), **`51.48 MiB`** (`arm64`) and **`65.54 MiB`** (`x64`) Windows CI installers (`v0.9.0` CI), and a zero-cost Local Ollama coding agent stack. Bring your existing subscriptions—Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, or local Ollama—and orchestrate them from one local-first control plane across desktop, web, and mobile.

---

## Install

Live builds, unified `SHA256SUMS.txt` manifests, and optional detached `SHA256SUMS.txt.sig` signatures publish via [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest) and [gariqz.github.io/Orbis/download](https://gariqz.github.io/Orbis/download).

- **macOS (`arm64`, `macOS 13.5+`):** `Orbis-Rust-<version>-arm64.dmg` (`78.41 MiB` local ULFO DMG in `v1.0.0`; `79.71 MiB` in `v0.9.0` CI)
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash
  ```
  Verifies `SHA256SUMS.txt` fail-closed, backs up `statev2.sqlite`, swaps `/Applications/Orbis.app`, clears quarantine, and launches Orbis. For manual DMG installs, run `xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app`.
- **Windows (`x64` &amp; `arm64`, No-UAC `.exe`):** `Orbis-Rust-<version>-x64-setup.exe` (`65.54 MiB` in `v0.9.0` CI, `-64.8%` vs `v0.7.0`, `2.49x` smaller than Electron `163.09 MiB`) and `Orbis-Rust-<version>-arm64-setup.exe` (`51.48 MiB` in `v0.9.0` CI, `-67.6%` vs `v0.7.0`) — per-user NSIS using shared OS WebView2.
- **Linux (`x64`):** `.deb` and `.AppImage` packages on [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest) with updated `ubuntu-24.04` release packaging.
- **Mobile (`iOS 16.4+` &amp; `Android`):** Pair in 10 seconds via QR PWA from **Settings → Mobile**, or install `Orbis-<version>-android.apk` (`102.82 MiB` in `v0.9.0` CI, enforced `arm64-v8a` release diet plugin).

---

## What's New in Orbis `v1.0.0` GA ("Ultra-Lean, Local AI, Diff 3.0 &amp; Signed Supply Chain")

### Diff Review 3.0, Hybrid Local AI &amp; Live MCP

- **Diff Review 3.0 (Impact Map, Blind 2nd Opinion &amp; Per-File Revert):** Inspect AST-backed blast radius in the **Impact Map** drawer, request a blind cross-model second opinion inline during diff review, and safely revert individual files directly from the diff panel (`ScopedFileRestore`).
- **Hybrid Zero-Cost Local AI (`$0` Fallback):** Built-in **RAM Hardware Advisor** recommends quantized local models matched to host memory, **1-click Ollama Pull** fetches models directly inside setup and provider modals, and `$0` local Ollama text generation provides automatic zero-API-key fallback for summaries, titles, and commit drafts.
- **Live MCP Server Probe &amp; Per-Tool Context Toggles:** Probe configured `stdio` and `http` MCP servers live to inspect discovered tools and latency, then toggle individual tools on or off to keep agent context lean.
- **Pipeline Studio &amp; Redacted Trace Export:** Author and run multi-step agent pipelines visually in `/automations` and export execution traces with automatic secret redaction.
- **Project Brain Popover:** Inspect project memory entries, Crystallized skills, and recall stats at a glance from the sidebar **Project Brain** popover.

### Multi-Surface Parity, Packaging Diet &amp; Supply Chain

- **Mobile Ollama &amp; MCP Probe Parity:** Manage local Ollama providers and run live MCP server probes from **Settings** in `apps/mobile`, alongside Mission Control triage and QR pairing.
- **Linux Release Packaging &amp; Android `arm64-v8a` Diet:** Fixed Linux `.deb` and `.AppImage` bundle collection in release CI and added `withAndroidReleaseDiet.cjs` to strip non-`arm64-v8a` native ABIs during Android release builds.
- **Optional Detached `SHA256SUMS.txt.sig` Signing:** Release CI produces unified `SHA256SUMS.txt` checksums with optional detached `SHA256SUMS.txt.sig` cryptographic signatures when signing keys are configured.
- **Carried-Forward Core Foundations:** Built on the `v0.9.0` stack—`40.81 MiB` web dist (`653` files, `-78.4%` vs `v0.7.0`), `32.70 MiB` server dist (`88` files, `simd.wasm` only), `/board` Mission Control &amp; `/race`, interactive `TaskContract`, SQLite FTS5 SkillForge, OS-native Seatbelt/Bubblewrap sandbox, `127.0.0.1:0` credential proxy, `orbis://` deep links, and `CmdOrCtrl+Shift+Space` quick command.

---

## Verified Benchmarks (`ORBIS-TR-2026-03`, Apple M4)

All measurements below are direct empirical captures from [`scripts/bench-orbis.sh`](./scripts/bench-orbis.sh), [`docs/user/benchmarks.md`](./docs/user/benchmarks.md), and [`docs/benchmarks/orbis-systems-benchmark-paper.tex`](./docs/benchmarks/orbis-systems-benchmark-paper.tex) (`ORBIS-TR-2026-03`) on Apple M4 (`10`-core, `16 GiB` RAM, `macOS 27.2.1`, Node `v26.13.1`), alongside exact CI artifact byte counts from `Gariqz/Orbis` releases.

| Metric                                                        |                          Orbis `v1.0.0` GA (or CI) | Comparison Baseline                            |                                          Delta / Ratio |
| ------------------------------------------------------------- | -------------------------------------------------: | ---------------------------------------------- | -----------------------------------------------------: |
| Web distribution (`apps/web/dist`, no `.map`)                 |                      **`40.81 MiB`** (`653` files) | `188.96 MiB` (`v0.7.0`)                        |                                           **`-78.4%`** |
| Server distribution (`apps/server/dist`)                      |                       **`32.70 MiB`** (`88` files) | `33.78 MiB` (`v0.8.0`)                         |                                            **`-3.2%`** |
| macOS `arm64` DMG (`Orbis-Rust-1.0.0-arm64.dmg`, local ULFO)  |          **`78.41 MiB`** (`79.71 MiB` `v0.9.0` CI) | `172.66 MiB` (`v0.7.0` CI)                     |                                           **`-54.6%`** |
| Windows `arm64` NSIS (`Orbis-Rust-0.9.0-arm64-setup.exe`, CI) |                                    **`51.48 MiB`** | `158.80 MiB` (`v0.7.0` CI)                     |                                           **`-67.6%`** |
| Windows `x64` NSIS (`Orbis-Rust-0.9.0-x64-setup.exe`, CI)     |                                    **`65.54 MiB`** | `163.09 MiB` (Electron `v0.8.0` CI)            |             **`2.49x` smaller** (`-64.8%` vs `v0.7.0`) |
| Server cold start (`N=5`, HTTP 200 ready)                     | **`824 ms`** median (`835.6 ms` mean, `IQR 46 ms`) | `870 ms` median (`v0.5.2`, `1,249.6 ms` mean)  |                                 **`-33.1%` mean boot** |
| Live standby host (`/Applications/Orbis.app`, no window)      |   **`316.19 MiB`** (`44.72` shell + `271.47` Node) | `1,674.11 MiB` (VS Code `1.147.0`, `11` procs) | **`5.29x` less RAM** (`838.98 MiB` active `v0.9.0` UI) |
| Installed `.app` disk footprint (`v1.0.0`, `arm64`)           |                                   **`242.46 MiB`** | `1,010.66 MiB` (VS Code `1.147.0`)             |                                    **`4.17x` smaller** |
| Installed `.app` disk footprint vs. Antigravity               |                                   **`242.46 MiB`** | `516.31 MiB` (Antigravity `2.38.0`)            |                                    **`2.13x` smaller** |

See [`docs/user/benchmarks.md`](./docs/user/benchmarks.md) for the full longitudinal `N=5` tables (including the Run 1 sleep/wake footnote), head-to-head Apple M4 process breakdowns, Windows/Android CI artifact sizes, strictly separated published literature context, and threats to validity.

```bash
# Reproduce isolated server cold-start & RSS benchmark (Apple M4 / macOS / Linux)
bash scripts/bench-orbis.sh --json --runs 5
```

---

## Architecture

| Package                | Role                                                                                                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`          | Effect/WebSocket orchestrator, Ollama pull &amp; `$0` local fallback (`OllamaModelPull`, `TextGeneration`), `McpServerProbeService`, `ScopedFileRestore`, `HarnessPipelineService`, `CredentialProxyService`, `RepoMapService`, `SkillForgeService` |
| `native/desktop-tauri` | Rust Tauri v2 shell: tray lifecycle, `orbis://` deep links, `CmdOrCtrl+Shift+Space` quick command, native DOM/React inspector bridge, `SFSpeechRecognizer` + `AVAudioEngine` wake word, `SHA256SUMS.txt` updater                                    |
| `apps/web`             | React + Vite UI: Diff Review 3.0 (`DiffImpactMapDrawer`, blind audit, per-file revert), `/board` Mission Control, Pipeline Studio + trace export, `ProjectBrainPopover`, Live MCP Probe, Safari PWA                                                 |
| `apps/mobile`          | React Native iOS &amp; Android app: `Needs You` / `Orbis Live` thumb triage, Ollama &amp; Live MCP Probe parity, QR pairing, `withAndroidReleaseDiet.cjs` `arm64-v8a` APK diet                                                                      |
| `packages/*`           | Shared Effect/Schema wire contracts (`contracts`), `localAiAdvisor`, `osSandbox`, `taskContract`, `diffReviewTriage`, `modelPolicyRouter`, `mcpRegistry`, `sentryAutopilot` (`shared`), `missionControl` (`client-runtime`)                         |

---

## Development &amp; Packaging

```bash
vp install                  # Install dependencies
vp run dev:desktop          # Start server, web UI, and desktop shell
vp run dist:tauri:dmg:arm64 # Build macOS arm64 Tauri ULFO DMG
vp run dist:tauri:win:x64   # Build Windows x64 NSIS installer
vp run dist:tauri:win:arm64 # Build Windows arm64 NSIS installer
```

## License

Source code is licensed under the [MIT License](./LICENSE). See [TRADEMARK.md](./TRADEMARK.md) for branding and trademark terms.
