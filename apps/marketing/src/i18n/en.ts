// Source strings. Every other locale must provide the same shape (see `Messages`).
export const en = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Local-first coding agent workstation for macOS, Windows, web, and mobile.",
    socialImageAlt:
      "Orbis workstation running coding agents side by side in a dark glass interface.",
    homeLabel: "Orbis home",
    overview: "Overview",
    benchmarks: "Benchmarks",
    paper: "Paper",
    docs: "Docs",
    download: "Download",
    researchPaper: "Research paper",
    github: "GitHub",
    privacy: "Privacy",
    terms: "Terms",
    security: "Security",
    language: "Language",
    toggleTheme: "Toggle color theme",
    lightMode: "Light",
    darkMode: "Dark",
    mitLicensed: "MIT licensed",
  },
  home: {
    title: "Orbis | Coding Agent Workstation",
    description:
      "Orchestrate Claude Code, Codex, Antigravity, OpenCode, and Cursor from one local-first workstation.",
    eyebrow: "Local-first agent workstation",
    heroTitle: "One workstation for every coding agent.",
    heroSub:
      "Bring your own subscriptions. Plan safely, build in isolated worktrees, and verify every change.",
    downloadForMac: "Download for macOS",
    downloadForWindows: "Download for Windows",
    downloadForLinux: "Download for Linux",
    downloadMobile: "iPhone, iPad & Android",
    readPaper: "Read the paper",
    copyCmdLabel: "Copy install command",
    copiedLabel: "Copied",
    stageTabs: [
      {
        id: "hero",
        label: "Workstation",
        caption: "Multiple agents, live timeline, and zero-lag glass.",
      },
      {
        id: "roles",
        label: "Roles & Pipelines",
        caption: "Route Architect, Coder, Tester, and Security turns.",
      },
      {
        id: "gates",
        label: "Verification",
        caption: "Run typecheck, tests, HTTP, and pixel-diff gates.",
      },
      {
        id: "usage",
        label: "Telemetry",
        caption: "Track cache hit rates, token cost, and quota.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Bring your own plan",
        title: "Every provider. Zero lock-in.",
        body: "Connect Claude Code, Codex, Antigravity, OpenCode, and Cursor with your existing credentials. Fail over automatically when quotas hit.",
      },
      {
        eyebrow: "Plan, build, verify",
        title: "Strict plans before any edit.",
        body: "Inspect in read-only Plan mode, approve into isolated Git worktrees, and enforce server-side test and visual gates.",
      },
      {
        eyebrow: "Anywhere access",
        title: "Control runs from your phone.",
        body: "Pair iOS or Android in ten seconds via QR, or approve changes from Telegram, Discord, Slack, and WhatsApp.",
      },
    ],
    voiceTitle: "Speak naturally. Ship faster.",
    voiceSub:
      "On-device wake word, sub-second bilingual voice replies, and instant barge-in over local or zero-key speech.",
    voiceModes: ["Standby (0 bytes sent)", "Hands-free follow-up", "Voice approval"],
    benchTitle: "Measured, not guessed.",
    benchSub:
      "Reproducible macOS and Windows benchmarks measuring idle memory, cold launch, voice latency, and installer size.",
    paperCta: "Read the benchmark paper",
    privacyTitle: "Private before anything is saved.",
    privacySub:
      "A deterministic firewall scrubs OTPs, cards, and API keys locally before disk write, with a daily audit log.",
    privacyPoints: [
      "Zero bytes uploaded in voice standby",
      "Hard contact allowlists over chat context",
      "One-click pause and purge",
    ],
    installTitle: "Start in one command.",
    installSub:
      "Verify SHA-256 automatically on macOS, or grab the lightweight Tauri installer for Windows and Linux.",
  },
  download: {
    title: "Download Orbis | macOS, Windows, Linux & Mobile",
    description:
      "Download official Orbis builds for macOS, Windows, Linux, and Android, or pair iPhone via QR.",
    breadcrumb: "Download",
    heading: "Download Orbis",
    sub: "Lightweight native Rust shell. Self-contained Node runtime. Verified with SHA-256.",
    recommended: "Recommended for your device",
    allPlatforms: "All platforms",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad & Android",
    checksumLabel: "Verify with SHA256SUMS.txt",
    copyCommand: "Copy command",
    copied: "Copied",
    gatekeeperTitle: "Unsigned macOS build notice",
    gatekeeperBody:
      "If installing manually from the DMG instead of the script, run xattr -cr /Applications/Orbis.app or allow in System Settings → Privacy & Security.",
    smartscreenTitle: "Windows SmartScreen notice",
    smartscreenBody:
      "Unsigned community builds may trigger SmartScreen. Click More info → Run anyway after verifying SHA-256.",
    releaseNotes: "Release notes on GitHub",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
