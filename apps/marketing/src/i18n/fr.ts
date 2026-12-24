import type { Messages } from "./en";

export const fr: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Poste de travail local-first pour agents de code sur macOS, Windows, web et mobile.",
    socialImageAlt:
      "Poste Orbis exécutant plusieurs agents de code côte à côte dans une interface verre sombre.",
    homeLabel: "Accueil Orbis",
    overview: "Aperçu",
    benchmarks: "Benchmarks",
    paper: "Article",
    docs: "Docs",
    download: "Télécharger",
    researchPaper: "Article de recherche",
    github: "GitHub",
    privacy: "Confidentialité",
    terms: "Conditions",
    security: "Sécurité",
    language: "Langue",
    toggleTheme: "Changer de thème",
    lightMode: "Clair",
    darkMode: "Sombre",
    mitLicensed: "Licence MIT",
  },
  home: {
    title: "Orbis | Poste de travail pour agents de code",
    description:
      "Orchestrez Claude Code, Codex, Antigravity, OpenCode et Cursor depuis un poste local-first.",
    eyebrow: "Poste d'agents local-first",
    heroTitle: "Un poste unique pour chaque agent.",
    heroSub:
      "Utilisez vos propres abonnements. Planifiez sûrement, développez en worktrees isolés et vérifiez chaque modification.",
    downloadForMac: "Télécharger pour macOS",
    downloadForWindows: "Télécharger pour Windows",
    downloadForLinux: "Télécharger pour Linux",
    downloadMobile: "iPhone, iPad et Android",
    readPaper: "Lire l'article",
    copyCmdLabel: "Copier la commande d'installation",
    copiedLabel: "Copié",
    stageTabs: [
      {
        id: "hero",
        label: "Poste",
        caption: "Plusieurs agents, chronologie en direct et interface fluide.",
      },
      {
        id: "roles",
        label: "Rôles & Pipelines",
        caption: "Aiguillez Architect, Coder, Tester et Security.",
      },
      {
        id: "gates",
        label: "Vérification",
        caption: "Exécutez contrôles de types, tests, HTTP et pixel-diff.",
      },
      {
        id: "usage",
        label: "Télémétrie",
        caption: "Suivez le taux de cache, le coût des jetons et le quota.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Votre propre abonnement",
        title: "Chaque fournisseur. Zéro enfermement.",
        body: "Connectez Claude Code, Codex, Antigravity, OpenCode et Cursor avec vos identifiants existants. Bascule automatique en cas de quota atteint.",
      },
      {
        eyebrow: "Planifier, bâtir, vérifier",
        title: "Des plans stricts avant d'éditer.",
        body: "Inspectez en mode Plan lecture seule, validez dans des worktrees Git isolés et imposez tests et contrôles visuels côté serveur.",
      },
      {
        eyebrow: "Accès partout",
        title: "Pilotez vos exécutions depuis le mobile.",
        body: "Associez iOS ou Android en dix secondes par QR ou approuvez les changements depuis Telegram, Discord, Slack et WhatsApp.",
      },
    ],
    voiceTitle: "Parlez naturellement. Livrez plus vite.",
    voiceSub:
      "Mot d'éveil sur l'appareil, réponses vocales bilingues sous la seconde et interruption instantanée sans clé API.",
    voiceModes: ["Veille (0 octet envoyé)", "Suivi mains libres", "Approbation vocale"],
    benchTitle: "Mesuré, jamais deviné.",
    benchSub:
      "Benchmarks reproductibles macOS et Windows mesurant mémoire au repos, démarrage à froid, latence vocale et taille de l’installeur.",
    paperCta: "Lire l'article de benchmark",
    privacyTitle: "Privé avant toute sauvegarde.",
    privacySub:
      "Un pare-feu déterministe masque localement codes OTP, cartes et clés API avant écriture disque, avec journal d'audit quotidien.",
    privacyPoints: [
      "Zéro octet envoyé en veille vocale",
      "Listes d'exclusion strictes sur le contexte de chat",
      "Pause et purge en un clic",
    ],
    installTitle: "Démarrez en une commande.",
    installSub:
      "Vérification SHA-256 automatique sur macOS, ou installateur Tauri léger pour Windows et Linux.",
  },
  download: {
    title: "Télécharger Orbis | macOS, Windows, Linux & Mobile",
    description:
      "Téléchargez les binaires officiels d'Orbis pour macOS, Windows, Linux et Android, ou jumelez votre iPhone par QR.",
    breadcrumb: "Télécharger",
    heading: "Télécharger Orbis",
    sub: "Enveloppe native Rust légère. Runtime Node intégré. Vérifié par SHA-256.",
    recommended: "Recommandé pour votre appareil",
    allPlatforms: "Toutes les plateformes",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad & Android",
    checksumLabel: "Vérifier avec SHA256SUMS.txt",
    copyCommand: "Copier la commande",
    copied: "Copié",
    gatekeeperTitle: "Avis macOS pour build non signé",
    gatekeeperBody:
      "En cas d'installation manuelle depuis le DMG sans le script, exécutez xattr -cr /Applications/Orbis.app ou autorisez dans Réglages Système → Confidentialité et sécurité.",
    smartscreenTitle: "Avis Windows SmartScreen",
    smartscreenBody:
      "Les builds communautaires non signés peuvent déclencher SmartScreen. Cliquez sur Informations complémentaires → Exécuter quand même après vérification SHA-256.",
    releaseNotes: "Notes de version sur GitHub",
  },
};
