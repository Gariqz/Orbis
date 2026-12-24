import type { Messages } from "./en";

export const ru: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Local-first рабочая станция для coding-агентов на macOS, Windows, в браузере и на телефоне.",
    socialImageAlt:
      "Рабочая станция Orbis с несколькими coding-агентами в тёмном стеклянном интерфейсе.",
    homeLabel: "Главная Orbis",
    overview: "Обзор",
    benchmarks: "Бенчмарки",
    paper: "Статья",
    docs: "Документация",
    download: "Скачать",
    researchPaper: "Научная статья",
    github: "GitHub",
    privacy: "Приватность",
    terms: "Условия",
    security: "Безопасность",
    language: "Язык",
    toggleTheme: "Переключить тему",
    lightMode: "Светлая",
    darkMode: "Тёмная",
    mitLicensed: "Лицензия MIT",
  },
  home: {
    title: "Orbis | Рабочая станция для coding-агентов",
    description:
      "Управляйте Claude Code, Codex, Antigravity, OpenCode и Cursor из одной local-first станции.",
    eyebrow: "Local-first станция агентов",
    heroTitle: "Одна станция для всех агентов.",
    heroSub:
      "Используйте свои подписки. Безопасно планируйте, собирайте в изолированных worktree и проверяйте каждое изменение.",
    downloadForMac: "Скачать для macOS",
    downloadForWindows: "Скачать для Windows",
    downloadForLinux: "Скачать для Linux",
    downloadMobile: "iPhone, iPad и Android",
    readPaper: "Читать статью",
    copyCmdLabel: "Скопировать команду установки",
    copiedLabel: "Скопировано",
    stageTabs: [
      {
        id: "hero",
        label: "Станция",
        caption: "Несколько агентов, живая лента и плавный стеклянный интерфейс.",
      },
      {
        id: "roles",
        label: "Роли и пайплайны",
        caption: "Направляйте шаги Architect, Coder, Tester и Security.",
      },
      {
        id: "gates",
        label: "Верификация",
        caption: "Запускайте проверки типов, тесты, HTTP и pixel-diff.",
      },
      {
        id: "usage",
        label: "Телеметрия",
        caption: "Следите за кэшем, стоимостью токенов и квотами.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Своя подписка",
        title: "Любой провайдер. Без привязки.",
        body: "Подключайте Claude Code, Codex, Antigravity, OpenCode и Cursor со своими учётными данными. Автопереключение при исчерпании квоты.",
      },
      {
        eyebrow: "План, сборка, проверка",
        title: "Строгий план до любых правок.",
        body: "Изучайте в режиме Plan только для чтения, утверждайте в изолированных Git worktree и включайте серверные тесты и визуальные проверки.",
      },
      {
        eyebrow: "Доступ отовсюду",
        title: "Управляйте запусками с телефона.",
        body: "Привяжите iOS или Android за десять секунд по QR или подтверждайте изменения через Telegram, Discord, Slack и WhatsApp.",
      },
    ],
    voiceTitle: "Говорите естественно. Выпускайте быстрее.",
    voiceSub:
      "Локальное ключевое слово, двуязычные ответы быстрее секунды и мгновенный перехват речи без API-ключа.",
    voiceModes: ["Ожидание (0 байт в сеть)", "Продолжение без рук", "Голосовое одобрение"],
    benchTitle: "Измерено, а не угадано.",
    benchSub:
      "Воспроизводимые бенчмарки для macOS и Windows: память в покое, холодный старт, задержка голоса и размер установщика.",
    paperCta: "Читать статью с бенчмарками",
    privacyTitle: "Приватно до записи на диск.",
    privacySub:
      "Детерминированный экран локально скрывает OTP, карты и API-ключи до сохранения на диск с ежедневным журналом аудита.",
    privacyPoints: [
      "Ноль байт отправки в режиме голосового ожидания",
      "Строгие белые списки контактов для контекста чата",
      "Пауза и полная очистка в один клик",
    ],
    installTitle: "Запуск одной командой.",
    installSub:
      "Автоматическая проверка SHA-256 на macOS или лёгкий установщик Tauri для Windows и Linux.",
  },
  download: {
    title: "Скачать Orbis | macOS, Windows, Linux и мобильные",
    description:
      "Скачайте официальные сборки Orbis для macOS, Windows, Linux и Android или подключите iPhone по QR.",
    breadcrumb: "Скачать",
    heading: "Скачать Orbis",
    sub: "Лёгкая нативная оболочка на Rust. Встроенный Node runtime. Проверка SHA-256.",
    recommended: "Рекомендуется для вашего устройства",
    allPlatforms: "Все платформы",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad и Android",
    checksumLabel: "Проверить по SHA256SUMS.txt",
    copyCommand: "Копировать команду",
    copied: "Скопировано",
    gatekeeperTitle: "Примечание о неподписанной сборке macOS",
    gatekeeperBody:
      "При ручной установке из DMG вместо скрипта выполните xattr -cr /Applications/Orbis.app или разрешите запуск в Системных настройках → Конфиденциальность и безопасность.",
    smartscreenTitle: "Примечание Windows SmartScreen",
    smartscreenBody:
      "Неподписанные сборки сообщества могут вызвать SmartScreen. После проверки SHA-256 нажмите Подробнее → Выполнить в любом случае.",
    releaseNotes: "Список изменений на GitHub",
  },
};
