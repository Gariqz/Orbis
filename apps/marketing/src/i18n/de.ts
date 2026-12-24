import type { Messages } from "./en";

export const de: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Local-first Workstation für Coding-Agenten auf macOS, Windows, Web und Mobilgeräten.",
    socialImageAlt:
      "Orbis Workstation mit mehreren Coding-Agenten nebeneinander in einer dunklen Glasoberfläche.",
    homeLabel: "Orbis Startseite",
    overview: "Übersicht",
    benchmarks: "Benchmarks",
    paper: "Paper",
    docs: "Doku",
    download: "Download",
    researchPaper: "Forschungspaper",
    github: "GitHub",
    privacy: "Datenschutz",
    terms: "Bedingungen",
    security: "Sicherheit",
    language: "Sprache",
    toggleTheme: "Farbschema wechseln",
    lightMode: "Hell",
    darkMode: "Dunkel",
    mitLicensed: "MIT-lizenziert",
  },
  home: {
    title: "Orbis | Workstation für Coding-Agenten",
    description:
      "Steuere Claude Code, Codex, Antigravity, OpenCode und Cursor über eine einzige Local-first Workstation.",
    eyebrow: "Local-first Agenten-Workstation",
    heroTitle: "Eine Workstation für jeden Coding-Agenten.",
    heroSub:
      "Nutze deine eigenen Abos. Sicher planen, in isolierten Worktrees bauen und jede Änderung verifizieren.",
    downloadForMac: "Für macOS laden",
    downloadForWindows: "Für Windows laden",
    downloadForLinux: "Für Linux laden",
    downloadMobile: "iPhone, iPad & Android",
    readPaper: "Paper lesen",
    copyCmdLabel: "Installationsbefehl kopieren",
    copiedLabel: "Kopiert",
    stageTabs: [
      {
        id: "hero",
        label: "Workstation",
        caption: "Mehrere Agenten, Live-Timeline und flüssiges Glasdesign.",
      },
      {
        id: "roles",
        label: "Rollen & Pipelines",
        caption: "Züge für Architect, Coder, Tester und Security steuern.",
      },
      {
        id: "gates",
        label: "Verifikation",
        caption: "Typecheck-, Test-, HTTP- und Pixel-Diff-Gates ausführen.",
      },
      {
        id: "usage",
        label: "Telemetrie",
        caption: "Cache-Trefferrate, Token-Kosten und Kontingente verfolgen.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Eigenes Abo nutzen",
        title: "Jeder Anbieter. Keine Bindung.",
        body: "Verbinde Claude Code, Codex, Antigravity, OpenCode und Cursor mit deinen Zugangsdaten. Automatischer Wechsel bei Kontingentlimits.",
      },
      {
        eyebrow: "Planen, bauen, prüfen",
        title: "Klare Pläne vor jeder Änderung.",
        body: "Im schreibgeschützten Plan-Modus prüfen, in isolierten Git-Worktrees umsetzen und serverseitige Test- sowie Sichtgates erzwingen.",
      },
      {
        eyebrow: "Überall erreichbar",
        title: "Läufe vom Smartphone steuern.",
        body: "iOS oder Android in zehn Sekunden per QR koppeln oder Änderungen über Telegram, Discord, Slack und WhatsApp freigeben.",
      },
    ],
    voiceTitle: "Natürlich sprechen. Schneller liefern.",
    voiceSub:
      "Lokales Aktivierungswort, zweisprachige Sprachantworten unter einer Sekunde und sofortiges Unterbrechen ohne API-Schlüssel.",
    voiceModes: ["Standby (0 Bytes gesendet)", "Freihändige Nachfrage", "Sprachfreigabe"],
    benchTitle: "Gemessen, nicht geraten.",
    benchSub:
      "Reproduzierbare macOS- und Windows-Benchmarks zu Leerlauf-RAM, Kaltstart, Sprachlatenz und Installer-Größe.",
    paperCta: "Benchmark-Paper lesen",
    privacyTitle: "Privat, bevor etwas gespeichert wird.",
    privacySub:
      "Eine deterministische Firewall schwärzt OTPs, Karten und API-Keys lokal vor dem Schreiben auf die Festplatte, mit täglichem Audit-Log.",
    privacyPoints: [
      "Null Bytes Upload im Sprach-Standby",
      "Strikte Kontakt-Ausschlusslisten im Chat-Kontext",
      "Pausieren und Löschen mit einem Klick",
    ],
    installTitle: "Mit einem Befehl starten.",
    installSub:
      "SHA-256 unter macOS automatisch prüfen oder das schlanke Tauri-Installationsprogramm für Windows und Linux laden.",
  },
  download: {
    title: "Orbis herunterladen | macOS, Windows, Linux & Mobil",
    description:
      "Lade offizielle Orbis-Builds für macOS, Windows, Linux und Android herunter oder kopple dein iPhone per QR.",
    breadcrumb: "Download",
    heading: "Orbis herunterladen",
    sub: "Schlanke native Rust-Shell. Integrierte Node-Laufzeit. Mit SHA-256 verifiziert.",
    recommended: "Empfohlen für dein Gerät",
    allPlatforms: "Alle Plattformen",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad & Android",
    checksumLabel: "Mit SHA256SUMS.txt prüfen",
    copyCommand: "Befehl kopieren",
    copied: "Kopiert",
    gatekeeperTitle: "Hinweis zu unsignierten macOS-Builds",
    gatekeeperBody:
      "Bei manueller Installation aus dem DMG statt des Skripts führe xattr -cr /Applications/Orbis.app aus oder erlaube die App unter Systemeinstellungen → Datenschutz & Sicherheit.",
    smartscreenTitle: "Windows SmartScreen-Hinweis",
    smartscreenBody:
      "Unsignierte Community-Builds können SmartScreen auslösen. Nach Prüfung der SHA-256-Summe auf Weitere Informationen → Trotzdem ausführen klicken.",
    releaseNotes: "Release Notes auf GitHub",
  },
};
