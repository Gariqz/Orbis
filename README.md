<p align="center">
  <img src="./assets/prod/logo.svg" width="88" height="88" alt="Orbis logo" />
</p>

<h1 align="center">Orbis</h1>

<p align="center">
  <strong>Lightweight native AI coding workstation &amp; autonomous engineering harness for macOS, Windows, web, and mobile</strong>
</p>

<p align="center">
  <a href="https://gariqz.github.io/Orbis">Website</a> ·
  <a href="https://gariqz.github.io/Orbis/#benchmarks">Benchmark Lab</a> ·
  <a href="https://gariqz.github.io/Orbis/docs">Docs</a> ·
  <a href="https://gariqz.github.io/Orbis/paper">Research Paper</a> ·
  <a href="#download">Download</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#why-orbis">Why Orbis</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#interface-showcase">Showcase</a> ·
  <a href="#architecture">Architecture</a>
</p>

<p align="center">
  <img src="./.github/readme/hero.webp" width="100%" alt="Orbis workstation showing the frosted custom backdrop, active timeline, and working companion strip" />
</p>

**Orbis `v0.5.1`** is an open, BYO-subscription coding-agent workstation built on a Rust **Tauri v2** shell and a bounded local Effect/WebSocket orchestrator. Instead of locking you into one vendor, Electron runtime, or browser tab, Orbis runs Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, Muse, and fx from one unified control plane across desktop, web, and mobile.

---

<a id="download"></a>

## Download

Prebuilt desktop installers and release checksums are published on [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest):

- **macOS (Apple Silicon, `macOS 13.5+`):** `Orbis-Rust-0.5.1-arm64.dmg` (`170.4 MiB`, `344 MiB` installed) — Rust Tauri v2 shell with bundled Node `v26.13.1` and drag-to-Applications DMG.
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash
  ```
  Verifies `SHA256SUMS.txt` fail-closed, backs up `statev2.sqlite`, atomically swaps `/Applications/Orbis.app`, strips quarantine attributes across bundled binaries, and launches Orbis. If installing manually from an unsigned DMG, run `xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app` or allow it in _System Settings → Privacy &amp; Security → Open Anyway_.
- **Windows (`x64` &amp; `arm64`, No-UAC `.exe`):** `Orbis-Rust-0.4.2-x64-setup.exe` (`185.7 MiB`) and `Orbis-Rust-0.4.2-arm64-setup.exe` (`158.4 MiB`) — per-user NSIS installers with self-contained Node.js and shared WebView2 support (no Node.js pre-install or admin UAC prompt; unsigned builds may show Windows SmartScreen **More info → Run anyway**).
- **Mobile &amp; Web (iOS `16.4+` / iPhone 11+ &amp; Android):** Scan the **Instant 10-second QR PWA** in **Settings** or onboarding (no App Store install required), or install the prebuilt **Android `.apk`** from [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest) over **Orbis Tunnel / Tailscale / LAN**.
- **Interactive In-App Updater:** Polls `Gariqz/Orbis` releases every 30 minutes (plus focus checks with a 15-minute cooldown) with a floating update toast, changelog modal, live download progress, **Remind in 24h** / **Skip version** controls, **Settings → About**, **`Cmd+K` → Check for Updates**, and fail-closed `SHA256SUMS.txt` verification.
- **`v0.5.2` Runtime &amp; CI Hardening:** Ships default `auto-unload` (`180s`), bounded V8 (`768 MiB`) &amp; SQLite (`32 MiB` WAL / `8 MiB` cache) ceilings, and hardened cross-platform CI (macOS, Windows `x64`/`arm64`, Linux, Android).

---

<a id="why-orbis"></a>

## Why Orbis

- **Light &amp; Battery-Friendly:** Native Rust Tauri v2 + OS WebView (`217.3 MiB` settled RSS, `0.1%` CPU on Apple M4) with default `180s` `auto-unload` tray sleep that evicts UI WebViews to `0 MiB` while keeping the backend and voice daemon alive.
- **Every AI, Zero Lock-In:** Orchestrate Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, Muse, and fx side-by-side, assign separate **Plan / Build** models, and recover rate limits automatically with ordered **Quota Auto-Failover**.
- **Hands-Free `"Orbis"` Voice:** `0 MB` macOS native `SFSpeechRecognizer` + hardware AEC (`<150 ms` wake, `0 bytes` uploaded in standby), paired with a zero-key Cloudflare Workers AI relay for Windows, Web, iOS `16.4+` PWA, and Android.
- **10-Second Phone &amp; Gateway Control:** Pair your phone via Instant QR PWA or connect **Telegram**, **Discord**, **Slack**, and **WhatsApp QR** with zero public IP to review diffs, approve runs, and dispatch `/goal` worktrees remotely.
- **Privacy Firewall Built In:** Default-ON pre-storage PII/secret scrubber, strict `neverReadContacts` priority over opt-in context capture, SSRF-hardened read-only calendar sync, and a **"What did Orbis read today?"** audit log with 1-click pause/purge.

---

<a id="benchmarks"></a>

## Performance Benchmarks (macOS &amp; Windows)

<p align="center"><a href="https://gariqz.github.io/Orbis/#benchmarks"><strong>▶ Open Interactive Benchmark Studio (macOS / Windows + 180s Tray Simulator)</strong></a> &nbsp;·&nbsp; <a href="https://gariqz.github.io/Orbis/paper"><strong>Read Formal Research Paper</strong></a> &nbsp;·&nbsp; <a href="./docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf"><strong>Download US-Letter PDF</strong></a> &nbsp;·&nbsp; <a href="./docs/user/benchmarks.md"><strong>Methodology</strong></a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-kpi-strip-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-kpi-strip-light.svg" />
    <img src="./.github/readme/benchmarks/bench-kpi-strip-light.svg" width="100%" alt="Orbis v0.5.1 key performance indicators: 68.5 MiB Rust shell, 217.3 MiB settled standby, 0 MiB UI WebView in tray, 804 ms warm cold start, 170.4 MiB macOS arm64 DMG" />
  </picture>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-memory-comparison-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-memory-comparison-light.svg" />
    <img src="./.github/readme/benchmarks/bench-memory-comparison-light.svg" width="100%" alt="Orbis Rust Tauri v2 vs Electron AI coding workstations memory comparison on macOS Apple Silicon M4 and Windows 11" />
  </picture>
</p>

<details open>
<summary><strong>macOS (Apple Silicon M4) — Full Measured Breakdown &amp; Competitor Comparison</strong></summary>

Measured on **Orbis `v0.5.1`** running on an **Apple M4 (`arm64`, 10-core, `16 GiB` RAM, `macOS 27.2.1 (26B131)`, bundled Node `v26.13.1`)** with default Wave 1 runtime bounds (`--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`, SQLite `8 MiB` page cache / `32 MiB` WAL cap, `tray_sleep_mode = "auto-unload"` at `180s`, and lazy-loaded workspace search index &amp; Claude Agent SDK).

| Application        | Runtime                         | Installer / DMG                     | Idle / Background RSS                                     | Active Session RSS                                           | Cold Start (Ready)                        | Tray Standby UI                     | Source                      |
| ------------------ | ------------------------------- | ----------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------- | ----------------------------------- | --------------------------- |
| **Orbis `v0.5.1`** | **Rust Tauri v2 + `WKWebView`** | **`170.4 MiB`** (`344 MiB` on disk) | **`217.3 MiB`** (`68.5` shell + `148.8` Node, `0.1%` CPU) | **`446.5 MiB`** (`71.8` shell + `374.7` Node, 3 ACP bridges) | **`804 ms`** warm-FS (`1,015 ms` cold-V8) | **`0 MiB` UI** (`180s` auto-unload) | `[Measured]` / `[Artifact]` |
| Cursor             | Electron (Chromium + Node)      | `240–290 MiB`                       | `520–780 MiB`                                             | `1.1–2.4 GiB`                                                | `1,400–2,600 ms`                          | Full Chromium resident              | `[Electron Range]`          |
| Windsurf           | Electron (Chromium + Node)      | `230–280 MiB`                       | `500–760 MiB`                                             | `1.0–2.2 GiB`                                                | `1,350–2,500 ms`                          | Full Chromium resident              | `[Electron Range]`          |
| VS Code + AI       | Electron + Extension Host       | `210–245 MiB`                       | `460–720 MiB`                                             | `0.95–2.0 GiB`                                               | `1,100–2,100 ms`                          | Full Chromium resident              | `[Electron Range]`          |
| Claude Desktop     | Electron (Chromium + Node)      | `190–235 MiB`                       | `380–620 MiB`                                             | `0.70–1.3 GiB`                                               | `1,200–2,200 ms`                          | Full Chromium resident              | `[Electron Range]`          |

</details>

<details>
<summary><strong>Windows 11 (x64 &amp; arm64) — Per-User No-UAC Installers &amp; Shared-WebView2 Comparison</strong></summary>

| Application               | Runtime                    | Installer (`.exe`)                                          | Idle / Background RSS | Active Session RSS | Cold Start (Ready) | Tray Standby UI                     | Source                           |
| ------------------------- | -------------------------- | ----------------------------------------------------------- | --------------------- | ------------------ | ------------------ | ----------------------------------- | -------------------------------- |
| **Orbis (Rust Tauri v2)** | **Rust + Shared WebView2** | **`158.4 MiB`** (`arm64`) / **`185.7 MiB`** (`x64`), no UAC | **`210–260 MiB`**     | **`380–490 MiB`**  | **`850–1,150 ms`** | **`0 MiB` UI** (`180s` auto-unload) | `[Artifact]` / `[Est. WebView2]` |
| Cursor                    | Electron (Chromium + Node) | `195–240 MiB`                                               | `540–820 MiB`         | `1.1–2.5 GiB`      | `1,500–2,800 ms`   | Full Chromium resident              | `[Electron Range]`               |
| Windsurf                  | Electron (Chromium + Node) | `190–235 MiB`                                               | `510–790 MiB`         | `1.0–2.3 GiB`      | `1,400–2,600 ms`   | Full Chromium resident              | `[Electron Range]`               |
| VS Code + AI              | Electron + Extension Host  | `160–205 MiB`                                               | `480–750 MiB`         | `0.98–2.1 GiB`     | `1,200–2,200 ms`   | Full Chromium resident              | `[Electron Range]`               |
| Claude Desktop            | Electron (Chromium + Node) | `150–195 MiB`                                               | `410–650 MiB`         | `0.72–1.35 GiB`    | `1,300–2,300 ms`   | Full Chromium resident              | `[Electron Range]`               |

> **Windows Range Note:** Orbis Windows `.exe` installer sizes (`158.4 MiB` `arm64`, `185.7 MiB` `x64`) are exact `Gariqz/Orbis` CI artifacts. Windows runtime RSS and startup ranges (`[Est. WebView2]`) are projected shared-WebView2 estimates combined with typical published/observed multi-process Electron ranges; capture physical Windows 11 measurements locally with `scripts/bench-orbis.ps1`.

</details>

<details>
<summary><strong>180s Tray Auto-Unload Curve, Installer Sizes &amp; Hands-Free Voice Pipeline</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-tray-unload-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-tray-unload-light.svg" />
    <img src="./.github/readme/benchmarks/bench-tray-unload-light.svg" width="100%" alt="Orbis 180-second tray auto-unload memory curve showing UI WebView eviction to 0 MiB while keeping the Rust shell, Node orchestrator, and voice daemon alive" />
  </picture>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-installer-voice-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-installer-voice-light.svg" />
    <img src="./.github/readme/benchmarks/bench-installer-voice-light.svg" width="100%" alt="Orbis installer artifact sizes across macOS arm64 DMG and Windows arm64/x64 NSIS alongside hands-free voice pipeline latency and standby egress" />
  </picture>
</p>

- **180s Tray Auto-Unload (`tray_sleep_mode = "auto-unload"`):** Evicts `WKWebView` / `WebView2` to **`0 MiB` UI RAM** after 180 seconds in the tray while keeping the `68.5 MiB` Rust shell, `148.8 MiB` settled Node orchestrator, and voice wake daemon active.
- **Compact Native Installers:** `170.4 MiB` macOS `arm64` DMG (`344 MiB` installed with bundled Node `v26.13.1`) and per-user no-UAC Windows NSIS installers (`158.4 MiB` `arm64`, `185.7 MiB` `x64`).
- **`0 MB` Native Voice &amp; Zero-Key Relay:** On-device macOS `SFSpeechRecognizer` + `AVAudioEngine` hardware AEC (`<150 ms` wake, `0 bytes` standby egress, `0%` idle GPU Orb HUD), paired with a zero-key Cloudflare Workers AI relay (`<400 ms`) for Windows, Web, iOS `16.4+` PWA, and Android.

</details>

<details>
<summary><strong>Reproduce Locally (macOS/Linux &amp; Windows PowerShell) + Provenance Notes</strong></summary>

```bash
# macOS / Linux (isolated temp workspace, ephemeral localhost port, JSON output)
bash scripts/bench-orbis.sh --json
```

```powershell
# Windows 11 x64 / arm64 (isolated temp workspace, PowerShell JSON output)
pwsh -File scripts/bench-orbis.ps1 -Json
```

- **Source legend:** `[Measured]` = empirical Apple M4 measurement via `scripts/bench-orbis.sh` · `[Artifact]` = exact `Gariqz/Orbis` release binary size · `[Est. WebView2]` = estimated shared-WebView2 Windows range · `[Electron Range]` = typical published/observed multi-process Electron range (not measured simultaneously on this M4 snapshot).
- **Pre-GC vs. Steady-State &amp; Child Bridges:** Isolated cold-start runs sample `2s` post-boot pre-GC RSS (`432.2–432.4 MiB` across `131` SQLite migrations), whereas settled `/Applications/Orbis.app` background usage drops to **`217.3 MiB`** (`68.5` shell + `148.8` Node); active core RSS (`446.5 MiB`) excludes `3` external user-launched ACP child bridges (`216.8 MiB`).
- **Full Technical Report:** Read [`docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf`](./docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf) (`ORBIS-TR-2026-01`), the [web research paper](https://gariqz.github.io/Orbis/paper), or [`docs/user/benchmarks.md`](./docs/user/benchmarks.md).

</details>

---

<a id="capabilities"></a>

## Core Capabilities

- **Plan→Build Handoff &amp; Paired Models:** Toggle `Shift+Tab` between strict read-only **Plan** mode and **Build** mode, launch **Approve &amp; Build** or **Build in Worktree** from `PlanHandoffBar`, and assign separate planner/coder models in **Settings → Chat**.
- **Roles, Pipelines &amp; Distributed `/goal` Autopilot:** Route turns via `@security`, `@architect`, `@coder`, `@reviewer`, `@researcher`, `@tester`, or `/pipeline <feature|bugfix|audit|research>`. Run `/goal` (`--worktree`, `--distribute`, `--dispatch`, `--max-retries=<n>`) or 1-click **Autopilot presets** across local worktrees and paired remote machines.
- **Verification, HTTP &amp; Visual Regression Gates:** Combine shell checks (`typecheck`, `lint`, `test`, `build`), **HTTP assertion gates** (`expectedStatus`, `forbidText`), and zero-dependency **Visual pixel-diff gates** (Playwright screenshots, custom viewports, `.diff.png` previews) with server-side `VerificationLoopService` auto-fix retries (`0..5`) and SSRF/command guardrails.
- **Quota Auto-Failover &amp; Hard Cost Budgets:** Recover rate limits automatically with headless server-side failover chains, enforce workspace `Soft limit` / `Hard cap` USD budgets (`CostBudgetGuard`) with inline 1-turn overrides, and track cache savings, effective $/1M tokens, and role evals on `/usage`.
- **Memory v2, Messaging Gateways &amp; Harness Packs:** Index Obsidian Vaults + `AGENTS.md`/`CLAUDE.md` via SQLite FTS5 + BM25 (`<5 ms` recall, XML-framed injection, procedural skill crystallization). Control Orbis via **Telegram**, **Discord** (Gateway v10), **Slack** (Socket Mode), and **WhatsApp QR**, queue work via **Task backlog** &amp; event hooks, inspect PRs with **PR Autopilot**, and share sanitized `orbis-harness-pack.json` configs.
- **Remote Drag-and-Drop &amp; Peer File Mesh:** Drag and drop any file onto the composer or file tree locally or remotely, and list, search, read, or transfer files across paired environments.
- **Privacy Firewall, Calendar &amp; Safe OS Controls:** Default-ON pre-storage PII/secret redaction (OTPs, cards, KTP/NIK, NPWP, API keys), strict `neverReadContacts` priority, **"What did Orbis read today?"** audit log, SSRF-hardened read-only ICS/CalDAV sync, isolated incognito `browse_web`, and 2-step cancellable OS controls.
- **`0-MB` macOS Native `"Orbis"` Voice + Zero-Key Relay + Mobile Parity:** In-process `SFSpeechRecognizer` + `AVAudioEngine` hardware AEC (`<150 ms` wake, `0 bytes` standby egress, `Cmd/Ctrl+Shift+O`, `0%` idle GPU Orb HUD), plus Cloudflare Workers AI free relay (`@cf/openai/whisper-large-v3-turbo`), BYO provider reuse, bilingual neural TTS, and full 2-way voice/approval parity on iOS `16.4+` (iPhone 11+) Safari PWA and Android.
- **Everyday Super-Features (`0%` Idle Overhead):** `<50 ms` `/recall` time-travel memory search, Promise &amp; Commitment Radar, Receipt/Whiteboard snap-to-ledger, 30s spoken `/brief`, RAM-only 15m cross-device `/clip`, and `/bills` recurring reminders.

---

<a id="interface-showcase"></a>

## Interface Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./.github/readme/usage-telemetry.webp" width="100%" alt="Usage modal displaying Harness telemetry cards, Cost budget controls, and Harness eval benchmarks" />
      <p align="center"><strong>Cost Budgets &amp; Harness Eval Telemetry</strong><br />Monitor cache savings, effective $/1M tokens, monthly soft/hard USD caps, and per-role eval benchmarks.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./.github/readme/verification-gates.webp" width="100%" alt="Settings Verification gates panel showing Shell command and HTTP assertion gate builder" />
      <p align="center"><strong>Shell &amp; HTTP Assertion Gates</strong><br />Combine local shell checks with HTTP status and forbidden-text health assertions before marking work complete.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./.github/readme/harness-packs.webp" width="100%" alt="Settings Agent roles panel displaying Shareable Harness Packs export and import controls" />
      <p align="center"><strong>Shareable Harness Packs</strong><br />Export, copy, or merge versioned JSON harness configs safely with local vault paths and secrets stripped.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./.github/readme/autopilot-presets.webp" width="100%" alt="Scheduled tasks New task dialog featuring 5 one-click Autopilot presets" />
      <p align="center"><strong>Autopilot Scheduled Presets</strong><br />Launch worktree feature, test coverage, security audit, and PR CI triage loops in a single click.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./.github/readme/roles-pipelines.webp" width="100%" alt="Composer Roles picker displaying specialist roles and multi-stage Team Pipelines" />
      <p align="center"><strong>Direct Roles &amp; Team Pipelines Picker</strong><br />Scope prompts to specialist roles (<code>@architect</code>, <code>@coder</code>, <code>@reviewer</code>) or launch <code>/pipeline</code> workflows from the composer.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./.github/readme/quota-failover.webp" width="100%" alt="Settings Providers panel showing Quota auto-failover toggles and ordered fallback chain" />
      <p align="center"><strong>Quota Auto-Failover Chain</strong><br />Configure ordered cross-provider fallback models with 1-click limit recovery and automatic turn resumption.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./.github/readme/appearance-glass.webp" width="100%" alt="Settings Appearance panel showing Custom image backdrop, live thumbnail preview, and blur slider" />
      <p align="center"><strong>Custom Glass Backdrop &amp; Appearance</strong><br />Import local wallpapers with real-time blur, glass opacity, and translucent macOS vibrancy behind every surface.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./.github/readme/companion-switcher.webp" width="100%" alt="Orbis timeline showing active turn and interactive companion style switcher popover" />
      <p align="center"><strong>Interactive Working Companion</strong><br />Switch zero-token GPU-composited companion sprites mid-turn while tracking phase labels, tool ops, and checklists.</p>
    </td>
  </tr>
</table>

---

<a id="architecture"></a>

## Architecture

| Surface / Package      | Purpose                                                                                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`          | Bounded Node `v26.13.1` + Effect WebSocket orchestrator (`--max-old-space-size=768`, lazy `@ff-labs/fff-node` &amp; Claude Agent SDK, `8 MiB` SQLite page cache, `32 MiB` WAL cap), Privacy Firewall, read-only Calendar sync, `/ws/orbis-voice`, peer file mesh, OS controls, and Git checkpoints |
| `native/desktop-tauri` | Native Rust **Tauri v2** shell (`tray_sleep_mode = "auto-unload"` at `180s`, `SFSpeechRecognizer` + `AVAudioEngine` AEC bridge, `DropGrantRegistry`, `Cmd/Ctrl+Shift+O` hotkey, LAN/Tailscale exposure, `SHA256SUMS.txt` GitHub updater, native preview capture)                                   |
| `apps/web`             | React + Vite UI with frosted glass vibrancy, file drag-and-drop, Orbis Live Voice Orb + Safari PWA fallback, Privacy Firewall audit log, role pipelines, diff audits, and preview error capture                                                                                                    |
| `apps/desktop`         | Optional Electron desktop wrapper for local builds                                                                                                                                                                                                                                                 |
| `apps/mobile`          | React Native iOS (`16.4+` / iPhone 11+) &amp; Android companion client over **Orbis Tunnel / Tailscale / LAN**                                                                                                                                                                                     |
| `packages/*`           | Shared Effect/Schema wire contracts, deterministic Privacy Firewall scrubber, client sync runtime, provider cores, and harness logic                                                                                                                                                               |

---

<a id="development"></a>

## Development

```bash
# Install dependencies
vp install

# Start server, web UI, and desktop shell in dev mode
vp run dev:desktop

# Run verification & benchmark checks
vp run typecheck
vp lint
vp fmt --check
vp run i18n:check
vp test run <files>
bash scripts/bench-orbis.sh
```

---

<a id="packaging"></a>

## Packaging (macOS &amp; Windows)

```bash
# Lightweight Rust Tauri v2 macOS arm64 DMG
vp run dist:tauri:dmg:arm64

# Lightweight Rust Tauri v2 Windows NSIS installers (x64 / arm64)
vp run dist:tauri:win:x64
vp run dist:tauri:win:arm64

# Optional Electron packages
vp run dist:desktop:dmg:arm64
vp run dist:desktop:win:x64
```

Packaged Rust Tauri v2 artifacts are written to `release/Orbis-Rust-<version>-arm64.dmg` and `native/desktop-tauri/target/release/bundle/nsis` (`Orbis-Rust-<version>-<arch>-setup.exe`).

---

<a id="roadmap"></a>

## Roadmap

1. **Native APNs / FCM Direct Push Relay:** End-to-end signed background approval notifications with 1-tap biometric signing on native iOS &amp; Android builds.
2. **Signed &amp; Notarized Release Credentials:** Production Apple Developer &amp; Windows Authenticode certificates in `.github/workflows/orbis-release.yml` for zero-prompt OS upgrades.
3. **Interactive Visual Baseline Matrix:** Side-by-side baseline vs actual slider with 1-click baseline updates inside `VerificationGateBar`.
4. **Team Shared Workspace RBAC:** Fine-grained environment roles, shared approval policies, and workspace audit trails.

---

## License

Source code is licensed under the [MIT License](./LICENSE).
