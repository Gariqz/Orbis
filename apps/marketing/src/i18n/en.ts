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
      "Orchestrate Claude Code, Codex, Antigravity, OpenCode, Cursor, and local Ollama from one OS-sandboxed workstation.",
    eyebrow: "Local-first agent workstation",
    heroTitle: "One workstation for every coding agent.",
    heroSub:
      "Bring your own subscriptions or run local Ollama with zero API keys. Race models in isolated worktrees, review role-grouped diffs, and verify every TaskContract.",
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
        caption: "Multi-agent workspace, uncommitted diff summary, and zero-lag glass shell.",
      },
      {
        id: "diff",
        label: "Diff Review 2.0",
        caption:
          "Group changes by Contracts, Implementation, and Tests with risk badges and batched comments.",
      },
      {
        id: "automations",
        label: "Automations",
        caption:
          "1-click Coding Autopilot playbooks, Sentry and GitHub webhooks, and SkillForge workflows.",
      },
      {
        id: "mcp",
        label: "MCP Registry",
        caption: "12 curated MCP servers, custom stdio/http CRUD, and the 7-domain Settings shell.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Local & cloud agents",
        title: "Local Ollama or cloud plans. Zero lock-in.",
        body: "Run local Ollama coding models on 127.0.0.1:11434 with zero API keys, or connect Claude Code, Codex, Antigravity, OpenCode, and Cursor. Race models side by side in Mission Control.",
      },
      {
        eyebrow: "Diff Review 2.0 & TaskContract",
        title: "Role-grouped diffs. Verified contracts.",
        body: "Group files by Contracts, Implementation, and Tests, batch inline comments to the agent, and enforce checkable TaskContract criteria inside OS sandboxes.",
      },
      {
        eyebrow: "Automations & Custom MCP",
        title: "SkillForge workflows. Custom MCP CRUD.",
        body: "Run Coding Autopilot playbooks from Sentry or GitHub webhooks, configure custom stdio and http MCP servers, and approve runs from iOS or Android.",
      },
    ],
    voiceTitle: "Speak naturally. Ship faster.",
    voiceSub:
      "On-device wake word, sub-second bilingual voice replies, and instant barge-in over local or zero-key speech.",
    voiceModes: ["Standby (0 bytes sent)", "Hands-free follow-up", "Voice approval"],
    benchTitle: "Measured, not guessed.",
    benchSub:
      "Reproducible Apple M4 and Windows benchmarks: 40.67 MiB web bundle, 78.41 MiB Apple Silicon DMG, 851 ms cold start median, and 537.73 MiB core idle RSS.",
    paperCta: "Read the benchmark paper",
    privacyTitle: "Private before anything is saved.",
    privacySub:
      "A deterministic firewall scrubs OTPs, cards, and API keys locally before disk write, with a daily audit log.",
    privacyPoints: [
      "Zero bytes uploaded in voice standby",
      "Hard contact allowlists over chat context",
      "One-click pause and purge",
    ],
    installTitle: "Start v0.9.0 in one command.",
    installSub:
      "Verify SHA-256 automatically on macOS (78.41 MiB ULFO DMG), or grab the Tauri installer for Windows, Linux, and Android.",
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
