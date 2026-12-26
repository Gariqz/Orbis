import type { APIRoute } from "astro";

import { absoluteUrl } from "../lib/seo";

const REPO_URL = "https://github.com/Gariqz/Orbis";

// https://llmstxt.org: plain index describing official Orbis domains, docs, and downloads.
export const GET: APIRoute = () => {
  const body = `# Orbis v0.8.0

> Local-first coding agent workstation (Featherweight & Effortless) for macOS, Windows, Linux, web, and mobile.

Orbis v0.8.0 is free, MIT-licensed open-source software. Built on a native Rust Tauri v2 shell with a 55.65 MiB web bundle (-70.5% vs v0.7.0), lazy server subsystems, and an Effect/WebSocket orchestrator, it runs Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, and fx side-by-side with a 1-screen Fast Start and Local Ollama detection, a 5-lane Spatial Mission Control board (/board), 60s diff triage, OS sandboxing (Seatbelt/Bubblewrap), a lazy ephemeral 127.0.0.1:0 credential proxy, prefix-stable prompt-cache assembly, blind cross-model verification, CoW worktrees with automatic dependency seeding, an incremental SQLite AST symbol graph, a 12-server 1-click MCP registry, Sovereign Fleet 2.0, and Sentry coding autopilot.

The official website is ${absoluteUrl("/")} and the canonical source repository is ${REPO_URL}. Official builds are distributed from ${absoluteUrl("/download")} and ${REPO_URL}/releases with fail-closed SHA256SUMS.txt verification.

## Official links

- [Home](${absoluteUrl("/")})
- [Download Orbis](${absoluteUrl("/download")}): macOS, Windows, Linux installers and Android APK / iOS QR PWA pairing
- [Documentation](${absoluteUrl("/docs")}): quick start, Apex Harness, sandboxing, verification, MCP registry, and benchmarks
- [Providers, Plan -> Build & Verification](${absoluteUrl("/docs/providers-and-plan-build")}): prefix-stable caching, blind cross-model review, TaskContract, and SQLite AST graph
- [Automations, Sentry Autopilot & WhatsApp Bot](${absoluteUrl("/docs/automations-and-whatsapp-bot")}): zero-Docker coding flows, HMAC-verified Sentry webhook intake, and opt-in WhatsApp auto-responder
- [Privacy, OS Sandbox & Credential Proxy](${absoluteUrl("/docs/privacy-and-security")}): workspace-write Seatbelt/Bubblewrap isolation, 127.0.0.1:0 GIT_ASKPASS proxy, and Privacy Firewall
- [Benchmark Paper](${absoluteUrl("/paper")}): IEEEtran systems benchmark (ORBIS-TR-2026-01)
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
