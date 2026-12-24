import type { Messages } from "./en";

export const ptBR: Messages = {
  layout: {
    defaultTitle: "Orbis",
    defaultDescription:
      "Orbis. Estação de trabalho local-first para agentes de código no macOS, Windows, web e celular.",
    socialImageAlt:
      "Estação Orbis executando agentes de código lado a lado em uma interface de vidro escuro.",
    homeLabel: "Início do Orbis",
    overview: "Visão geral",
    benchmarks: "Benchmarks",
    paper: "Artigo",
    docs: "Docs",
    download: "Baixar",
    researchPaper: "Artigo técnico",
    github: "GitHub",
    privacy: "Privacidade",
    terms: "Termos",
    security: "Segurança",
    language: "Idioma",
    toggleTheme: "Alternar tema de cores",
    lightMode: "Claro",
    darkMode: "Escuro",
    mitLicensed: "Licença MIT",
  },
  home: {
    title: "Orbis | Estação de Agentes de Código",
    description:
      "Orquestre Claude Code, Codex, Antigravity, OpenCode e Cursor em uma estação local-first.",
    eyebrow: "Estação local-first de agentes",
    heroTitle: "Uma estação para todo agente de código.",
    heroSub:
      "Traga suas próprias assinaturas. Planeje com segurança, construa em worktrees isolados e verifique cada mudança.",
    downloadForMac: "Baixar para macOS",
    downloadForWindows: "Baixar para Windows",
    downloadForLinux: "Baixar para Linux",
    downloadMobile: "iPhone, iPad e Android",
    readPaper: "Ler o artigo",
    copyCmdLabel: "Copiar comando de instalação",
    copiedLabel: "Copiado",
    stageTabs: [
      {
        id: "hero",
        label: "Estação",
        caption: "Múltiplos agentes, linha do tempo ao vivo e vidro sem atrasos.",
      },
      {
        id: "roles",
        label: "Papéis e Fluxos",
        caption: "Direcione turnos de Architect, Coder, Tester e Security.",
      },
      {
        id: "gates",
        label: "Verificação",
        caption: "Execute portões de tipos, testes, HTTP e pixel-diff.",
      },
      {
        id: "usage",
        label: "Telemetria",
        caption: "Acompanhe taxa de cache, custo por token e cota.",
      },
    ],
    capabilities: [
      {
        eyebrow: "Use sua própria assinatura",
        title: "Todos os provedores. Sem aprisionamento.",
        body: "Conecte Claude Code, Codex, Antigravity, OpenCode e Cursor com suas credenciais atuais. Alternância automática quando a cota acabar.",
      },
      {
        eyebrow: "Planejar, construir, verificar",
        title: "Planos rigorosos antes de editar.",
        body: "Inspecione no modo Plan somente leitura, aprove em worktrees Git isolados e imponha testes e portões visuais no servidor.",
      },
      {
        eyebrow: "Acesso de qualquer lugar",
        title: "Controle execuções pelo celular.",
        body: "Pareie iOS ou Android em dez segundos via QR ou aprove mudanças pelo Telegram, Discord, Slack e WhatsApp.",
      },
    ],
    voiceTitle: "Fale naturalmente. Entregue mais rápido.",
    voiceSub:
      "Palavra de ativação no dispositivo, respostas bilíngues em menos de um segundo e interrupção imediata sem chave de API.",
    voiceModes: ["Em espera (0 bytes enviados)", "Continuação sem as mãos", "Aprovação por voz"],
    benchTitle: "Medido, não estimado.",
    benchSub:
      "Benchmarks reproduzíveis no macOS e Windows medindo memória ociosa, inicialização a frio, latência de voz e tamanho do instalador.",
    paperCta: "Ler o artigo de benchmark",
    privacyTitle: "Privado antes de ser salvo.",
    privacySub:
      "Um firewall determinístico oculta OTPs, cartões e chaves de API localmente antes de gravar em disco, com registro diário.",
    privacyPoints: [
      "Zero bytes enviados em espera de voz",
      "Listas rígidas de contatos permitidos no chat",
      "Pausa e limpeza em um clique",
    ],
    installTitle: "Comece com um comando.",
    installSub:
      "Verifique SHA-256 automaticamente no macOS ou baixe o instalador leve em Tauri para Windows e Linux.",
  },
  download: {
    title: "Baixar Orbis | macOS, Windows, Linux e Celular",
    description:
      "Baixe versões oficiais do Orbis para macOS, Windows, Linux e Android, ou pareie seu iPhone via QR.",
    breadcrumb: "Baixar",
    heading: "Baixar Orbis",
    sub: "Camada nativa leve em Rust. Runtime Node integrado. Verificado com SHA-256.",
    recommended: "Recomendado para seu dispositivo",
    allPlatforms: "Todas as plataformas",
    macSection: "macOS",
    winSection: "Windows",
    linuxSection: "Linux",
    mobileSection: "iPhone, iPad e Android",
    checksumLabel: "Verificar com SHA256SUMS.txt",
    copyCommand: "Copiar comando",
    copied: "Copiado",
    gatekeeperTitle: "Aviso de compilação não assinada no macOS",
    gatekeeperBody:
      "Se instalar manualmente pelo DMG em vez do script, execute xattr -cr /Applications/Orbis.app ou permita em Ajustes do Sistema → Privacidade e Segurança.",
    smartscreenTitle: "Aviso do Windows SmartScreen",
    smartscreenBody:
      "Compilações comunitárias sem assinatura podem acionar o SmartScreen. Clique em Mais informações → Executar assim mesmo após conferir o SHA-256.",
    releaseNotes: "Notas de lançamento no GitHub",
  },
};
