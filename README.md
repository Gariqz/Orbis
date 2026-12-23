<p align="center">
  <img src="./assets/prod/logo.svg" width="88" height="88" alt="Orbis logo" />
</p>

<h1 align="center">Orbis</h1>

<p align="center">
  <strong>Multi-agent coding workstation &amp; autonomous engineering harness for macOS, Windows, web, and mobile</strong>
</p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="#why-orbis">Why Orbis</a> ·
  <a href="#harness-capabilities">Harness Capabilities</a> ·
  <a href="#interface-showcase">Showcase</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="#development">Development</a> ·
  <a href="#packaging">Packaging</a>
</p>

<p align="center">
  <img src="./.github/readme/hero.webp" width="100%" alt="Orbis workstation showing the frosted custom backdrop, active timeline, and working companion strip" />
</p>

**Orbis** is an open, BYO-subscription coding-agent workstation built around a high-throughput local Effect/WebSocket orchestrator. Instead of locking you into one vendor or one IDE, Orbis lets you orchestrate Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, Muse, and fx from one unified control plane across desktop, web, and mobile.

---

<a id="download"></a>

## Download

Prebuilt desktop installers are published on [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest):

- **Windows (`x64` &amp; `arm64` — Lightweight `.exe`):** `Orbis-Rust-<version>-<arch>-setup.exe` — Rust Tauri v2 shell with self-contained Node.js and an embedded WebView2 bootstrapper (`zlib`-compressed per-user NSIS installer; no Node.js pre-install or admin UAC required; unsigned builds may show Windows SmartScreen **More info → Run anyway**).
- **macOS (Apple Silicon, `macOS 13.5+`):** `Orbis-Rust-<version>-arm64.dmg` — lightweight Rust Tauri v2 shell with an interactive drag-to-Applications installer and self-contained Node.js.
  ```bash
  curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash
  ```
  Downloads `Orbis-Rust-<version>-arm64.dmg` + `SHA256SUMS.txt`, verifies SHA-256 fail-closed, backs up `statev2.sqlite`, atomically swaps `/Applications/Orbis.app`, strips macOS quarantine on all bundled binaries, and launches Orbis.
- **macOS Gatekeeper (unsigned community builds without Apple Developer ID notarization):** if installing manually from the DMG instead of the 1-line installer above, run `xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app` or allow it in _System Settings → Privacy & Security → Open Anyway_.
- **Mobile & Web (iOS `16.4+` / iPhone 11+ & Android):** Use the **Instant 10-second QR PWA** directly from **Settings** or onboarding (works on iPhone 11 / iOS `16.4+` & Android without an App Store install), or grab the prebuilt **Android `.apk`** directly from [GitHub Releases](https://github.com/Gariqz/Orbis/releases/latest) over LAN, Tailscale, or T3 Connect.
- **Interactive In-App Updates:** Desktop builds check `Gariqz/Orbis` GitHub Releases every 30 minutes (plus on app focus with a 15-minute cooldown) with a global floating update toast, changelog modal, live download progress bar, **Remind in 24h** / **Skip version** controls, **Settings → About** and **`Cmd+K` → Check for Updates**, and fail-closed `SHA256SUMS.txt` verification before installing.

---

<a id="why-orbis"></a>

## Why Orbis?

Most AI coding tools optimize for a single model, a single thread, or a noisy chat box. **Orbis** is built as an end-to-end **agent harness**:

- **Zero Lock-In (BYO Subscription & Multi-Provider):** Drive frontier CLI and ACP providers side-by-side in one workspace, route different roles to different models, and switch providers mid-project without losing history or checkpoints.
- **Architectural Discipline Built Into the UI:** Strict read-only **Plan** inspection stays separated from emerald **Build** execution, paired with 1-click **Approve & Build**, **Build in Worktree**, and separate Plan/Build model assignment.
- **Verification-First Workflow:** Define per-environment check commands (`typecheck`, `lint`, `test`, `build`), auto-append gates to Build prompts, execute checks server-side with live pass/fail badges, and trigger 1-click **Fix failures** loops before declaring work done.
- **Built for Uninterrupted Flow:** Ordered **Quota Auto-Failover** chains recover rate-limited sessions in one click, a live SVG **Context Budget Meter** warns before quality degrades, `/goal` autopilot loops drive work inside **Git Worktrees**, and the `/usage` telemetry dashboard tracks cache hit rates and effective provider cost.
- **Dual Desktop Runtimes + Remote Surfaces:** Choose full-featured Electron (`.dmg` installer) or the native Rust **Tauri v2** shell, plus Vite web and React Native iOS/Android clients backed by one single event-sourced orchestrator.
- **Zero-Lag Craft:** GPU-composited animations, virtualized timelines, minimal WebSocket deltas, frosted local-image glass themes, and interactive pixel companions engineered to stay responsive on high-refresh displays.

---

<a id="harness-capabilities"></a>

## Harness Capabilities

### 1. Plan→Build Handoff & Paired Models

- Toggle anytime (`Shift+Tab`) between strict read-only **Plan** mode (parallel inspection tools allowed, mutations blocked) and **Build** execution mode.
- Once an assistant plan completes, **PlanHandoffBar** surfaces **Approve & Build**, **Build in Worktree**, and **Revise** actions.
- Configure **Plan / Build model pair** in **Settings → Chat** to use a high-reasoning planner (planning turns) and a fast coder (build turns) automatically.

### 2. Direct `@role` / `/role` Picker & Team Pipelines

- Switch from orchestrator default to specialist roles directly from the composer **Roles** picker or inline prefixes (`/role ui-ux`, `@security`, `@architect`, `@coder`, `@reviewer`, `@researcher`, `@tester`).
- Launch structured multi-stage **Team Pipelines** with `/pipeline <id>`:
  - `feature` — Architect → Coder → Tester → Reviewer
  - `bugfix` — Debugger → Coder → Tester
  - `audit` — Reviewer → Security
  - `research` — Researcher → Architect

### 3. Server-Side Verification, HTTP Assertions &amp; Visual Pixel-Diff Gates

- Configure shell check commands (`typecheck`, `lint`, `test`, `build`), **HTTP assertion gates** (`expectedStatus`, `forbidText`), AND zero-dependency **Visual pixel-diff regression gates** (PNG baseline vs actual comparison with optional automated Playwright `captureUrl` screenshots, custom viewports, `maxDiffPercent`, and `.diff.png` overlay previews in `VerificationGateBar`) in **Settings → Agent roles → Verification gates**.
- Enable **Auto-verify after build** and **Max auto-fix retries** (`0..5`) enforced server-side via `VerificationLoopService` (automatically runs gates after build turns and dispatches bounded failure-fix turns with truncated logs and visual diff paths), or click **Run checks** directly in `VerificationGateBar` (`VerificationRunner`) with live per-gate pass/fail/timeout badges, symlink-safe `realpath` confinement, Unix process-group timeout kills, and 1-click **Fix failures** prompts.
- Configure **Autonomy policy** guardrails in **Settings → Agent roles → Verification &amp; Guardrails** (command deny/ask regexes, workspace write bounds, and cloud-metadata/private-network SSRF blocking) evaluated directly in `VerificationRunner`, `ClaudeAdapterV2`, and `AntigravityAcpSupport`.

### 4. Quota Auto-Failover, Server Hard Cost Budgets &amp; Eval Telemetry

- Build an ordered fallback chain in **Settings → Providers → Quota auto-failover** with headless server-side **Auto-resume on failover** (`UsageLimitRecoveryWorker` switches providers and resumes automatically even with no browser tab open) plus manual **Switch to &lt;provider&gt;** recovery in `UsageLimitRecoveryBanner`.
- Configure workspace **Cost budgets** (`Soft limit`, `Hard cap`, warning threshold %, and opt-in **Block new runs at hard cap** enforced server-side across messages, thread launches, and scheduled tasks with fail-closed `CostBudgetGuard`) with inline composer recovery (**Send once (override)** &amp; **Open Usage** in `CostBudgetBlockedBanner`) and inspect **Harness telemetry** (cache hit rate, reasoning share, avg cost/session, verification pass rate, **Effective $/1M Tokens**, and **Harness eval benchmarks**) on `/usage`.

### 5. Harness Quick-Setup Wizard, Self-Improving Memory, Messaging Gateways &amp; Packs

- Run the 1-click **Harness quick setup** wizard &amp; 6-pillar readiness checklist (`Solo fast`, `Fullstack verified`, `Autopilot safe`) in **Settings → Agent roles** to configure starter gates, budget caps, and high-risk safety in seconds without touching local vault paths or webhook/channel secrets.
- Connect a workspace Obsidian Vault folder (`Projects/<project>`) and instruction files (`AGENTS.md`, `CLAUDE.md`) under **Settings → Agent roles → Project memory** with **Self-Improving Memory v2**: SQLite FTS5 + BM25 incremental `(mtime, size)` indexing (symlink-safe, >250 files, sub-5ms recall), `<recalled_obsidian_memory>` injection with XML-escape untrusted-data framing, evidence-grounded post-session consolidation with procedural `Skills/<slug>/SKILL.md` crystallization and `supersedesId` replacement, gateway `auto-apply` downgrade, expanded read/write secret redaction, and deferred `t3_memory_search` / `t3_memory_save` MCP tools.
- Control Orbis remotely from anywhere with zero public IP via **Messaging gateways v2** (**Telegram**, **Discord** Gateway v10 with `op: 6` Resume, **Slack** Socket Mode with Block Kit Approve/Deny buttons, and **WhatsApp QR** via `@whiskeysockets/baileys`) featuring voice-note auto-transcription, image/document attachments, `/stop` / `/diff` / `/verify` / `/worktree` / `/threads` / `/switch` commands, typing pulses, `/pair` brute-force lockout, Telegram `offset` / WhatsApp dedupe persistence, outbound secret redaction, risk-classified approvals with deep links, and one-way **Approval push gateway** alerts (**Generic JSON**, **ntfy**, **Discord**, **Slack**).
- Queue overnight work via **Task backlog** (`TaskBacklogService`, `t3_backlog_*` MCP tools) with priorities, dependencies, worktree isolation, and **Event hooks** (`pr.ci_failed`, `pr.review_requested`, `pr.merged`, `issue.assigned`, `run.settled`), triage active agents via the sidebar **Needs Attention** filter, switch worktrees in `DiffPanel`, run **Merge &amp; clean up**, and give agents instant orientation via cached `t3_repo_map` (zero LSP daemons) plus deterministic `evals/harness-autopilot/` checks.
- Inspect changes right in the **Diff Panel** with 1-click **AI Audit** passes, and launch **PR Autopilot** (**Diagnose &amp; Fix CI**, **Triage Review Comments**, **Merge Readiness Audit**) directly from open pull requests.
- Export, copy, or import **Harness packs** (`orbis-harness-pack.json`, `merge` or `replace`) in **Settings → Agent roles** to share roles, shell/HTTP/visual gates, model pairs, cost budgets, self-improving memory defaults, approval/messaging gateway defaults (tokens, webhook URLs, allowlists, and vault paths stripped safely), and instruction files.

### 6. Live CDP Telemetry, Rust Tauri v2 Parity &amp; Cross-Platform Releases

- Continuously stream console errors, uncaught exceptions, failed requests, and `4xx/5xx` responses from the desktop preview (over Electron CDP or Tauri preview `console.error`/`error`/`fetch`/`XHR` hooks) into `CapturePreviewErrorsButton` with live error badge counts and 1-click fix prompts.
- Lightweight always-on native shell under `native/desktop-tauri` supports system tray / close-to-tray keep-alive, window bounds persistence, `QuitHold` (`CmdOrCtrl+Q` protection), LAN &amp; Tailscale HTTPS exposure (`get_server_exposure_state` / `get_advertised_endpoints`), macOS vibrancy (`custom-image` &amp; `ambient`), deep-link queueing (`orbis://`), safe native OS notifications, Finder reveal, zoom/DevTools/reload menu actions, multi-window native preview webviews wired into `PreviewPanel` with runtime error capture, fail-closed `SHA256SUMS.txt` release updater verification, and `.github/workflows/orbis-release.yml` cross-platform artifact automation (`macos-15`, `ubuntu-24.04`, `windows-latest`).

### 7. Multi-Machine Distributed `/goal` Autopilot &amp; Scheduled Presets

- Prefix composer tasks with `/goal` (`--worktree`, `--no-verify`, `--max-retries=<n>`, `--distribute`, `--dispatch=<env1,env2>`) to decompose objectives into isolated worktrees locally or fan independent milestones across paired remote environments (`t3_environment_links`) with unified aggregation.
- Pick 1-click **Autopilot presets** (`Overnight Feature Ship`, `Test Coverage Sweep`, `Refactor &amp; Verify`, `Security Hardening Audit`, `PR CI &amp; Review Triage`, `Distributed Worktree Fleet`) directly inside **Settings → Scheduled tasks → New task**.

### 8. Mobile Harness &amp; High-Risk Approval Gate (`apps/mobile`)

- Manage **Memory Proposals**, **Messaging Gateways** (connect, disconnect, pairing code, test), **Verification Gates** (run &amp; inspect), **Approval Push Webhooks** (independent of cloud relay config), **Plan / Build auto-switch**, **Quota auto-failover**, and **Monthly cost budget** directly on iOS &amp; Android under **Settings → Threads**, with automated 2-tap confirmation + haptics for high-risk approvals.
- Autocomplete and expand leading `/goal`, `/role`, `@role`, and `/pipeline` directives natively on send with linked environment names and project context.

### 9. Remote & Tauri File Drag-and-Drop + Cross-Device File Mesh

- Drag and drop **any file** (not just folders) directly onto the chat composer or workspace file browser, whether running locally or against a remote PC (`POST /api/projects/upload` and Tauri `DropGrantRegistry`).
- Search, inspect, and move files across paired machines using deferred `t3_file_list`, `t3_file_search`, `t3_file_read`, and `t3_file_transfer` peer file mesh tools.

### 10. Lean Performance & Interactive GitHub Auto-Updater

- Built on the native Rust Tauri v2 shell with a lazy-loaded Node/Effect core (`@ff-labs/fff-node` and the Claude Agent SDK load on demand) and smart `"auto-unload"` tray WebView sleep to drop idle RAM usage.
- Stay current via an interactive floating update toast with a changelog modal, live download progress bar, 1-tap **Remind in 24h** / **Skip version** actions, and fail-closed `SHA256SUMS.txt` verification against `Gariqz/Orbis` releases.

### 11. Privacy Firewall Zones, Read-Only Calendar & Safe OS Controls

- Default-ON pre-storage deterministic PII/secret scrubber redacts OTPs, PINs, passwords, Luhn-valid cards, bank accounts, KTP/NIK, NPWP, and API keys before persistence.
- Enforces strict `neverReadContacts` (Partner/Family) absolute priority over opt-in `workAllowlist` WhatsApp context capture, paired with a **"What did Orbis read today?"** audit log and 1-click **Pause** / **Purge** controls.
- Syncs read-only ICS/CalDAV calendars through an SSRF-hardened boundary with deterministic zero-LLM proactive predictions, plus opt-in OS & browser controls (`browse_web` isolated incognito Chromium, `close_app` with self/system protection, and 2-step cancellable-countdown power controls).

### 12. `<1s` 2-Way Orbis Live Voice Orb & iPhone 11 Support

- **0-MB macOS Native Speech & Hardware AEC (`v0.5.0`):** In-process Objective-C `SFSpeechRecognizer` + `AVAudioEngine` bridge in `native/desktop-tauri` delivers on-device `"Orbis"` wake-word detection (`en-US`, `<150ms`, 0 bytes uploaded in standby), streaming ID+EN interim dictation subtitles, hardware AEC voice barge-in, in-process Mic & Speech Recognition TCC probes (zero `osascript` / `ioreg` subprocess storms), pre-warmed always-on-top borderless Siri-style Orb HUD (`0%` idle GPU), and automatic mic teardown when muted or screen-locked. Falls back cleanly to `cpal` (`localOnly` standby privacy gate) on other OSes.
- **Zero-Key Cross-Platform Speech Relay & Optional Local Models:** Includes an optional self-hosted **Cloudflare Workers AI Free Relay** (`workers/orbis-voice-relay/`, `@cf/openai/whisper-large-v3-turbo`, ~214 min/day free tier) for Windows, web, and mobile fallback, plus automatic BYO provider credential reuse (`Groq Whisper v3 Turbo`, `OpenAI`, `Gemini 2.5 Flash-Lite`, `OpenRouter`, `xAI`) and optional offline `Qwen3-ASR-0.6B` / `Whisper Small`.
- **Full 2-Way Voice-to-Agent Execution** (`OrbisVoiceAgentService`): 3-tier voice router with 10-turn sliding conversation memory, automatic reuse of your logged-in AI providers, concurrent clause-streamed bilingual Edge Neural TTS (`en-US-AvaMultilingualNeural` / `id-ID-GadisNeural`, zero API key), hands-free mid-run voice approvals (`"ya"` / `"batal"` with automatic `follow_up_window`), and inline HUD **Approve / Deny / Open thread** controls.
- Zero-API-key default duplex voice over `/ws/orbis-voice` delivers `<400ms` fast-paths, `O(1)` instant barge-in, dual live subtitles, and a global `Cmd/Ctrl+Shift+O` desktop hotkey.
- **Mobile 2-Way Parity & Safari PWA:** Native iOS (`16.4+` / iPhone 11+) and Android `OrbisVoiceOrbModal` automatically inherit the upgraded `/ws/orbis-voice` stack (relay STT, neural TTS, 10-turn memory, auto-reused AI providers) plus hands-free `follow_up_window` re-listening, tap-to-barge-in, and direct `approval_reply` actions, alongside the Safari PWA fallback (`webkitAudioContext` + `SpeechRecognition` / `ScriptProcessorNode`).

### 13. Everyday Super-Features (0% Idle Overhead)

- `<50ms` Unified Time-Travel Memory Recall (`/recall`, `t3_life_recall`), Promise & Commitment Radar, Receipt/Whiteboard Snap-to-Ledger, 30-second Spoken Daily Brief (`/brief`), RAM-only 15-minute Cross-Device Ephemeral Clipboard (`/clip`), and 1-tap Recurring Bill tracking (`/bills`).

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

| Surface / Package      | Purpose                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`          | Node + Effect WebSocket orchestrator (lazy-loaded `@ff-labs/fff-node` &amp; Claude Agent SDK), Privacy Firewall, read-only Calendar sync, `/ws/orbis-voice`, peer file mesh, OS controls, and Git checkpoints |
| `apps/web`             | React + Vite UI with frosted glass layering, file drag-and-drop upload, Orbis Live Voice Orb + Safari PWA fallback, Privacy Firewall audit log, role pipelines, diff audits, and preview error capture        |
| `apps/desktop`         | Electron macOS/desktop shell with transparent vibrancy and signed/local `.dmg` packaging                                                                                                                      |
| `native/desktop-tauri` | Lightweight Rust Tauri v2 shell (`DropGrantRegistry` drag-and-drop, `"auto-unload"` tray sleep, `Cmd/Ctrl+Shift+O` voice hotkey, OS controls, `SHA256SUMS.txt` GitHub updater, previews, notifications)       |
| `apps/mobile`          | React Native iOS (`16.4+` / iPhone 11+) &amp; Android companion client with Orbis Live Voice, harness settings, and directive parity                                                                          |
| `packages/*`           | Shared Effect/Schema wire contracts, deterministic Privacy Firewall scrubber, client sync runtime, provider cores, and harness logic                                                                          |

---

<a id="roadmap"></a>

## Roadmap

Planned next-horizon milestones for Orbis:

1. **Native APNs / FCM Direct Push Relay:** Deliver end-to-end signed APNs &amp; FCM background approval notifications with 1-tap biometric signing when running native iOS/Android builds.
2. **Signed &amp; Notarized Release Credentials:** Wire production Apple Developer &amp; Windows signing certificates into `.github/workflows/orbis-release.yml` for zero-warning OS upgrades.
3. **Interactive Visual Baseline Matrix &amp; Approval UI:** Side-by-side baseline vs actual slider with 1-click accept/update baseline actions directly inside `VerificationGateBar`.
4. **Team Shared Workspace RBAC:** Fine-grained environment roles, shared approval policies, and audit trails across team members.

---

<a id="development"></a>

## Development

```bash
# Install dependencies
vp install

# Start server, web UI, and Electron desktop in dev mode
vp run dev:desktop

# Run checks and targeted tests
vp run typecheck
vp lint
vp fmt --check
vp run i18n:check
vp test run <files>
```

---

<a id="packaging"></a>

## Packaging (macOS &amp; Windows)

```bash
# Electron macOS arm64 installer
vp run dist:desktop:dmg:arm64

# Lightweight Rust Tauri v2 macOS arm64 installer
vp run dist:tauri:dmg:arm64

# Electron Windows x64 NSIS installer
vp run dist:desktop:win:x64

# Lightweight Rust Tauri v2 Windows x64 NSIS installer (`Orbis-Rust-<version>-x64-setup.exe` under `native/desktop-tauri/target/release/bundle/nsis`)
vp run dist:tauri:win:x64
```

Packaged installers are written to `release/Orbis-<version>-arm64.dmg`, `release/Orbis-Rust-<version>-arm64.dmg`, `release/Orbis-<version>-x64.exe`, and `native/desktop-tauri/target/release/bundle/nsis` (`Orbis-Rust-<version>-x64-setup.exe` in lightweight CI releases; full Windows builds also emit `.msi` under `native/desktop-tauri/target/release/bundle/msi`).

## License

Source code is licensed under the [MIT License](./LICENSE).

### Fork & Trademark Notice

**Orbis** is an independent, unofficial open-source fork based on the MIT-licensed source code of [T3 Code](https://github.com/pingdotgg/t3code), and is **not affiliated with, endorsed by, or maintained by T3 Tools, Inc.**

Orbis names, icons, and branding belong to Orbis (no T3 logos or wordmarks are used), and all source code remains under the [MIT License](./LICENSE). See [TRADEMARK.md](./TRADEMARK.md) for upstream trademark and branding policies.
