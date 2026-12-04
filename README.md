<p align="center">
  <img src="./assets/prod/logo.svg" alt="Orbis" width="92" height="92" />
</p>

<h1 align="center">Orbis</h1>

<p align="center">
  <strong>Personal multi-agent coding workstation</strong>
</p>

<p align="center">
  <a href="https://github.com/Gariqz/Orbis">Repository</a>
</p>

Orbis is a fast, native-feeling GUI and local WebSocket orchestrator for running coding agents (Antigravity, Claude Code, Codex, OpenCode, Cursor, Kiro, Pi, and more) across desktop, web, and mobile clients.

> **Trademark & Fork Notice:** Orbis is an independent personal fork built on top of the MIT-licensed open-source [T3 Code](https://github.com/pingdotgg/t3code) codebase. It is not affiliated with, endorsed by, or an official release of T3 Tools, Inc. See [TRADEMARK.md](./TRADEMARK.md) and [LICENSE](./LICENSE).

## Highlights

- **Reliable Plan & Build Orchestration:** Read-only Plan mode guardrails tuned for deep multi-file investigation, parallel read-only inspection, specialist subagent delegation, and clean execution handoff.
- **Role-Aware Multi-Agent Coordination:** Spawn specialized coding, UI/UX, architecture, QA/security, and research agents with distinct live badges and progress indicators.
- **Custom Glass Backdrop:** Import any custom wallpaper image in **Settings → Appearance** with live blur and glass vibrancy over macOS transparent windows and web surfaces.
- **Interactive Working Companion:** Lightweight GPU-composited companion sprites and inline style switcher with real-time phase labels, completed tool counts, and expandable work trees.
- **Multi-Surface Architecture:** Node/Effect WebSocket server powering React/Vite web, Electron desktop (`.app` / `.dmg`), Rust Tauri v2 shell (`native/desktop-tauri`), and React Native mobile.

## Development

```bash
# Install workspace dependencies
vp install

# Start web + server + Electron desktop in dev mode
vp run dev:desktop

# Run targeted typecheck, lint, format, and unit tests
vp run typecheck
vp lint
vp fmt --check
vp test run <files>
```

## Packaging (macOS arm64)

```bash
T3_APPLE_SPEECH_BINARY="/path/to/t3-apple-speech" vp run dist:desktop:dmg:arm64
```

The packaged disk image is written to `release/Orbis-<version>-arm64.dmg`.
