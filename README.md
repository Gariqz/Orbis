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

**Orbis `v0.6.1`** is an open, BYO-subscription coding-agent workstation built on a Rust **Tauri v2** shell and an Effect/WebSocket orchestrator. It runs Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, Muse, and fx side-by-side with zero-Docker DAG automations, SkillForge (`agentskills.io`), WhatsApp AI drafting, and lazy `node:tls` email from one control plane across desktop, web, and mobile.

---

<a id="download"></a>

## Download

Live `v0.6.1` builds, checksums, and release notes publish via [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest) and [gariqz.github.io/Orbis/download](https://gariqz.github.io/Orbis/download):

- **macOS (Apple Silicon, `macOS 13.5+`):** `Orbis-Rust-<version>-arm64.dmg` (`172.3 MiB` in verified `v0.6.0` CI artifacts) — Tauri v2 shell with bundled Node `v26.13.1`.
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash
  ```
  Verifies `SHA256SUMS.txt` fail-closed, backs up `statev2.sqlite`, atomically swaps `/Applications/Orbis.app`, strips quarantine attributes, and launches Orbis. For manual unsigned DMG installs, run `xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app` or allow it in _System Settings → Privacy &amp; Security → Open Anyway_.
- **Windows (`x64` &amp; `arm64`, No-UAC `.exe`):** `Orbis-Rust-<version>-x64-setup.exe` (`186.0 MiB` in `v0.6.0`) and `Orbis-Rust-<version>-arm64-setup.exe` (`158.6 MiB` in `v0.6.0`) — per-user NSIS installers with bundled Node.js and shared WebView2 (no admin prompt; unsigned builds may show Windows SmartScreen **More info → Run anyway**).
- **Android &amp; Mobile Web (iOS `16.4+` / iPhone 11+ &amp; Android):** Install `Orbis-<version>-android.apk` (`145.4 MiB` in `v0.6.0`) from [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest), or scan the **10-second QR PWA** in **Settings** over **Orbis Tunnel / Tailscale / LAN**.
- **Seamless T3 Code Upgrade (`v0.6.1+`):** Orbis migrations run in an isolated `10001+` namespace with automatic pre-migration backup (`statev2.sqlite.bak.1`) and a built-in single-instance guard, preserving 100% of existing projects, conversations, threads, and memory when upgrading from T3 Code (quit any old tray instance first).
- **In-App Updater:** Polls `Gariqz/Orbis` every 30 minutes (plus focus checks with a 15-minute cooldown), displays live progress and release notes, supports **Remind in 24h** / **Skip version** / `Cmd+K` → **Check for Updates**, and verifies `SHA256SUMS.txt` before applying.

---

<a id="why-orbis"></a>

## Why Orbis

- **Native Shell, Zero Chromium Bloat:** Built on Rust Tauri v2 + the host OS WebView (`WKWebView` / `WebView2`) rather than bundling Electron. After `180s` in the tray, `auto-unload` evicts the UI WebView to `0 MiB` while keeping the orchestrator and voice listener active.
- **Every Provider, Zero Lock-In:** Orchestrate Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, Muse, and fx from one timeline. Assign separate **Plan / Build** models, recover rate limits with ordered **Quota Auto-Failover**, and reuse workflows as portable `SKILL.md` files via **SkillForge**.
- **Local-First Voice:** macOS uses in-process `SFSpeechRecognizer` + `AVAudioEngine` hardware AEC (`<150 ms` wake, `0 bytes` uploaded in standby). Windows, Web, iOS `16.4+` PWA, and Android fall back to a zero-key Cloudflare Workers AI relay or BYO speech keys.
- **10-Second Phone, Messaging &amp; TLS Email:** Pair mobile clients via QR PWA or drive tasks through **Telegram**, **Discord**, **Slack**, **WhatsApp AI Auto-Responder** (`Draft Approval` default), and zero-dependency `node:tls` IMAP/SMTP email without exposing a public IP.
- **Zero-Docker DAGs &amp; Privacy Firewall:** Compile English/Indonesian prompts into DAG workflows (`6` triggers, `8` actions) with dry-run inspection. Default-ON pre-storage PII/secret redaction, strict `neverReadContacts` drops, and a **"What did Orbis read today?"** audit log keep sensitive context off disk and out of prompts.

---

<a id="benchmarks"></a>

## Performance Benchmarks (macOS &amp; Windows)

<p align="center"><a href="https://gariqz.github.io/Orbis/#benchmarks"><strong>▶ Open Interactive Benchmark Studio (macOS / Windows + 180s Tray Simulator)</strong></a> &nbsp;·&nbsp; <a href="https://gariqz.github.io/Orbis/paper"><strong>Read Formal Research Paper</strong></a> &nbsp;·&nbsp; <a href="./docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf"><strong>Download US-Letter PDF</strong></a> &nbsp;·&nbsp; <a href="./docs/user/benchmarks.md"><strong>Methodology</strong></a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./.github/readme/benchmarks/bench-kpi-strip-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./.github/readme/benchmarks/bench-kpi-strip-light.svg" />
    <img src="./.github/readme/benchmarks/bench-kpi-strip-light.svg" width="100%" alt="Orbis key performance indicators: 68.5 MiB Rust shell, 217.3 MiB settled desktop standby (v0.5.1), 0 MiB UI WebView in tray, 812 ms v0.6.0 Turbo cold start median (IQR 15 ms, -31.2% mean)" />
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
<summary><strong>Orbis `v0.6.0` Turbo vs. `v0.5.2` Baseline (Apple M4, N=5 Isolated Server Runs, 2026-12-25)</strong></summary>

Measured `2026-12-25` via `bash scripts/bench-orbis.sh --json --runs 5` in isolated temporary directories on **Apple M4 (10-core, `16 GiB` RAM), `macOS 27.2.1 (26B131)`, Node `v26.13.1`, `--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`**:

| Configuration                                                  |      Cold Start Median |           Cold Start Mean |                Cold Start IQR |          Min / Max (p25–p75) |                          2s Settled Server RSS Median (Mean) |        Idle CPU Median |
| -------------------------------------------------------------- | ---------------------: | ------------------------: | ----------------------------: | ---------------------------: | -----------------------------------------------------------: | ---------------------: |
| **`v0.5.2` Baseline** (uncached compile, `readerWorker: true`) |               `870 ms` |              `1,249.6 ms` |                      `596 ms` | `840–2,222 ms` (`860–1,456`) |                      `432.23 MiB` (`431.04 MiB`, IQR `0.81`) | `2.46%` (`2.64%` mean) |
| **Wave 1 Turbo** (pre-4-subsystems)                            |               `821 ms` |                `858.2 ms` |                       `18 ms` |                      &mdash; |                                  `407.31 MiB` (`-24.92 MiB`) |                &mdash; |
| **`Orbis v0.6.0` Turbo (Full Bundle, 4 new subsystems)**       | **`812 ms`** (`-6.7%`) | **`860.2 ms`** (`-31.2%`) | **`15 ms`** (`39.7x` tighter) |   `798–1,064 ms` (`806–821`) | **`409.80 MiB`** (`-22.43 MiB` / `-5.2%`, mean `415.11 MiB`) | `2.89%` (`2.81%` mean) |

- **Raw Run Arrays (`N=5`):** `v0.5.2` cold start `[2222, 1456, 840, 860, 870] ms` &amp; 2s RSS `[426.06, 432.23, 432.56, 432.59, 431.75] MiB`; `v0.6.0` Turbo cold start `[1064, 812, 806, 821, 798] ms` &amp; 2s RSS `[435.30, 409.63, 411.84, 409.00, 409.80] MiB` (Run 1 warms the V8 compile cache; Runs 2–5 settle at `798–821 ms` and `409.00–411.84 MiB`).

</details>

<details open>
<summary><strong>macOS (Apple Silicon M4) — Desktop Shell Snapshot (`v0.5.1`), `v0.5.2` DMG &amp; Competitor Comparison</strong></summary>

Desktop standby, active multi-agent RSS, and installed footprint come from live `/Applications/Orbis.app` (`v0.5.1`) captures on **Apple M4 (`arm64`, 10-core, `16 GiB` RAM, `macOS 27.2.1 (26B131)`, bundled Node `v26.13.1`)** under default bounds (`--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`, `8 MiB` SQLite cache / `32 MiB` WAL cap, `180s` `auto-unload`), paired with the `v0.5.2` CI DMG (`172.1 MiB`) and `v0.6.0` Turbo cold start (`812 ms`).

| Application                                               | Runtime                         | Installer / DMG                                            | Idle / Background Desktop RSS                                       | Active Session RSS                                                     | Cold Start (Ready)                                | Tray Standby UI                     | Source                      |
| --------------------------------------------------------- | ------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------- | --------------------------- |
| **Orbis (`v0.6.0` Turbo / `v0.5.1` shell / `v0.5.2` CI)** | **Rust Tauri v2 + `WKWebView`** | **`172.1 MiB`** (`v0.5.2` DMG; `344 MiB` `v0.5.1` on disk) | **`217.3 MiB`** (`v0.5.1`: `68.5` shell + `148.8` Node, `0.1%` CPU) | **`446.5 MiB`** (`v0.5.1`: `71.8` shell + `374.7` Node, 3 ACP bridges) | **`812 ms`** (`v0.6.0` Turbo median, `15 ms` IQR) | **`0 MiB` UI** (`180s` auto-unload) | `[Measured]` / `[Artifact]` |
| Cursor                                                    | Electron (Chromium + Node)      | `240–290 MiB`                                              | `520–780 MiB`                                                       | `1.1–2.4 GiB`                                                          | `1,400–2,600 ms`                                  | Full Chromium resident              | `[Electron Range]`          |
| Windsurf                                                  | Electron (Chromium + Node)      | `230–280 MiB`                                              | `500–760 MiB`                                                       | `1.0–2.2 GiB`                                                          | `1,350–2,500 ms`                                  | Full Chromium resident              | `[Electron Range]`          |
| VS Code + AI                                              | Electron + Extension Host       | `210–245 MiB`                                              | `460–720 MiB`                                                       | `0.95–2.0 GiB`                                                         | `1,100–2,100 ms`                                  | Full Chromium resident              | `[Electron Range]`          |
| Claude Desktop                                            | Electron (Chromium + Node)      | `190–235 MiB`                                              | `380–620 MiB`                                                       | `0.70–1.3 GiB`                                                         | `1,200–2,200 ms`                                  | Full Chromium resident              | `[Electron Range]`          |

</details>

<details>
<summary><strong>Windows 11 (x64 &amp; arm64) — Per-User No-UAC Installers &amp; Shared-WebView2 Comparison</strong></summary>

| Application               | Runtime                    | Installer (`.exe`)                                                    | Idle / Background RSS | Active Session RSS | Cold Start (Ready) | Tray Standby UI                     | Source                           |
| ------------------------- | -------------------------- | --------------------------------------------------------------------- | --------------------- | ------------------ | ------------------ | ----------------------------------- | -------------------------------- |
| **Orbis (Rust Tauri v2)** | **Rust + Shared WebView2** | **`158.4 MiB`** (`arm64`) / **`185.8 MiB`** (`x64`), `v0.5.2`, no UAC | **`210–260 MiB`**     | **`380–490 MiB`**  | **`850–1,150 ms`** | **`0 MiB` UI** (`180s` auto-unload) | `[Artifact]` / `[Est. WebView2]` |
| Cursor                    | Electron (Chromium + Node) | `195–240 MiB`                                                         | `540–820 MiB`         | `1.1–2.5 GiB`      | `1,500–2,800 ms`   | Full Chromium resident              | `[Electron Range]`               |
| Windsurf                  | Electron (Chromium + Node) | `190–235 MiB`                                                         | `510–790 MiB`         | `1.0–2.3 GiB`      | `1,400–2,600 ms`   | Full Chromium resident              | `[Electron Range]`               |
| VS Code + AI              | Electron + Extension Host  | `160–205 MiB`                                                         | `480–750 MiB`         | `0.98–2.1 GiB`     | `1,200–2,200 ms`   | Full Chromium resident              | `[Electron Range]`               |
| Claude Desktop            | Electron (Chromium + Node) | `150–195 MiB`                                                         | `410–650 MiB`         | `0.72–1.35 GiB`    | `1,300–2,300 ms`   | Full Chromium resident              | `[Electron Range]`               |

> **Windows Range Note:** Orbis Windows `.exe` installer sizes (`158.4 MiB` `arm64`, `185.8 MiB` `x64`) are exact `v0.5.2` `Gariqz/Orbis` CI artifacts. Windows runtime RSS and startup ranges (`[Est. WebView2]`) are projected shared-WebView2 estimates paired with typical published/observed Electron ranges; capture local Windows 11 numbers with `scripts/bench-orbis.ps1`.

</details>

<details>
<summary><strong>180s Tray Auto-Unload Curve, Verified `v0.5.2` Artifacts &amp; Voice Pipeline</strong></summary>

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

- **180s Tray Auto-Unload (`tray_sleep_mode = "auto-unload"`):** Evicts `WKWebView` / `WebView2` to **`0 MiB` UI RAM** after 180s in the tray while keeping the `68.5 MiB` Rust shell, `148.8 MiB` settled Node orchestrator, and wake daemon resident.
- **Verified `v0.5.2` Release Artifacts:** `172.1 MiB` macOS `arm64` DMG, `158.4 MiB` Windows `arm64` NSIS, `185.8 MiB` Windows `x64` NSIS, and `145.2 MiB` Android `.apk`.
- **Voice Standby Isolation:** On-device macOS `SFSpeechRecognizer` + `AVAudioEngine` hardware AEC (`<150 ms` wake, `0 bytes` standby egress, `0%` idle GPU Orb HUD), plus a zero-key Cloudflare Workers AI relay (`<400 ms`) for Windows, Web, iOS `16.4+` PWA, and Android.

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

- **Source Legend:** `[Measured]` = empirical Apple M4 measurement via `scripts/bench-orbis.sh` · `[Artifact]` = exact `Gariqz/Orbis` CI release binary size · `[Est. WebView2]` = estimated shared-WebView2 Windows range · `[Electron Range]` = typical published/observed multi-process Electron range (not captured simultaneously on M4).
- **Standalone 2s Boot RSS vs. Settled Desktop RSS:** `bench-orbis.sh` samples pre-GC standalone server RSS `2s` after boot (`432.23 MiB` baseline vs. `409.80 MiB` `v0.6.0` Turbo), whereas settled `/Applications/Orbis.app` desktop standby (`v0.5.1`) drops post-GC to `217.3 MiB` (`68.5` shell + `148.8` Node); active core RSS (`446.5 MiB`) excludes `3` user-launched ACP child bridges (`216.8 MiB`).
- **Full Technical Report:** Read [`docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf`](./docs/benchmarks/Orbis-Systems-Benchmark-2026.pdf) (`ORBIS-TR-2026-01`, 16 verified IEEE/ACM/IETF references), the [web research paper](https://gariqz.github.io/Orbis/paper), or [`docs/user/benchmarks.md`](./docs/user/benchmarks.md).

</details>

---

<a id="capabilities"></a>

## Core Capabilities

### Runtime &amp; Performance

- **Orbis Turbo Boot:** Native V8 `NODE_COMPILE_CACHE` and single-user `ORBIS_SQLITE_READER_WORKER=0` (with non-blocking `writerWorker: true`) cut compile jitter while trimming the dead Inter font import from the main UI bundle.
- **Bounded Memory &amp; Lazy Subsystems:** Default `--max-old-space-size=768`, `UV_THREADPOOL_SIZE=4`, `8 MiB` SQLite page cache, `32 MiB` WAL cap, `180s` tray WebView `auto-unload`, and on-demand loading for `@ff-labs/fff-node`, Claude Agent SDK, and `playwright-core`.
- **Lazy `orbis-hud` Lifecycle:** Pre-warms the floating voice HUD WebView only when needed and destroys it after `60s` idle in push-to-talk mode.

### Automation, Bot &amp; Memory

- **Zero-Docker Automation Studio:** Compile English or Indonesian prompts into DAG workflows with `8` templates, `6` triggers (`schedule`, `webhook`, `messaging`, `folder_watch`, `calendar_pre_meeting`, `git_event`), `8` actions (`condition`, `ai_agent`, `send_message`, `obsidian_note`, SSRF-guarded `http_request`, approval-gated `shell_cmd`, lazy `browser_task`, `approval_gate`), dry-run mode, and a live inspector.
- **WhatsApp AI Auto-Responder:** Per-contact/group policies (`Off`, `Draft Approval` default, `Auto-Reply`, `Away Hours Only` + Calendar busy), `3.5s` burst coalescing, `0-LLM` FAQ rules, Obsidian RAG, voice-note mirror replies, `15m` human-takeover auto-pause, and a Web + Mobile approval queue.
- **Zero-Dep `node:tls` Email Gateway:** Native TLS IMAP/SMTP with `0` extra npm dependencies, `0 MiB` &amp; zero network I/O when disabled, read-only `EXAMINE` + `BODY.PEEK` digests, CRLF-sanitized sends, and mandatory human approval.
- **Memory v2 &amp; Everyday Tools:** Index Obsidian Vaults and `AGENTS.md`/`CLAUDE.md` via SQLite FTS5 + BM25 (`<5 ms` recall), plus `<50 ms` `/recall` search, Promise Radar, Receipt/Whiteboard snap-to-ledger, 30s `/brief`, RAM-only 15m `/clip`, and `/bills`.

### Engineering Harness &amp; Providers

- **Plan→Build &amp; Paired Models:** Toggle `Shift+Tab` between read-only **Plan** and **Build** modes, launch **Approve &amp; Build** or **Build in Worktree** from `PlanHandoffBar`, and assign separate planner/coder models.
- **Roles, Pipelines &amp; `/goal` Autopilot:** Route turns via `@security`, `@architect`, `@coder`, `@reviewer`, `@researcher`, `@tester`, or `/pipeline <feature|bugfix|audit|research>`, and run `/goal` (`--worktree`, `--distribute`, `--dispatch`, `--max-retries=<n>`) or 1-click **Autopilot presets**.
- **Verification &amp; Visual Regression Gates:** Enforce shell checks (`typecheck`, `lint`, `test`, `build`), HTTP assertions (`expectedStatus`, `forbidText`), and Playwright pixel-diff gates (`.diff.png` previews) with `VerificationLoopService` auto-fix retries (`0..5`).
- **SkillForge, Quotas &amp; Cost Budgets:** Auto-crystallize portable `SKILL.md` skills (`agentskills.io`, top-3 progressive disclosure), recover rate limits with ordered **Quota Auto-Failover**, enforce workspace `Soft limit` / `Hard cap` USD budgets (`CostBudgetGuard`), and export sanitized `orbis-harness-pack.json` bundles.

### Voice, Privacy &amp; Multi-Surface

- **Hands-Free Voice &amp; Tier-1 Workflows:** macOS native `SFSpeechRecognizer` + `AVAudioEngine` AEC (`Cmd/Ctrl+Shift+O`, `0%` idle GPU Orb HUD) plus Cloudflare Workers AI (`@cf/openai/whisper-large-v3-turbo`), BYO speech fallback, bilingual neural TTS, and Tier-1 Voice-to-Workflow commands (ID/EN).
- **Privacy Firewall &amp; Safe OS Controls:** Default-ON pre-storage PII/secret redaction (OTPs, cards, KTP/NIK, NPWP, API keys), pre-DB/LLM `neverReadContacts` drop, **"What did Orbis read today?"** audit log, read-only ICS/CalDAV sync, incognito `browse_web`, and 2-step cancellable OS actions.
- **Messaging Gateways &amp; Peer File Mesh:** Drive sessions from **Telegram**, **Discord** (Gateway v10), **Slack** (Socket Mode), and **WhatsApp QR**, inspect PRs with **PR Autopilot**, and drag-and-drop or transfer files across paired machines with full Web + iOS `16.4+` PWA + Android parity.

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

| Surface / Package      | Purpose                                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/server`          | Bounded Node `v26.13.1` + Effect WebSocket orchestrator, Automation DAG engine, WhatsApp Bot, SkillForge, `node:tls` Email, Privacy Firewall, and Git checkpoints  |
| `native/desktop-tauri` | Rust **Tauri v2** shell: tray `auto-unload`, lazy `orbis-hud`, `SFSpeechRecognizer` + `AVAudioEngine` AEC, `Cmd/Ctrl+Shift+O` hotkey, and `SHA256SUMS.txt` updater |
| `apps/web`             | React + Vite UI with glass vibrancy, DAG editor, WhatsApp/Email settings, SkillForge Library, Voice Orb + Safari PWA fallback, and preview capture                 |
| `apps/desktop`         | Optional Electron desktop wrapper for local builds                                                                                                                 |
| `apps/mobile`          | React Native iOS (`16.4+` / iPhone 11+) &amp; Android companion over Orbis Tunnel / Tailscale / LAN with WhatsApp approval queue and SkillForge Library            |
| `packages/*`           | Shared Effect/Schema wire contracts, Privacy Firewall scrubber, client sync runtime, provider adapters, and harness core                                           |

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

1. **Native APNs / FCM Direct Push Relay:** Signed background approval notifications with 1-tap biometric signing on iOS &amp; Android.
2. **Signed &amp; Notarized Release Credentials:** Apple Developer &amp; Windows Authenticode signing in `.github/workflows/orbis-release.yml` for zero-prompt OS upgrades.
3. **Interactive Visual Baseline Matrix:** Side-by-side baseline vs. actual slider with 1-click baseline updates inside `VerificationGateBar`.
4. **Team Shared Workspace RBAC:** Fine-grained environment roles, shared approval policies, and workspace audit trails.

---

## License

Source code is licensed under the [MIT License](./LICENSE).
