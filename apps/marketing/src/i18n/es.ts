import type { Messages } from "./en";

export const es: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Estación de trabajo local-first para agentes de programación en macOS, Windows, web y móvil.",
    socialImageAlt:
      "Estación Orbis ejecutando agentes de programación en paralelo sobre una interfaz oscura translúcida.",
    homeLabel: "Inicio de Orbis",
    overview: "Resumen",
    benchmarks: "Benchmarks",
    paper: "Artículo",
    docs: "Docs",
    download: "Descargar",
    researchPaper: "Artículo técnico",
    github: "GitHub",
    privacy: "Privacidad",
    terms: "Términos",
    security: "Seguridad",
    language: "Idioma",
    toggleTheme: "Cambiar tema de color",
    lightMode: "Claro",
    darkMode: "Oscuro",
    mitLicensed: "Licencia MIT",
  },
  home: {
    title: "Orbis | Estación para Agentes de Programación",
    description:
      "Orquesta Claude Code, Codex, Antigravity, OpenCode y Cursor desde una sola estación local-first.",
    eyebrow: "Estación local-first de agentes",
    heroTitle: "Una estación para cada agente de código.",
    heroSub:
      "Usa tus propias suscripciones. Planifica con seguridad, construye en worktrees aislados y verifica cada cambio.",
    downloadForMac: "Descargar para macOS",
    downloadForWindows: "Descargar para Windows",
    downloadForLinux: "Descargar para Linux",
    downloadMobile: "iPhone, iPad y Android",
    readPaper: "Leer el artículo",
    copyCmdLabel: "Copiar comando de instalación",
    copiedLabel: "Copiado",
    stageTabs: [
      {
        id: "hero",
        label: "Estación",
        caption: "Múltiples agentes, línea de tiempo en vivo y vidrio sin latencia.",
      },
      {
        id: "roles",
        label: "Roles y Flujos",
        caption: "Dirige turnos de Architect, Coder, Tester y Security.",
      },
      {
        id: "gates",
        label: "Verificación",
        caption: "Ejecuta compuertas de tipos, pruebas, HTTP y pixel-diff.",
      },
      {
        id: "usage",
        label: "Telemetría",
        caption: "Controla tasa de caché, costo por token y cuota.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Trae tu propio plan",
        title: "Cada proveedor. Cero ataduras.",
        body: "Conecta Claude Code, Codex, Antigravity, OpenCode y Cursor con tus credenciales actuales. Conmuta automáticamente al agotar la cuota.",
      },
      {
        eyebrow: "Planificar, construir, verificar",
        title: "Planes estrictos antes de editar.",
        body: "Inspecciona en modo Plan de solo lectura, aprueba en worktrees de Git aislados y exige compuertas de prueba y visuales.",
      },
      {
        eyebrow: "Acceso desde cualquier lugar",
        title: "Controla ejecuciones desde tu móvil.",
        body: "Vincula iOS o Android en diez segundos con QR o aprueba cambios desde Telegram, Discord, Slack y WhatsApp.",
      },
    ],
    voiceTitle: "Habla con naturalidad. Entrega antes.",
    voiceSub:
      "Palabra de activación en el dispositivo, respuestas bilingües en menos de un segundo e interrupción instantánea sin clave API.",
    voiceModes: ["En espera (0 bytes enviados)", "Seguimiento manos libres", "Aprobación por voz"],
    benchTitle: "Medido, no supuesto.",
    benchSub:
      "Benchmarks reproducibles de macOS y Windows sobre memoria en reposo, arranque en frío, latencia de voz y tamaño del instalador.",
    paperCta: "Leer el estudio de benchmark",
    privacyTitle: "Privado antes de guardarse.",
    privacySub:
      "Un firewall determinista censura códigos OTP, tarjetas y claves API localmente antes de escribir en disco, con registro diario.",
    privacyPoints: [
      "Cero bytes subidos en espera de voz",
      "Listas estrictas de contactos en el contexto de chat",
      "Pausa y purga en un clic",
    ],
    installTitle: "Empieza con un comando.",
    installSub:
      "Verifica SHA-256 automáticamente en macOS o descarga el instalador ligero en Tauri para Windows y Linux.",
  },
  download: {
    title: "Descargar Orbis | macOS, Windows, Linux y Móvil",
    description:
      "Descarga compilaciones oficiales de Orbis para macOS, Windows, Linux y Android, o vincula tu iPhone por QR.",
    breadcrumb: "Descargar",
    heading: "Descargar Orbis",
    sub: "Carcasa nativa ligera en Rust. Entorno Node integrado. Verificado con SHA-256.",
    recommended: "Recomendado para tu dispositivo",
    allPlatforms: "Todas las plataformas",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad y Android",
    checksumLabel: "Verificar con SHA256SUMS.txt",
    copyCommand: "Copiar comando",
    copied: "Copiado",
    gatekeeperTitle: "Aviso sobre compilación sin firma en macOS",
    gatekeeperBody:
      "Si instalas manualmente desde el DMG en vez de usar el script, ejecuta xattr -cr /Applications/Orbis.app o permítelo en Ajustes del Sistema → Privacidad y seguridad.",
    smartscreenTitle: "Aviso de Windows SmartScreen",
    smartscreenBody:
      "Las compilaciones comunitarias sin firma pueden activar SmartScreen. Pulsa Más información → Ejecutar de todas formas tras verificar SHA-256.",
    releaseNotes: "Notas de lanzamiento en GitHub",
  },
};
