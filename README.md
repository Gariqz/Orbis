<p align="center">
  <img src="./assets/prod/logo.svg" width="88" height="88" alt="Orbis logo" />
</p>

<h1 align="center">Orbis</h1>

<p align="center">
  <strong>Multi-agent coding workstation &amp; autonomous engineering harness for macOS, web, and mobile</strong>
</p>

<p align="center">
  <a href="#why-orbis">Why Orbis</a> ·
  <a href="#harness-capabilities">Harness Capabilities</a> ·
  <a href="#interface-showcase">Showcase</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="#development">Development</a> ·
  <a href="#packaging-macos-arm64">Packaging</a>
</p>

<p align="center">
  <img src="./.github/readme/hero.webp" width="100%" alt="Orbis workstation showing the frosted custom backdrop, active timeline, and working companion strip" />
</p>

**Orbis** is an open, BYO-subscription coding-agent workstation built around a high-throughput local Effect/WebSocket orchestrator. Instead of locking you into one vendor or one IDE, Orbis lets you orchestrate Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, Muse, and fx from one unified control plane across desktop, web, and mobile.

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

### 3. Server-Side Verification Runner & Live Gate Bar (`Verify-before-Done`)

- Configure check commands in **Settings → Agent roles → Verification gates** or auto-detect / load starter presets (`typecheck`, `lint`, `test`, `build`).
- Enable **Auto-verify after build** and **Max auto-fix retries** (`0..5`), or run **Run checks** server-side directly in `VerificationGateBar` (`VerificationRunner`) with live per-gate pass/fail/timeout badges, bounded stderr logs, and 1-click **Fix failures** prompts.

### 4. Quota Auto-Failover Chain, Context Meter & Telemetry Dashboard

- Build an ordered fallback chain in **Settings → Providers → Quota auto-failover** with optional **Auto-resume on failover** and immediate **Switch to &lt;provider&gt;** recovery in `UsageLimitRecoveryBanner`.
- Monitor context fullness via the live circular SVG meter in the composer toolbar with 1-click compaction.
- Inspect cache hit rates, reasoning share, average cost per session, verification pass rates, and per-provider **Effective $/1M Tokens** on `/usage` (`Harness telemetry`).

### 5. Native Project Memory, Shareable Harness Packs & AI Diff Audit

- Connect a workspace Obsidian Vault folder (`Projects/<project>`) and instruction files (`AGENTS.md`, `CLAUDE.md`) under **Settings → Agent roles → Project memory** with 1-click **Sync Vault** updates and strict zero-secret guardrails.
- Inspect changes right in the **Diff Panel** and trigger 1-click **AI Audit** passes (`@reviewer` + `@security` combined audit, code review, or security scan).
- Export, copy, or import **Harness packs** (`orbis-harness-pack.json`, `merge` or `replace`) in **Settings → Agent roles** to share roles, verification gates, model pairs, and instruction files safely without leaking vault paths or credentials.

### 6. Live CDP Browser Telemetry & Rust Tauri v2 Daily-Driver Parity

- Continuously stream console errors, uncaught exceptions, failed requests, and `4xx/5xx` responses from the desktop preview over Chrome DevTools Protocol into `CapturePreviewErrorsButton` with live error badge counts and 1-click fix prompts.
- Lightweight native shell under `native/desktop-tauri` mirrors desktop window vibrancy (`custom-image` &amp; `ambient` macOS transparency), deep-link queueing (`orbis://`), safe native OS notifications, Finder reveal, window zoom factor controls, and live RSS process memory reporting.

### 7. Unattended `/goal` Worktree Autopilot & Scheduled Presets

- Prefix composer tasks with `/goal` (`--worktree`, `--no-verify`, `--max-retries=<n>`) to decompose objectives into milestone execution rules, worktree isolation boundaries, and verification gate retries automatically.
- Pick 1-click **Autopilot presets** (`Overnight Feature Ship`, `Test Coverage Sweep`, `Refactor & Verify`, `Security Hardening Audit`) directly inside **Settings → Scheduled tasks → New task**.

### 8. Mobile Harness Parity (`apps/mobile`)

- Toggle **Plan / Build auto-switch**, **Verification gates**, **Quota auto-failover**, and **Project memory** directly on iOS &amp; Android under **Settings → Threads**.
- Expand leading `/goal`, `/role`, `@role`, and `/pipeline` directives natively on send with configured role model and interaction mode resolution.

---

<a id="interface-showcase"></a>

## Interface Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./.github/readme/roles-pipelines.webp" width="100%" alt="Composer Roles picker displaying specialist roles and multi-stage Team Pipelines" />
      <p align="center"><strong>Direct Roles &amp; Team Pipelines Picker</strong><br />Scope prompts to specialist roles (<code>@architect</code>, <code>@coder</code>, <code>@reviewer</code>) or launch <code>/pipeline</code> workflows from the composer.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./.github/readme/verification-gates.webp" width="100%" alt="Settings Verification gates panel with auto-verify, retry budget, and custom command presets" />
      <p align="center"><strong>Verification Gates Harness</strong><br />Enforce typecheck, lint, test, and build gates with configurable auto-verify and bounded auto-fix retry budgets.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="./.github/readme/quota-failover.webp" width="100%" alt="Settings Providers panel showing Quota auto-failover toggles and ordered fallback chain" />
      <p align="center"><strong>Quota Auto-Failover Chain</strong><br />Configure ordered cross-provider fallback models with 1-click limit recovery and automatic turn resumption.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./.github/readme/project-memory.webp" width="100%" alt="Settings Project memory panel with Obsidian vault path and instruction files" />
      <p align="center"><strong>Project Memory &amp; Obsidian Sync</strong><br />Bind workspace rule files and per-project Obsidian Vault notes (<code>Projects/&lt;project&gt;</code>) directly into agent sessions.</p>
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

| Surface / Package      | Purpose                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------- |
| `apps/server`          | Node + Effect WebSocket orchestrator, ACP/provider adapters, and event-sourced Git checkpoints      |
| `apps/web`             | React + Vite UI with frosted glass layering, role pipelines, diff audits, and preview error capture |
| `apps/desktop`         | Electron macOS/desktop shell with transparent vibrancy and signed/local `.dmg` packaging            |
| `native/desktop-tauri` | Lightweight Rust Tauri v2 desktop shell (deep links, notifications, vibrancy, zoom &amp; RSS stats) |
| `apps/mobile`          | React Native iOS &amp; Android companion client with harness settings &amp; directive parity        |
| `packages/*`           | Shared Effect/Schema wire contracts, client sync runtime, provider cores, and harness logic         |

---

<a id="roadmap"></a>

## Roadmap

Planned next-horizon milestones for Orbis:

1. **Native Tauri Embedded Preview Webviews & Auto-Updater:** Bring native multi-webview browser inspection and signed Rust auto-updates into `native/desktop-tauri` for sub-100MB idle daily-driver builds.
2. **Multi-Machine Distributed Worktree Dispatch:** Fan `/goal --worktree` sub-milestones across multiple paired remote environments over remote relays with unified milestone progress aggregation.
3. **PR Review & Merge Autopilot with Mobile Push Approvals:** Continuously watch CI status and review bot comments, dispatching risky production approvals straight to mobile push notifications.
4. **Harness Eval Benchmarks & Per-Workspace Cost Budgets:** Automated regression benchmarks comparing team role pipelines alongside soft/hard spend caps per project.
5. **Visual Diff & Live Browser Assertion Gates:** Run layout diff assertions and interactive browser smoke checks natively inside `VerificationRunner`.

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

<a id="packaging-macos-arm64"></a>

## Packaging (macOS arm64)

```bash
vp run dist:desktop:dmg:arm64
```

Packaged installers are written to `release/Orbis-<version>-arm64.dmg` (pass an optional local speech helper binary path via environment variable when bundling Apple Speech).

## License

Licensed under the [MIT License](./LICENSE).
