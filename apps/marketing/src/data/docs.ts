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
      "Install Orbis v1.0.0 GA, connect your existing coding agent subscriptions or 1-click Ollama models, and ship verified changes from /board and Diff 3.0.",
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
      "ollama pull",
      "diff 3.0",
      "impact map",
      "live mcp probe",
      "pipeline studio",
      "project brain",
      "model race",
      "macos",
      "windows",
    ],
    sections: [
      {
        id: "install-in-seconds",
        heading: "1. Install Orbis on your workstation",
        paragraphs: [
          "On macOS Apple Silicon (macOS 13.5+), the one-line installer fetches the latest Rust Tauri v2 build (78.41 MiB ULFO DMG in v1.0.0), checks SHA256SUMS.txt and SHA256SUMS.txt.sig fail-closed, swaps /Applications/Orbis.app atomically, and launches Orbis.",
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
          body: "Orbis v1.0.0 bundles its own isolated Node.js v26.13.1 orchestrator (32.70 MiB server dist, 40.81 MiB web dist) and native Rust shell inside a 242.46 MiB .app bundle without modifying your global toolchain.",
        },
      },
      {
        id: "connect-a-provider",
        heading: "2. Connect subscriptions or pull local Ollama models",
        paragraphs: [
          "Open Settings -> Providers and authenticate with any CLI, ACP, or local driver on your machine: Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, or the native Local Ollama coding driver with Hardware Advisor and 1-click Pull.",
          "Add 1-click tools from the curated 12-server MCP Registry, manage custom stdio/HTTP servers via Custom MCP CRUD, validate servers with Live MCP Probe, and toggle individual tools with per-tool disabledTools controls.",
        ],
        bullets: [
          "Ollama Hardware Advisor inspects local RAM/VRAM to recommend quantized coding models and streams 1-click Pull progress without leaving Settings.",
          "Hybrid $0 local textgen routes thread titles, summaries, and commit messages to local Ollama at zero API cost while keeping cloud models focused on coding turns.",
          "Ordered Quota Auto-Failover chains keep multi-turn runs moving when a provider hits rate limits.",
        ],
      },
      {
        id: "run-plan-then-build",
        heading: "3. Plan, race, build, and inspect in Diff 3.0",
        paragraphs: [
          "Open any Git repository with persistent Project Brain context and start in read-only Plan mode (Shift+Tab). Approve into an isolated copy-on-write (CoW) worktree, run parallel Model Race comparisons or Pipeline Studio stages, and monitor active threads across /board.",
          "Inspect changes in Diff 3.0 with the interactive Impact Map, trigger a Blind 2nd Opinion cross-model audit, revert whole files or individual hunks (git.applyHunk), steer inline with Cmd+Enter, and capture live DOM/React nodes with ⌘⇧C.",
        ],
        bullets: [
          "Shift+Tab switches cleanly between Plan (read-only) and Build (write-enabled).",
          "Cmd+K (or Ctrl+K) opens the command palette for /board, Pipeline Studio, Model Race, Project Brain, and updates.",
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
      "Platform requirements, verified v1.0.0 local DMG and v0.9.0 CI cross-platform artifact sizes, runtime defaults, signed SHA256SUMS.txt.sig verification, and 10-second mobile pairing.",
    readTime: "4 min read",
    keywords: [
      "install",
      "dmg",
      "nsis",
      "msi",
      "exe",
      "appimage",
      "deb",
      "apk",
      "pwa",
      "gatekeeper",
      "smartscreen",
      "sha256",
      "sha256sums.txt.sig",
      "v1.0.0",
      "v0.9.0",
      "NODE_COMPILE_CACHE",
      "auto-unload",
    ],
    sections: [
      {
        id: "platform-matrix",
        heading: "Supported platforms and verified artifact sizes",
        paragraphs: [
          "Official builds publish on GitHub Releases and hydrate dynamically on /download with matching SHA256SUMS.txt manifests and detached SHA256SUMS.txt.sig signatures.",
          "The macOS ULFO DMG below reflects the verified v1.0.0 GA local build (Cargo LTO=true, 40.81 MiB web dist); Windows, CI macOS, and Android sizes reflect verified v0.9.0 GitHub CI release artifacts.",
        ],
        table: {
          headers: ["Platform", "Artifact", "Verified Size", "Requirements"],
          rows: [
            [
              "macOS (Apple Silicon)",
              "Orbis-Rust-1.0.0-arm64.dmg",
              "78.41 MiB (v1.0.0 local)",
              "macOS 13.5+ (arm64), ULFO LZFSE (v0.9.0 CI DMG: 79.71 MiB)",
            ],
            [
              "Windows x64",
              "Orbis-Rust-0.9.0-x64-setup.exe",
              "65.54 MiB (v0.9.0 CI)",
              "Windows 10/11, per-user NSIS (2.49x smaller than 163.09 MiB Electron; MSI: 96.94 MiB)",
            ],
            [
              "Windows ARM64",
              "Orbis-Rust-0.9.0-arm64-setup.exe",
              "51.48 MiB (v0.9.0 CI)",
              "Windows 11 on ARM, per-user NSIS (-67.6% vs v0.7.0; MSI: 69.65 MiB)",
            ],
            ["Linux", ".AppImage / .deb", "Release asset", "x86_64 or arm64 desktop Linux"],
            ["iPhone & iPad", "Instant QR PWA", "0 MiB install", "iOS 16.4+ (iPhone 11+), Safari"],
            [
              "Android",
              "Orbis-0.9.0-android.apk or QR PWA",
              "102.82 MiB (v0.9.0 CI)",
              "Android 10+",
            ],
          ],
        },
      },
      {
        id: "macos-install-and-gatekeeper",
        heading: "macOS Apple Silicon & Gatekeeper",
        paragraphs: [
          "The macOS installer validates SHA256SUMS.txt and SHA256SUMS.txt.sig fail-closed, writes a rolling database backup, swaps /Applications/Orbis.app atomically, clears quarantine attributes, and launches Orbis.",
          "If installing manually from the DMG, clear quarantine once in Terminal or allow in System Settings -> Privacy & Security after verifying SHA-256 and signature integrity.",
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
          title: "Verify signed checksums before bypassing Gatekeeper",
          body: "Compare shasum -a 256 Orbis-Rust-*.dmg against SHA256SUMS.txt and verify SHA256SUMS.txt.sig on the same GitHub Release.",
        },
      },
      {
        id: "windows-and-linux",
        heading: "Windows SmartScreen & Linux packages",
        paragraphs: [
          "Windows packages are per-user NSIS installers (plus MSI packages) with shared OS WebView2 and bundled Node.js, with no administrator UAC required.",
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
        id: "v100-runtime-defaults",
        heading: "Orbis v1.0.0 GA runtime & upgrade defaults",
        paragraphs: [
          "Orbis v1.0.0 ships tuned for sub-second startup, low idle CPU and RSS, isolated SQLite migrations (10001+ namespace with automatic statev2.sqlite.bak.1 backups), and single-instance focus handoff.",
        ],
        bullets: [
          "NODE_COMPILE_CACHE + ORBIS_SQLITE_READER_WORKER=0 + checkpointWorker: false: 824 ms median cold start (835.6 ms mean, IQR 46 ms), 409.23 MiB 2s server boot RSS, and 1.96% idle CPU (N=5 on Apple M4).",
          "Live desktop footprint on Apple M4: 242.46 MiB .app on disk (4.17x smaller than VS Code 1.147.0 at 1,010.66 MiB; 2.13x smaller than Antigravity IDE 2.38.0 at 516.31 MiB) and 316.19 MiB live standby host (44.72 MiB shell + 271.47 MiB Node).",
          "Default workspace-write OS sandbox (Seatbelt on macOS, Bubblewrap on Linux) + ephemeral 127.0.0.1:0 CredentialProxyService + signed SHA256SUMS.txt.sig supply chain.",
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
    title: "AI Providers, Ollama Advisor & Pipeline Studio",
    shortTitle: "Providers, Ollama & Pipelines",
    summary:
      "Orchestrate 10 provider families, Ollama Hardware Advisor with 1-click Pull, Hybrid $0 local textgen, Live MCP Probe, Project Brain, and Pipeline Studio.",
    readTime: "5 min read",
    keywords: [
      "providers",
      "byo",
      "ollama",
      "hardware advisor",
      "1-click pull",
      "hybrid textgen",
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
      "live mcp probe",
      "disabledTools",
      "pipeline studio",
      "trace export",
      "project brain",
      "taskContract",
      "failover",
      "roles",
    ],
    sections: [
      {
        id: "byo-multi-provider",
        heading: "Bring your own subscriptions, Ollama Advisor & Hybrid $0 textgen",
        paragraphs: [
          "Orbis v1.0.0 connects directly to Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, fx, and the native Local Ollama coding driver. Threads, checkpoints, and diffs stay unified even when switching models mid-feature.",
          "Ollama Hardware Advisor profiles your workstation RAM/VRAM and offers 1-click Pull with live progress inside Settings -> Providers. Enable Hybrid $0 local textgen to offload thread titles, commit messages, and summary generation to local Ollama while reserving frontier subscriptions for reasoning and edits.",
        ],
        bullets: [
          "Live MCP Probe tests server handshake latency and enumerates live tools on demand, with per-tool disabledTools checkboxes alongside Custom MCP CRUD and the 12-server MCP Registry.",
          "Prefix-stable turn-tail context assembly keeps static instructions and Project Brain memory cached while appending ephemeral tail state, surfaced live via ComposerContextMeter.",
          "Quota Auto-Failover and effort-first modelPolicyRouter recover rate-limited turns automatically.",
        ],
      },
      {
        id: "plan-build-discipline",
        heading: "Project Brain & Strict Plan -> Build with Model Race",
        paragraphs: [
          "Project Brain maintains persistent architectural conventions, key entry points, and verified build commands per repository so new threads start grounded without re-exploring the tree.",
          "Press Shift+Tab to keep a thread in read-only Plan mode while tracing impact via the SQLite AST symbol graph (repo_map_subgraph and repo_map_impact_radius). When ready, PlanHandoffBar presents a TaskContract acceptance checklist alongside Approve & Build, Build in Worktree (CoW cloned), Model Race, or Revise.",
        ],
        callout: {
          tone: "note",
          title: "Paired Plan and Build models",
          body: "Assign a high-reasoning planner model, a fast coding builder, and a $0 local Ollama textgen model in Settings -> Providers & Models.",
        },
      },
      {
        id: "roles-and-pipelines",
        heading: "Pipeline Studio, @roles & redacted Trace Export",
        paragraphs: [
          "Route turns via /role or @role (@architect, @coder, @reviewer, @tester, @security, @ui-ux) or inspect multi-stage workflows in Pipeline Studio (/pipeline). Every run produces a structured execution trace that you can share via redacted Trace Export after Privacy Firewall scrubbing.",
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
          "Orbis v1.0.0 pairs Effect TaskContract schemas with tiered VerificationRunner ordering (fast typecheck/lint before heavier integration and visual gates). VerificationLoopService dispatches checkpoint-guarded auto-fix retries when a check fails.",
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
    title: "Mission Control /board, Model Race & Diff 3.0",
    shortTitle: "Board, Diff 3.0 & Fleet",
    summary:
      "Triage parallel runs and Model Races on /board, review changes with Diff 3.0 Impact Map, Blind 2nd Opinion, and Revert File, and delegate across Sovereign Fleet 2.0.",
    readTime: "4 min read",
    keywords: [
      "board",
      "mission control",
      "model race",
      "diff 3.0",
      "impact map",
      "blind 2nd opinion",
      "revert file",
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
        heading: "Mission Control /board, Model Race & Diff 3.0",
        paragraphs: [
          "Switch to /board for the 5-lane Spatial Mission Control view (Queued, Working, Needs You, Verifying, Done) with live Model Race lanes comparing parallel agent attempts across isolated worktrees.",
          "Open Diff 3.0 to visualize affected modules in the Impact Map, request a Blind 2nd Opinion from an independent model family, inspect files grouped by risk and intent with J/K/V navigation, run 1-click Revert File or hunk-level accept/revert via git.applyHunk, steer inline with Cmd+Enter, and pick live DOM/React components with ⌘⇧C.",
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
      "Closed-loop agentskills.io SKILL.md crystallization, standalone orbis MCP toolkit with Live MCP Probe, and zero-dependency node:tls IMAP/SMTP email.",
    readTime: "3 min read",
    keywords: [
      "skillforge",
      "skills",
      "orbis mcp",
      "live mcp probe",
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
          "SkillForge runs as a standalone skill engine that crystallizes repeatable routines into portable agentskills.io SKILL.md manifests and refines them from real session feedback under ## Learned Refinements with top-3 progressive loading.",
          "The built-in orbis MCP toolkit exposes SkillForge search, Project Brain lookup, TaskContract verification, Live MCP Probe, per-tool disabledTools filtering, and custom MCP CRUD directly to any connected agent runtime.",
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
    title: "OS Sandbox, Loopback Proxy & Signed Supply Chain",
    shortTitle: "Security & Supply Chain",
    summary:
      "Default workspace-write OS sandboxing (Seatbelt/Bubblewrap), ephemeral 127.0.0.1:0 credential proxy, pre-storage Privacy Firewall, redacted Trace Export, and SHA256SUMS.txt.sig.",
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
      "trace export",
      "sha256sums",
      "sha256sums.txt.sig",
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
        heading: "Pre-storage Privacy Firewall & Redacted Trace Export",
        paragraphs: [
          "Before captured context, gateway payloads, or Pipeline Studio Trace Export bundles touch statev2.sqlite or leave your machine, a deterministic local scrubber strips OTPs, PINs, cards, KTP/NIK, NPWP, and API keys (inspectable anytime in the daily audit log).",
          "Hard neverReadContacts lists take strict precedence over any allowlist.",
        ],
      },
      {
        id: "fail-closed-updater",
        heading: "Signed supply chain (SHA256SUMS.txt + SHA256SUMS.txt.sig)",
        paragraphs: [
          "Release artifacts ship with SHA256SUMS.txt and a detached cryptographic signature SHA256SUMS.txt.sig. Both the desktop updater and CLI installer verify checksums fail-closed before extracting or swapping binaries.",
        ],
      },
    ],
  },
  {
    slug: "benchmarks",
    category: "Architecture & Trust",
    title: "Benchmarks & Reproducibility (ORBIS-TR-2026-03)",
    shortTitle: "Benchmarks",
    summary:
      "Verified Apple M4 longitudinal server benchmarks (N=5, v0.5.2 through v1.0.0), live desktop head-to-head vs VS Code 1.147.0 and Antigravity 2.38.0, v1.0.0 bundle diet, v0.9.0 CI installers, and ORBIS-TR-2026-03.",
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
      "ORBIS-TR-2026-03",
    ],
    sections: [
      {
        id: "server-longitudinal-n5",
        heading: "Server Longitudinal Evolution (N=5, Apple M4)",
        paragraphs: [
          "Measured via bash scripts/bench-orbis.sh --json --runs 5 on Apple M4 (10-core, 16 GiB RAM, macOS 27.2.1 (26B131), Node v26.13.1, --max-old-space-size=768, UV_THREADPOOL_SIZE=4) across v0.5.2 through v1.0.0 GA.",
          "With NODE_COMPILE_CACHE, ORBIS_SQLITE_READER_WORKER=0, checkpointWorker: false, and the 40.81 MiB v1.0.0 web bundle (Diff 3.0, Live MCP Probe, Ollama Pull, Pipeline Studio, Project Brain), Orbis v1.0.0 hits an 824 ms cold start median (835.6 ms mean, 46 ms IQR), 409.23 MiB 2s boot RSS, and 1.96% idle CPU. Note on v1.0.0 Run 1: macOS sleep/wake paused the 2s settle window (wallSettleMs=922097, allowing V8 GC to settle to 343.95 MiB); runs 2-5 settled in 2042-2075 ms at 407.91-409.95 MiB.",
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
            [
              "v1.0.0 GA (40.81 MiB web dist, Diff 3.0, Live MCP Probe, Ollama Pull)",
              "824 ms",
              "835.6 ms",
              "46 ms",
              "409.23 MiB",
              "1.96%",
            ],
          ],
        },
      },
      {
        id: "desktop-head-to-head-m4",
        heading: "Live Desktop Head-to-Head (Apple M4)",
        paragraphs: [
          "Measured on identical Apple M4 hardware (isolated fresh profile, single small workspace file, 15s settled idle, all helper/renderer/XPC processes included via ps(1) RSS and du -sk disk size).",
          "Antigravity IDE 2.38.0 disk size (516.31 MiB, 2.13x Orbis v1.0.0) was measured directly; runtime RSS is explicitly omitted to avoid perturbing the active host session. Zero estimates are included anywhere in this comparison.",
        ],
        table: {
          headers: ["Application / State", "Processes", "Idle / Active RSS", "Installed Disk"],
          rows: [
            [
              "Orbis v1.0.0 Live Standby Host (/Applications/Orbis.app)",
              "2 (+1 optional ACP bridge at 65.77 MiB)",
              "316.19 MiB (44.72 shell + 271.47 Node)",
              "242.46 MiB (clean .app) / 243.35 MiB (live)",
            ],
            [
              "Orbis v0.9.0 (Tauri v2 + WKWebView, Cold Active UI)",
              "5 (2 tree + 3 WKWebView XPC)",
              "838.98 MiB (537.73 core + 301.25 WKWebView)",
              "242.38 MiB",
            ],
            [
              "VS Code 1.147.0 (Electron, 0 extensions)",
              "11",
              "1,674.11 MiB (2.00x Orbis cold UI)",
              "1,010.66 MiB (4.17x Orbis v1.0.0)",
            ],
            [
              "Antigravity IDE 2.38.0",
              "Omitted (active host)",
              "Omitted to avoid perturbing active host session",
              "516.31 MiB (2.13x Orbis v1.0.0)",
            ],
          ],
        },
      },
      {
        id: "bundle-and-artifact-diet",
        heading: "Bundle Diet & Verified Release Artifacts",
        paragraphs: [
          "Removing dead Shiki language bundles (454 files), CJK .zst fonts, 3D GLBs, and @betteroffice WASM shrank apps/web/dist by -78.4% from 188.96 MiB (v0.7.0) to 55.65 MiB (v0.8.0), 40.67 MiB across 649 files (v0.9.0), and 40.81 MiB (42,793,609 B) across 653 files in v1.0.0 GA. apps/server/dist is 32.70 MiB (34,283,256 B) across 88 files with only simd.wasm retained.",
        ],
        table: {
          headers: ["Artifact", "Version / Source", "Size", "Notes"],
          rows: [
            [
              "Orbis-Rust-1.0.0-arm64.dmg",
              "v1.0.0 (Local ULFO Build)",
              "78.41 MiB (82,220,255 B)",
              "-54.5% vs v0.6.0 DMG (172.27 MiB); Cargo LTO=true",
            ],
            [
              "Orbis-Rust-0.9.0-arm64-setup.exe",
              "v0.9.0 (CI Artifact)",
              "51.48 MiB (53,978,694 B)",
              "-67.6% vs v0.7.0 Win ARM64 NSIS (158.80 MiB)",
            ],
            [
              "Orbis-Rust-0.9.0-x64-setup.exe",
              "v0.9.0 (CI Artifact)",
              "65.54 MiB (68,723,229 B)",
              "-64.8% vs v0.7.0; 2.49x smaller than Electron (163.09 MiB)",
            ],
            [
              "Orbis-Rust-0.9.0-arm64.msi",
              "v0.9.0 (CI Artifact)",
              "69.65 MiB (73,032,659 B)",
              "Windows ARM64 MSI installer",
            ],
            [
              "Orbis-Rust-0.9.0-x64.msi",
              "v0.9.0 (CI Artifact)",
              "96.94 MiB (101,651,928 B)",
              "Windows x64 MSI installer",
            ],
            [
              "Orbis-Rust-0.9.0-arm64.dmg",
              "v0.9.0 (CI Artifact)",
              "79.71 MiB (83,583,954 B)",
              "macOS Apple Silicon CI DMG",
            ],
            [
              "Orbis-0.9.0-android.apk",
              "v0.9.0 (CI Artifact)",
              "102.82 MiB (107,817,761 B)",
              "Signed Android APK",
            ],
            [
              "Orbis-0.8.0-x64.exe (Electron ref)",
              "v0.8.0 (CI Artifact)",
              "163.09 MiB (171,008,809 B)",
              "Same-release Electron reference build",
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
          "Every repository checkout ships with scripts/bench-orbis.sh and scripts/bench-orbis.ps1. Read the full IEEEtran paper (ORBIS-TR-2026-03) at /paper, download the PDF at /papers/Orbis-Systems-Benchmark-2026.pdf, or inspect the LaTeX source at docs/benchmarks/orbis-systems-benchmark-paper.tex.",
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
