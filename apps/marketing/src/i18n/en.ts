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
      "Bring your own subscriptions or run local Ollama with zero API keys. Orchestrate team pipelines, inspect Diff Review 3.0 Impact Maps, probe MCP tools live, and verify every TaskContract.",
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
        caption:
          "Multi-agent workspace, Project Brain popover, pipeline composer, and zero-lag glass shell.",
      },
      {
        id: "diff",
        label: "Diff Review 3.0",
        caption:
          "Group by role, map downstream impact, request a blind 2nd opinion, and revert individual files.",
      },
      {
        id: "automations",
        label: "Automations",
        caption:
          "Pipeline Studio, 1-click Coding Autopilot playbooks, webhooks, and SkillForge workflows.",
      },
      {
        id: "mcp",
        label: "MCP & Settings",
        caption:
          "12 curated MCP servers, live transport probe with per-tool context toggles, and 7-domain Settings.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Local AI & Pipelines",
        title: "Ollama Advisor & Pull. Team Pipelines.",
        body: "Hardware-aware Ollama recommendations with 1-click model Pull on 127.0.0.1:11434, or cloud plans in Mission Control with Pipeline Studio and redacted Trace Export.",
      },
      {
        eyebrow: "Diff Review 3.0 & Brain",
        title: "Impact Map, 2nd Opinion, per-file Revert.",
        body: "Group changes by role, trace downstream blast radius, run blind cross-model audits, revert single files, and verify TaskContracts with Project Brain skills.",
      },
      {
        eyebrow: "Live MCP Probe & Mobile",
        title: "Per-tool context toggles. Zero-trust runtime.",
        body: "Probe custom stdio and http MCP servers live, disable noisy tools to trim context bytes, run Autopilot webhooks, and approve runs from iOS or Android.",
      },
    ],
    voiceTitle: "Speak naturally. Ship faster.",
    voiceSub:
      "On-device wake word, sub-second bilingual voice replies, and instant barge-in over local or zero-key speech.",
    voiceModes: ["Standby (0 bytes sent)", "Hands-free follow-up", "Voice approval"],
    benchTitle: "Measured, not guessed.",
    benchSub:
      "Measured on Apple M4 and Windows CI: 40.81 MiB web bundle, 78.41 MiB local macOS DMG, 51.48 MiB Win ARM64 and 65.54 MiB Win x64 installers, and 824 ms cold start median.",
    paperCta: "Read the benchmark paper",
    privacyTitle: "Private before anything is saved.",
    privacySub:
      "A deterministic firewall scrubs OTPs, cards, and API keys locally before disk write, with a daily audit log.",
    privacyPoints: [
      "Zero bytes uploaded in voice standby",
      "Hard contact allowlists over chat context",
      "One-click pause and purge",
    ],
    installTitle: "Start v1.0.0 in one command.",
    installSub:
      "Verify SHA-256 automatically on macOS (78.41 MiB ULFO DMG), or grab verified installers for Windows (51.48 MiB ARM64 / 65.54 MiB x64), Linux, and Android.",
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
