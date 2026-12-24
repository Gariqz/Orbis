import type { Messages } from "./en";

export const id: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Workstation agen coding local-first untuk macOS, Windows, web, dan seluler.",
    socialImageAlt:
      "Workstation Orbis menjalankan agen coding berdampingan dalam antarmuka kaca gelap.",
    homeLabel: "Beranda Orbis",
    overview: "Ringkasan",
    benchmarks: "Tolok Ukur",
    paper: "Makalah",
    docs: "Dokumentasi",
    download: "Unduh",
    researchPaper: "Makalah riset",
    github: "GitHub",
    privacy: "Privasi",
    terms: "Ketentuan",
    security: "Keamanan",
    language: "Bahasa",
    toggleTheme: "Ganti tema warna",
    lightMode: "Terang",
    darkMode: "Gelap",
    mitLicensed: "Lisensi MIT",
  },
  home: {
    title: "Orbis | Workstation Agen Coding",
    description:
      "Jalankan Claude Code, Codex, Antigravity, OpenCode, dan Cursor dari satu workstation local-first.",
    eyebrow: "Workstation agen local-first",
    heroTitle: "Satu workstation untuk semua agen coding.",
    heroSub:
      "Pakai langganan Anda sendiri. Rencanakan dengan aman, bangun di worktree terisolasi, dan verifikasi setiap perubahan.",
    downloadForMac: "Unduh untuk macOS",
    downloadForWindows: "Unduh untuk Windows",
    downloadForLinux: "Unduh untuk Linux",
    downloadMobile: "iPhone, iPad & Android",
    readPaper: "Baca makalah",
    copyCmdLabel: "Salin perintah pasang",
    copiedLabel: "Tersalin",
    stageTabs: [
      {
        id: "hero",
        label: "Workstation",
        caption: "Banyak agen, linimasa langsung, dan antarmuka kaca mulus.",
      },
      {
        id: "roles",
        label: "Peran & Alur",
        caption: "Arahkan giliran Architect, Coder, Tester, dan Security.",
      },
      {
        id: "gates",
        label: "Verifikasi",
        caption: "Jalankan gate typecheck, tes, HTTP, dan pixel-diff.",
      },
      {
        id: "usage",
        label: "Telemetri",
        caption: "Pantau cache hit, biaya token, dan sisa kuota.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Pakai paket sendiri",
        title: "Semua penyedia. Tanpa ikatan vendor.",
        body: "Hubungkan Claude Code, Codex, Antigravity, OpenCode, dan Cursor dengan akun Anda sendiri. Beralih otomatis saat kuota habis.",
      },
      {
        eyebrow: "Rencana, bangun, verifikasi",
        title: "Rencana ketat sebelum kode diubah.",
        body: "Periksa dalam mode Plan baca-saja, setujui ke Git worktree terisolasi, dan jalankan gate tes serta visual di server.",
      },
      {
        eyebrow: "Akses di mana saja",
        title: "Kendalikan pekerjaan dari ponsel.",
        body: "Pasangkan iOS atau Android dalam sepuluh detik lewat QR, atau setujui perubahan lewat Telegram, Discord, Slack, dan WhatsApp.",
      },
    ],
    voiceTitle: "Bicara alami. Rilis lebih cepat.",
    voiceSub:
      "Kata pemicu lokal di perangkat, balasan suara dwibahasa di bawah satu detik, dan sela instan tanpa kunci API.",
    voiceModes: ["Siaga (0 byte dikirim)", "Lanjutan bebas genggam", "Persetujuan suara"],
    benchTitle: "Diukur, bukan ditebak.",
    benchSub:
      "Tolok ukur reproduktif macOS dan Windows yang mengukur memori diam, cold launch, latensi suara, dan ukuran installer.",
    paperCta: "Baca makalah tolok ukur",
    privacyTitle: "Privat sebelum apa pun tersimpan.",
    privacySub:
      "Firewall deterministik menyensor OTP, nomor kartu, dan kunci API secara lokal sebelum ditulis ke disk, lengkap dengan log audit harian.",
    privacyPoints: [
      "Nol byte diunggah saat suara siaga",
      "Daftar kontak terlarang mutlak di konteks obrolan",
      "Jeda dan hapus data sekali klik",
    ],
    installTitle: "Mulai dengan satu perintah.",
    installSub:
      "Verifikasi SHA-256 otomatis di macOS, atau unduh pemasang Tauri ringan untuk Windows dan Linux.",
  },
  download: {
    title: "Unduh Orbis | macOS, Windows, Linux & Seluler",
    description:
      "Unduh paket resmi Orbis untuk macOS, Windows, Linux, dan Android, atau pasangkan iPhone lewat QR.",
    breadcrumb: "Unduh",
    heading: "Unduh Orbis",
    sub: "Shell Rust native yang ringan. Runtime Node terpadu. Terverifikasi SHA-256.",
    recommended: "Disarankan untuk perangkat Anda",
    allPlatforms: "Semua platform",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad & Android",
    checksumLabel: "Verifikasi dengan SHA256SUMS.txt",
    copyCommand: "Salin perintah",
    copied: "Tersalin",
    gatekeeperTitle: "Catatan build macOS tanpa tanda tangan",
    gatekeeperBody:
      "Jika memasang manual dari DMG alih-alih skrip, jalankan xattr -cr /Applications/Orbis.app atau izinkan di Pengaturan Sistem → Privasi & Keamanan.",
    smartscreenTitle: "Catatan SmartScreen Windows",
    smartscreenBody:
      "Build komunitas tanpa tanda tangan dapat memicu SmartScreen. Klik Info selengkapnya → Tetap jalankan setelah memverifikasi SHA-256.",
    releaseNotes: "Catatan rilis di GitHub",
  },
};
