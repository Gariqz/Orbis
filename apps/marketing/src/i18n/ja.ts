import type { Messages } from "./en";

export const ja: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis。macOS、Windows、Web、モバイル向けのローカルファーストなコーディングエージェントワークステーション。",
    socialImageAlt:
      "ダークグラスUIで複数のコーディングエージェントを並列実行するOrbisワークステーション。",
    homeLabel: "Orbis ホーム",
    overview: "概要",
    benchmarks: "ベンチマーク",
    paper: "論文",
    docs: "ドキュメント",
    download: "ダウンロード",
    researchPaper: "技術論文",
    github: "GitHub",
    privacy: "プライバシー",
    terms: "利用規約",
    security: "セキュリティ",
    language: "言語",
    toggleTheme: "カラーテーマを切り替え",
    lightMode: "ライト",
    darkMode: "ダーク",
    mitLicensed: "MIT ライセンス",
  },
  home: {
    title: "Orbis | コーディングエージェントワークステーション",
    description:
      "Claude Code、Codex、Antigravity、OpenCode、Cursor を1つのローカルファースト環境で統合管理。",
    eyebrow: "ローカルファースト・エージェント環境",
    heroTitle: "すべてのエージェントを1つの環境で。",
    heroSub:
      "既存のサブスクリプションをそのまま活用。安全な計画、分離された worktree での実装、確実な検証を一貫して行えます。",
    downloadForMac: "macOS 版をダウンロード",
    downloadForWindows: "Windows 版をダウンロード",
    downloadForLinux: "Linux 版をダウンロード",
    downloadMobile: "iPhone・iPad・Android",
    readPaper: "論文を読む",
    copyCmdLabel: "インストールコマンドをコピー",
    copiedLabel: "コピー済み",
    stageTabs: [
      {
        id: "hero",
        label: "ワークステーション",
        caption: "複数エージェント、ライブタイムライン、低遅延グラスUI。",
      },
      {
        id: "roles",
        label: "ロールとパイプライン",
        caption: "Architect、Coder、Tester、Security の役割をルーティング。",
      },
      {
        id: "gates",
        label: "検証ゲート",
        caption: "型チェック、テスト、HTTP、ピクセル差分ゲートを実行。",
      },
      {
        id: "usage",
        label: "テレメトリ",
        caption: "キャッシュヒット率、トークンコスト、クォータを可視化。",
      },
    ],
    capabilities: [
      {
        eyebrow: "既存プランを持ち込み",
        title: "あらゆるプロバイダーを制限なく。",
        body: "Claude Code、Codex、Antigravity、OpenCode、Cursor を手持ちの認証情報で接続。クォータ到達時は自動でフェイルオーバーします。",
      },
      {
        eyebrow: "計画・実装・検証",
        title: "編集前の厳格なプラン確認。",
        body: "読み取り専用 Plan モードで確認し、分離された Git worktree で承認・実装。サーバー側のテストと視覚ゲートで品質を守ります。",
      },
      {
        eyebrow: "どこからでも操作",
        title: "スマートフォンから実行を制御。",
        body: "QRコードで iOS や Android を10秒で接続。Telegram、Discord、Slack、WhatsApp からも変更を承認できます。",
      },
    ],
    voiceTitle: "自然に話す。速く届ける。",
    voiceSub:
      "端末内ウェイクワード、1秒未満のバイリンガル音声応答、APIキー不要の即時バージインに対応。",
    voiceModes: ["待機中（送信 0 バイト）", "ハンズフリー追従", "音声による承認"],
    benchTitle: "推測ではなく、実測値で。",
    benchSub:
      "アイドル時メモリ、コールド起動、音声レイテンシ、インストーラ容量を検証する再現可能なmacOS・Windowsベンチマーク。",
    paperCta: "ベンチマーク論文を読む",
    privacyTitle: "保存される前に、ローカルで保護。",
    privacySub:
      "決定論的ファイアウォールがディスク書き込み前に OTP・カード番号・APIキーをローカルでマスクし、日次監査ログを残します。",
    privacyPoints: [
      "音声待機中のアップロードは 0 バイト",
      "チャット文脈に対する厳格な連絡先許可リスト",
      "ワンクリックの一時停止と完全消去",
    ],
    installTitle: "1コマンドですぐに開始。",
    installSub:
      "macOS では SHA-256 を自動検証。Windows と Linux 向けには軽量な Tauri インストーラーを用意しています。",
  },
  download: {
    title: "Orbis をダウンロード | macOS・Windows・Linux・モバイル",
    description:
      "macOS、Windows、Linux、Android 向けの公式 Orbis ビルドをダウンロード、または QR で iPhone を接続します。",
    breadcrumb: "ダウンロード",
    heading: "Orbis をダウンロード",
    sub: "軽量なネイティブ Rust シェル。Node ランタイム同梱。SHA-256 検証済み。",
    recommended: "お使いのデバイス向け推奨版",
    allPlatforms: "すべてのプラットフォーム",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone・iPad・Android",
    checksumLabel: "SHA256SUMS.txt で検証",
    copyCommand: "コマンドをコピー",
    copied: "コピー済み",
    gatekeeperTitle: "未署名 macOS ビルドに関する注意",
    gatekeeperBody:
      "スクリプトを使わず DMG から手動でインストールする場合は、xattr -cr /Applications/Orbis.app を実行するか「システム設定 → プライバシーとセキュリティ」で許可してください。",
    smartscreenTitle: "Windows SmartScreen に関する注意",
    smartscreenBody:
      "未署名のコミュニティビルドでは SmartScreen が表示される場合があります。SHA-256 を確認後、「詳細情報 → 実行」をクリックしてください。",
    releaseNotes: "GitHub のリリースノート",
  },
};
