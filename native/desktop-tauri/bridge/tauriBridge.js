(() => {
  if (typeof window === "undefined" || window.desktopBridge) return;

  const init = window.__T3_TAURI_INIT__ || {};
  const tauri = window.__TAURI__;
  const tauriInternals = window.__TAURI_INTERNALS__;

  function invoke(cmd, args) {
    if (tauri && tauri.core && typeof tauri.core.invoke === "function") {
      return tauri.core.invoke(cmd, args);
    }
    if (tauriInternals && typeof tauriInternals.invoke === "function") {
      return tauriInternals.invoke(cmd, args);
    }
    return Promise.reject(new Error("Tauri invoke API unavailable"));
  }

  function listenEvent(eventName, handler) {
    if (tauri && tauri.event && typeof tauri.event.listen === "function") {
      let unlisten = null;
      let active = true;
      tauri.event
        .listen(eventName, (event) => {
          if (active) handler(event.payload);
        })
        .then((fn) => {
          if (!active) {
            fn();
          } else {
            unlisten = fn;
          }
        })
        .catch(() => {});
      return () => {
        active = false;
        if (unlisten) unlisten();
      };
    }

    const listeners = (window.__T3_TAURI_EVENTS__ = window.__T3_TAURI_EVENTS__ || {});
    const set = (listeners[eventName] = listeners[eventName] || new Set());
    set.add(handler);
    return () => set.delete(handler);
  }

  const noopUnsubscribe = () => () => {};

  let localEnvironmentEnabled =
    typeof init.localEnvironmentEnabled === "boolean" ? init.localEnvironmentEnabled : true;
  let windowFullscreen = Boolean(init.windowFullscreen);
  let windowZoomFactor =
    typeof init.windowZoomFactor === "number" && Number.isFinite(init.windowZoomFactor)
      ? init.windowZoomFactor
      : 1;
  let bootstraps = Array.isArray(init.bootstraps) ? init.bootstraps : [];
  const webLinkListeners = new Set();
  const openUpdateModalListeners = new Set();
  let pendingOpenUpdateModal = false;

  function notifyWebLinkListeners(url) {
    if (typeof url !== "string" || !url) return;
    for (const listener of webLinkListeners) {
      try {
        listener(url);
      } catch {}
    }
  }

  listenEvent("t3:fullscreen-changed", (nextFullscreen) => {
    windowFullscreen = Boolean(nextFullscreen);
  });

  listenEvent("t3:zoom-changed", (nextZoom) => {
    if (typeof nextZoom === "number" && Number.isFinite(nextZoom)) {
      windowZoomFactor = nextZoom;
    }
  });

  listenEvent("t3:web-link", (url) => {
    notifyWebLinkListeners(url);
  });

  listenEvent("t3:bootstraps-changed", (nextBootstraps) => {
    if (Array.isArray(nextBootstraps)) {
      bootstraps = nextBootstraps;
    }
  });

  listenEvent("orbis:native-drag-drop", (payload) => {
    if (payload && typeof payload === "object") {
      window.dispatchEvent(new CustomEvent("orbis:native-drag-drop", { detail: payload }));
    }
  });

  listenEvent("orbis:open-update-modal", () => {
    if (openUpdateModalListeners.size === 0) {
      pendingOpenUpdateModal = true;
      return;
    }
    for (const listener of openUpdateModalListeners) {
      try {
        listener();
      } catch {}
    }
  });

  listenEvent("orbis:quick-command", () => {
    window.dispatchEvent(new CustomEvent("orbis:quick-command"));
  });

  // Match Electron's macOS traffic-light top-left clearance inset before first paint.
  if (init.clientPlatform === "darwin") {
    document.documentElement.style.setProperty("--desktop-window-controls-inset", "90px");
  }

  if (typeof init.initialRoute === "string" && init.initialRoute.startsWith("/")) {
    window.location.hash = `#${init.initialRoute}`;
  }

  function base64ToUint8Array(base64) {
    if (!base64) return new Uint8Array(0);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  const disabledUpdateState = {
    enabled: false,
    status: "disabled",
    channel: "latest",
    currentVersion: init.appVersion || "0.1.13",
    hostArch: init.arch || "arm64",
    appArch: init.arch || "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    releaseNotes: [],
    releaseNotesMarkdown: null,
    omittedReleaseCount: 0,
    downloadPercent: null,
    assetSizeBytes: null,
    downloadedBytes: null,
    checksumStatus: null,
    skippedVersion: null,
    snoozedUntil: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };

  window.desktopBridge = {
    getAppBranding: () => init.appBranding || null,
    getDatabaseMigrationProgress: () => invoke("get_database_migration_progress"),
    getRelayTelemetryEnabled: () => false,
    getPathForFile: (file) => (file && typeof file.path === "string" ? file.path : ""),
    getClientPlatform: () => init.clientPlatform || "darwin",
    restartAudioService: async () => false,
    setNotificationBadge: (badge) =>
      invoke("set_notification_badge", { count: Number(badge?.count || 0) }),
    onNotificationBadgeClear: noopUnsubscribe,
    onTrackpadScrollBegin: noopUnsubscribe,
    onTrackpadScrollEnd: noopUnsubscribe,
    revealWindow: () => invoke("reveal_window"),
    getSystemLocale: () => init.systemLocale || "en-US",
    getPreferredSystemLanguages: () =>
      Array.isArray(init.preferredSystemLanguages) ? init.preferredSystemLanguages : ["en-US"],
    getPrimaryPasteEnabled: () => false,
    getLocalEnvironmentBootstraps: () => bootstraps,
    getLocalEnvironmentEnabled: () => localEnvironmentEnabled,
    setLocalEnvironmentEnabled: async (enabled) => {
      localEnvironmentEnabled = Boolean(enabled);
      await invoke("set_local_environment_enabled", { enabled: localEnvironmentEnabled });
    },
    getHostEnvironmentId: () => invoke("get_host_environment_id"),
    getLocalEnvironmentBearerToken: () => invoke("get_local_environment_bearer_token"),
    getClientSettings: () => invoke("get_client_settings"),
    setClientSettings: (settings) => invoke("set_client_settings", { settings }),
    getConnectionCatalog: () => invoke("get_connection_catalog"),
    setConnectionCatalog: (catalog, sshTunnelClaim) =>
      invoke("set_connection_catalog", {
        input: sshTunnelClaim ? { catalog, sshTunnelClaim } : catalog,
      }),
    discoverSshHosts: async () => [],
    resolveSshHost: async () => {
      throw new Error("SSH host resolution is not implemented in Tauri MVP.");
    },
    requestSnapShotPermissions: async () => {},
    getSnapShotState: async () => ({
      mode: "unavailable",
      shortcut: "Alt+Shift+S",
      shortcutRegistered: false,
      shortcutMessage: null,
      message: null,
    }),
    setupSnapShot: async () => {},
    previewSnapShotConfig: async () => null,
    applySnapShotConfig: async () => ({ backupPath: null, warning: null }),
    checkSnapShotShortcut: async () => ({ available: false, message: null }),
    setSnapShotShortcutSuppressed: async () => {},
    listPendingSnapShots: async () => [],
    readSnapShot: async () => {
      throw new Error("SnapShot is unavailable in Tauri MVP.");
    },
    setSnapShotAnimationDestination: async () => {},
    dismissSnapShotAnimation: async () => {},
    acknowledgeSnapShot: async () => {},
    ensureSshEnvironment: async () => {
      throw new Error("SSH environment forwarding is unavailable in Tauri MVP.");
    },
    releaseSshTunnelClaim: async () => {},
    disconnectSshEnvironment: async () => {},
    fetchSshEnvironmentDescriptor: async () => {
      throw new Error("SSH environment fetch is unavailable in Tauri MVP.");
    },
    bootstrapSshBearerSession: async () => {
      throw new Error("SSH bearer session is unavailable in Tauri MVP.");
    },
    fetchSshSessionState: async () => {
      throw new Error("SSH session state is unavailable in Tauri MVP.");
    },
    onSshPasswordPrompt: noopUnsubscribe,
    onSshPasswordPromptSettled: noopUnsubscribe,
    resolveSshPasswordPrompt: async () => {},
    getServerExposureState: () => invoke("get_server_exposure_state"),
    setServerExposureMode: (mode) => invoke("set_server_exposure_mode", { mode }),
    setTailscaleServeEnabled: (input) =>
      invoke("set_tailscale_serve_enabled", {
        enabled: Boolean(input?.enabled),
        port: input?.port ?? null,
      }),
    getAdvertisedEndpoints: () => invoke("get_advertised_endpoints"),
    getWslState: async () => ({
      enabled: false,
      distro: null,
      available: false,
      wslOnly: false,
      distros: [],
      preflightError: null,
    }),
    setWslBackendEnabled: async () => ({
      enabled: false,
      distro: null,
      available: false,
      wslOnly: false,
      distros: [],
      preflightError: null,
    }),
    setWslDistro: async () => ({
      enabled: false,
      distro: null,
      available: false,
      wslOnly: false,
      distros: [],
      preflightError: null,
    }),
    setWslOnly: async () => ({
      enabled: false,
      distro: null,
      available: false,
      wslOnly: false,
      distros: [],
      preflightError: null,
    }),
    pickFolder: (options) => invoke("pick_folder", { options: options || null }),
    toLocalBackendPath: async () => null,
    pickProjectFavicon: (initialPath) =>
      invoke("pick_project_favicon", { initialPath: initialPath || null }),
    pickThemeFiles: () => invoke("pick_theme_files"),
    setTheme: (theme) => invoke("set_theme", { theme }),
    showContextMenu: async () => null,
    receiveProviderAuthCallback: async () => {
      throw new Error("Provider OAuth callback server is unavailable in Tauri MVP.");
    },
    cancelProviderAuthCallback: async () => {},
    sendNativeNotification: (payload, maybeBody) => {
      const isObject = payload && typeof payload === "object" && !Array.isArray(payload);
      const title = isObject ? String(payload.title ?? "") : String(payload ?? "");
      const body = isObject ? String(payload.body ?? "") : String(maybeBody ?? "");
      const actions =
        isObject && payload.actions && typeof payload.actions === "object"
          ? payload.actions
          : isObject && (payload.approveUrl != null || payload.denyUrl != null)
            ? {
                approveUrl: payload.approveUrl == null ? null : String(payload.approveUrl),
                denyUrl: payload.denyUrl == null ? null : String(payload.denyUrl),
              }
            : null;
      return invoke("send_native_notification", { title, body, actions });
    },
    openExternal: (url) => invoke("open_external", { url }),
    readMedia: async (url) => {
      const result = await invoke("read_media", { url });
      if (!result) return null;
      return {
        status: result.status,
        mimeType: result.mimeType,
        data: base64ToUint8Array(result.dataBase64),
      };
    },
    readDroppedFileBytes: (dropId, filePath) =>
      invoke("read_dropped_file_bytes", {
        dropId: String(dropId ?? ""),
        filePath: String(filePath ?? ""),
      }),
    uploadDroppedFile: (input) =>
      invoke("upload_dropped_file", {
        dropId: String(input?.dropId ?? ""),
        filePath: String(input?.filePath ?? ""),
        uploadUrl: String(input?.uploadUrl ?? ""),
        method: input?.method == null ? null : String(input.method),
        headers:
          input?.headers && typeof input.headers === "object" && !Array.isArray(input.headers)
            ? input.headers
            : null,
      }),
    openSystemSettings: (pane) => invoke("open_system_settings", { pane }),
    checkSystemPermission: async () => false,
    getOsControlStatus: () => invoke("get_os_control_status"),
    openOsPermissionPane: (pane) => invoke("open_os_permission_pane", { pane: String(pane ?? "") }),
    abortOsControl: () => invoke("abort_os_control"),
    probeRemoteEditors: async () => [],
    pasteAsText: async () => {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
          const text = await navigator.clipboard.readText();
          if (typeof text === "string" && text.length > 0) {
            const target = document.activeElement || document.body;
            const dt = typeof DataTransfer === "function" ? new DataTransfer() : null;
            if (dt && typeof ClipboardEvent === "function") {
              dt.setData("text/plain", text);
              const pasteEvent = new ClipboardEvent("paste", {
                clipboardData: dt,
                bubbles: true,
                cancelable: true,
              });
              if (!target.dispatchEvent(pasteEvent)) return;
            }
            if (typeof document.execCommand === "function") {
              document.execCommand("insertText", false, text);
            }
            return;
          }
        }
      } catch {}
      try {
        if (typeof document.execCommand === "function") {
          document.execCommand("paste");
        }
      } catch {}
    },
    onMenuAction: (listener) => listenEvent("t3:menu-action", listener),
    getVoiceSettings: () => invoke("get_voice_settings"),
    setVoiceSettings: (input) =>
      invoke("set_voice_settings", {
        mode: input?.mode ?? null,
        hotkey: input?.hotkey ?? null,
      }),
    triggerVoiceCapture: (source) =>
      invoke("trigger_voice_capture", {
        source: typeof source === "string" && source.trim() ? source.trim() : null,
      }),
    onVoiceCaptureTrigger: (listener) =>
      typeof listener === "function"
        ? listenEvent("orbis:voice-capture-trigger", listener)
        : noopUnsubscribe(),
    onSnapShotEvent: noopUnsubscribe,
    onQuitShortcut: (listener) => listenEvent("t3:quit-shortcut", listener),
    requestQuit: () => invoke("request_quit"),
    getWindowFullscreenState: () => windowFullscreen,
    onWindowFullscreenStateChange: (listener) => listenEvent("t3:fullscreen-changed", listener),
    getWindowZoomFactor: () => windowZoomFactor,
    setWindowZoomFactor: (factor) => invoke("set_window_zoom_factor", { factor }),
    getUpdateState: async () => invoke("get_update_state").catch(() => disabledUpdateState),
    setUpdateChannel: (channel) => invoke("set_update_channel", { channel: String(channel ?? "") }),
    checkForUpdate: async () => {
      try {
        const state = await invoke("check_for_update");
        return { checked: state.status !== "error", state };
      } catch {
        return { checked: false, state: disabledUpdateState };
      }
    },
    downloadUpdate: async () => {
      try {
        return await invoke("download_update");
      } catch {
        const state = await invoke("get_update_state").catch(() => disabledUpdateState);
        return { accepted: false, completed: false, state };
      }
    },
    installUpdate: async (expectedVersion) => {
      try {
        return await invoke("install_update", {
          expectedVersion: expectedVersion ?? null,
        });
      } catch {
        const state = await invoke("get_update_state").catch(() => disabledUpdateState);
        return { accepted: false, completed: false, state };
      }
    },
    onUpdateState: (listener) => listenEvent("orbis:update-state", listener),
    downloadAndInstallUpdate: async () => {
      try {
        return await invoke("download_and_install_update");
      } catch {
        const state = await invoke("get_update_state").catch(() => disabledUpdateState);
        return { accepted: false, completed: false, state };
      }
    },
    skipUpdateVersion: async (version) => {
      try {
        return await invoke("skip_update_version", {
          version: String(version ?? ""),
        });
      } catch {
        return await invoke("get_update_state").catch(() => disabledUpdateState);
      }
    },
    snoozeUpdate: async (hours) => {
      try {
        return await invoke("snooze_update", {
          hours:
            typeof hours === "number" && Number.isFinite(hours)
              ? Math.max(0, Math.floor(hours))
              : null,
        });
      } catch {
        return await invoke("get_update_state").catch(() => disabledUpdateState);
      }
    },
    onOpenUpdateModal: (listener) => {
      if (typeof listener !== "function") return () => {};
      openUpdateModalListeners.add(listener);
      if (pendingOpenUpdateModal) {
        pendingOpenUpdateModal = false;
        queueMicrotask(() => {
          if (openUpdateModalListeners.has(listener)) {
            try {
              listener();
            } catch {}
          }
        });
      }
      return () => {
        openUpdateModalListeners.delete(listener);
      };
    },
    cliCommand: {
      getState: async () => ({
        supported: false,
        installedPath: null,
        onPath: false,
        launcherPath: null,
      }),
      install: async () => ({
        supported: false,
        installedPath: null,
        onPath: false,
        launcherPath: null,
      }),
      uninstall: async () => ({
        supported: false,
        installedPath: null,
        onPath: false,
        launcherPath: null,
      }),
      addToPath: async () => ({
        supported: false,
        installedPath: null,
        onPath: false,
        launcherPath: null,
      }),
    },
    webLinks: {
      setReady: async (ready = true) => {
        if (!ready) return;
        const pending = await invoke("web_links_set_ready");
        if (Array.isArray(pending)) {
          pending.forEach((url) => notifyWebLinkListeners(url));
        }
      },
      onOpen: (listener) => {
        if (typeof listener !== "function") return () => {};
        webLinkListeners.add(listener);
        return () => {
          webLinkListeners.delete(listener);
        };
      },
    },
    appActivation: {
      setReady: async () => {},
      complete: async () => {},
      onRequest: noopUnsubscribe,
    },
    // `preview` is intentionally omitted so `isPreviewSupportedInRuntime()` stays false.
  };

  window.__ORBIS_TAURI_PREVIEW__ = {
    open: (tabId, url, title) =>
      invoke("open_preview_window", {
        tabId: String(tabId ?? ""),
        url: String(url ?? ""),
        title: title == null ? null : String(title),
      }),
    navigate: (tabId, url) =>
      invoke("navigate_preview_window", {
        tabId: String(tabId ?? ""),
        url: String(url ?? ""),
      }),
    reload: (tabId) =>
      invoke("reload_preview_window", {
        tabId: String(tabId ?? ""),
      }),
    close: (tabId) =>
      invoke("close_preview_window", {
        tabId: String(tabId ?? ""),
      }),
    list: () => invoke("list_preview_windows"),
    getDiagnostics: (tabId) =>
      invoke("get_preview_diagnostics", {
        tabId: String(tabId ?? ""),
      }),
    clearDiagnostics: (tabId) =>
      invoke("clear_preview_diagnostics", {
        tabId: String(tabId ?? ""),
      }),
    startElementPick: (tabId) =>
      invoke("start_preview_element_pick", {
        tabId: String(tabId ?? ""),
      }),
    cancelElementPick: (tabId) =>
      invoke("cancel_preview_element_pick", {
        tabId: String(tabId ?? ""),
      }),
    onElementPicked: (listener) => listenEvent("orbis:preview-element-picked", listener),
    onElementPickCancelled: (listener) =>
      listenEvent("orbis:preview-element-pick-cancelled", listener),
  };

  window.__ORBIS_TAURI_POWER__ = {
    getPowerSettings: () => invoke("get_desktop_power_settings"),
    setTraySleepMode: (mode) =>
      invoke("set_tray_sleep_mode", {
        mode: String(mode ?? "pause"),
      }),
    setLaunchAtLogin: (enabled) =>
      invoke("set_launch_at_login", {
        enabled: Boolean(enabled),
      }),
    setTrayAutomationSummary: (label) =>
      invoke("set_tray_automation_summary", {
        label: String(label ?? ""),
      }),
  };

  function shouldIgnoreDragTarget(target) {
    if (!(target instanceof Element)) return true;
    return Boolean(
      target.closest(
        'button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="tab"], [contenteditable="true"], [data-drag-region-clipped-no-drag], .no-drag',
      ),
    );
  }

  window.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest(".drag-region")) return;
    if (shouldIgnoreDragTarget(event.target)) return;
    invoke("start_window_drag").catch(() => {});
  });

  window.addEventListener("dblclick", (event) => {
    if (event.button !== 0) return;
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest(".drag-region")) return;
    if (shouldIgnoreDragTarget(event.target)) return;
    invoke("toggle_window_maximize").catch(() => {});
  });
})();
