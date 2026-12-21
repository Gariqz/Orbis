import { useAtomValue } from "@effect/atom-react";
import type { DesktopEnvironmentBootstrap } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { readDesktopSecondaryBootstraps } from "./desktopLocal";

const DESKTOP_LOCAL_BOOTSTRAP_POLL_MS = 2_000;

/**
 * The bridge exposes no change event, so this re-reads on an interval while
 * anything reads it; failed reads retain the latest successful snapshot, while
 * a successful empty read clears it. The reader returns the same array while
 * nothing changed, so an unchanged poll notifies no one.
 */
const desktopLocalBootstrapsAtom = Atom.make((get) => {
  let interval: ReturnType<typeof setInterval> | null = null;
  let trayHidden = false;
  const isHidden = () =>
    trayHidden || (typeof document !== "undefined" && document.visibilityState === "hidden");

  const stopPolling = () => {
    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }
  };

  const pollNow = () => get.setSelf(readDesktopSecondaryBootstraps());

  const startPolling = () => {
    if (isHidden() || interval !== null) return;
    interval = setInterval(pollNow, DESKTOP_LOCAL_BOOTSTRAP_POLL_MS);
  };

  const onVisibilityChange = () => {
    if (isHidden()) {
      stopPolling();
    } else {
      pollNow();
      startPolling();
    }
  };

  const onWindowHidden = () => {
    trayHidden = true;
    stopPolling();
  };

  const onWindowShown = () => {
    trayHidden = false;
    if (!isHidden()) {
      pollNow();
      startPolling();
    }
  };

  startPolling();
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("orbis:window-hidden", onWindowHidden);
    window.addEventListener("orbis:window-shown", onWindowShown);
  }

  get.addFinalizer(() => {
    stopPolling();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("orbis:window-hidden", onWindowHidden);
      window.removeEventListener("orbis:window-shown", onWindowShown);
    }
  });
  return readDesktopSecondaryBootstraps();
}).pipe(Atom.withLabel("desktop-local-bootstraps"));

export function useDesktopLocalBootstraps(): ReadonlyArray<DesktopEnvironmentBootstrap> {
  return useAtomValue(desktopLocalBootstrapsAtom);
}
