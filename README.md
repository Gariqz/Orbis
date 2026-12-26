<p align="center">
  <img src="./assets/prod/logo.svg" width="80" height="80" alt="Orbis logo" />
</p>

<h1 align="center">Orbis</h1>

<p align="center">
  <strong>Local-first coding agent workstation &amp; Featherweight Harness for macOS, Windows, Linux, web, and mobile.</strong>
</p>

<p align="center">
  <a href="https://gariqz.github.io/Orbis">Website</a> ·
  <a href="https://gariqz.github.io/Orbis/download">Download</a> ·
  <a href="https://gariqz.github.io/Orbis/#benchmarks">Benchmarks</a> ·
  <a href="https://gariqz.github.io/Orbis/paper">IEEEtran Paper</a> ·
  <a href="./docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf">PDF</a> ·
  <a href="./docs/benchmarks/orbis-systems-benchmark-paper.tex">LaTeX (.tex)</a> ·
  <a href="https://gariqz.github.io/Orbis/docs">Docs</a>
</p>

<p align="center">
  <img src="./.github/readme/hero.webp" width="100%" alt="Orbis workstation showing active coding agents, live timeline, and frosted glass interface" />
</p>

**Orbis `v0.8.0` (Featherweight &amp; Effortless)** pairs a native Rust **Tauri v2** shell with a slimmed **`55.65 MiB`** web bundle (`-70.5%` vs `188.96 MiB` in `v0.7.0`), lazy server subsystems, and a 1-screen Fast Start with auto-detected CLIs and Local Ollama. Bring your existing subscriptions—Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, and fx—and run them from one local-first control plane across desktop, web, and mobile.

---

## Install

Live `v0.8.0` builds and `SHA256SUMS.txt` manifests publish via [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest) and [gariqz.github.io/Orbis/download](https://gariqz.github.io/Orbis/download).

- **macOS (`arm64`, `macOS 13.5+`):** `Orbis-Rust-<version>-arm64.dmg` (`172.3 MiB` in `v0.6.0` CI)
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash
  ```
  Verifies `SHA256SUMS.txt` fail-closed, backs up `statev2.sqlite`, swaps `/Applications/Orbis.app`, clears quarantine, and launches Orbis. For manual DMG installs, run `xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app`.
- **Windows (`x64` & `arm64`, No-UAC `.exe`):** `Orbis-Rust-<version>-x64-setup.exe` (`186.0 MiB` in `v0.6.0` CI) and `Orbis-Rust-<version>-arm64-setup.exe` (`158.6 MiB` in `v0.6.0` CI) — per-user NSIS using shared OS WebView2.
- **Linux:** `.AppImage` and `.deb` packages on [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest).
- **Mobile (`iOS 16.4+` & `Android`):** Pair in 10 seconds via QR PWA from **Settings → Mobile**, or install `Orbis-<version>-android.apk` (`145.4 MiB` in `v0.6.0` CI).

---

## What's New in Orbis v0.8.0 (Featherweight &amp; Effortless)

### Featherweight Diet &amp; Smarter Runtime

- **`-70.5%` Web Bundle (`188.96 MiB` → `55.65 MiB`):** Replaced heavy `@betteroffice` WASM/font bundles with a zero-WASM pure-JS OpenXML reader (`jszip` + `saxes`), removed `11.52 MiB` of 3D `.glb` meshes in favor of native CSS frames, deduplicated `heic-to/csp` to a single chunk, and isolated the voice HUD into a dedicated `voice-hud.html` entry.
- **Lazy Server &amp; `-14.5 MiB` Staged SDK:** `CredentialProxyService` now binds `127.0.0.1:0` lazily on first lease and closes at zero leases; `ClaudeProvider` and `ChannelGatewayService` defer startup until used; `@cursor/sdk/dist/{bundled,cjs}` are pruned from desktop staging.
- **Live Fleet Tray &amp; Tighter Memory Lifecycle:** `AUTO_UNLOAD_GRACE_SECS` lowered from `180s` to `60s`, preview WebViews cap at `6` with LRU eviction and full teardown on tray sleep, and the native tray displays live active/waiting/review counts (`update_tray_fleet_status`).
- **Multi-OS CI &amp; Slim Android APK:** macOS Electron moved off `macos-15` to `macos-14` to avoid runner queue contention, Linux Tauri ships `.deb` reliably alongside verbose AppImage builds, and Android releases target `arm64-v8a` with R8/ProGuard shrinking.

### Zero-Friction UX &amp; Auto-Wired Harness

- **Instant Skeleton &amp; 1-Screen Fast Start (`/welcome`):** Replaced the up-to-4s blank boot gate with a static skeleton, unified onboarding onto one screen with inline CLI setup, 1-click Local Ollama detection (`127.0.0.1:11434`), always-visible **Open Folder**, and collapsed **Optional Add-ons** (wake word defaults `false`).
- **Auto-Detected Checks &amp; Invisible Auto-Wiring:** `workspace.suggestChecks` detects Node, Rust, Python, and Go (`go.mod`) checks on folder add; new worktrees auto-seed dependencies via CoW; `VerificationLoopService` runs tiered checks enriched by `RepoMapService.computeImpactRadius`; `ProviderTurnStartService` routes effort via `selectTurnModelPolicy` and injects scoped `GIT_ASKPASS` leases under `workspace-write` sandboxing.
- **Cleaner Daily Flow:** 4 starter chips on new threads, simplified composer footer with a compact `More` menu, live `PlanHandoffBar` acceptance checklists, 1-tap **Open on phone** QR popover in the sidebar, 1-click **Commit &amp; Open PR** / **Review Diff** on `/board`, consolidated **View** menu in `DiffPanel`, plain-English Settings labels across 11 locales, fleet usage aggregation (`/usage`), and HMAC-verified Sentry webhook intake (`/api/webhooks/sentry/:flowId`).

## Orbis v0.7.0 Apex Harness

### Mission Control, Triage & Surfaces

- **Spatial Mission Control (`/board`):** 5-lane board (`Queued`, `Working`, `Needs You`, `Verifying`, `Done`) tracking parallel threads, worktrees, and fleet hosts.
- **60s Diff Triage & Hunk Apply:** Risk- and intent-grouped diff tree with `J`/`K`/`V` navigation, per-file viewed state, inline AI audit notes, `Cmd+Enter` turn steering, and hunk-level accept/revert (`git.applyHunk`).
- **Universal Visual Inspector (`⌘⇧C`):** Native Tauri DOM & React component picker with live console, network, and layout diagnostics sent straight to the active agent.
- **7-Domain Settings & Mobile Thumb Triage:** Consolidated 7-domain Settings alongside a mobile `Needs You` / `Orbis Live` thumb triage deck over LAN, Tailscale, or Orbis Tunnel.

### Harness, Caching & Verification

- **Prefix-Stable Prompt-Cache Turbo:** Turn-tail ephemeral context assembly preserves static prefixes for high KV-cache hit rates, surfaced live in the composer cache-hit and rot-risk meter alongside the effort-first `modelPolicyRouter`.
- **Blind Cross-Model Verification & Tiered `TaskContract`:** `HarnessPipelineService` routes blind peer reviews across distinct model families, enforces tiered `TaskContract` acceptance checklists in `PlanHandoffBar`, and self-heals failures behind pre-turn checkpoints.
- **SQLite AST Symbol & Impact Graph:** Incremental codebase graph (`10010_RepoSymbolGraph`) exposing `repo_map_subgraph` and `repo_map_impact_radius` MCP tools.
- **Cross-Platform CoW Worktrees:** `CheckoutCloner` provisions isolated copy-on-write worktrees with lockfile-keyed dependency seeding and pre-turn snapshots.

### Security, Fleet & Automations

- **Default OS Sandbox & `127.0.0.1:0` Credential Proxy:** Commands default to `workspace-write` OS sandboxing (macOS Seatbelt `sandbox-exec`, Linux Bubblewrap `bwrap`) with untrusted-content framing; Git auth runs through an ephemeral loopback `CredentialProxyService` + `GIT_ASKPASS` shim so tokens never touch disk or model context.
- **1-Click 12-Server MCP Registry & Universal MCP Apps:** Curated 12-server registry across Web and Mobile with direct MCP Apps reconnection across all 10 provider families.
- **Sovereign Fleet 2.0:** `EnvironmentCapabilities` gating for remote worktree delegation, loopback-validated peer `PreviewTunnel`, and fleet-wide usage aggregation.
- **Sentry Autopilot & Zero-Docker Coding Flows:** HMAC-verified Sentry webhook intake and 1-click playbooks dispatching isolated worktree fixes, alongside local-first DAG workflows (`6` triggers, `8` actions, dry-run), SkillForge (`agentskills.io`), WhatsApp AI drafting (`Draft Approval` default), lazy `node:tls` email, and zero-byte macOS wake-word voice.

---

## Verified Benchmarks (macOS & Windows)

<p align="center">
  <a href="https://gariqz.github.io/Orbis/#benchmarks"><strong>Interactive Benchmarks</strong></a> ·
  <a href="https://gariqz.github.io/Orbis/paper"><strong>Web Paper</strong></a> ·
  <a href="./docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf"><strong>IEEEtran PDF</strong></a> ·
  <a href="./docs/benchmarks/orbis-systems-benchmark-paper.tex"><strong>LaTeX Source (.tex)</strong></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-kpi-strip-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-kpi-strip-light.svg" />
    <img src="./.github/readme/benchmarks/bench-kpi-strip-light.svg" width="100%" alt="Orbis KPIs: 68.5 MiB Rust shell, 217.3 MiB settled desktop standby (v0.5.1), 0 MiB UI WebView in tray, 812 ms v0.6.0 Turbo cold start median (IQR 15 ms, -31.2% mean)" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-memory-comparison-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-memory-comparison-light.svg" />
    <img src="./.github/readme/benchmarks/bench-memory-comparison-light.svg" width="100%" alt="Orbis Rust Tauri v2 vs Electron coding workstations memory comparison on macOS Apple Silicon M4 and Windows 11" />
  </picture>
</p>

### Turbo Cold Start &amp; Server RSS (`2026-12-26`, Apple M4, `N=5`)

Measured via `bash scripts/bench-orbis.sh --json --runs 5` on Apple M4 (10-core, `16 GiB` RAM, `macOS 27.2.1`, Node `v26.13.1`, `--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`):

| Configuration                                                  | Cold Start Median |           Cold Start Mean |      IQR (Jitter) |            2s Server RSS Median | Source       |
| -------------------------------------------------------------- | ----------------: | ------------------------: | ----------------: | ------------------------------: | ------------ |
| `v0.5.2` Baseline (uncached, `readerWorker: true`)             |          `870 ms` |              `1,249.6 ms` |          `596 ms` |                    `432.23 MiB` | `[Measured]` |
| Wave 1 Turbo (pre-4-subsystems)                                |          `821 ms` |                `858.2 ms` |           `18 ms` |                    `407.31 MiB` | `[Measured]` |
| `v0.6.0` Turbo (`NODE_COMPILE_CACHE` + `readerWorker: 0`)      |          `812 ms` |     `860.2 ms` (`-31.2%`) | `15 ms` (`39.7x`) |     `409.80 MiB` (`-22.43 MiB`) | `[Measured]` |
| **`v0.8.0` Featherweight Turbo** (`apps/web/dist` `55.65 MiB`) |      **`854 ms`** | **`847.6 ms` (`-32.2%`)** |       **`59 ms`** | **`410.44 MiB` (`-21.79 MiB`)** | `[Measured]` |

### Web Bundle Diet (`v0.7.0` → `v0.8.0`, no `.map`)

| Surface                                      |     `v0.7.0` |        `v0.8.0` |                        Delta |
| -------------------------------------------- | -----------: | --------------: | ---------------------------: |
| `apps/web/dist` (embedded into Tauri binary) | `188.96 MiB` | **`55.65 MiB`** | **`-133.31 MiB` (`-70.5%`)** |
| `@cursor/sdk/dist` staged desktop runtime    |   `22.3 MiB` |   **`7.8 MiB`** |   **`-14.5 MiB` (`-65.0%`)** |

### Desktop Memory (`v0.5.1`) & CI Installers (`v0.6.0`)

| Metric                                                   | Value                           | Source                   |
| -------------------------------------------------------- | ------------------------------- | ------------------------ |
| Rust tray shell (`180s` WebView auto-unload)             | `68.5 MiB` (`0 MiB` UI WebView) | `[Measured · v0.5.1]`    |
| Settled desktop standby (`68.5` shell + `148.8` Node)    | `217.3 MiB` (`0.1%` CPU)        | `[Measured · v0.5.1]`    |
| Active multi-agent session (`71.8` shell + `374.7` Node) | `446.5 MiB`                     | `[Measured · v0.5.1]`    |
| macOS Apple Silicon DMG (`Orbis-Rust-0.6.0-arm64.dmg`)   | `172.3 MiB`                     | `[CI Artifact · v0.6.0]` |
| Windows x64 NSIS (`Orbis-Rust-0.6.0-x64-setup.exe`)      | `186.0 MiB`                     | `[CI Artifact · v0.6.0]` |
| Windows ARM64 NSIS (`Orbis-Rust-0.6.0-arm64-setup.exe`)  | `158.6 MiB`                     | `[CI Artifact · v0.6.0]` |
| Android APK (`Orbis-0.6.0-android.apk`)                  | `145.4 MiB`                     | `[CI Artifact · v0.6.0]` |

<details>
<summary><strong>180s Tray Auto-Unload Curve, Voice Standby &amp; Local Reproduction</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-tray-unload-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-tray-unload-light.svg" />
    <img src="./.github/readme/benchmarks/bench-tray-unload-light.svg" width="100%" alt="Orbis 180-second tray auto-unload memory curve showing UI WebView eviction to 0 MiB" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-installer-voice-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-installer-voice-light.svg" />
    <img src="./.github/readme/benchmarks/bench-installer-voice-light.svg" width="100%" alt="Orbis installer artifact sizes and voice pipeline standby metrics" />
  </picture>
</p>

```bash
# Reproduce macOS / Linux cold-start & RSS benchmark (isolated temp workspace)
bash scripts/bench-orbis.sh --json --runs 5
```

```powershell
# Reproduce Windows 11 benchmark
pwsh -File scripts/bench-orbis.ps1 -Json
```

</details>

---

## Architecture

| Package                | Role                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`          | Effect/WebSocket orchestrator, `HarnessPipelineService`, `CredentialProxyService`, `RepoMapService` AST graph, `CheckoutCloner`, `AutomationFlowService`, Sentry autopilot, Privacy Firewall              |
| `native/desktop-tauri` | Rust Tauri v2 shell: `180s` tray auto-unload, native DOM/React inspector bridge, `SFSpeechRecognizer` + `AVAudioEngine` wake word, fail-closed `SHA256SUMS.txt` updater                                   |
| `apps/web`             | React + Vite UI: `/board` Mission Control, 60s Diff Triage, `⌘⇧C` Inspector, 7-domain Settings, 12-server MCP Marketplace, Safari PWA                                                                     |
| `apps/mobile`          | React Native iOS & Android app: `Needs You` / `Orbis Live` thumb triage, MCP Registry, QR pairing                                                                                                         |
| `packages/*`           | Shared Effect/Schema wire contracts (`contracts`), `osSandbox`, `taskContract`, `diffReviewTriage`, `modelPolicyRouter`, `mcpRegistry`, `sentryAutopilot` (`shared`), `missionControl` (`client-runtime`) |

---

## Development & Packaging

```bash
vp install                  # Install dependencies
vp run dev:desktop          # Start server, web UI, and desktop shell
vp run dist:tauri:dmg:arm64 # Build macOS arm64 Tauri DMG
vp run dist:tauri:win:x64   # Build Windows x64 NSIS installer
vp run dist:tauri:win:arm64 # Build Windows arm64 NSIS installer
```

## License

Source code is licensed under the [MIT License](./LICENSE).
