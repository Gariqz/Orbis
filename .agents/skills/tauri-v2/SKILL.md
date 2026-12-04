---
name: tauri-v2
description: Architecture, build, sidecar protocol, vibrancy, and WKWebView bridge rules for T3 Code's lightweight Tauri v2 + Rust desktop shell under native/desktop-tauri.
---

# T3 Code Tauri v2 Rust Desktop Shell

T3 Code's Rust desktop shell lives in `native/desktop-tauri/` (outside `pnpm-workspace.yaml` `apps/*` so `pnpm-lock.yaml` and `knip` remain unaffected). It wraps the existing `apps/web` React UI inside native macOS `WKWebView` with `window-vibrancy` and supervises the existing `apps/server` Node backend as a sidecar using system `node`.

## Data Directory & Safety Rules

- `T3CODE_HOME` env var non-empty -> `baseDir = T3CODE_HOME`, `stateDir = <T3CODE_HOME>/userdata`.
- `T3CODE_HOME` unset in debug (`cfg!(debug_assertions)`) -> `baseDir = ~/.t3/tauri-dev`, `stateDir = ~/.t3/tauri-dev/userdata`. Never touch live `~/.t3/userdata` during dev or smoke tests.
- `T3CODE_HOME` unset in packaged release builds -> `baseDir = ~/.t3`, `stateDir = ~/.t3/userdata` so projects, threads, custom agent roles, themes, and `client-settings.json` are shared with Electron.
- **Connection catalog isolation:** Never write Tauri's plaintext catalog to `connection-catalog.json` (Electron encrypts that file with `safeStorage`). Always store Tauri's catalog in `<stateDir>/connection-catalog-tauri.json`.
- **Bundle identity:** `productName: "T3 Code Rust"`, `identifier: "com.t3tools.t3code.tauri"` so it installs cleanly side-by-side with `T3 Code (Beta).app`.

## Server Sidecar Bootstrap (`--bootstrap-fd 0`)

1. Pick an unused loopback port (`127.0.0.1`) starting at `T3CODE_PORT` or `3773`.
2. Generate 32-byte random hex `desktopBootstrapSecret` and `desktopReadinessSecret`.
3. Derive `desktopBootstrapToken`:
   `hex(HMAC-SHA256(secret_utf8, "t3-desktop-bootstrap:" + floor(now_ms / 43_200_000)))`
4. Spawn `node <bin.mjs> --bootstrap-fd 0` with piped `stdin`, write one JSON line conforming to `DesktopBackendBootstrap`, flush, and drop/close `stdin` so `readBootstrapEnvelope` unblocks.
   Augment `PATH` with `/opt/homebrew/bin:/usr/local/bin:...` because Finder/Dock launches inherit a minimal macOS `PATH`.
5. Poll `GET http://127.0.0.1:<port>/.well-known/t3/desktop-readiness?challenge=<rand>` every 100ms until the body equals `hex(HMAC-SHA256(readiness_secret_utf8, "t3-desktop-readiness:" + challenge))`.
6. Exchange a fresh `desktopBootstrapToken` at `POST http://127.0.0.1:<port>/oauth/token` using `application/x-www-form-urlencoded` (`.form(...)`, NOT JSON):
   - `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`
   - `subject_token=<current_token>`
   - `subject_token_type=urn:t3:params:oauth:token-type:environment-bootstrap`
   - `requested_token_type=urn:ietf:params:oauth:token-type:access_token`
7. On `RunEvent::ExitRequested` / `RunEvent::Exit`, send `SIGTERM` to the captured child PID only and wait briefly for clean SQLite/WAL shutdown. Never use `pkill -f` or pattern kills.

## WKWebView & Bridge Rules

- `WebviewWindowBuilder::initialization_script(...)` injects `window.__T3_TAURI_INIT__` and `bridge/tauriBridge.js` **before any page script executes** so synchronous `window.desktopBridge` getters (`getAppBranding`, `getClientPlatform`, `getSystemLocale`, `getLocalEnvironmentBootstraps`, etc.) work on initial paint.
- CORS/WebSocket origins: `apps/server/src/httpCors.ts` includes `tauri://localhost` and `http://tauri.localhost` in `DESKTOP_RENDERER_ORIGINS`.
- In `apps/web/src/main.tsx`, keep Clerk on `BrowserManagedAuthShell` when `isTauri` is true (`@clerk/electron` requires Electron).
- In `apps/web/src/localApi.ts`, use `showContextMenuFallback` / `dismissContextMenu` when `isTauri` is true.
- **macOS `WKWebView` requirements:**
  - Always register a native Edit menu (`undo`, `redo`, `cut`, `copy`, `paste`, `select_all`) or Cmd+C/V/X/A/Z will silently do nothing in `WKWebView`.
  - Forward `mousedown` / `dblclick` on `.drag-region` (excluding interactive descendants and `[data-drag-region-clipped-no-drag]`) to `start_window_drag` / `toggle_window_maximize`.
  - Use `macOSPrivateApi: true` + `transparent(true)` + `window-vibrancy` (`UnderWindowBackground` for `macos-glass`, `HudWindow` for `macos-hud`, `NSVisualEffectState::FollowsWindowActiveState`, clear vibrancy for `off`/`ambient`).

## Commands

- Unit tests: `vp run test:tauri` (`cargo test --manifest-path native/desktop-tauri/Cargo.toml`)
- Stage production web + server resources: `vp run stage:tauri`
- Build arm64 `.app` & `.dmg`: `vp run dist:tauri:dmg:arm64`
