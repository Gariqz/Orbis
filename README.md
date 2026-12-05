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
- **Verification-First Workflow:** Define per-environment check commands (`typecheck`, `lint`, `test`, `build`), auto-append gates to Build prompts, bound retry cycles, and run 1-click **Verify & Fix** loops before declaring work done.
- **Built for Uninterrupted Flow:** Ordered **Quota Auto-Failover** chains recover rate-limited sessions in one click, a live SVG **Context Budget Meter** warns before quality degrades, and parallel **Git Worktrees** let multiple agents ship simultaneously without colliding.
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

### 3. Project Verification Gates ("Verify-before-Done")

- Configure check commands in **Settings → Agent roles → Verification gates** or load starter presets (`typecheck`, `lint`, `test`, `build`).
- Enable **Auto-verify after build**, set **Max auto-fix retries** (`0..5`), and trigger manual **Verify & Fix** checks directly from the composer.

### 4. Quota Auto-Failover Chain & Live Context Budget Meter

- Build an ordered fallback chain in **Settings → Providers → Quota auto-failover** with optional **Auto-resume on failover**.
- When an active session hits a quota or usage limit, the recovery banner surfaces an immediate **Switch to &lt;provider&gt;** action that skips unavailable providers or the active model.
- Monitor context fullness at a glance via the live circular SVG meter in the composer toolbar with 1-click prompt compaction when approaching capacity.

### 5. Native Project Memory (Obsidian Sync) & Self-Auditing AI Diff Review

- Connect a workspace Obsidian Vault folder (`Projects/<project>`) and instruction files (`AGENTS.md`, `CLAUDE.md`) under **Settings → Agent roles → Project memory**.
- Optionally auto-inject compact memory context on a thread's first turn and run 1-click **Sync Vault** updates with strict zero-secret guardrails.
- Inspect changes right in the **Diff Panel** and trigger 1-click **AI Audit** passes (`@reviewer` + `@security` combined audit, code review, or security scan).

### 6. Browser Preview Error Capture & Rust Tauri v2 Parity

- Inspect live apps inside the integrated preview panel and click **Capture Errors** in the preview chrome bar to package the active URL, title, and failure diagnostics straight into a chat fix prompt.
- Lightweight native shell under `native/desktop-tauri` mirrors desktop window vibrancy (`custom-image` &amp; `ambient` macOS transparency), bootstrap tokens, and Orbis window branding.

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
| `native/desktop-tauri` | Lightweight Rust Tauri v2 desktop shell                                                             |
| `apps/mobile`          | React Native iOS &amp; Android companion client                                                     |
| `packages/*`           | Shared Effect/Schema wire contracts, client sync runtime, provider cores, and harness logic         |

---

<a id="roadmap"></a>

## Roadmap

Planned next milestones to push Orbis further as a self-verifying, multi-agent engineering workstation:

1. **Server-Side Verification Runner & Stderr Loop:** Execute configured verification gate commands server-side on turn completion, render live per-gate pass/fail badges in `VerificationGateBar`, and automatically stream failing stderr back into bounded fix retries.
2. **Live CDP Browser Telemetry Stream:** Continuously capture browser console errors, uncaught exceptions, and failed `4xx/5xx` network requests from the integrated preview into `CapturePreviewErrorsButton` with live badge counts.
3. **Full Tauri v2 Daily-Driver Replacement:** Complete native preview webviews, OS notifications, deep links, and auto-updater parity in `native/desktop-tauri` for sub-100MB idle memory usage.
4. **Provider Cost, Token & Eval Telemetry Dashboard:** Surface per-provider token consumption, prompt-cache hit rates, turn latency, and harness eval pass rates over time.
5. **Unattended `/goal` & Scheduled Worktree Autopilot:** Background goal-driven multi-agent loops running inside isolated Git worktrees with mobile push notifications for approvals and final PR diffs.
6. **Mobile Harness Parity & Shareable Packs:** Bring Plan/Build pairing, Roles/Pipelines, Verification Gates, and Quota Failover controls to `apps/mobile` alongside importable Role/Pipeline/Skill preset bundles.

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
