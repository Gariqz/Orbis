import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";
import "./styles/macos-backdrop.css";

import { trackKeyboardLayout } from "./keyboardLayout";
import { hasCloudPublicConfig } from "./cloud/publicConfig";
import { isElectron, isTauri } from "./env";
import { startAppServices } from "./appInit";
import { AppRoot } from "./AppRoot";
import { whenLocaleReady } from "./i18n/runtime";
import { chunkLoadState } from "./lib/chunkReloadGuard";

function isStandaloneVoiceHudWindow(): boolean {
  if (typeof window === "undefined") return false;
  if ((window as Window & { __ORBIS_VOICE_HUD__?: boolean }).__ORBIS_VOICE_HUD__ === true) {
    return true;
  }
  const pathname = window.location?.pathname;
  const hash = window.location?.hash ?? "";
  return pathname === "/voice-hud" || hash === "#/voice-hud" || hash.startsWith("#/voice-hud?");
}

class VoiceHudErrorBoundary extends React.Component<
  { readonly children: React.ReactNode },
  { readonly hasError: boolean }
> {
  override state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override render() {
    return this.state.hasError ? null : this.props.children;
  }
}

const isStandaloneVoiceHud = isStandaloneVoiceHudWindow();

function forceTransparentHudBackground(): void {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  const body = document.body;
  if (html) {
    html.style.background = "transparent";
    html.style.backgroundColor = "transparent";
  }
  if (body) {
    body.style.background = "transparent";
    body.style.backgroundColor = "transparent";
  }
}

function renderStandaloneVoiceHud(): Promise<void> {
  forceTransparentHudBackground();
  return Promise.all([
    import("./i18n/I18nProvider"),
    import("./i18n/runtime"),
    import("./components/voice/OrbisVoiceHudPill"),
  ]).then(([{ I18nProvider }, { startI18n }, { OrbisVoiceHudPill }]) => {
    try {
      void startI18n();
    } catch {
      // Standalone HUD falls back to the default locale if i18n initialization fails.
    }
    const rootElement = document.getElementById("root");
    if (!rootElement) return;
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <I18nProvider>
          <VoiceHudErrorBoundary>
            <OrbisVoiceHudPill />
          </VoiceHudErrorBoundary>
        </I18nProvider>
      </React.StrictMode>,
    );
  });
}

function startNormalApp(): Promise<void> {
  const stopTrackingKeyboardLayout = trackKeyboardLayout();
  import.meta.hot?.dispose(stopTrackingKeyboardLayout);

  const router = startAppServices();

  const clerkPublishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;

  const app = <AppRoot router={router} />;

  // Split by runtime to keep Clerk out of local startup and clerk-js out of browser builds.
  const managedAuthShellModule =
    clerkPublishableKey && hasCloudPublicConfig()
      ? isElectron && !isTauri
        ? import("./components/clerk/ElectronManagedAuthShell")
        : import("./components/clerk/BrowserManagedAuthShell")
      : null;

  return Promise.all([
    managedAuthShellModule?.then((module) => module.default) ?? null,
    // Chained so settings have usually hydrated; English resolves without a chunk load.
    router.load().then(whenLocaleReady),
  ])
    .then(([ManagedAuthShell]) => {
      // Route chunk failures resolve router.load() and surface later through the error boundary.
      if (chunkLoadState.reloadScheduled) return;
      ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
        <React.StrictMode>
          {ManagedAuthShell && clerkPublishableKey ? (
            <ManagedAuthShell publishableKey={clerkPublishableKey}>{app}</ManagedAuthShell>
          ) : (
            app
          )}
        </React.StrictMode>,
      );
    })
    .catch((error: unknown) => {
      if (chunkLoadState.reloadScheduled) return;
      throw error;
    });
}

export const startup: Promise<void> = isStandaloneVoiceHud
  ? renderStandaloneVoiceHud()
  : startNormalApp();

if (
  !isStandaloneVoiceHud &&
  !isElectron &&
  !isTauri &&
  import.meta.env.PROD &&
  typeof window !== "undefined" &&
  typeof navigator !== "undefined" &&
  "serviceWorker" in navigator
) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
