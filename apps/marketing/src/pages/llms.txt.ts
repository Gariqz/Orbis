import type { APIRoute } from "astro";

import { absoluteUrl } from "../lib/seo";

const REPO_URL = "https://github.com/Gariqz/Orbis";

// https://llmstxt.org: plain index describing official Orbis domains, docs, and downloads.
export const GET: APIRoute = () => {
  const body = `# Orbis v0.9.0

> Local-first coding agent workstation for macOS, Windows, Linux, web, and mobile.

Orbis v0.9.0 is free, MIT-licensed open-source software. Built on a native Rust Tauri v2 shell (78.41 MiB ULFO DMG, 242.38 MiB on disk) with a 40.67 MiB web bundle (649 files, -78.5% vs v0.7.0), a 32.67 MiB server bundle (88 files, single simd.wasm), and an Effect/WebSocket orchestrator, it runs Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, and Local Ollama coding drivers side-by-side. Key v0.9.0 capabilities include Diff Review 2.0, Mission Control (/board) and Model Race, TaskContract schemas with tiered verification, standalone SkillForge and the orbis MCP toolkit, Custom MCP CRUD alongside a 12-server 1-click MCP registry, OS-native Seatbelt/Bubblewrap sandboxing with an ephemeral 127.0.0.1:0 credential proxy, CoW worktrees, an incremental SQLite AST symbol graph, Sovereign Fleet 2.0, and Sentry coding autopilot.

Empirical Apple M4 benchmarks (N=5, macOS 27.2.1, Node v26.13.1): 851 ms cold start median (IQR 6 ms), 409.30 MiB 2s server boot RSS, 2.44% idle CPU, 291.28-352.08 MiB live standby host, and 838.98 MiB cold active UI across 5 processes vs 1,674.11 MiB across 11 processes for VS Code 1.147.0 (Electron, 0 extensions). All published benchmarks are directly measured; non-local baselines live strictly in the Published Literature section.

The official website is ${absoluteUrl("/")} and the canonical source repository is ${REPO_URL}. Official builds are distributed from ${absoluteUrl("/download")} and ${REPO_URL}/releases with fail-closed SHA256SUMS.txt verification.

## Official links

- [Home](${absoluteUrl("/")})
- [Download Orbis](${absoluteUrl("/download")}): macOS, Windows, Linux installers and Android APK / iOS QR PWA pairing
- [Documentation](${absoluteUrl("/docs")}): quick start, Ollama driver, Diff Review 2.0, sandboxing, verification, SkillForge, and benchmarks
- [Providers, Plan -> Build & Verification](${absoluteUrl("/docs/providers-and-plan-build")}): Local Ollama, prefix-stable caching, Model Race, blind cross-model review, TaskContract, and SQLite AST graph
- [Automations, Sentry Autopilot & WhatsApp Bot](${absoluteUrl("/docs/automations-and-whatsapp-bot")}): zero-Docker coding flows, HMAC-verified Sentry webhook intake, and opt-in WhatsApp auto-responder
- [Privacy, OS Sandbox & Credential Proxy](${absoluteUrl("/docs/privacy-and-security")}): workspace-write Seatbelt/Bubblewrap isolation, 127.0.0.1:0 GIT_ASKPASS proxy, and Privacy Firewall
- [Benchmark Paper](${absoluteUrl("/paper")}): IEEEtran systems benchmark (ORBIS-TR-2026-02)
- [Benchmark Paper PDF](${absoluteUrl("/papers/Orbis-Systems-Benchmark-2026.pdf")}): IEEEtran PDF
- [Source code](${REPO_URL}): MIT-licensed repository
- [Releases](${REPO_URL}/releases): release builds and SHA256SUMS.txt checksums

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
