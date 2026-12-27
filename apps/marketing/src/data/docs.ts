export type DocCategory = "Getting Started" | "Core Workflows" | "Architecture & Trust";

export interface DocCodeBlock {
  readonly label?: string;
  readonly language: string;
  readonly code: string;
}

export interface DocTable {
  readonly headers: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
}

export interface DocSection {
  readonly id: string;
  readonly heading: string;
  readonly paragraphs: ReadonlyArray<string>;
  readonly bullets?: ReadonlyArray<string>;
  readonly codeBlocks?: ReadonlyArray<DocCodeBlock>;
  readonly callout?: {
    readonly tone: "note" | "tip" | "warning";
    readonly title: string;
    readonly body: string;
  };
  readonly table?: DocTable;
}

export interface DocPage {
  readonly slug: string;
  readonly category: DocCategory;
  readonly title: string;
  readonly shortTitle: string;
  readonly summary: string;
  readonly readTime: string;
  readonly keywords: ReadonlyArray<string>;
  readonly sections: ReadonlyArray<DocSection>;
}

export const DOCS_CATEGORIES: ReadonlyArray<DocCategory> = [
  "Getting Started",
  "Core Workflows",
  "Architecture & Trust",
];

export const DOCS_PAGES: ReadonlyArray<DocPage> = [
  {
    slug: "quick-start",
    category: "Getting Started",
    title: "Quick Start (2 Minutes)",
    shortTitle: "Quick Start",
    summary:
      "Install Orbis v0.9.0, connect your existing coding agent subscriptions or local Ollama models, and ship verified changes from /board.",
    readTime: "2 min read",
    keywords: [
      "quick start",
      "setup",
      "onboarding",
      "first thread",
      "plan mode",
      "build mode",
      "board",
      "ollama",
      "diff review 2.0",
      "model race",
      "macos",
      "windows",
    ],
    sections: [
      {
        id: "install-in-seconds",
        heading: "1. Install Orbis on your workstation",
        paragraphs: [
          "On macOS Apple Silicon (macOS 13.5+), the one-line installer fetches the latest Rust Tauri v2 build (78.41 MiB ULFO DMG in v0.9.0), checks SHA256SUMS.txt fail-closed, swaps /Applications/Orbis.app atomically, and launches Orbis.",
          "On Windows 10/11 or Linux, download the per-user installer from /download with zero global Node.js or administrator UAC requirement.",
        ],
        codeBlocks: [
          {
            label: "macOS Apple Silicon (verified one-line install)",
            language: "bash",
            code: "curl -fsSL https://raw.githubusercontent.com/Gariqz/Orbis/main/scripts/install-macos.sh | bash",
          },
        ],
        callout: {
          tone: "tip",
          title: "Self-contained runtime",
          body: "Orbis v0.9.0 bundles its own isolated Node.js v26.13.1 orchestrator (32.67 MiB server dist, 40.67 MiB web dist) and native Rust shell inside a 242.38 MiB .app bundle without modifying your global toolchain.",
        },
      },
      {
        id: "connect-a-provider",
        heading: "2. Connect subscriptions or local Ollama models",
        paragraphs: [
          "Open Settings -> Providers and authenticate with any CLI, ACP, or local driver on your machine: Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, or the native Local Ollama coding driver.",
          "Add 1-click tools from the curated 12-server MCP Registry or create, edit, and delete custom stdio/HTTP MCP servers directly via Custom MCP CRUD across Web and Mobile.",
        ],
        bullets: [
          "Live quota, CLI detection, and local Ollama model discovery inside Settings -> Providers.",
          "Ordered Quota Auto-Failover chains keep multi-turn runs moving when a provider hits rate limits.",
          "Standalone SkillForge and the orbis MCP toolkit expose reusable SKILL.md workflows and workspace tools across every connected agent.",
        ],
      },
      {
        id: "run-plan-then-build",
        heading: "3. Plan, race, build, and triage in 60 seconds",
        paragraphs: [
          "Open any Git repository and start in read-only Plan mode (Shift+Tab). Approve into an isolated copy-on-write (CoW) worktree, run parallel Model Race comparisons, and monitor active threads across the 5-lane Spatial Mission Control board (/board).",
          "Inspect changes in Diff Review 2.0 grouped by risk and intent with J/K/V, accept or revert individual hunks (git.applyHunk), steer inline with Cmd+Enter, and capture live DOM/React nodes with ⌘⇧C.",
        ],
        bullets: [
          "Shift+Tab switches cleanly between Plan (read-only) and Build (write-enabled).",
          "Cmd+K (or Ctrl+K) opens the command palette for /board, Model Race, threads, settings search, and updates.",
        ],
      },
    ],
  },
  {
    slug: "installation",
    category: "Getting Started",
    title: "Installation (macOS, Windows, Linux & Mobile)",
    shortTitle: "Installation",
    summary:
      "Platform requirements, verified v0.9.0 local DMG and v0.8.0 CI cross-platform artifact sizes, runtime defaults, SHA-256 verification, and 10-second mobile pairing.",
    readTime: "4 min read",
    keywords: [
      "install",
      "dmg",
      "nsis",
      "exe",
      "appimage",
      "deb",
      "apk",
      "pwa",
      "gatekeeper",
      "smartscreen",
      "sha256",
      "v0.9.0",
      "v0.8.0",
      "NODE_COMPILE_CACHE",
      "auto-unload",
    ],
    sections: [
      {
        id: "platform-matrix",
        heading: "Supported platforms and verified artifact sizes",
        paragraphs: [
          "Official builds publish on GitHub Releases and hydrate dynamically on /download with matching SHA256SUMS.txt manifests.",
          "The macOS ULFO DMG reflects the verified v0.9.0 local build (Cargo LTO=true, 40.67 MiB web dist); Windows and Android reference sizes below reflect verified v0.8.0 CI release artifacts until v0.9.0 CI artifacts publish.",
        ],
        table: {
          headers: ["Platform", "Artifact", "Verified Size", "Requirements"],
          rows: [
            [
              "macOS (Apple Silicon)",
              "Orbis-Rust-0.9.0-arm64.dmg",
              "78.41 MiB (v0.9.0 local)",
              "macOS 13.5+ (arm64), ULFO LZFSE",
            ],
            [
              "Windows x64",
              "Orbis-Rust-0.8.0-x64-setup.exe",
              "99.76 MiB (v0.8.0 CI)",
              "Windows 10/11, per-user NSIS (-38.8% vs 163.09 MiB Electron)",
            ],
            [
              "Windows ARM64",
              "Orbis-Rust-0.8.0-arm64-setup.exe",
              "72.41 MiB (v0.8.0 CI)",
              "Windows 11 on ARM, per-user NSIS (no UAC)",
            ],
            ["Linux", ".AppImage / .deb", "Release asset", "x86_64 or arm64 desktop Linux"],
            ["iPhone & iPad", "Instant QR PWA", "0 MiB install", "iOS 16.4+ (iPhone 11+), Safari"],
            [
              "Android",
              "Orbis-0.8.0-android.apk or QR PWA",
              "102.74 MiB (v0.8.0 CI)",
              "Android 10+",
            ],
          ],
        },
      },
      {
        id: "macos-install-and-gatekeeper",
        heading: "macOS Apple Silicon & Gatekeeper",
        paragraphs: [
          "The macOS installer validates SHA256SUMS.txt fail-closed, writes a rolling database backup, swaps /Applications/Orbis.app atomically, clears quarantine attributes, and launches Orbis.",
          "If installing manually from the DMG, clear quarantine once in Terminal or allow in System Settings -> Privacy & Security after verifying SHA-256.",
        ],
        codeBlocks: [
          {
            label: "Manual DMG quarantine clearance",
            language: "bash",
            code: "xattr -cr /Applications/Orbis.app && open /Applications/Orbis.app",
          },
        ],
        callout: {
          tone: "note",
          title: "Verify SHA-256 before bypassing Gatekeeper",
          body: "Compare shasum -a 256 Orbis-Rust-*.dmg against SHA256SUMS.txt on the same GitHub Release.",
        },
      },
      {
        id: "windows-and-linux",
        heading: "Windows SmartScreen & Linux packages",
        paragraphs: [
          "Windows packages are per-user NSIS installers with shared OS WebView2 and bundled Node.js, with no administrator UAC required.",
          "Verify SHA-256 in PowerShell or Linux before clicking More info -> Run anyway on unsigned community builds.",
        ],
        codeBlocks: [
          {
            label: "Verify Windows installer checksum in PowerShell",
            language: "powershell",
            code: "Get-FileHash .\\Orbis-Rust-*-x64-setup.exe -Algorithm SHA256",
          },
          {
            label: "Verify checksum on Linux",
            language: "bash",
            code: "sha256sum -c SHA256SUMS.txt --ignore-missing",
          },
        ],
      },
      {
        id: "mobile-10-second-qr",
        heading: "Mobile setup in 10 seconds (iPhone & Android)",
        paragraphs: [
          "Open Settings -> Mobile inside desktop Orbis and scan the pairing QR code with iPhone Safari (iOS 16.4+) or Android Chrome, then tap Add to Home Screen.",
          "Android users can also install the signed APK directly from /download#mobile.",
        ],
      },
      {
        id: "v090-runtime-defaults",
        heading: "Orbis v0.9.0 runtime & upgrade defaults",
        paragraphs: [
          "Orbis v0.9.0 ships tuned for sub-second startup, low idle CPU and RSS, isolated SQLite migrations (10001+ namespace with automatic statev2.sqlite.bak.1 backups), and single-instance focus handoff.",
        ],
        bullets: [
          "NODE_COMPILE_CACHE + ORBIS_SQLITE_READER_WORKER=0 + checkpointWorker: false: 851 ms median cold start (IQR 6 ms), 409.30 MiB 2s server boot RSS, and 2.44% idle CPU (N=5 on Apple M4).",
          "Live desktop footprint on Apple M4: 242.38 MiB .app on disk, 291.28-352.08 MiB live standby host (76.66 MiB shell + 275.42 MiB Node), and 838.98 MiB cold active UI across 5 processes (vs 1,674.11 MiB across 11 processes for VS Code 1.147.0).",
          "Default workspace-write OS sandbox (Seatbelt on macOS, Bubblewrap on Linux) + ephemeral 127.0.0.1:0 CredentialProxyService.",
        ],
      },
    ],
  },
  {
    slug: "orbis-live-voice",
    category: "Core Workflows",
    title: "Orbis Live Voice",
    shortTitle: "Orbis Live Voice",
    summary:
      'Hands-free "Orbis" wake word with zero-byte local standby on macOS, sub-second bilingual replies, and mobile parity.',
    readTime: "3 min read",
    keywords: [
      "voice",
      "wake word",
      "orbis",
      "sfspeechrecognizer",
      "avaudioengine",
      "barge-in",
      "zero-key",
      "relay",
      "mobile",
    ],
    sections: [
      {
        id: "zero-byte-standby",
        heading: "Zero-byte on-device wake word",
        paragraphs: [
          'When Orbis Live Voice is armed, saying "Orbis" wakes the workstation without sending a single byte of background audio to the cloud.',
          "On macOS, wake-word detection runs natively through Apple SFSpeechRecognizer and AVAudioEngine with 0 MB of downloaded voice weights. On Windows and Linux, local cpal standby gating waits for speech onset or your push-to-talk hotkey.",
        ],
        callout: {
          tone: "tip",
          title: "Instant hardware teardown",
          body: "Muting the voice orb or locking your screen tears down audio capture immediately at the OS hardware boundary.",
        },
      },
      {
        id: "bilingual-barge-in",
        heading: "Two-way conversation and instant barge-in",
        paragraphs: [
          "Once awake, Orbis streams your turn through your chosen local speech stack or zero-key Cloudflare Workers AI relay for bilingual English/Indonesian replies.",
          "Speak anytime while Orbis is replying to barge in cleanly: playback stops immediately and captures your next instruction.",
        ],
        bullets: [
          "Hands-free follow-up keeps the mic window open briefly after a reply.",
          "Voice approval confirms or denies high-risk tool calls audibly.",
          "Full mobile parity on iPhone PWA and Android via the Orbis Live tab.",
        ],
      },
      {
        id: "configuring-voice",
        heading: "Configuring speech backends",
        paragraphs: [
          "Open Settings -> Voice to switch between zero-key relay speech, local Whisper/Piper endpoints, or your own speech API key.",
        ],
      },
    ],
  },
  {
    slug: "providers-and-plan-build",
    category: "Core Workflows",
    title: "AI Providers, Local Ollama & Plan -> Build",
    shortTitle: "Providers & Plan -> Build",
    summary:
      "Orchestrate 10 provider families plus Local Ollama, prefix-stable turn-tail caching, Model Race, Custom MCP CRUD, and Plan -> Build acceptance contracts.",
    readTime: "4 min read",
    keywords: [
      "providers",
      "byo",
      "ollama",
      "local model",
      "claude code",
      "codex",
      "antigravity",
      "opencode",
      "cursor",
      "plan mode",
      "build mode",
      "prompt cache",
      "model race",
      "custom mcp",
      "taskContract",
      "failover",
      "roles",
    ],
    sections: [
      {
        id: "byo-multi-provider",
        heading: "Bring your own subscriptions & Local Ollama driver",
        paragraphs: [
          "Orbis v0.9.0 connects directly to Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, and the native Local Ollama coding driver for air-gapped or local GPU coding turns. Threads, checkpoints, and diffs stay unified even when switching models mid-feature.",
          "The effort-first modelPolicyRouter selects model effort tiers per task while Quota Auto-Failover recovers rate-limited turns automatically.",
        ],
        bullets: [
          "Prefix-stable turn-tail context assembly keeps static instructions and repo context cached while appending ephemeral tail state, surfaced live via the ComposerContextMeter (cache-hit % and rot-risk).",
          "Custom MCP CRUD lets you add, inspect, toggle, and remove custom stdio/HTTP MCP servers alongside the 1-click curated 12-server MCP Registry and universal MCP Apps reconnection.",
        ],
      },
      {
        id: "plan-build-discipline",
        heading: "Strict Plan -> Build with TaskContract checklists & Model Race",
        paragraphs: [
          "Press Shift+Tab to keep a thread in read-only Plan mode. Agents inspect code and trace impact via the incremental SQLite AST symbol graph (repo_map_subgraph and repo_map_impact_radius) before touching disk.",
          "When ready, PlanHandoffBar presents a live TaskContract acceptance checklist alongside Approve & Build, Build in Worktree (CoW cloned), Model Race (parallel isolated worktrees comparing multiple models on the same prompt), or Revise.",
        ],
        callout: {
          tone: "note",
          title: "Paired Plan and Build models",
          body: "Assign a high-reasoning planner model and a fast coding or local Ollama builder model in Settings -> Providers & Models.",
        },
      },
      {
        id: "roles-and-pipelines",
        heading: "Specialist @roles and blind cross-model review",
        paragraphs: [
          "Route turns via /role or @role (@architect, @coder, @reviewer, @tester, @security, @ui-ux) or launch multi-stage flows via /pipeline. HarnessPipelineService supports blind cross-model peer review so a distinct model family audits changes before completion.",
        ],
        table: {
          headers: ["Command", "Pipeline Stages", "Best For"],
          rows: [
            [
              "/pipeline feature",
              "Architect -> Coder -> Tester -> Reviewer",
              "End-to-end product features",
            ],
            ["/pipeline bugfix", "Debugger -> Coder -> Tester", "Root-cause bug fixes with proof"],
            ["/pipeline audit", "Reviewer -> Security", "Pre-merge quality and threat audit"],
            ["/pipeline research", "Researcher -> Architect", "Codebase mapping and RFC design"],
          ],
        },
      },
    ],
  },
  {
    slug: "verification-and-autopilot",
    category: "Core Workflows",
    title: "TaskContract Gates, CoW Worktrees & /goal",
    shortTitle: "Verification & Worktrees",
    summary:
      "Enforce tiered TaskContract gates, clone isolated CoW worktrees with lockfile-keyed dep seeding, and run checkpoint-guarded self-healing.",
    readTime: "4 min read",
    keywords: [
      "verification",
      "gates",
      "taskContract",
      "worktree",
      "cow",
      "goal",
      "autopilot",
      "pixel diff",
      "ast",
      "repo_map",
      "cost budget",
    ],
    sections: [
      {
        id: "server-side-gates",
        heading: "Tiered TaskContract verification & self-healing",
        paragraphs: [
          "Orbis v0.9.0 pairs Effect TaskContract schemas with tiered VerificationRunner ordering (fast typecheck/lint before heavier integration and visual gates). VerificationLoopService dispatches checkpoint-guarded auto-fix retries when a check fails.",
        ],
        bullets: [
          "Shell gates: typecheck, lint, unit tests, and builds inside OS workspace-write sandboxes.",
          "HTTP assertion gates: expectedStatus and forbidText against local dev or preview endpoints.",
          "Visual pixel-diff gates: Playwright baseline comparisons with maxDiffPercent thresholds.",
        ],
      },
      {
        id: "git-worktrees",
        heading: "Cross-platform CoW worktrees & SQLite AST graph",
        paragraphs: [
          "CheckoutCloner accelerates isolated worktrees using copy-on-write (CoW) cloning with lockfile-keyed dependency seeding and automatic pre-turn snapshots.",
          "Migration 10010_RepoSymbolGraph maintains an incremental SQLite AST symbol and impact-radius graph exposed to agents via repo_map_subgraph and repo_map_impact_radius MCP tools.",
        ],
      },
      {
        id: "goal-autopilot-and-budgets",
        heading: "/goal autopilot and hard cost caps",
        paragraphs: [
          "Prefix any prompt with /goal to decompose complex work into verified milestones, guarded by soft warnings and hard USD caps in CostBudgetGuard.",
        ],
        codeBlocks: [
          {
            label: "Example /goal directive",
            language: "text",
            code: "/goal --worktree --max-retries=3 Implement invoice PDF export and verify all tests pass",
          },
        ],
      },
    ],
  },
  {
    slug: "remote-mobile-gateways",
    category: "Core Workflows",
    title: "Mission Control /board, Model Race & Diff Review 2.0",
    shortTitle: "Board, Diff 2.0 & Fleet",
    summary:
      "Triage parallel runs and Model Races on /board, inspect changes with Diff Review 2.0, pick DOM elements with ⌘⇧C, and delegate across Sovereign Fleet 2.0.",
    readTime: "4 min read",
    keywords: [
      "board",
      "mission control",
      "model race",
      "diff review 2.0",
      "diff triage",
      "hunk",
      "inspector",
      "fleet",
      "mobile",
      "pwa",
      "telegram",
      "discord",
      "slack",
      "whatsapp",
    ],
    sections: [
      {
        id: "mission-control-and-triage",
        heading: "Mission Control /board, Model Race & Diff Review 2.0",
        paragraphs: [
          "Switch to /board for the 5-lane Spatial Mission Control view (Queued, Working, Needs You, Verifying, Done) with live Model Race lanes comparing parallel agent attempts across isolated worktrees.",
          "Open Diff Review 2.0 to inspect files grouped by risk and intent with J/K/V navigation, per-file viewed state, inline AI audit annotations, Cmd+Enter turn steering, and hunk-level accept/revert via git.applyHunk. Press ⌘⇧C to pick live DOM/React components and forward console/network diagnostics straight to the active agent.",
        ],
      },
      {
        id: "sovereign-fleet-and-mobile",
        heading: "Sovereign Fleet 2.0 & Mobile Needs You deck",
        paragraphs: [
          "Sovereign Fleet 2.0 propagates EnvironmentCapabilities across linked hosts for capability-gated remote worktree delegation, loopback-validated PreviewTunnel previews, and aggregated fleet usage telemetry.",
          "On iPhone PWA and Android, the Needs You / Orbis Live thumb triage deck surfaces pending approvals, diffs, and voice controls over LAN, Tailscale, or Orbis Tunnel.",
        ],
      },
      {
        id: "messaging-gateways",
        heading: "Telegram, Discord, Slack & WhatsApp gateways",
        paragraphs: [
          "Connect outbound chat gateways in Settings -> Integrations with zero public IP exposure and Privacy Firewall redaction before every outbound message.",
        ],
        table: {
          headers: ["Gateway", "Transport", "Interactive Features"],
          rows: [
            ["Telegram", "Bot long-polling", "Inline buttons, voice notes, /diff, /verify, /stop"],
            ["Discord", "Gateway v10 + Resume", "Thread updates, approval cards, slash controls"],
            ["Slack", "Socket Mode", "Block Kit Approve / Deny buttons, channel allowlists"],
            [
              "WhatsApp",
              "QR session link",
              "Voice-note transcription, paired /pair lockout protection",
            ],
          ],
        },
      },
    ],
  },
  {
    slug: "automations-and-whatsapp-bot",
    category: "Core Workflows",
    title: "Automation Studio, Sentry Autopilot & WhatsApp Bot",
    shortTitle: "Automations & Sentry",
    summary:
      "Run zero-Docker coding DAGs, HMAC-verified Sentry webhook intake in isolated worktrees, and opt-in WhatsApp AI drafting.",
    readTime: "4 min read",
    keywords: [
      "automation",
      "dag",
      "sentry",
      "autopilot",
      "workflow",
      "triggers",
      "actions",
      "whatsapp",
      "bot",
      "dry-run",
    ],
    sections: [
      {
        id: "zero-docker-dag-builder",
        heading: "Zero-Docker coding flows & Sentry autopilot",
        paragraphs: [
          "Automation Studio compiles English or Indonesian prompts into local DAGs with 6 triggers (schedule, webhook, messaging, folder_watch, calendar_pre_meeting, git_event), 8 actions, dry-run inspection, and worktree-dispatched coding execution.",
          "Sentry Autopilot verifies incoming webhook signatures via HMAC, matches configured 1-click playbooks, and dispatches bounded worktree repair runs automatically.",
        ],
        callout: {
          tone: "tip",
          title: "Dry-run before going live",
          body: "Toggle dry-run in Automation Studio to trace condition branches and SSRF checks end-to-end without side effects.",
        },
      },
      {
        id: "whatsapp-ai-responder",
        heading: "WhatsApp AI Auto-Responder Bot",
        paragraphs: [
          "Strictly opt-in (enabled: false by default) and anchored to Draft Approval mode so generated replies wait for Web or Mobile confirmation before sending.",
          "Hard neverReadContacts rules drop excluded threads before SQLite or any LLM prompt, alongside 3.5s burst coalescing, 0-LLM FAQ rules, and a 15-minute human-takeover auto-pause.",
        ],
      },
    ],
  },
  {
    slug: "skills-and-email",
    category: "Core Workflows",
    title: "Standalone SkillForge, orbis MCP & Lazy TLS Email",
    shortTitle: "SkillForge & Email",
    summary:
      "Closed-loop agentskills.io SKILL.md crystallization, standalone orbis MCP toolkit, and zero-dependency node:tls IMAP/SMTP email.",
    readTime: "3 min read",
    keywords: [
      "skillforge",
      "skills",
      "orbis mcp",
      "agentskills.io",
      "skill.md",
      "email",
      "imap",
      "smtp",
      "tls",
    ],
    sections: [
      {
        id: "skillforge-crystallization",
        heading: "Standalone SkillForge & orbis MCP toolkit",
        paragraphs: [
          "In Orbis v0.9.0, SkillForge runs as a standalone skill engine that crystallizes repeatable routines into portable agentskills.io SKILL.md manifests and refines them from real session feedback under ## Learned Refinements with top-3 progressive loading.",
          "The built-in orbis MCP toolkit exposes SkillForge search, workspace inspection, TaskContract verification, and custom MCP CRUD directly to any connected agent runtime.",
        ],
      },
      {
        id: "lazy-tls-email",
        heading: "Zero-dependency Lazy TLS Email gateway",
        paragraphs: [
          "Built purely on Node's node:tls sockets (0 MiB and zero network I/O when disabled), supporting Gmail, iCloud, Fastmail, and custom IMAP/SMTP using read-only EXAMINE + BODY.PEEK digests, CRLF-sanitized sends, and mandatory human approval.",
        ],
      },
    ],
  },
  {
    slug: "privacy-and-security",
    category: "Architecture & Trust",
    title: "OS Sandbox, Loopback Proxy & Privacy Firewall",
    shortTitle: "Security & Sandbox",
    summary:
      "Default workspace-write OS sandboxing (Seatbelt/Bubblewrap), ephemeral 127.0.0.1:0 credential proxy, and pre-storage Privacy Firewall.",
    readTime: "4 min read",
    keywords: [
      "sandbox",
      "seatbelt",
      "bubblewrap",
      "proxy",
      "credential",
      "git_askpass",
      "privacy",
      "firewall",
      "sha256sums",
      "security",
    ],
    sections: [
      {
        id: "os-sandbox-and-proxy",
        heading: "Default OS Sandbox & 127.0.0.1:0 Credential Proxy",
        paragraphs: [
          "Agent shell commands default to workspace-write OS sandboxing (macOS sandbox-exec Seatbelt profiles and Linux bwrap Bubblewrap namespaces) paired with deterministic untrusted-content boundary framing.",
          "Git and HTTP credentials stay isolated inside CredentialProxyService bound to an ephemeral 127.0.0.1:0 loopback socket via a GIT_ASKPASS shim, ensuring secrets never enter environment variables, workspace files, or LLM context.",
        ],
      },
      {
        id: "deterministic-firewall",
        heading: "Deterministic pre-storage Privacy Firewall",
        paragraphs: [
          "Before captured context or gateway payloads touch statev2.sqlite or leave your machine, a deterministic local scrubber strips OTPs, PINs, cards, KTP/NIK, NPWP, and API keys (inspectable anytime in the daily audit log).",
          "Hard neverReadContacts lists take strict precedence over any allowlist.",
        ],
      },
      {
        id: "fail-closed-updater",
        heading: "Fail-closed auto-updater & SHA256SUMS.txt",
        paragraphs: [
          "Both the desktop updater and CLI installer verify SHA256SUMS.txt fail-closed before extracting or swapping binaries.",
        ],
      },
    ],
  },
  {
    slug: "benchmarks",
    category: "Architecture & Trust",
    title: "Benchmarks & Reproducibility (ORBIS-TR-2026-02)",
    shortTitle: "Benchmarks",
    summary:
      "Verified Apple M4 longitudinal server benchmarks (N=5), live desktop head-to-head vs VS Code 1.147.0 and Antigravity 2.38.0, v0.9.0 bundle diet, and ORBIS-TR-2026-02.",
    readTime: "5 min read",
    keywords: [
      "benchmarks",
      "memory",
      "rss",
      "cold start",
      "m4",
      "tauri",
      "webview",
      "vscode",
      "antigravity",
      "bundle diet",
      "reproducibility",
      "paper",
      "pdf",
      "tex",
      "ORBIS-TR-2026-02",
    ],
    sections: [
      {
        id: "server-longitudinal-n5",
        heading: "Server Longitudinal Evolution (N=5, Apple M4)",
        paragraphs: [
          "Measured via bash scripts/bench-orbis.sh --json --runs 5 on Apple M4 (10-core, 16 GiB RAM, macOS 27.2.1 (26B131), Node v26.13.1, --max-old-space-size=768, UV_THREADPOOL_SIZE=4) across v0.5.2 through v0.9.0.",
          "With NODE_COMPILE_CACHE, ORBIS_SQLITE_READER_WORKER=0, checkpointWorker: false, and a 40.67 MiB web bundle, Orbis v0.9.0 hits an 851 ms cold start median with a 6 ms IQR (99.0% tighter jitter vs v0.5.2's 596 ms IQR), 409.30 MiB 2s boot RSS, and 2.44% idle CPU.",
        ],
        table: {
          headers: [
            "Version",
            "Cold Start Median",
            "Cold Start Mean",
            "IQR (Jitter)",
            "2s Server RSS",
            "Idle CPU",
          ],
          rows: [
            [
              "v0.5.2 Baseline (uncached, readerWorker: true)",
              "870 ms",
              "1,249.6 ms",
              "596 ms",
              "432.23 MiB",
              "2.46%",
            ],
            [
              "v0.6.0 Turbo (NODE_COMPILE_CACHE, readerWorker: 0)",
              "812 ms",
              "860.2 ms",
              "15 ms",
              "409.80 MiB",
              "2.89%",
            ],
            [
              "v0.8.0 Featherweight (55.65 MiB web dist)",
              "854 ms",
              "847.6 ms",
              "59 ms",
              "410.44 MiB",
              "Not captured",
            ],
            [
              "v0.9.0 Ultra-Lean (40.67 MiB web dist, checkpointWorker: false)",
              "851 ms",
              "917.2 ms",
              "6 ms",
              "409.30 MiB",
              "2.44%",
            ],
          ],
        },
      },
      {
        id: "desktop-head-to-head-m4",
        heading: "Live Desktop Head-to-Head (Apple M4)",
        paragraphs: [
          "Measured on identical Apple M4 hardware (isolated fresh profile, single small workspace file, 15s settled idle, all helper/renderer/XPC processes included via ps(1) RSS and du -sk disk size).",
          "Antigravity IDE 2.38.0 disk size (516.31 MiB, 2.13x Orbis) was measured directly; runtime RSS is explicitly omitted to avoid perturbing the active host session. Zero estimates are included anywhere in this comparison.",
        ],
        table: {
          headers: ["Application / State", "Processes", "Idle / Active RSS", "Installed Disk"],
          rows: [
            [
              "Orbis v0.9.0 (Tauri v2 + WKWebView, Cold Active UI)",
              "5 (2 tree + 3 WKWebView XPC)",
              "838.98 MiB (537.73 core + 301.25 WKWebView)",
              "242.38 MiB",
            ],
            [
              "Orbis Live Standby Host (/Applications/Orbis.app)",
              "2 (+1 optional ACP bridge)",
              "291.28-352.08 MiB (76.66 shell + 275.42 Node)",
              "250.03 MiB",
            ],
            [
              "VS Code 1.147.0 (Electron, 0 extensions)",
              "11",
              "1,674.11 MiB (2.00x Orbis cold UI)",
              "1,010.66 MiB (4.17x Orbis)",
            ],
            [
              "Antigravity IDE 2.38.0",
              "Omitted (active host)",
              "Omitted to avoid perturbing active host session",
              "516.31 MiB (2.13x Orbis)",
            ],
          ],
        },
      },
      {
        id: "bundle-and-artifact-diet",
        heading: "Bundle Diet & Verified Release Artifacts",
        paragraphs: [
          "Removing dead Shiki language bundles (454 files), CJK .zst fonts, 3D GLBs, and @betteroffice WASM shrank apps/web/dist by -78.5% from 188.96 MiB (v0.7.0) to 55.65 MiB (v0.8.0) and 40.67 MiB across 649 files (v0.9.0). apps/server/dist is 32.67 MiB across 88 files with only simd.wasm retained.",
        ],
        table: {
          headers: ["Artifact", "Version / Source", "Size", "Notes"],
          rows: [
            [
              "Orbis-Rust-0.9.0-arm64.dmg",
              "v0.9.0 (Local ULFO Build)",
              "78.41 MiB (82,222,295 B)",
              "-54.5% vs v0.6.0 DMG (172.27 MiB); Cargo LTO=true",
            ],
            [
              "Orbis-Rust-0.8.0-arm64.dmg",
              "v0.8.0 (CI Artifact)",
              "85.64 MiB (89,800,269 B)",
              "macOS Apple Silicon Tauri v2",
            ],
            [
              "Orbis-Rust-0.8.0-x64-setup.exe",
              "v0.8.0 (CI Artifact)",
              "99.76 MiB (104,606,152 B)",
              "-38.8% vs Electron x64 ref (163.09 MiB)",
            ],
            [
              "Orbis-0.8.0-x64.exe (Electron ref)",
              "v0.8.0 (CI Artifact)",
              "163.09 MiB (171,008,809 B)",
              "Same-release Electron reference build",
            ],
            [
              "Orbis-Rust-0.8.0-arm64-setup.exe",
              "v0.8.0 (CI Artifact)",
              "72.41 MiB (75,923,971 B)",
              "Windows 11 ARM64 per-user NSIS",
            ],
            [
              "Orbis-0.8.0-android.apk",
              "v0.8.0 (CI Artifact)",
              "102.74 MiB (107,727,217 B)",
              "Signed Android APK",
            ],
          ],
        },
      },
      {
        id: "published-literature-context",
        heading: "Published Literature Baselines (Non-Local Context)",
        paragraphs: [
          "The baselines below are strictly separated from local Apple M4 measurements and cite published architectural documentation rather than unmeasured estimates.",
        ],
        table: {
          headers: ["Framework / Editor", "Runtime", "Published Literature Range", "Citation"],
          rows: [
            [
              "Tauri v2 (empty base app)",
              "Rust + OS WebView",
              "30-80 MiB idle RSS, 3-10 MiB installer (base shell, no sidecar)",
              "Tauri v2 Architecture & Comparative Engineering Literature (tauri.app; rustify.rs 2025)",
            ],
            [
              "Electron (base app)",
              "Chromium + Node.js",
              "150-400 MiB idle RSS, 120-200 MiB installer (base shell)",
              "Reis et al., USENIX Security 2009 / Electron Process Model Docs",
            ],
            [
              "Zed (native editor)",
              "Rust + GPUI",
              "120-200 MiB idle RSS, <200 ms cold startup (editor only, no multi-agent Node orchestrator)",
              "Zed Engineering Blog (zed.dev)",
            ],
          ],
        },
      },
      {
        id: "reproduce-locally",
        heading: "Reproduce locally & read the IEEEtran paper",
        paragraphs: [
          "Every repository checkout ships with scripts/bench-orbis.sh and scripts/bench-orbis.ps1. Read the full IEEEtran paper (ORBIS-TR-2026-02) at /paper, download the PDF at /papers/Orbis-Systems-Benchmark-2026.pdf, or inspect the LaTeX source at docs/benchmarks/orbis-systems-benchmark-paper.tex.",
        ],
        codeBlocks: [
          {
            label: "Run the reproducible benchmark harness (N=5 JSON output)",
            language: "bash",
            code: "bash scripts/bench-orbis.sh --json --runs 5",
          },
        ],
      },
    ],
  },
];

export function getDocBySlug(slug: string): DocPage | undefined {
  return DOCS_PAGES.find((page) => page.slug === slug);
}
