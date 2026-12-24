import type { Messages } from "./en";

export const ko: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. macOS, Windows, 웹, 모바일을 위한 로컬 우선 코딩 에이전트 워크스테이션.",
    socialImageAlt:
      "다크 글래스 인터페이스에서 여러 코딩 에이전트를 나란히 실행하는 Orbis 워크스테이션.",
    homeLabel: "Orbis 홈",
    overview: "개요",
    benchmarks: "벤치마크",
    paper: "논문",
    docs: "문서",
    download: "다운로드",
    researchPaper: "연구 논문",
    github: "GitHub",
    privacy: "개인정보",
    terms: "이용약관",
    security: "보안",
    language: "언어",
    toggleTheme: "색상 테마 전환",
    lightMode: "라이트",
    darkMode: "다크",
    mitLicensed: "MIT 라이선스",
  },
  home: {
    title: "Orbis | 코딩 에이전트 워크스테이션",
    description:
      "Claude Code, Codex, Antigravity, OpenCode, Cursor를 하나의 로컬 우선 워크스테이션에서 통합 운영하세요.",
    eyebrow: "로컬 우선 에이전트 워크스테이션",
    heroTitle: "모든 코딩 에이전트를 한 곳에.",
    heroSub:
      "기존 구독을 그대로 사용하세요. 안전하게 계획하고, 격리된 워크트리에서 빌드하며, 모든 변경을 검증합니다.",
    downloadForMac: "macOS용 다운로드",
    downloadForWindows: "Windows용 다운로드",
    downloadForLinux: "Linux용 다운로드",
    downloadMobile: "iPhone, iPad 및 Android",
    readPaper: "논문 읽기",
    copyCmdLabel: "설치 명령어 복사",
    copiedLabel: "복사됨",
    stageTabs: [
      {
        id: "hero",
        label: "워크스테이션",
        caption: "다중 에이전트, 실시간 타임라인, 지연 없는 글래스 UI.",
      },
      {
        id: "roles",
        label: "역할 및 파이프라인",
        caption: "Architect, Coder, Tester, Security 턴을 유연하게 라우팅.",
      },
      {
        id: "gates",
        label: "검증 게이트",
        caption: "타입체크, 테스트, HTTP 및 픽셀 차이 게이트 실행.",
      },
      {
        id: "usage",
        label: "텔레메트리",
        caption: "캐시 적중률, 토큰 비용, 할당량을 한눈에 추적.",
      },
    ],
    capabilities: [
      {
        eyebrow: "기존 요금제 그대로",
        title: "모든 공급자. 종속성 제로.",
        body: "Claude Code, Codex, Antigravity, OpenCode, Cursor를 보유한 계정으로 연결하세요. 할당량 초과 시 자동으로 전환됩니다.",
      },
      {
        eyebrow: "계획, 빌드, 검증",
        title: "수정 전 엄격한 계획 확인.",
        body: "읽기 전용 Plan 모드에서 검토하고, 격리된 Git 워크트리로 승인하며, 서버 측 테스트와 시각 게이트를 강제합니다.",
      },
      {
        eyebrow: "어디서나 제어",
        title: "휴대폰에서 작업을 제어하세요.",
        body: "QR로 10초 만에 iOS 또는 Android를 연결하거나 Telegram, Discord, Slack, WhatsApp에서 변경 사항을 승인하세요.",
      },
    ],
    voiceTitle: "자연스럽게 말하고, 빠르게 배포하세요.",
    voiceSub:
      "온디바이스 호출어, 1초 미만의 이중 언어 음성 응답, API 키 없이 즉각적인 대화 끼어들기를 지원합니다.",
    voiceModes: ["대기 중 (0바이트 전송)", "핸즈프리 후속 질문", "음성 승인"],
    benchTitle: "추측이 아닌, 실측 데이터.",
    benchSub:
      "유휴 메모리, 콜드 런치, 음성 지연 시간, 설치 파일 크기를 측정하는 재현 가능한 macOS 및 Windows 벤치마크입니다.",
    paperCta: "벤치마크 논문 읽기",
    privacyTitle: "저장되기 전에 먼저 보호합니다.",
    privacySub:
      "결정적 방화벽이 디스크 기록 전 로컬에서 OTP, 카드 번호, API 키를 가려주며 일일 감사 로그를 제공합니다.",
    privacyPoints: [
      "음성 대기 중 외부 전송 0바이트",
      "채팅 컨텍스트 내 엄격한 연락처 허용 목록",
      "원클릭 일시 중지 및 완전 삭제",
    ],
    installTitle: "명령어 한 줄로 시작하세요.",
    installSub:
      "macOS에서는 SHA-256을 자동 검증하며, Windows 및 Linux용 경량 Tauri 설치 프로그램을 제공합니다.",
  },
  download: {
    title: "Orbis 다운로드 | macOS, Windows, Linux 및 모바일",
    description:
      "macOS, Windows, Linux, Android용 공식 Orbis 빌드를 다운로드하거나 QR로 iPhone을 연결하세요.",
    breadcrumb: "다운로드",
    heading: "Orbis 다운로드",
    sub: "가벼운 네이티브 Rust 셸. 내장 Node 런타임. SHA-256 무결성 검증.",
    recommended: "현재 기기에 권장됨",
    allPlatforms: "모든 플랫폼",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad 및 Android",
    checksumLabel: "SHA256SUMS.txt로 검증",
    copyCommand: "명령어 복사",
    copied: "복사됨",
    gatekeeperTitle: "서명되지 않은 macOS 빌드 안내",
    gatekeeperBody:
      "스크립트 대신 DMG로 수동 설치하는 경우 xattr -cr /Applications/Orbis.app을 실행하거나 시스템 설정 → 개인정보 보호 및 보안에서 허용하세요.",
    smartscreenTitle: "Windows SmartScreen 안내",
    smartscreenBody:
      "서명되지 않은 커뮤니티 빌드는 SmartScreen 경고가 뜰 수 있습니다. SHA-256 확인 후 추가 정보 → 실행을 클릭하세요.",
    releaseNotes: "GitHub 릴리스 노트",
  },
};
