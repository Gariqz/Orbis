import React from "react";
import ReactDOM from "react-dom/client";

import "./index.css";

import { OrbisVoiceHudPill } from "./components/voice/OrbisVoiceHudPill";
import { I18nProvider } from "./i18n/I18nProvider";
import { startI18n } from "./i18n/runtime";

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

if (typeof document !== "undefined") {
  document.documentElement.style.background = "transparent";
  document.documentElement.style.backgroundColor = "transparent";
  if (document.body) {
    document.body.style.background = "transparent";
    document.body.style.backgroundColor = "transparent";
  }
}

try {
  void startI18n();
} catch {
  // Standalone HUD falls back to the default locale if i18n initialization fails.
}

const root = document.getElementById("root");
if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <I18nProvider>
        <VoiceHudErrorBoundary>
          <OrbisVoiceHudPill />
        </VoiceHudErrorBoundary>
      </I18nProvider>
    </React.StrictMode>,
  );
}
