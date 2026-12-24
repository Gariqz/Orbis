import type { DesktopVoiceHudAction, DesktopVoiceHudState } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { Maximize2Icon, VolumeXIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { OrbisVoiceOrb } from "./OrbisVoiceOrb";

const INITIAL_HUD_STATE: DesktopVoiceHudState = {
  visible: false,
  phase: "off",
  rmsLevel: 0,
  userSubtitle: "",
  assistantSubtitle: "",
  toolPills: [],
  followUpRemainingMs: 0,
  muted: false,
  errorMessage: null,
};

interface HudSnapshot {
  readonly hud: DesktopVoiceHudState;
  readonly followUpTotalMs: number;
}

function nextHudSnapshot(prev: HudSnapshot, next: DesktopVoiceHudState): HudSnapshot {
  if (next.phase !== "follow_up" || next.followUpRemainingMs <= 0) {
    return { hud: next, followUpTotalMs: 0 };
  }
  const enteringFollowUp = prev.hud.phase !== "follow_up";
  const nextTotal =
    enteringFollowUp || next.followUpRemainingMs > prev.followUpTotalMs
      ? Math.max(next.followUpRemainingMs, 1)
      : prev.followUpTotalMs;
  return { hud: next, followUpTotalMs: nextTotal };
}

export function OrbisVoiceHudPill() {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<HudSnapshot>({
    hud: INITIAL_HUD_STATE,
    followUpTotalMs: 0,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the transparent desktop HUD window free of opaque document background fills while mounted
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlBackground = html.style.background;
    const prevHtmlBackgroundColor = html.style.backgroundColor;
    const prevBodyBackground = body.style.background;
    const prevBodyBackgroundColor = body.style.backgroundColor;
    html.style.background = "transparent";
    html.style.backgroundColor = "transparent";
    body.style.background = "transparent";
    body.style.backgroundColor = "transparent";
    return () => {
      html.style.background = prevHtmlBackground;
      html.style.backgroundColor = prevHtmlBackgroundColor;
      body.style.background = prevBodyBackground;
      body.style.backgroundColor = prevBodyBackgroundColor;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates and subscribes to live desktop HUD state updates from desktopBridge
  useEffect(() => {
    let active = true;
    const bridge = window.desktopBridge;
    if (!bridge) return;

    void bridge.getVoiceHudState?.().then((initial) => {
      if (active && initial) {
        setSnapshot((prev) => nextHudSnapshot(prev, initial));
      }
    });

    const unsubscribe = bridge.onVoiceHudState?.((nextState) => {
      if (active) {
        setSnapshot((prev) => nextHudSnapshot(prev, nextState));
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const hud = snapshot.hud;
  const clampedRms = Number.isFinite(hud.rmsLevel) ? Math.min(1, Math.max(0, hud.rmsLevel)) : 0;
  const trimmedUserSubtitle = hud.userSubtitle.trim();
  const trimmedInterimSubtitle = hud.interimSubtitle?.trim() ?? "";
  const trimmedAssistantSubtitle = hud.assistantSubtitle.trim();
  const trimmedError = hud.errorMessage?.trim() ?? "";
  const pendingApproval = hud.pendingApproval ?? null;
  const activeThread = hud.activeThread ?? null;

  const isBusyPhase = hud.phase === "speaking" || hud.phase === "thinking";
  const followUpProgress =
    hud.phase === "follow_up" && hud.followUpRemainingMs > 0 && snapshot.followUpTotalMs > 0
      ? Math.min(1, Math.max(0, hud.followUpRemainingMs / snapshot.followUpTotalMs))
      : null;

  const activeToolPill =
    hud.toolPills.find((pill) => pill.status === "running") ??
    hud.toolPills[hud.toolPills.length - 1] ??
    null;
  const activeToolLabel = activeToolPill?.label.trim() ?? "";

  const hasThreadToolPill = hud.toolPills.some((pill) =>
    /thread|agent|project|orbis ai/i.test(pill.label),
  );
  const hasErrorAction =
    hud.phase === "error" || hud.toolPills.some((pill) => pill.status === "error");

  const statusText =
    hud.phase === "thinking" ? (
      <T>Thinking…</T>
    ) : hud.phase === "speaking" ? (
      <T>Speaking…</T>
    ) : hud.phase === "follow_up" ? (
      <T>Listening for follow-up…</T>
    ) : hud.phase === "armed" || hud.phase === "capturing" ? (
      <T>Listening…</T>
    ) : hud.phase === "muted" ? (
      <T>Muted</T>
    ) : hud.phase === "error" ? (
      <T>Voice unavailable</T>
    ) : null;

  const hasTextBlock =
    trimmedError.length > 0 ||
    pendingApproval !== null ||
    activeThread !== null ||
    trimmedAssistantSubtitle.length > 0 ||
    trimmedUserSubtitle.length > 0 ||
    trimmedInterimSubtitle.length > 0 ||
    activeToolLabel.length > 0 ||
    statusText !== null;

  const sendAction = (action: DesktopVoiceHudAction) => {
    void window.desktopBridge?.sendVoiceHudAction?.(action);
  };

  const handleOrbClick = () => {
    if (!hud.visible) return;
    if (isBusyPhase) {
      sendAction("barge_in");
      return;
    }
    if (hasErrorAction) {
      sendAction("expand");
      return;
    }
    sendAction("dismiss");
  };

  const orbAriaLabel = isBusyPhase
    ? gt`Interrupt Orbis`
    : hasErrorAction
      ? gt`Expand Orbis Live`
      : gt`Dismiss Orbis HUD`;

  const microButtonClass =
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- borderless transparent micro-buttons need drop-shadow contrast over arbitrary wallpapers
    "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/75 transition-opacity hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60 [filter:drop-shadow(0_1px_5px_rgba(0,0,0,0.92))]";

  const floatingTextShadow =
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- borderless floating text requires multi-layer text-shadow for legibility on light and dark surfaces
    "[text-shadow:0_1px_12px_rgba(0,0,0,0.92),0_0_3px_rgba(0,0,0,0.98)]";

  const floatingActionClass =
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- borderless action link needs text-shadow contrast over arbitrary wallpapers
    "inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent text-2xs font-medium text-white/90 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60 [text-shadow:0_1px_8px_rgba(0,0,0,0.95)]";

  return (
    <div
      aria-hidden={!hud.visible}
      className="pointer-events-none fixed inset-x-0 top-7 z-50 flex flex-col items-center gap-2 bg-transparent px-3 font-display select-none"
    >
      <div
        role="region"
        aria-label={gt`Orbis voice HUD`}
        className={cn(
          "flex flex-col items-center gap-2 bg-transparent transition-[opacity,transform] duration-200 ease-out motion-reduce:transition-none",
          hud.visible ? "scale-100 opacity-100" : "scale-95 opacity-0",
        )}
      >
        <div
          className={cn(
            "group relative flex items-center justify-center [-webkit-app-region:no-drag]",
            hud.visible ? "pointer-events-auto" : "pointer-events-none",
          )}
        >
          <div className="absolute right-full mr-2 flex items-center opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
            <button
              type="button"
              tabIndex={hud.visible ? 0 : -1}
              disabled={!hud.visible}
              aria-label={gt`Mute Orbis for 15 minutes`}
              onClick={() => sendAction("mute")}
              className={microButtonClass}
            >
              <VolumeXIcon className="size-3" aria-hidden />
            </button>
          </div>

          <OrbisVoiceOrb
            size={70}
            phase={hud.phase}
            rmsLevel={clampedRms}
            active={hud.visible}
            followUpProgress={followUpProgress}
            onClick={handleOrbClick}
            ariaLabel={orbAriaLabel}
            disabled={!hud.visible}
            tabIndex={hud.visible ? 0 : -1}
          />

          <div className="absolute left-full ml-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
            <button
              type="button"
              tabIndex={hud.visible ? 0 : -1}
              disabled={!hud.visible}
              aria-label={gt`Expand Orbis Live`}
              onClick={() => sendAction("expand")}
              className={microButtonClass}
            >
              <Maximize2Icon className="size-3" aria-hidden />
            </button>
            <button
              type="button"
              tabIndex={hud.visible ? 0 : -1}
              disabled={!hud.visible}
              aria-label={gt`Dismiss Orbis HUD`}
              onClick={() => sendAction("dismiss")}
              className={microButtonClass}
            >
              <XIcon className="size-3" aria-hidden />
            </button>
          </div>
        </div>

        {hasTextBlock ? (
          <div
            className={cn(
              "flex max-w-[330px] flex-col items-center bg-transparent text-center [-webkit-app-region:no-drag]",
              hud.visible ? "pointer-events-auto" : "pointer-events-none",
            )}
          >
            <div className="inline-flex flex-col items-center gap-0.5 bg-transparent">
              {trimmedError.length > 0 ? (
                <>
                  {trimmedUserSubtitle.length > 0 ? (
                    <p
                      className={cn(
                        "max-w-[290px] truncate text-2xs leading-tight text-white/75",
                        floatingTextShadow,
                      )}
                    >
                      {trimmedUserSubtitle}
                    </p>
                  ) : null}
                  {hasErrorAction ? (
                    <button
                      type="button"
                      tabIndex={hud.visible ? 0 : -1}
                      disabled={!hud.visible}
                      onClick={() => sendAction("expand")}
                      className={cn(
                        "cursor-pointer rounded-sm border-0 bg-transparent p-0 text-center text-sm leading-snug font-medium tracking-tight text-error hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60",
                        floatingTextShadow,
                      )}
                    >
                      <span aria-live="polite" className="line-clamp-2">
                        {trimmedError}
                      </span>
                    </button>
                  ) : (
                    <p
                      aria-live="polite"
                      className={cn(
                        "line-clamp-2 text-sm leading-snug font-medium tracking-tight text-error",
                        floatingTextShadow,
                      )}
                    >
                      {trimmedError}
                    </p>
                  )}
                </>
              ) : pendingApproval !== null ? (
                <>
                  {trimmedUserSubtitle.length > 0 ? (
                    <p
                      className={cn(
                        "max-w-[290px] truncate text-2xs leading-tight text-white/75",
                        floatingTextShadow,
                      )}
                    >
                      {trimmedUserSubtitle}
                    </p>
                  ) : null}
                  <p
                    aria-live="polite"
                    className={cn(
                      "line-clamp-2 text-sm leading-snug font-medium tracking-tight text-white",
                      floatingTextShadow,
                    )}
                  >
                    {pendingApproval.summary}
                  </p>
                  <div className="mt-1 flex items-center justify-center gap-3 bg-transparent">
                    <button
                      type="button"
                      tabIndex={hud.visible ? 0 : -1}
                      disabled={!hud.visible}
                      onClick={() => sendAction("approve")}
                      className={cn(
                        floatingActionClass,
                        "text-xs font-semibold text-white hover:text-white",
                      )}
                    >
                      <T>Approve</T>
                    </button>
                    <button
                      type="button"
                      tabIndex={hud.visible ? 0 : -1}
                      disabled={!hud.visible}
                      onClick={() => sendAction("deny")}
                      className={cn(
                        floatingActionClass,
                        "text-xs font-medium text-white/75 hover:text-white",
                      )}
                    >
                      <T>Deny</T>
                    </button>
                  </div>
                </>
              ) : trimmedAssistantSubtitle.length > 0 ? (
                <>
                  {trimmedUserSubtitle.length > 0 ? (
                    <p
                      className={cn(
                        "max-w-[290px] truncate text-2xs leading-tight text-white/75",
                        floatingTextShadow,
                      )}
                    >
                      {trimmedUserSubtitle}
                    </p>
                  ) : null}
                  <p
                    aria-live="polite"
                    className={cn(
                      "line-clamp-2 text-sm leading-snug font-medium tracking-tight text-white",
                      floatingTextShadow,
                    )}
                  >
                    {trimmedAssistantSubtitle}
                  </p>
                </>
              ) : trimmedUserSubtitle.length > 0 || trimmedInterimSubtitle.length > 0 ? (
                activeToolLabel.length > 0 || hud.phase === "thinking" ? (
                  <>
                    <p
                      className={cn(
                        "max-w-[290px] truncate text-2xs leading-tight text-white/75",
                        floatingTextShadow,
                      )}
                    >
                      {trimmedUserSubtitle || trimmedInterimSubtitle}
                    </p>
                    <p
                      aria-live="polite"
                      className={cn(
                        "max-w-[290px] truncate text-sm leading-snug font-medium tracking-tight text-white",
                        floatingTextShadow,
                      )}
                    >
                      {activeToolLabel.length > 0 ? activeToolLabel : statusText}
                    </p>
                  </>
                ) : trimmedUserSubtitle.length > 0 ? (
                  <>
                    <p
                      aria-live="polite"
                      className={cn(
                        "line-clamp-2 text-sm leading-snug font-medium tracking-tight text-white",
                        floatingTextShadow,
                      )}
                    >
                      {trimmedUserSubtitle}
                    </p>
                    {trimmedInterimSubtitle.length > 0 &&
                    trimmedInterimSubtitle !== trimmedUserSubtitle ? (
                      <p
                        aria-live="polite"
                        className={cn(
                          "line-clamp-2 text-xs leading-snug font-normal text-white/75",
                          floatingTextShadow,
                        )}
                      >
                        {trimmedInterimSubtitle}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p
                    aria-live="polite"
                    className={cn(
                      "line-clamp-2 text-sm leading-snug font-medium tracking-tight text-white/75",
                      floatingTextShadow,
                    )}
                  >
                    {trimmedInterimSubtitle}
                  </p>
                )
              ) : hud.phase === "error" && activeToolLabel.length === 0 ? (
                <button
                  type="button"
                  tabIndex={hud.visible ? 0 : -1}
                  disabled={!hud.visible}
                  onClick={() => sendAction("expand")}
                  className={cn(
                    "max-w-[290px] cursor-pointer rounded-sm border-0 bg-transparent p-0 text-center text-sm leading-snug font-medium tracking-tight text-error hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60",
                    floatingTextShadow,
                  )}
                >
                  <span aria-live="polite" className="block truncate">
                    {statusText}
                  </span>
                </button>
              ) : (
                <p
                  aria-live="polite"
                  className={cn(
                    "max-w-[290px] truncate text-sm leading-snug font-medium tracking-tight text-white",
                    floatingTextShadow,
                  )}
                >
                  {activeToolLabel.length > 0 ? activeToolLabel : statusText}
                </p>
              )}
            </div>

            {activeThread !== null || hasThreadToolPill || hasErrorAction ? (
              <div className="mt-1 flex items-center justify-center gap-3 bg-transparent">
                {activeThread !== null ? (
                  <button
                    type="button"
                    tabIndex={hud.visible ? 0 : -1}
                    disabled={!hud.visible}
                    onClick={() => sendAction("open_thread")}
                    className={floatingActionClass}
                  >
                    <T>Open thread</T>
                  </button>
                ) : null}
                {hasErrorAction || (hasThreadToolPill && activeThread === null) ? (
                  <button
                    type="button"
                    tabIndex={hud.visible ? 0 : -1}
                    disabled={!hud.visible}
                    onClick={() => sendAction("expand")}
                    className={floatingActionClass}
                  >
                    {hasErrorAction ? <T>Expand</T> : <T>Open</T>}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
