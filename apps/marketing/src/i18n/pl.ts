import type { Messages } from "./en";

export const pl: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Stacja robocza local-first dla agentów kodujących na macOS, Windows, web i mobile.",
    socialImageAlt:
      "Stacja Orbis uruchamiająca agentów kodujących obok siebie w ciemnym szklanym interfejsie.",
    homeLabel: "Strona główna Orbis",
    overview: "Przegląd",
    benchmarks: "Benchmarki",
    paper: "Publikacja",
    docs: "Dokumentacja",
    download: "Pobierz",
    researchPaper: "Raport badawczy",
    github: "GitHub",
    privacy: "Prywatność",
    terms: "Warunki",
    security: "Bezpieczeństwo",
    language: "Język",
    toggleTheme: "Przełącz motyw kolorystyczny",
    lightMode: "Jasny",
    darkMode: "Ciemny",
    mitLicensed: "Licencja MIT",
  },
  home: {
    title: "Orbis | Stacja robocza dla agentów kodujących",
    description:
      "Orkiestruj Claude Code, Codex, Antigravity, OpenCode i Cursor z jednej stacji roboczej local-first.",
    eyebrow: "Stacja agentów local-first",
    heroTitle: "Jedna stacja dla każdego agenta.",
    heroSub:
      "Korzystaj z własnych subskrypcji. Planuj bezpiecznie, buduj w izolowanych worktree i weryfikuj każdą zmianę.",
    downloadForMac: "Pobierz dla macOS",
    downloadForWindows: "Pobierz dla Windows",
    downloadForLinux: "Pobierz dla Linux",
    downloadMobile: "iPhone, iPad i Android",
    readPaper: "Czytaj publikację",
    copyCmdLabel: "Kopiuj polecenie instalacji",
    copiedLabel: "Skopiowano",
    stageTabs: [
      {
        id: "hero",
        label: "Stacja",
        caption: "Wiele agentów, oś czasu na żywo i płynny interfejs.",
      },
      {
        id: "roles",
        label: "Role i potoki",
        caption: "Kieruj tury Architect, Coder, Tester i Security.",
      },
      {
        id: "gates",
        label: "Weryfikacja",
        caption: "Uruchamiaj bramki typecheck, testów, HTTP i pixel-diff.",
      },
      {
        id: "usage",
        label: "Telemetria",
        caption: "Śledź trafienia cache, koszt tokenów i limity.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Własna subskrypcja",
        title: "Każdy dostawca. Zero blokad.",
        body: "Podłącz Claude Code, Codex, Antigravity, OpenCode i Cursor własnymi danymi dostępowymi. Automatyczne przełączenie po wyczerpaniu limitu.",
      },
      {
        eyebrow: "Planuj, buduj, weryfikuj",
        title: "Ścisły plan przed każdą edycją.",
        body: "Przeglądaj w trybie Plan tylko do odczytu, zatwierdzaj do izolowanych worktree Git i wymuszaj testy oraz bramki wizualne po stronie serwera.",
      },
      {
        eyebrow: "Dostęp z każdego miejsca",
        title: "Steruj zadaniami z telefonu.",
        body: "Sparuj iOS lub Androida w dziesięć sekund kodem QR albo zatwierdzaj zmiany przez Telegram, Discord, Slack i WhatsApp.",
      },
    ],
    voiceTitle: "Mów naturalnie. Wdrażaj szybciej.",
    voiceSub:
      "Słowo wybudzające na urządzeniu, dwujęzyczne odpowiedzi głosowe poniżej sekundy i natychmiastowe przerywanie bez klucza API.",
    voiceModes: [
      "Czuwanie (0 bajtów wysłanych)",
      "Kontynuacja bez użycia rąk",
      "Zatwierdzanie głosem",
    ],
    benchTitle: "Zmierzone, nie zgadywane.",
    benchSub:
      "Powtarzalne benchmarki macOS i Windows mierzące pamięć w spoczynku, zimny start, opóźnienie głosu i rozmiar instalatora.",
    paperCta: "Przeczytaj raport z benchmarku",
    privacyTitle: "Prywatne zanim trafi na dysk.",
    privacySub:
      "Deterministyczna zapora lokalnie maskuje kody OTP, karty i klucze API przed zapisem na dysk, z dziennym rejestrem audytu.",
    privacyPoints: [
      "Zero bajtów wysyłanych w trybie czuwania głosowego",
      "Ścisłe listy dozwolonych kontaktów dla kontekstu czatu",
      "Wstrzymanie i wyczyszczenie jednym kliknięciem",
    ],
    installTitle: "Zacznij jednym poleceniem.",
    installSub:
      "Automatyczna weryfikacja SHA-256 na macOS lub lekki instalator Tauri dla Windows i Linux.",
  },
  download: {
    title: "Pobierz Orbis | macOS, Windows, Linux i Mobile",
    description:
      "Pobierz oficjalne wydania Orbis dla macOS, Windows, Linux i Androida lub sparuj iPhone'a kodem QR.",
    breadcrumb: "Pobierz",
    heading: "Pobierz Orbis",
    sub: "Lekka natywna powłoka Rust. Wbudowane środowisko Node. Zweryfikowane przez SHA-256.",
    recommended: "Zalecane dla Twojego urządzenia",
    allPlatforms: "Wszystkie platformy",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad i Android",
    checksumLabel: "Zweryfikuj za pomocą SHA256SUMS.txt",
    copyCommand: "Kopiuj polecenie",
    copied: "Skopiowano",
    gatekeeperTitle: "Informacja o niepodpisanej kompilacji macOS",
    gatekeeperBody:
      "Jeśli instalujesz ręcznie z DMG zamiast skryptu, uruchom xattr -cr /Applications/Orbis.app lub zezwól w Ustawieniach systemowych → Prywatność i ochrona.",
    smartscreenTitle: "Informacja Windows SmartScreen",
    smartscreenBody:
      "Niepodpisane wydania społecznościowe mogą wywołać SmartScreen. Kliknij Więcej informacji → Uruchom mimo to po sprawdzeniu SHA-256.",
    releaseNotes: "Informacje o wydaniu na GitHub",
  },
};
