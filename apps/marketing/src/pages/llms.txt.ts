import type { APIRoute } from "astro";

import { absoluteUrl } from "../lib/seo";

const REPO_URL = "https://github.com/Gariqz/Orbis";

// https://llmstxt.org: plain index describing official Orbis domains, docs, and downloads.
export const GET: APIRoute = () => {
  const body = `# Orbis v0.6.1

> Local-first coding agent workstation and autonomous engineering harness for macOS, Windows, Linux, web, and mobile.

Orbis v0.6.1 is free, MIT-licensed open-source software. It orchestrates Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, and fx from one unified local-first control plane.

The official website is ${absoluteUrl("/")} and the canonical source repository is ${REPO_URL}. Official builds are distributed from ${absoluteUrl("/download")} and ${REPO_URL}/releases with fail-closed SHA256SUMS.txt verification.

## Official links

- [Home](${absoluteUrl("/")})
- [Download Orbis](${absoluteUrl("/download")}): macOS, Windows, Linux installers and Android APK / iOS QR PWA pairing
- [Documentation](${absoluteUrl("/docs")}): architecture, verification gates, voice orb, automation studio, skills, and privacy firewall
- [Automation Studio & WhatsApp AI Bot](${absoluteUrl("/docs/automations-and-whatsapp-bot")}): zero-Docker DAG builder, 6 triggers, 8 actions, and opt-in WhatsApp auto-responder
- [SkillForge & Lazy TLS Email](${absoluteUrl("/docs/skills-and-email")}): agentskills.io SKILL.md library and zero-dependency node:tls IMAP/SMTP gateway
- [Benchmark Paper](${absoluteUrl("/paper")}): reproducible macOS and Windows systems benchmark (ORBIS-TR-2026-01)
- [Benchmark Paper PDF](${absoluteUrl("/papers/Orbis-Systems-Benchmark-2026.pdf")}): full PDF paper
- [Source code](${REPO_URL}): MIT-licensed repository
- [Releases](${REPO_URL}/releases): release builds and SHA256SUMS.txt checksums

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
