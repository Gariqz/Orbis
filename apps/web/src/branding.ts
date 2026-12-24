import type { DesktopAppBranding } from "@t3tools/contracts";
import {
  formatAppDisplayName,
  resolveHostedAppChannelLabel,
  resolveWebAppStageLabel,
} from "./branding.logic";

function readInjectedDesktopAppBranding(): DesktopAppBranding | null {
  if (typeof window === "undefined") {
    return null;
  }

  return window.desktopBridge?.getAppBranding() ?? null;
}

const injectedDesktopAppBranding = readInjectedDesktopAppBranding();
const hostedAppChannel = import.meta.env.VITE_HOSTED_APP_CHANNEL?.trim().toLowerCase();

export const HOSTED_APP_CHANNEL =
  hostedAppChannel === "latest" || hostedAppChannel === "nightly" ? hostedAppChannel : null;
export const HOSTED_APP_CHANNEL_LABEL = resolveHostedAppChannelLabel(HOSTED_APP_CHANNEL);
export const APP_BASE_NAME = injectedDesktopAppBranding?.baseName ?? "Orbis";
export const APP_STAGE_LABEL =
  injectedDesktopAppBranding?.stageLabel ??
  resolveWebAppStageLabel({
    hostedAppChannel: HOSTED_APP_CHANNEL,
    development: import.meta.env.DEV,
  });
export const APP_DISPLAY_NAME =
  injectedDesktopAppBranding?.displayName ??
  formatAppDisplayName({ baseName: APP_BASE_NAME, stageLabel: APP_STAGE_LABEL });
interface TauriInitWindow extends Window {
  __T3_TAURI_INIT__?: {
    readonly appVersion?: unknown;
  };
}

export function resolveAppVersion(
  win: Pick<TauriInitWindow, "__T3_TAURI_INIT__"> | undefined = typeof window === "undefined"
    ? undefined
    : (window as TauriInitWindow),
  envVersion: string | undefined = import.meta.env.APP_VERSION,
): string {
  const tauriVersion = win?.__T3_TAURI_INIT__?.appVersion;
  if (typeof tauriVersion === "string") {
    const trimmed = tauriVersion.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return envVersion?.trim() || "0.0.0";
}

export const APP_VERSION = resolveAppVersion();
export const DESKTOP_DOWNLOAD_URL = "https://github.com/Gariqz/Orbis/releases";
// Points to the latest Orbis release page for mobile app and Android APK downloads.
export const MOBILE_APP_URL = "https://github.com/Gariqz/Orbis/releases/latest";
