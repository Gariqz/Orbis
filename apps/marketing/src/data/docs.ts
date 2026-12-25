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
      "Install Orbis, connect your existing coding agent subscription, and ship your first verified change in two minutes.",
    readTime: "2 min read",
    keywords: [
      "quick start",
      "setup",
      "onboarding",
      "first thread",
      "plan mode",
      "build mode",
      "macos",
      "windows",
    ],
    sections: [
      {
        id: "install-in-seconds",
        heading: "1. Install Orbis on your workstation",
        paragraphs: [
          "On macOS Apple Silicon (macOS 13.5+), the one-line installer downloads the latest Rust Tauri build, checks SHA-256 against SHA256SUMS.txt, verifies the bundle, and launches Orbis automatically.",
          "On Windows 10/11 or Linux, download the per-user installer from /download and run it with no Node.js pre-install or administrator UAC prompt required.",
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
          title: "Zero separate runtime setup",
          body: "Orbis bundles its own isolated Node.js orchestrator and native Rust desktop shell. Your existing repositories and global tools remain untouched.",
        },
      },
      {
        id: "connect-a-provider",
        heading: "2. Connect your existing AI subscriptions",
        paragraphs: [
          "Open Settings → Providers and sign in with any CLI or ACP provider already authenticated on your machine. Orbis supports Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, and fx side by side.",
          "Because Orbis works with your own plans and API keys, there is no vendor markup or proprietary cloud account required before you can run a thread.",
        ],
        bullets: [
          "Check provider health directly in Settings → Providers with live quota and CLI detection.",
          "Optionally add a fallback chain under Quota auto-failover so rate-limited runs continue seamlessly.",
        ],
      },
      {
        id: "run-plan-then-build",
        heading: "3. Open a folder and run Plan → Build",
        paragraphs: [
          "Create a project by choosing any local Git repository. Start in read-only Plan mode (toggle anytime with Shift+Tab) to inspect files, trace call paths, and review an execution plan before touching disk.",
          "Once the plan looks right, click Approve & Build or Build in Worktree. Orbis isolates edits if requested and runs your configured verification gates before marking the task finished.",
        ],
        bullets: [
          "Use Shift+Tab to switch cleanly between Plan (read-only) and Build (write-enabled).",
          "Press Cmd+K (or Ctrl+K) anywhere inside the workstation to open the command palette, switch threads, or check for updates.",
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
      "Platform requirements, verified v0.6.0 CI artifact sizes, seamless T3 Code upgrade, v0.6.x runtime defaults, SHA-256 verification, and 10-second mobile pairing.",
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
      "v0.6.0",
      "v0.6.1",
      "upgrade",
      "NODE_COMPILE_CACHE",
      "auto-unload",
    ],
    sections: [
      {
        id: "platform-matrix",
        heading: "Supported platforms and artifacts",
        paragraphs: [
          "Every official build is published on GitHub Releases and linked dynamically from /download with matching SHA256SUMS.txt manifests.",
          "Reference installer sizes below reflect exact verified v0.6.0 CI release artifacts across macOS, Windows, and Android.",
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
          "The recommended macOS install script fetches SHA256SUMS.txt first, validates the DMG digest fail-closed, backs up your local database, swaps /Applications/Orbis.app atomically, clears quarantine attributes, and opens Orbis.",
          "If you download the DMG manually from /download and drag Orbis.app into Applications, macOS Gatekeeper may warn that the community build is unsigned. Clear the quarantine flag once in Terminal or allow it via System Settings → Privacy & Security.",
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
          body: "Always compare shasum -a 256 Orbis-Rust-*.dmg against the published SHA256SUMS.txt file on the same release page.",
        },
      },
      {
        id: "windows-and-linux",
        heading: "Windows SmartScreen & Linux packages",
        paragraphs: [
          "Windows installers use a per-user NSIS package with embedded WebView2 bootstrapping, so you do not need administrator UAC permissions or a separate Node.js install.",
          "Because community releases are unsigned, Windows SmartScreen may display an initial prompt. Verify the installer hash against SHA256SUMS.txt, then click More info → Run anyway.",
          "On Linux, choose the portable .AppImage (chmod +x and run) or install the .deb package on Debian and Ubuntu systems.",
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
          "You do not need an App Store build to drive Orbis from your phone. Open Settings → Mobile inside desktop Orbis to display a paired QR code.",
          "Scan the QR code with iPhone Camera (iOS 16.4+, Safari) or Android Chrome, then tap Add to Home Screen. Android users who prefer a native APK can also install the signed 145.4 MiB release package directly from /download#mobile.",
        ],
      },
      {
        id: "upgrading-from-t3-code",
        heading: "Upgrading from T3 Code (v0.6.1+)",
        paragraphs: [
          "Starting with Orbis v0.6.1, Orbis-specific SQLite migrations live in an isolated 10001+ namespace. Existing T3 Code databases upgrade in place with zero data loss, keeping all conversation history, projects, threads, and memory intact.",
        ],
        bullets: [
          "Quit any running T3 Code or older Orbis tray instance before running the new installer.",
          "Before applying migrations, Orbis automatically writes a rolling backup (statev2.sqlite.bak.1) alongside your database.",
          "A built-in single-instance guard focuses your existing window instead of launching a conflicting second server process.",
        ],
      },
      {
        id: "v060-runtime-defaults",
        heading: "Orbis v0.6.x runtime defaults",
        paragraphs: [
          "Orbis v0.6.0 ships tuned for sub-second startup and low idle memory right out of the box without manual environment tweaks.",
        ],
        bullets: [
          "NODE_COMPILE_CACHE: persistent V8 bytecode cache enabled by default so repeat launches avoid uncached compilation jitter.",
          "ORBIS_SQLITE_READER_WORKER=0: keeps SQLite reads on the primary orchestrator path (preserving writerWorker: true for serialized non-blocking writes) to trim boot RSS.",
          "Lazy orbis-hud window: in ptt (push-to-talk) mode, the floating voice HUD WebView destroys after 60s of inactivity instead of holding idle GPU/memory.",
          "180s tray auto-unload: closing or hiding the main window evicts the UI WebView to 0 MiB after 180s while background agents, automations, and mobile pairing stay alive.",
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
          "On macOS, wake-word detection runs natively through Apple's SFSpeechRecognizer and AVAudioEngine with 0 MB of downloaded voice weights. On Windows and Linux, local cpal standby gating waits cleanly for speech onset or your configured push-to-talk hotkey.",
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
          "Once awake, Orbis streams your turn through your chosen local speech stack or zero-key Cloudflare Workers AI relay, delivering sub-second bilingual replies (English and Indonesian) with automatic language matching.",
          "Speak at any time while Orbis is replying to barge in cleanly: playback stops within one frame and the next turn captures without waiting for the response to finish.",
        ],
        bullets: [
          "Hands-free follow-up keeps the mic window open briefly after a reply so you can iterate naturally.",
          "Voice approval lets you confirm or cancel high-risk tool calls audibly when away from the keyboard.",
          "Full mobile parity lets you tap the voice orb from iPhone PWA or Android over LAN, Tailscale, or relay.",
        ],
      },
      {
        id: "configuring-voice",
        heading: "Configuring speech backends",
        paragraphs: [
          "Open Settings → Voice to choose between zero-key relay speech, local Whisper/Piper endpoints, or your own speech provider key. No configuration is needed to try the default macOS wake word and relay loop.",
        ],
      },
    ],
  },
  {
    slug: "providers-and-plan-build",
    category: "Core Workflows",
    title: "AI Providers, BYO Subscriptions & Plan → Build",
    shortTitle: "Providers & Plan → Build",
    summary:
      "Orchestrate multiple coding agents under one roof, pair reasoning and coding models, and separate planning from edits.",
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
      "failover",
      "roles",
    ],
    sections: [
      {
        id: "byo-multi-provider",
        heading: "Bring your own subscriptions",
        paragraphs: [
          "Orbis connects directly to the coding agents you already pay for: Claude Code, Codex, Antigravity, OpenCode, Cursor, Kiro, Pi, Muse, and fx. Threads, checkpoints, and diffs stay unified in Orbis even when you switch providers mid-feature.",
        ],
        bullets: [
          "Configure ordered Quota Auto-Failover chains in Settings → Providers so rate-limited sessions fail over and resume automatically.",
          "Track cache hit rates, reasoning share, and effective cost per million tokens from the built-in Usage telemetry view.",
        ],
      },
      {
        id: "plan-build-discipline",
        heading: "Strict Plan → Build handoff",
        paragraphs: [
          "Press Shift+Tab to keep a thread in Plan mode. In Plan mode, agents can read files, search symbols, and inspect tests in parallel, while write and destructive shell mutations stay blocked.",
          "When a plan finishes, the handoff bar gives you three explicit choices: Approve & Build in the current workspace, Build in Worktree for isolated branching, or Revise to refine the plan first.",
        ],
        callout: {
          tone: "note",
          title: "Paired Plan and Build models",
          body: "In Settings → Chat, assign a high-reasoning model for Plan turns and a fast coding model for Build turns so every handoff uses the right model automatically.",
        },
      },
      {
        id: "roles-and-pipelines",
        heading: "Specialist @roles and team pipelines",
        paragraphs: [
          "Route turns directly from the composer using /role or @role prefixes (such as @architect, @coder, @reviewer, @tester, @security, or @ui-ux), or run structured multi-stage flows with /pipeline.",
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
    title: "Verification Gates, Worktrees & /goal Autopilot",
    shortTitle: "Verification & Autopilot",
    summary:
      "Enforce server-side typecheck, test, HTTP, and pixel-diff gates, isolate edits in Git worktrees, and run unattended /goal loops.",
    readTime: "4 min read",
    keywords: [
      "verification",
      "gates",
      "worktree",
      "goal",
      "autopilot",
      "pixel diff",
      "http assertions",
      "typecheck",
      "cost budget",
    ],
    sections: [
      {
        id: "server-side-gates",
        heading: "Server-side verification gates",
        paragraphs: [
          "Define per-project verification commands under Settings → Agent roles → Verification gates. Orbis runs checks server-side with symlink-safe workspace confinement and live pass, fail, or timeout badges.",
          "Enable Auto-verify after build and set Max auto-fix retries (0 to 5) to let Orbis run gates after every Build turn and dispatch bounded repair turns automatically when a check fails.",
        ],
        bullets: [
          "Shell gates: run typecheck, lint, unit tests, and production builds with process-group timeout cleanup.",
          "HTTP assertion gates: verify expectedStatus and forbidText against local dev or preview endpoints.",
          "Visual pixel-diff gates: compare Playwright screenshots against PNG baselines with maxDiffPercent thresholds and diff overlay previews.",
        ],
      },
      {
        id: "git-worktrees",
        heading: "Isolated Git worktrees",
        paragraphs: [
          "Choose Build in Worktree when approving a plan or pass --worktree to /goal so parallel tasks never collide in the same checkout. Inspect branch diffs inside the Diff Panel and finish with one-click Merge & clean up.",
        ],
      },
      {
        id: "goal-autopilot-and-budgets",
        heading: "/goal autopilot and hard cost caps",
        paragraphs: [
          "Prefix any composer prompt with /goal to decompose complex work into verified milestones, or pick an overnight preset under Settings → Scheduled tasks → New task.",
          "Pair unattended runs with workspace Cost budgets (soft warning + optional hard cap block) so autonomous loops always stay within your spending and retry guardrails.",
        ],
        codeBlocks: [
          {
            label: "Example /goal directives",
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
    title: "Remote Access, Mobile PWA & Messaging Gateways",
    shortTitle: "Remote & Gateways",
    summary:
      "Connect from iPhone, Android, or another computer over LAN, Tailscale, or relay, and approve turns from Telegram, Discord, Slack, or WhatsApp.",
    readTime: "4 min read",
    keywords: [
      "remote",
      "mobile",
      "pwa",
      "qr",
      "tailscale",
      "lan",
      "telegram",
      "discord",
      "slack",
      "whatsapp",
      "gateway",
    ],
    sections: [
      {
        id: "lan-tailscale-relay",
        heading: "Local network, Tailscale, and remote pairing",
        paragraphs: [
          "Your desktop Orbis server streams thin state deltas over WebSockets, making remote control responsive across local Wi-Fi, Tailscale, or relay tunnels without shipping full project trees over the wire.",
          "Desktop builds expose LAN and Tailscale HTTPS pairing links from Settings → Mobile with one-time QR codes and revocable device tokens.",
        ],
      },
      {
        id: "mobile-pwa-workflow",
        heading: "iPhone and Android PWA workflow",
        paragraphs: [
          "Scan the QR code in Settings → Mobile to open the responsive mobile interface immediately. On iPhone Safari (iOS 16.4+), tap Share → Add to Home Screen for full-screen standalone launch, haptic 2-tap high-risk approvals, and voice orb parity.",
        ],
        bullets: [
          "Inspect live agent timelines, diffs, and verification gate results on the go.",
          "Send /goal, /role, or /pipeline directives straight from the mobile composer.",
          "Approve or deny high-risk shell and file operations with a deliberate 2-tap confirmation.",
        ],
      },
      {
        id: "messaging-gateways",
        heading: "Telegram, Discord, Slack & WhatsApp gateways",
        paragraphs: [
          "When you want lightweight control from chat apps you already keep open, configure Messaging Gateways in Settings → Gateways. Connections originate outbound from your machine, so no public IP or port forwarding is needed.",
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
        callout: {
          tone: "warning",
          title: "Outbound secret redaction",
          body: "Every message dispatched to an external chat gateway passes through Orbis's Privacy Firewall first so API tokens and OTPs are redacted automatically.",
        },
      },
    ],
  },
  {
    slug: "automations-and-whatsapp-bot",
    category: "Core Workflows",
    title: "Automation Studio & WhatsApp AI Bot",
    shortTitle: "Automations & WhatsApp",
    summary:
      "Build zero-Docker DAG workflows from plain English or Indonesian prompts and run an opt-in WhatsApp AI responder guarded by hard contact exclusions.",
    readTime: "5 min read",
    keywords: [
      "automation",
      "dag",
      "workflow",
      "triggers",
      "actions",
      "whatsapp",
      "bot",
      "privacy firewall",
      "never-read",
      "draft approval",
      "voice-to-workflow",
      "playwright",
    ],
    sections: [
      {
        id: "zero-docker-dag-builder",
        heading: "Zero-Docker DAG workflow builder",
        paragraphs: [
          "Automation Studio compiles plain English or Indonesian prompts into inspectable directed acyclic graphs (DAGs) that execute inside your local Orbis orchestrator, with no Docker daemon or external cloud runner required.",
          "Start from 8 built-in starter templates or speak a Tier-1 Voice-to-Workflow command in English or Indonesian through Orbis Live Voice. Every workflow supports dry-run mode to validate branching without side effects and includes a live run inspector showing per-node timings, inputs, and outputs.",
        ],
        callout: {
          tone: "tip",
          title: "Dry-run before going live",
          body: "Toggle dry-run in Automation Studio to trace condition branches, prompt formatting, and SSRF checks end to end before sending real messages or running shell commands.",
        },
      },
      {
        id: "triggers-and-actions",
        heading: "6 triggers and 8 composable actions",
        paragraphs: [
          "Every DAG pairs one event trigger with composable execution nodes. Browser automation loads playwright-core lazily on demand, HTTP requests enforce SSRF protection against local/private networks, and shell commands stay gated behind explicit approval.",
        ],
        table: {
          headers: ["Category", "Supported Primitives", "Runtime Guardrails"],
          rows: [
            [
              "6 Triggers",
              "schedule, webhook, messaging, folder_watch, calendar_pre_meeting, git_event",
              "Local-first dispatch; webhooks and watchers run inside the bounded orchestrator",
            ],
            [
              "Logic & AI",
              "condition, ai_agent",
              "Deterministic branch evaluation plus isolated agent turns with scoped context",
            ],
            [
              "Outputs & Notes",
              "send_message, obsidian_note",
              "Outbound messages pass through Privacy Firewall redaction; notes write locally",
            ],
            [
              "System & Web",
              "http_request, shell_cmd, browser_task, approval_gate",
              "SSRF-guarded HTTP, approval-gated shell, lazy playwright-core, human pause gates",
            ],
          ],
        },
      },
      {
        id: "whatsapp-ai-responder",
        heading: "WhatsApp AI Auto-Responder Bot",
        paragraphs: [
          "The WhatsApp AI Auto-Responder is strictly opt-in (enabled: false by default) and starts in Draft Approval mode so you inspect and confirm generated replies from Web or Mobile before anything is sent.",
          "Switch per profile or schedule between Draft Approval (default), Auto-Reply, and Away Hours Only (automatically respecting Calendar busy blocks). Hard neverReadContacts Privacy Firewall rules drop excluded threads before any message touches SQLite or an LLM prompt.",
        ],
        bullets: [
          "3.5s burst coalescing: merges rapid consecutive messages from the same sender into one coherent context window.",
          "0-LLM FAQ rules: match common questions deterministically at zero token cost before invoking a model.",
          "Voice-note mirror replies: transcribe incoming WhatsApp voice notes and respond with matching voice notes when enabled.",
          "15m human-takeover auto-pause: sending a manual fromMe reply from your phone or WhatsApp Web pauses the bot on that chat for 15 minutes.",
          "Escalation keyword stop: configured escalation phrases immediately halt automated replies and flag the thread in your Web + Mobile approval queue.",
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
      "Crystallize reusable agentskills.io SKILL.md modules with progressive loading and connect Gmail, iCloud, Fastmail, or custom IMAP/SMTP over zero-dependency TLS.",
    readTime: "4 min read",
    keywords: [
      "skillforge",
      "skills",
      "agentskills.io",
      "skill.md",
      "refinements",
      "style profile",
      "email",
      "imap",
      "smtp",
      "tls",
      "examine",
      "body.peek",
    ],
    sections: [
      {
        id: "skillforge-crystallization",
        heading: "SkillForge: agentskills.io SKILL.md library",
        paragraphs: [
          "SkillForge captures repeatable workflows into portable, agentskills.io-compatible SKILL.md files. As you correct an agent or adjust edge cases, SkillForge appends incremental updates under a dedicated ## Learned Refinements section instead of overwriting working instructions.",
          "To keep prompt overhead low, Orbis uses progressive-disclosure top-3 loading: only the top three matching skills load into active turn context. Manage everything from the Web and Mobile Skill Library with 1-click Import/Export and a User Style Profile that can be inspected or reset anytime.",
        ],
        bullets: [
          "Auto-crystallizes successful multi-step routines into standard SKILL.md manifests.",
          "Appends feedback cleanly under ## Learned Refinements so skills improve over time.",
          "Loads only top-3 relevant skills per turn via progressive disclosure.",
          "Includes 1-click Import/Export and a resettable User Style Profile across Web and Mobile.",
        ],
      },
      {
        id: "lazy-tls-email",
        heading: "Zero-dependency Lazy TLS Email gateway",
        paragraphs: [
          "Orbis connects directly to mail servers using Node's built-in node:tls sockets with zero external mail packages. When email integration is disabled, it consumes 0 MiB of RAM and performs zero background network I/O.",
          "Built-in presets cover Gmail, iCloud, Fastmail, and Custom IMAP/SMTP servers. Inbox digests stay strictly read-only via IMAP EXAMINE and BODY.PEEK so unread state is never silently modified while summarizing threads.",
        ],
        bullets: [
          "Read-only digest fetching: uses IMAP EXAMINE and BODY.PEEK to inspect headers and bodies without flipping Seen flags.",
          "CRLF-sanitized SMTP send: strips header injection sequences before writing any outbound message payload.",
          "Mandatory human approval: drafts and replies always pause for explicit confirmation before SMTP dispatch.",
        ],
        callout: {
          tone: "warning",
          title: "Explicit approval before every send",
          body: "Orbis never sends an SMTP email autonomously. Generated replies queue for human review and confirmation across desktop, web, or mobile.",
        },
      },
    ],
  },
  {
    slug: "privacy-and-security",
    category: "Architecture & Trust",
    title: "Privacy Firewall, Auto-Updater & Security",
    shortTitle: "Privacy & Security",
    summary:
      "How Orbis scrubs secrets deterministically before disk write, enforces Never-Read contacts, and verifies every binary with SHA256SUMS.txt.",
    readTime: "4 min read",
    keywords: [
      "privacy",
      "firewall",
      "scrubber",
      "otp",
      "api key",
      "never-read",
      "contacts",
      "sha256sums",
      "updater",
      "security",
    ],
    sections: [
      {
        id: "deterministic-firewall",
        heading: "Deterministic pre-storage Privacy Firewall",
        paragraphs: [
          "Before captured context, gateway payloads, or memory entries are written to SQLite (statev2.sqlite) or sent outbound, a deterministic local scrubber strips sensitive patterns with zero cloud round-trips.",
          'Inspect every captured record anytime in the "What did Orbis read today?" audit log, or pause capture and purge local memory records in one click.',
        ],
        bullets: [
          "Redacts OTPs, PINs, passwords, Luhn-valid payment card numbers, bank accounts, KTP/NIK, NPWP, and provider API keys.",
          "Runs strictly on-device prior to persistence and again before outbound messaging gateway delivery.",
        ],
      },
      {
        id: "never-read-contacts",
        heading: "Hard Never-Read contact exclusions",
        paragraphs: [
          "Optional chat-context integrations enforce a strict neverReadContacts list (personal, partner, and family threads) that takes absolute precedence over any opt-in workAllowlist rule. Excluded threads are never indexed, summarized, or exposed to coding agents.",
        ],
      },
      {
        id: "fail-closed-updater",
        heading: "Fail-closed auto-updater & SHA256SUMS.txt",
        paragraphs: [
          "Desktop Orbis checks GitHub Releases periodically and on focus with clear changelog previews, download progress bars, Remind in 24h, and Skip version controls.",
          "Both the in-app updater and the one-line macOS installer verify SHA256SUMS.txt fail-closed before extracting or swapping binaries. Any digest mismatch aborts immediately without modifying your installation.",
        ],
        callout: {
          tone: "note",
          title: "Vulnerability disclosure & full policies",
          body: "Review our full /privacy-policy and /security-policy, or report security issues privately through GitHub Security Advisories.",
        },
      },
    ],
  },
  {
    slug: "benchmarks",
    category: "Architecture & Trust",
    title: "Benchmarks & Reproducibility",
    shortTitle: "Benchmarks",
    summary:
      "Verified 2026-12-25 v0.6.0 Turbo vs. Wave 1 and v0.5.2 cold-start benchmarks, v0.5.2 CI artifact sizes, 180s tray WebView eviction, and ORBIS-TR-2026-01.",
    readTime: "5 min read",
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
      "v0.6.0",
      "turbo",
      "wave 1",
      "v0.5.2",
      "ORBIS-TR-2026-01",
    ],
    sections: [
      {
        id: "v060-turbo-comparison",
        heading: "Orbis v0.6.0 Turbo vs. Wave 1 & v0.5.2 baseline (2026-12-25)",
        paragraphs: [
          "Verified on 2026-12-25 via bash scripts/bench-orbis.sh --json --runs 5 on Apple M4 (10-core, 16 GiB RAM, macOS 27.2.1, Node v26.13.1, --max-old-space-size=768, UV_THREADPOOL_SIZE=4). Even with all four new v0.6.0 subsystems active, Orbis v0.6.0 Turbo finishes cold start faster and with dramatically tighter variance than the v0.5.2 uncached baseline.",
          "Compared to v0.5.2, v0.6.0 Turbo cuts mean cold start by -31.2% (860.2 ms vs. 1,249.6 ms), tightens IQR jitter by 39.7x (15 ms vs. 596 ms), and trims 2-second server boot RSS by -22.43 MiB (409.80 MiB vs. 432.23 MiB).",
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
              "v0.6.0 Turbo (Full Bundle, NODE_COMPILE_CACHE + readerWorker: 0) [Measured]",
              "812 ms (-58 ms)",
              "860.2 ms (-31.2%)",
              "15 ms (39.7x tighter)",
              "409.80 MiB (-22.43 MiB)",
            ],
          ],
        },
        bullets: [
          "[Measured]: directly instrumented on physical Apple M4 hardware via scripts/bench-orbis.sh or live /Applications/Orbis.app process captures.",
          "[Artifact]: exact byte counts from published GitHub CI release binaries (v0.5.2: 172.1 MiB macOS arm64 DMG, 158.4 MiB Win arm64 NSIS, 185.8 MiB Win x64 NSIS, 145.2 MiB Android .apk).",
          "[Est. WebView2]: Windows 11 runtime estimates (210-260 MiB idle, 380-490 MiB active, 850-1,150 ms cold start) derived from shared OS WebView2 Evergreen behavior pending physical Windows instrumentation.",
          "[Electron Range]: published typical memory and cold-start ranges for Chromium + Node.js desktop tools.",
        ],
      },
      {
        id: "apple-m4-verified-metrics",
        heading: "Verified Apple M4 & release artifact metrics",
        paragraphs: [
          "Instead of bundling a dedicated Chromium runtime per app, Orbis pairs a native Rust Tauri v2 shell (WKWebView on macOS, WebView2 on Windows) with a bounded local Node orchestrator.",
          "Live desktop standby and multi-agent RSS below reflect Apple M4 /Applications/Orbis.app captures, paired with verified v0.6.0 Turbo cold-start numbers and v0.5.2 CI artifact sizes.",
        ],
        table: {
          headers: ["Metric", "Value", "Provenance & Notes"],
          rows: [
            [
              "Rust desktop shell (settled)",
              "68.5 MiB",
              "[Measured] Native Tauri v2 shell + 0 MiB UI WebView after 180s auto-unload",
            ],
            [
              "Settled tray standby total",
              "217.3 MiB",
              "[Measured] 68.5 MiB Rust shell + 148.8 MiB orchestrator (0.1% CPU)",
            ],
            [
              "Active multi-agent session",
              "446.5 MiB",
              "[Measured] 71.8 MiB Rust shell + 374.7 MiB orchestrator",
            ],
            [
              "v0.6.0 Turbo cold-start median (N=5)",
              "812 ms",
              "[Measured] Mean 860.2 ms, IQR 15 ms, range 798-1,064 ms",
            ],
            [
              "Installed footprint on disk",
              "344 MiB",
              "[Measured] Self-contained Orbis.app bundle including Node runtime",
            ],
            [
              "macOS Apple Silicon DMG (v0.5.2 CI)",
              "172.1 MiB",
              "[Artifact] Orbis-Rust-0.5.2-arm64.dmg (v0.5.1 reference: 170.42 MiB)",
            ],
            [
              "Windows NSIS & Android APK (v0.5.2 CI)",
              "158.4 / 185.8 / 145.2 MiB",
              "[Artifact] 158.4 MiB Win arm64 · 185.8 MiB Win x64 · 145.2 MiB Android .apk",
            ],
          ],
        },
      },
      {
        id: "tray-auto-unload",
        heading: "180-second WebView auto-unload lifecycle",
        paragraphs: [
          "When you hide or close the Orbis window to the system tray, background agents, scheduled tasks, and mobile pairing stay alive in the orchestrator. After a 180-second grace window, the UI WebView evicts completely to 0 MiB while the Rust shell holds steady at 68.5 MiB (and in ptt voice mode, lazy orbis-hud WebViews destroy after 60s).",
          "Reopening the window restores your live thread state from the local orchestrator immediately without losing running turns.",
        ],
      },
      {
        id: "reproduce-locally",
        heading: "Reproduce on your own machine",
        paragraphs: [
          "Every repository checkout ships with the read-only benchmark harness used in our systems evaluation. It spins up isolated temporary workspaces and never touches your live database or running sessions.",
          "For full methodology, statistical intervals, provenance definitions, and the 16-reference ORBIS-TR-2026-01 technical report, read the interactive paper at /paper or download the full PDF at /papers/Orbis-Systems-Benchmark-2026.pdf.",
        ],
        codeBlocks: [
          {
            label: "Run the reproducible benchmark harness (N=5 JSON output)",
            language: "bash",
            code: "bash scripts/bench-orbis.sh --json --runs 5",
          },
        ],
        callout: {
          tone: "tip",
          title: "ORBIS-TR-2026-01 technical report & PDF",
          body: "Inspect the 16-reference ORBIS-TR-2026-01 technical report, 180s unload curve, and [Measured]/[Artifact]/[Est. WebView2]/[Electron Range] comparisons at /paper or download /papers/Orbis-Systems-Benchmark-2026.pdf.",
        },
      },
    ],
  },
];

export function getDocBySlug(slug: string): DocPage | undefined {
  return DOCS_PAGES.find((page) => page.slug === slug);
}
