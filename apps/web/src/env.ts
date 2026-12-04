// Preload installs desktopBridge before web code runs, so module-load detection is reliable.
export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;
export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
