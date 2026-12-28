import type { APIRoute } from "astro";

import { absoluteUrl } from "../lib/seo";

const REPO_URL = "https://github.com/Gariqz/Orbis";

// https://llmstxt.org: plain index describing official Orbis domains, docs, and downloads.
export const GET: APIRoute = () => {
  const body = `# Orbis v1.0.0 GA

> Local-first coding agent workstation for macOS, Windows, Linux, web, and mobile.

Orbis v1.0.0 GA is free, MIT-licensed open-source software. Built on a native Rust Tauri v2 shell (78.41 MiB ULFO DMG, 242.46 MiB .app on disk) with a 40.81 MiB web bundle (653 files, -78.4% vs v0.7.0), a 32.70 MiB server bundle (88 files, single simd.wasm), and an Effect/WebSocket orchestrator, it runs Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, and Local Ollama coding drivers side-by-side. Key v1.0.0 GA capabilities include Diff 3.0 (Impact Map, Blind 2nd Opinion, Revert File), Live MCP Probe and per-tool disabledTools toggles alongside Custom MCP CRUD and a 12-server MCP registry, Ollama Hardware Advisor with 1-click Pull and Hybrid $0 local textgen, Pipeline Studio with Privacy-Firewall-redacted Trace Export, Project Brain persistent repo memory, Mission Control (/board) and Model Race, TaskContract schemas with tiered verification, standalone SkillForge, OS-native Seatbelt/Bubblewrap sandboxing with an ephemeral 127.0.0.1:0 credential proxy, CoW worktrees, Sovereign Fleet 2.0, Sentry coding autopilot, and signed supply chain manifests (SHA256SUMS.txt + SHA256SUMS.txt.sig).

Empirical Apple M4 benchmarks (N=5, macOS 27.2.1, Node v26.13.1): 824 ms cold start median (835.6 ms mean, IQR 46 ms), 409.23 MiB 2s server boot RSS, 1.96% idle CPU, 316.19 MiB live standby host (44.72 MiB shell + 271.47 MiB Node), 242.46 MiB .app disk (4.17x smaller than VS Code 1.147.0 at 1,010.66 MiB; 2.13x smaller than Antigravity 2.38.0 at 516.31 MiB), and 838.98 MiB cold active UI (v0.9.0 across 5 procs) vs 1,674.11 MiB (11 procs) for VS Code 1.147.0 (Electron, 0 extensions). Verified v0.9.0 GitHub CI installers: 51.48 MiB Win ARM64 NSIS (-67.6% vs v0.7.0), 65.54 MiB Win x64 NSIS (2.49x smaller than Electron 163.09 MiB), 69.65 MiB Win ARM64 MSI, 96.94 MiB Win x64 MSI, 79.71 MiB macOS DMG, and 102.82 MiB Android APK. All published benchmarks are directly measured; non-local baselines live strictly in the Published Literature section.

The official website is ${absoluteUrl("/")} and the canonical source repository is ${REPO_URL}. Official builds are distributed from ${absoluteUrl("/download")} and ${REPO_URL}/releases with fail-closed SHA256SUMS.txt and SHA256SUMS.txt.sig verification.

## Official links

- [Home](${absoluteUrl("/")})
- [Download Orbis](${absoluteUrl("/download")}): macOS, Windows, Linux installers and Android APK / iOS QR PWA pairing
- [Documentation](${absoluteUrl("/docs")}): quick start, Ollama Advisor & Pull, Diff 3.0, Live MCP Probe, Pipeline Studio, Project Brain, and benchmarks
- [Providers, Ollama & Pipeline Studio](${absoluteUrl("/docs/providers-and-plan-build")}): Ollama Hardware Advisor, Hybrid $0 local textgen, Live MCP Probe, Project Brain, Model Race, and Trace Export
- [Board, Diff 3.0 & Sovereign Fleet](${absoluteUrl("/docs/remote-mobile-gateways")}): Impact Map, Blind 2nd Opinion, Revert File, Model Race on /board, and messaging gateways
- [Automations, Sentry Autopilot & WhatsApp Bot](${absoluteUrl("/docs/automations-and-whatsapp-bot")}): zero-Docker coding flows, HMAC-verified Sentry webhook intake, and opt-in WhatsApp auto-responder
- [Privacy, OS Sandbox & Signed Supply Chain](${absoluteUrl("/docs/privacy-and-security")}): workspace-write Seatbelt/Bubblewrap isolation, 127.0.0.1:0 GIT_ASKPASS proxy, Privacy Firewall, and SHA256SUMS.txt.sig
- [Benchmark Paper](${absoluteUrl("/paper")}): IEEEtran systems benchmark (ORBIS-TR-2026-03)
- [Benchmark Paper PDF](${absoluteUrl("/papers/Orbis-Systems-Benchmark-2026.pdf")}): IEEEtran PDF
- [Source code](${REPO_URL}): MIT-licensed repository
- [Releases](${REPO_URL}/releases): release builds and SHA256SUMS.txt / SHA256SUMS.txt.sig checksums

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
