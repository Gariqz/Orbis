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
      "Install Orbis v0.7.0, connect your existing coding agent subscriptions, and ship verified changes from /board.",
    readTime: "2 min read",
    keywords: [
      "quick start",
      "setup",
      "onboarding",
      "first thread",
      "plan mode",
      "build mode",
      "board",
      "macos",
      "windows",
    ],
    sections: [
      {
        id: "install-in-seconds",
        heading: "1. Install Orbis on your workstation",
        paragraphs: [
          "On macOS Apple Silicon (macOS 13.5+), the one-line installer fetches the latest Rust Tauri v2 build, checks SHA256SUMS.txt fail-closed, swaps /Applications/Orbis.app atomically, and launches Orbis.",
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
          body: "Orbis bundles its own isolated Node.js orchestrator and native Rust shell inside a single package without modifying your global toolchain.",
        },
      },
      {
        id: "connect-a-provider",
        heading: "2. Connect your existing AI subscriptions",
        paragraphs: [
          "Open Settings → Providers (consolidated across 7 clean Settings domains) and authenticate with any CLI or ACP provider on your machine: Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, or fx.",
          "Add 1-click tools anytime from the curated 12-server MCP Registry across Web and Mobile.",
        ],
        bullets: [
          "Live quota and CLI detection inside Settings → Providers.",
          "Ordered Quota Auto-Failover chains keep multi-turn runs moving when a provider hits rate limits.",
        ],
      },
      {
        id: "run-plan-then-build",
        heading: "3. Plan, build, and triage in 60 seconds",
        paragraphs: [
          "Open any Git repository and start in read-only Plan mode (Shift+Tab). Approve into an isolated copy-on-write (CoW) worktree and monitor parallel threads across the 5-lane Spatial Mission Control board (/board).",
          "Review diffs grouped by risk and intent with J/K/V, accept or revert individual hunks (git.applyHunk), steer inline with Cmd+Enter, and capture live DOM/React nodes with ⌘⇧C.",
        ],
        bullets: [
          "Shift+Tab switches cleanly between Plan (read-only) and Build (write-enabled).",
          "Cmd+K (or Ctrl+K) opens the command palette for /board, threads, settings search, and updates.",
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
      "Platform requirements, verified v0.6.0 CI installer sizes, v0.7.0 runtime defaults, SHA-256 verification, and 10-second mobile pairing.",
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
      "v0.7.0",
      "v0.6.0",
      "NODE_COMPILE_CACHE",
      "auto-unload",
    ],
    sections: [
      {
        id: "platform-matrix",
        heading: "Supported platforms and artifacts",
        paragraphs: [
          "Official builds publish on GitHub Releases and hydrate dynamically on /download with matching SHA256SUMS.txt manifests.",
          "Reference sizes below reflect exact verified v0.6.0 CI release artifacts across macOS, Windows, and Android.",
        ],
        table: {
          headers: ["Platform", "Artifact", "Size (v0.6.0 CI)", "Requirements"],
          rows: [
            ["macOS (Apple Silicon)", "Orbis-Rust-*-arm64.dmg", "172.3 MiB", "macOS 13.5+ (arm64)"],
            [
              "Windows x64",
              "Orbis-Rust-*-x64-setup.exe",
              "186.0 MiB",
              "Windows 10/11, per-user NSIS (no UAC)",
            ],
            [
              "Windows ARM64",
              "Orbis-Rust-*-arm64-setup.exe",
              "158.6 MiB",
              "Windows 11 on ARM, per-user NSIS",
            ],
            ["Linux", ".AppImage / .deb", "Release asset", "x86_64 or arm64 desktop Linux"],
            ["iPhone & iPad", "Instant QR PWA", "0 MiB install", "iOS 16.4+ (iPhone 11+), Safari"],
            ["Android", "Orbis-*-android.apk or QR PWA", "145.4 MiB (APK)", "Android 10+"],
          ],
        },
      },
      {
        id: "macos-install-and-gatekeeper",
        heading: "macOS Apple Silicon & Gatekeeper",
        paragraphs: [
          "The macOS installer validates SHA256SUMS.txt fail-closed, writes a rolling database backup, swaps /Applications/Orbis.app atomically, clears quarantine attributes, and launches Orbis.",
          "If installing manually from the DMG, clear quarantine once in Terminal or allow in System Settings → Privacy & Security after verifying SHA-256.",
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
          "Verify SHA-256 in PowerShell or Linux before clicking More info → Run anyway on unsigned community builds.",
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
          "Open Settings → Mobile inside desktop Orbis and scan the pairing QR code with iPhone Safari (iOS 16.4+) or Android Chrome, then tap Add to Home Screen.",
          "Android users can also install the signed 145.4 MiB APK directly from /download#mobile.",
        ],
      },
      {
        id: "v070-runtime-defaults",
        heading: "Orbis v0.7.0 runtime & upgrade defaults",
        paragraphs: [
          "Orbis ships tuned for sub-second startup, low idle RSS, isolated SQLite migrations (10001+ namespace with automatic statev2.sqlite.bak.1 backups), and single-instance focus handoff.",
        ],
        bullets: [
          "NODE_COMPILE_CACHE + ORBIS_SQLITE_READER_WORKER=0 (preserving writerWorker: true): 812 ms median cold start and 409.80 MiB 2s server RSS.",
          "180s tray auto-unload: evicts the UI WebView to 0 MiB while keeping the 68.5 MiB Rust shell, orchestrator, and fleet alive.",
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
          "Open Settings → Voice to switch between zero-key relay speech, local Whisper/Piper endpoints, or your own speech API key.",
        ],
      },
    ],
  },
  {
    slug: "providers-and-plan-build",
    category: "Core Workflows",
    title: "AI Providers, Prompt-Cache Turbo & Plan → Build",
    shortTitle: "Providers & Plan → Build",
    summary:
      "Orchestrate 10 provider families with prefix-stable turn-tail caching, effort-first routing, and Plan → Build acceptance contracts.",
    readTime: "4 min read",
    keywords: [
      "providers",
      "byo",
      "claude code",
      "codex",
      "antigravity",
      "opencode",
      "cursor",
      "plan mode",
      "build mode",
      "prompt cache",
      "taskContract",
      "failover",
      "roles",
    ],
    sections: [
      {
        id: "byo-multi-provider",
        heading: "Bring your own subscriptions & effort-first routing",
        paragraphs: [
          "Orbis connects directly to Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, and fx. Threads, checkpoints, and diffs stay unified even when switching models mid-feature.",
          "In v0.7.0, the effort-first modelPolicyRouter selects model effort tiers per task while Quota Auto-Failover recovers rate-limited turns automatically.",
        ],
        bullets: [
          "Prefix-stable turn-tail context assembly keeps static instructions and repo context cached while appending ephemeral tail state, surfaced live via the ComposerContextMeter (cache-hit % and rot-risk).",
          "1-click curated 12-server MCP Registry and universal direct MCP Apps reconnection work consistently across all 10 provider families.",
        ],
      },
      {
        id: "plan-build-discipline",
        heading: "Strict Plan → Build with TaskContract checklists",
        paragraphs: [
          "Press Shift+Tab to keep a thread in read-only Plan mode. Agents inspect code and trace impact via the incremental SQLite AST symbol graph (repo_map_subgraph and repo_map_impact_radius) before touching disk.",
          "When ready, PlanHandoffBar presents a live TaskContract acceptance checklist alongside Approve & Build, Build in Worktree (CoW cloned), or Revise.",
        ],
        callout: {
          tone: "note",
          title: "Paired Plan and Build models",
          body: "Assign a high-reasoning planner model and a fast coding builder model in Settings → Providers & Models.",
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
              "Architect → Coder → Tester → Reviewer",
              "End-to-end product features",
            ],
            ["/pipeline bugfix", "Debugger → Coder → Tester", "Root-cause bug fixes with proof"],
            ["/pipeline audit", "Reviewer → Security", "Pre-merge quality and threat audit"],
            ["/pipeline research", "Researcher → Architect", "Codebase mapping and RFC design"],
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
          "Orbis v0.7.0 pairs Effect TaskContract schemas with tiered VerificationRunner ordering (fast typecheck/lint before heavier integration and visual gates). VerificationLoopService dispatches checkpoint-guarded auto-fix retries when a check fails.",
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
    title: "Spatial /board, 60s Diff Triage, Fleet & Gateways",
    shortTitle: "Board, Triage & Fleet",
    summary:
      "Triage parallel runs on /board, accept or revert hunks in 60 seconds, inspect DOM elements with ⌘⇧C, and delegate across Sovereign Fleet 2.0.",
    readTime: "4 min read",
    keywords: [
      "board",
      "mission control",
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
        heading: "Spatial /board, 60s Diff Triage & ⌘⇧C Inspector",
        paragraphs: [
          "Switch to /board for a 5-lane Spatial Mission Control view (Queued, Working, Needs You, Verifying, Done) across all active projects and worktrees.",
          "Open the Diff Panel to review files grouped by risk and intent with J/K/V navigation, per-file viewed state, inline AI audit annotations, Cmd+Enter turn steering, and hunk-level accept/revert via git.applyHunk. Press ⌘⇧C to pick live DOM/React components and forward console/network diagnostics straight to the active agent.",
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
          "Connect outbound chat gateways in Settings → Integrations with zero public IP exposure and Privacy Firewall redaction before every outbound message.",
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
          "In v0.7.0, Sentry Autopilot verifies incoming webhook signatures via HMAC, matches configured 1-click playbooks, and dispatches bounded worktree repair runs automatically.",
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
    title: "SkillForge & Lazy TLS Email",
    shortTitle: "SkillForge & Email",
    summary:
      "Closed-loop agentskills.io SKILL.md crystallization and zero-dependency node:tls IMAP/SMTP email.",
    readTime: "3 min read",
    keywords: [
      "skillforge",
      "skills",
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
        heading: "SkillForge: closed-loop SKILL.md library",
        paragraphs: [
          "SkillForge crystallizes repeatable routines into portable agentskills.io SKILL.md manifests and refines them from real session feedback under ## Learned Refinements with top-3 progressive loading.",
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
    title: "Benchmarks & Reproducibility",
    shortTitle: "Benchmarks",
    summary:
      "Verified 2026-12-25 Turbo cold-start benchmarks, v0.6.0 CI artifact sizes, v0.5.1 tray auto-unload measurements, and ORBIS-TR-2026-01.",
    readTime: "4 min read",
    keywords: [
      "benchmarks",
      "memory",
      "rss",
      "cold start",
      "m4",
      "tauri",
      "webview",
      "reproducibility",
      "paper",
      "pdf",
      "tex",
      "ORBIS-TR-2026-01",
    ],
    sections: [
      {
        id: "v060-turbo-comparison",
        heading: "Turbo Cold Start & 2s Boot RSS (2026-12-25)",
        paragraphs: [
          "Verified on 2026-12-25 via bash scripts/bench-orbis.sh --json --runs 5 on Apple M4 (10-core, 16 GiB RAM, macOS 27.2.1, Node v26.13.1, --max-old-space-size=768, UV_THREADPOOL_SIZE=4).",
          "With NODE_COMPILE_CACHE and ORBIS_SQLITE_READER_WORKER=0, Turbo cuts mean cold start by -31.2% (860.2 ms vs. 1,249.6 ms), tightens IQR jitter by 39.7x (15 ms vs. 596 ms), and trims 2s server RSS by -22.43 MiB (409.80 MiB vs. 432.23 MiB).",
        ],
        table: {
          headers: [
            "Build / Configuration",
            "Median Cold Start",
            "Mean Cold Start",
            "IQR (Jitter)",
            "2s Server RSS",
          ],
          rows: [
            [
              "v0.5.2 Baseline (uncached, readerWorker: true) [Measured]",
              "870 ms",
              "1,249.6 ms",
              "596 ms",
              "432.23 MiB",
            ],
            [
              "Wave 1 Turbo (pre-4-subsystems) [Measured]",
              "821 ms",
              "858.2 ms",
              "18 ms",
              "407.31 MiB",
            ],
            [
              "v0.6.0 Turbo (NODE_COMPILE_CACHE + readerWorker: 0) [Measured]",
              "812 ms (-58 ms)",
              "860.2 ms (-31.2%)",
              "15 ms (39.7x tighter)",
              "409.80 MiB (-22.43 MiB)",
            ],
          ],
        },
      },
      {
        id: "apple-m4-verified-metrics",
        heading: "Verified Apple M4 & v0.6.0 CI Artifact Metrics",
        paragraphs: [
          "Live desktop standby (217.3 MiB settled; 68.5 MiB Rust tray shell with 0 MiB UI WebView after 180s auto-unload) and active multi-agent RSS (446.5 MiB) reflect /Applications/Orbis.app (v0.5.1) captures on Apple M4; installer sizes reflect exact verified v0.6.0 CI artifacts.",
        ],
        table: {
          headers: ["Metric", "Value", "Provenance"],
          rows: [
            ["Rust tray shell (180s unloaded)", "68.5 MiB", "[Measured · v0.5.1] 0 MiB UI WebView"],
            [
              "Settled tray standby total",
              "217.3 MiB",
              "[Measured · v0.5.1] 68.5 shell + 148.8 Node",
            ],
            [
              "Active multi-agent session",
              "446.5 MiB",
              "[Measured · v0.5.1] 71.8 shell + 374.7 Node",
            ],
            [
              "macOS Apple Silicon DMG",
              "172.3 MiB",
              "[CI Artifact · v0.6.0] Orbis-Rust-0.6.0-arm64.dmg",
            ],
            [
              "Windows x64 NSIS",
              "186.0 MiB",
              "[CI Artifact · v0.6.0] Orbis-Rust-0.6.0-x64-setup.exe",
            ],
            [
              "Windows arm64 NSIS",
              "158.6 MiB",
              "[CI Artifact · v0.6.0] Orbis-Rust-0.6.0-arm64-setup.exe",
            ],
            ["Android APK", "145.4 MiB", "[CI Artifact · v0.6.0] Orbis-0.6.0-android.apk"],
          ],
        },
      },
      {
        id: "reproduce-locally",
        heading: "Reproduce locally & read the IEEEtran paper",
        paragraphs: [
          "Every repository checkout ships with scripts/bench-orbis.sh and scripts/bench-orbis.ps1. Read the full IEEEtran paper at /paper, download the PDF at /papers/Orbis-Systems-Benchmark-2026.pdf, or inspect the LaTeX source at docs/benchmarks/orbis-systems-benchmark-paper.tex.",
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
