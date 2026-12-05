<p align="center">
  <img src="./assets/prod/logo.svg" width="88" height="88" alt="Orbis logo" />
</p>

<h1 align="center">Orbis</h1>

<p align="center">
  <strong>Multi-agent coding workstation for desktop, web, and mobile</strong>
</p>

<p align="center">
  <a href="#highlights">Features</a> ·
  <a href="#interface-showcase">Interface</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#development">Development</a> ·
  <a href="#packaging-macos-arm64">Packaging</a>
</p>

<p align="center">
  <img src="./.github/readme/hero.webp" width="100%" alt="Orbis workstation showing the frosted custom backdrop, active timeline, and working companion strip" />
</p>

Orbis is a fast, native-feeling GUI and local WebSocket orchestrator for running coding agents (Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, and more) from one workspace across macOS, web, and mobile clients.

## Highlights

- **Plan & Build Orchestration:** Toggle with `Shift+Tab` between strict read-only **Plan** mode (parallel read-only inspection and safe research delegation) and emerald **Build** execution mode.
- **Specialist Agent Roles:** Preconfigured roles (`architect`, `coder`, `ui-ux`, `debugger`, `security`, `game-dev`, `researcher`, `reviewer`, `tester`, and `docs-writer`) with distinct live badges, prompts, and model routing.
- **Custom Glass Backdrop:** Import any local image in **Settings → Appearance** with live frosted blur, backdrop tint controls, and translucent macOS vibrancy.
- **Interactive Working Companion:** Zero-token GPU-composited companion sprites (`Pixel Cat`, `Pixel Bot`, `Spark Orb`, `Minimal`) with an inline style switcher, live phase labels, completed ops counter, and expandable step breakdown.
- **Multi-Surface & Remote-Ready:** Single Effect/WebSocket server driving Electron desktop, lightweight Rust Tauri v2 desktop (`native/desktop-tauri`), React/Vite web, and React Native mobile clients.

## Interface Showcase

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="./.github/readme/appearance-glass.webp" width="100%" alt="Settings Appearance panel showing Custom image backdrop, live thumbnail preview, and blur slider" />
      <p align="center"><strong>Custom Glass Backdrop &amp; Appearance Settings</strong><br />Import local wallpapers with real-time blur, glass opacity, and backdrop tint behind every panel.</p>
    </td>
    <td width="50%" valign="top">
      <img src="./.github/readme/companion-switcher.webp" width="100%" alt="Orbis timeline showing active Replay turn and interactive companion style switcher popover" />
      <p align="center"><strong>Live Working Companion &amp; Inline Switcher</strong><br />Switch companion styles mid-turn while tracking active phases, tool ops, and multi-step checklists.</p>
    </td>
  </tr>
</table>

## Architecture

| Surface / Package      | Purpose                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| `apps/server`          | Node + Effect WebSocket orchestrator, ACP/provider adapters, and event-sourced checkpoints |
| `apps/web`             | React + Vite web client with frosted glass layering and interactive work timeline          |
| `apps/desktop`         | Electron macOS/desktop shell with transparent vibrancy and local `.dmg` packaging          |
| `native/desktop-tauri` | Lightweight Rust Tauri v2 desktop shell                                                    |
| `apps/mobile`          | React Native iOS & Android companion client                                                |
| `packages/`            | Shared wire contracts, client sync runtime, provider cores, and utilities                  |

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
vp test run <files>
```

## Packaging (macOS arm64)

```bash
vp run dist:desktop:dmg:arm64
```

Packaged installers are written to `release/Orbis-<version>-arm64.dmg` (pass an optional local speech helper binary path via environment variable if bundling Apple Speech).

## License

Licensed under the [MIT License](./LICENSE).
