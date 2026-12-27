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

**Orbis `v0.9.0` (Ultra-Lean, Local AI &amp; Native Flagship)** pairs a Rust **Tauri v2** shell with a **`40.67 MiB`** web bundle (`-78.5%` vs `188.96 MiB` in `v0.7.0`), a **`78.41 MiB`** ULFO macOS DMG (`-54.5%` vs `172.66 MiB` in `v0.7.0`), and a built-in Local Ollama coding agent driver that works without API keys. Bring your existing subscriptions—Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, or local Ollama—and orchestrate them from one local-first control plane across desktop, web, and mobile.

---

## Install

Live builds and `SHA256SUMS.txt` manifests publish via [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest) and [gariqz.github.io/Orbis/download](https://gariqz.github.io/Orbis/download).

- **macOS (`arm64`, `macOS 13.5+`):** `Orbis-Rust-<version>-arm64.dmg` (`78.41 MiB` local ULFO DMG in `v0.9.0`; `85.64 MiB` in `v0.8.0` CI)
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash
  ```
  Verifies `SHA256SUMS.txt` fail-closed, backs up `statev2.sqlite`, swaps `/Applications/Orbis.app`, clears quarantine, and launches Orbis. For manual DMG installs, run `xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app`.
- **Windows (`x64` &amp; `arm64`, No-UAC `.exe`):** `Orbis-Rust-<version>-x64-setup.exe` (`99.76 MiB` in `v0.8.0` CI) and `Orbis-Rust-<version>-arm64-setup.exe` (`72.41 MiB` in `v0.8.0` CI) — per-user NSIS using shared OS WebView2.
- **Linux:** `.AppImage` and `.deb` packages on [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest).
- **Mobile (`iOS 16.4+` &amp; `Android`):** Pair in 10 seconds via QR PWA from **Settings → Mobile**, or install `Orbis-<version>-android.apk` (`102.74 MiB` in `v0.8.0` CI).

---

## What's New in Orbis v0.9.0 (Ultra-Lean, Local AI &amp; Native Flagship)

### Local AI, Diet &amp; Native Shell

- **Local Ollama Coding Agent Driver (Zero API Keys):** Run local Ollama models directly as a first-class coding agent provider via `127.0.0.1:11434` with tool execution, file edits, and worktree isolation—no cloud API key required.
- **`-78.5%` Web Bundle (`188.96 MiB` → `40.67 MiB`):** Stubbed the dead Shiki backend (`454` files removed), excluded redundant `en.json` from client assets, and trimmed `pdfjs-dist` on top of `v0.8.0`'s WASM/GLB/font removals (`649` files, `32.67 MiB` server-only dist across `88` files).
- **ULFO DMG Compression &amp; Cargo LTO (`78.41 MiB`):** Switched macOS DMG packaging to `ULFO` (LZFSE) with `LTO=true` in `native/desktop-tauri`, cutting the DMG from `172.66 MiB` (`v0.7.0`) and `85.64 MiB` (`v0.8.0`) to `78.41 MiB` (`-54.5%`).
- **Deep Links &amp; Global Quick Command:** Registered `orbis://` deep links across macOS, Windows, Linux, and mobile, alongside a system-wide `CmdOrCtrl+Shift+Space` global quick-command shortcut.

### Review, Orchestration &amp; Extensibility

- **Diff Review 2.0:** Groups changed files by risk and intent with `J`/`K`/`V` keyboard triage, per-file viewed state, hunk-level accept/revert (`git.applyHunk`), and multi-comment batch send directly to the active turn.
- **Mission Control &amp; Model Race:** 5-lane `/board` (`Queued`, `Working`, `Needs You`, `Verifying`, `Done`) tracking parallel threads, worktrees, and fleet hosts, paired with `/race` multi-model execution and 1-click winner promotion.
- **Interactive `TaskContract`:** Tiered acceptance checklists rendered inline in `PlanHandoffBar` and verified automatically before marking runs complete.
- **Standalone SQLite SkillForge &amp; Unified `orbis` MCP Toolkit:** Incremental FTS5/BM25 `agentskills.io` skill discovery and a unified `orbis` MCP server toolkit replacing fragmented tool namespaces.
- **Custom MCP Server CRUD:** Create, edit, test, toggle, and delete custom `stdio` and `http` MCP servers alongside the 12-server curated registry, with host-encrypted secrets and inline validation diagnostics.
- **OS-Native Sandbox &amp; `127.0.0.1:0` Credential Proxy:** Commands default to `workspace-write` OS sandboxing (macOS Seatbelt `sandbox-exec`, Linux Bubblewrap `bwrap`) while Git auth runs over an ephemeral loopback `CredentialProxyService` + `GIT_ASKPASS` shim so tokens never touch disk or model context.

---

## Verified Benchmarks (`ORBIS-TR-2026-02`, Apple M4)

All measurements below are direct empirical captures from [`scripts/bench-orbis.sh`](./scripts/bench-orbis.sh), [`docs/user/benchmarks.md`](./docs/user/benchmarks.md), and [`docs/benchmarks/orbis-systems-benchmark-paper.tex`](./docs/benchmarks/orbis-systems-benchmark-paper.tex) (`ORBIS-TR-2026-02`) on Apple M4 (10-core, `16 GiB` RAM, `macOS 27.2.1`, Node `v26.13.1`).

| Metric                                                       |                    Orbis `v0.9.0` | Comparison Baseline                            |              Delta / Ratio |
| ------------------------------------------------------------ | --------------------------------: | ---------------------------------------------- | -------------------------: |
| Web distribution (`apps/web/dist`, no `.map`)                |     **`40.67 MiB`** (`649` files) | `188.96 MiB` (`v0.7.0`)                        |               **`-78.5%`** |
| Server distribution (`apps/server/dist`)                     |      **`32.67 MiB`** (`88` files) | `33.78 MiB` (`v0.8.0`)                         |                **`-3.3%`** |
| macOS `arm64` DMG (`Orbis-Rust-0.9.0-arm64.dmg`, local ULFO) |                   **`78.41 MiB`** | `172.66 MiB` (`v0.7.0` CI)                     |               **`-54.5%`** |
| Server cold start (`N=5`, HTTP 200 ready)                    |         **`851 ms`** (`IQR 6 ms`) | `870 ms` (`v0.5.2`, `IQR 596 ms`)              | **`99.3x` tighter jitter** |
| Server 2s settled RSS (`N=5`, `--max-old-space-size=768`)    | **`409.30 MiB`** (`IQR 0.46 MiB`) | `432.23 MiB` (`v0.5.2`, `IQR 0.81 MiB`)        | **`-22.93 MiB`** (`-5.3%`) |
| Cold UI total RSS (`15s` idle, incl. `WKWebView` XPC)        |      **`838.98 MiB`** (`5` procs) | `1,674.11 MiB` (VS Code `1.147.0`, `11` procs) |       **`2.00x` less RAM** |
| Installed `.app` disk footprint (`arm64`)                    |                  **`242.38 MiB`** | `1,010.66 MiB` (VS Code `1.147.0`)             |        **`4.17x` smaller** |
| Installed `.app` disk footprint vs. Antigravity              |                  **`242.38 MiB`** | `516.31 MiB` (Antigravity `2.38.0`)            |        **`2.13x` smaller** |

See [`docs/user/benchmarks.md`](./docs/user/benchmarks.md) for the full longitudinal `N=5` tables, head-to-head Apple M4 process breakdowns, Windows/Android CI artifact sizes, strictly separated published literature context, and threats to validity.

```bash
# Reproduce isolated server cold-start & RSS benchmark (Apple M4 / macOS / Linux)
bash scripts/bench-orbis.sh --json --runs 5
```

---

## Architecture

| Package                | Role                                                                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`          | Effect/WebSocket orchestrator, Ollama &amp; multi-provider drivers, `HarnessPipelineService`, `CredentialProxyService`, `RepoMapService` AST graph, `CheckoutCloner`, `SkillForgeService`, `orbis` MCP toolkit   |
| `native/desktop-tauri` | Rust Tauri v2 shell: tray lifecycle, `orbis://` deep links, `CmdOrCtrl+Shift+Space` quick command, native DOM/React inspector bridge, `SFSpeechRecognizer` + `AVAudioEngine` wake word, `SHA256SUMS.txt` updater |
| `apps/web`             | React + Vite UI: `/board` Mission Control, Diff Review 2.0, interactive `TaskContract`, `⌘⇧C` Inspector, 7-domain Settings, Curated + Custom MCP Server CRUD, Safari PWA                                         |
| `apps/mobile`          | React Native iOS &amp; Android app: `Needs You` / `Orbis Live` thumb triage, MCP Registry, QR pairing                                                                                                            |
| `packages/*`           | Shared Effect/Schema wire contracts (`contracts`), `osSandbox`, `taskContract`, `diffReviewTriage`, `modelPolicyRouter`, `mcpRegistry`, `sentryAutopilot` (`shared`), `missionControl` (`client-runtime`)        |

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
