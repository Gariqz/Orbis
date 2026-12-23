import { useEffect, useRef } from "react";

import { cn } from "~/lib/utils";

export type OrbisVoiceOrbPhase =
  | "off"
  | "standby"
  | "idle"
  | "connecting"
  | "armed"
  | "capturing"
  | "listening"
  | "thinking"
  | "speaking"
  | "follow_up"
  | "muted"
  | "error";

export interface OrbisVoiceOrbProps {
  readonly phase: OrbisVoiceOrbPhase;
  readonly rmsLevel: number;
  readonly size?: number;
  readonly active: boolean;
  readonly followUpProgress?: number | null;
  readonly onClick?: () => void;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly tabIndex?: number;
  readonly buttonRef?: React.Ref<HTMLButtonElement>;
}

type Rgb = readonly [number, number, number];

interface PhasePalette {
  readonly primary: Rgb;
  readonly secondary: Rgb;
  readonly accent: Rgb;
  readonly bloom: Rgb;
  readonly coreTint: Rgb;
  readonly speed: number;
  readonly swirlAmp: number;
  readonly breathFreq: number;
  readonly alpha: number;
}

const PHASE_PALETTES: Record<OrbisVoiceOrbPhase, PhasePalette> = {
  armed: {
    primary: [34, 211, 238],
    secondary: [59, 130, 246],
    accent: [20, 224, 178],
    bloom: [56, 189, 248],
    coreTint: [10, 28, 48],
    speed: 1.45,
    swirlAmp: 1.05,
    breathFreq: 2.3,
    alpha: 0.98,
  },
  capturing: {
    primary: [34, 211, 238],
    secondary: [37, 99, 235],
    accent: [16, 215, 174],
    bloom: [56, 189, 248],
    coreTint: [10, 28, 52],
    speed: 1.75,
    swirlAmp: 1.2,
    breathFreq: 2.7,
    alpha: 1,
  },
  listening: {
    primary: [56, 189, 248],
    secondary: [59, 130, 246],
    accent: [45, 212, 191],
    bloom: [56, 189, 248],
    coreTint: [12, 26, 48],
    speed: 1.35,
    swirlAmp: 1,
    breathFreq: 2.1,
    alpha: 0.96,
  },
  thinking: {
    primary: [99, 102, 241],
    secondary: [168, 85, 247],
    accent: [236, 232, 255],
    bloom: [139, 92, 246],
    coreTint: [20, 14, 48],
    speed: 2.25,
    swirlAmp: 1.15,
    breathFreq: 3.1,
    alpha: 0.98,
  },
  connecting: {
    primary: [99, 102, 241],
    secondary: [147, 112, 248],
    accent: [216, 224, 255],
    bloom: [129, 140, 248],
    coreTint: [18, 16, 44],
    speed: 1.65,
    swirlAmp: 0.9,
    breathFreq: 2.4,
    alpha: 0.88,
  },
  speaking: {
    primary: [168, 85, 247],
    secondary: [244, 114, 182],
    accent: [255, 236, 244],
    bloom: [217, 119, 246],
    coreTint: [34, 14, 46],
    speed: 1.9,
    swirlAmp: 1.25,
    breathFreq: 2.6,
    alpha: 1,
  },
  follow_up: {
    primary: [56, 189, 248],
    secondary: [251, 191, 36],
    accent: [224, 247, 255],
    bloom: [125, 211, 252],
    coreTint: [14, 26, 42],
    speed: 0.95,
    swirlAmp: 0.72,
    breathFreq: 1.6,
    alpha: 0.92,
  },
  error: {
    primary: [248, 113, 113],
    secondary: [251, 146, 60],
    accent: [254, 215, 200],
    bloom: [248, 113, 113],
    coreTint: [42, 16, 18],
    speed: 0.7,
    swirlAmp: 0.55,
    breathFreq: 1.5,
    alpha: 0.94,
  },
  standby: {
    primary: [125, 211, 252],
    secondary: [148, 163, 248],
    accent: [226, 236, 255],
    bloom: [125, 211, 252],
    coreTint: [16, 22, 38],
    speed: 0.55,
    swirlAmp: 0.5,
    breathFreq: 1.15,
    alpha: 0.76,
  },
  idle: {
    primary: [148, 163, 184],
    secondary: [129, 140, 248],
    accent: [226, 232, 240],
    bloom: [148, 163, 184],
    coreTint: [18, 22, 34],
    speed: 0.45,
    swirlAmp: 0.4,
    breathFreq: 1,
    alpha: 0.7,
  },
  muted: {
    primary: [148, 163, 184],
    secondary: [100, 116, 139],
    accent: [203, 213, 225],
    bloom: [100, 116, 139],
    coreTint: [16, 18, 26],
    speed: 0.25,
    swirlAmp: 0.28,
    breathFreq: 0.8,
    alpha: 0.52,
  },
  off: {
    primary: [100, 116, 139],
    secondary: [71, 85, 105],
    accent: [148, 163, 184],
    bloom: [71, 85, 105],
    coreTint: [14, 16, 22],
    speed: 0.2,
    swirlAmp: 0.2,
    breathFreq: 0.7,
    alpha: 0.42,
  },
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpRgb(current: [number, number, number], target: Rgb, t: number): void {
  current[0] = lerp(current[0], target[0], t);
  current[1] = lerp(current[1], target[1], t);
  current[2] = lerp(current[2], target[2], t);
}

function rgba(rgb: readonly [number, number, number], alpha: number): string {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${clamp01(alpha).toFixed(3)})`;
}

function clonePalette(palette: PhasePalette): {
  primary: [number, number, number];
  secondary: [number, number, number];
  accent: [number, number, number];
  bloom: [number, number, number];
  coreTint: [number, number, number];
  speed: number;
  swirlAmp: number;
  breathFreq: number;
  alpha: number;
} {
  return {
    primary: [...palette.primary],
    secondary: [...palette.secondary],
    accent: [...palette.accent],
    bloom: [...palette.bloom],
    coreTint: [...palette.coreTint],
    speed: palette.speed,
    swirlAmp: palette.swirlAmp,
    breathFreq: palette.breathFreq,
    alpha: palette.alpha,
  };
}

interface DrawState {
  phase: OrbisVoiceOrbPhase;
  rms: number;
  followUpProgress: number | null;
  coreSize: number;
  canvasSize: number;
  pad: number;
  time: number;
  palette: ReturnType<typeof clonePalette>;
}

interface FluidBlobSpec {
  readonly orbitFreq: number;
  readonly phaseOffset: number;
  readonly radiusRatio: number;
  readonly orbitRatio: number;
  readonly stretchX: number;
  readonly stretchY: number;
  readonly colorKey: "primary" | "secondary" | "accent";
  readonly alpha: number;
}

const FLUID_BLOBS: ReadonlyArray<FluidBlobSpec> = [
  {
    orbitFreq: 1.0,
    phaseOffset: 0.2,
    radiusRatio: 0.72,
    orbitRatio: 0.26,
    stretchX: 1.24,
    stretchY: 0.84,
    colorKey: "primary",
    alpha: 0.85,
  },
  {
    orbitFreq: -1.37,
    phaseOffset: 2.1,
    radiusRatio: 0.68,
    orbitRatio: 0.3,
    stretchX: 0.86,
    stretchY: 1.22,
    colorKey: "secondary",
    alpha: 0.82,
  },
  {
    orbitFreq: 1.73,
    phaseOffset: 4.1,
    radiusRatio: 0.56,
    orbitRatio: 0.28,
    stretchX: 1.18,
    stretchY: 0.9,
    colorKey: "accent",
    alpha: 0.64,
  },
  {
    orbitFreq: -0.83,
    phaseOffset: 5.2,
    radiusRatio: 0.62,
    orbitRatio: 0.2,
    stretchX: 0.92,
    stretchY: 1.15,
    colorKey: "primary",
    alpha: 0.55,
  },
];

function drawOrbFrame(ctx: CanvasRenderingContext2D, state: DrawState): void {
  const { canvasSize, pad, time, rms, palette, phase, followUpProgress } = state;
  const cx = canvasSize / 2;
  const cy = canvasSize / 2;
  const baseRadius = (canvasSize - pad * 2) * 0.5;
  const breath = Math.sin(time * palette.breathFreq) * 0.025;
  const radius = baseRadius * (1 + breath + rms * 0.14);
  const masterAlpha = palette.alpha;

  ctx.clearRect(0, 0, canvasSize, canvasSize);

  // Layer 1: Soft ambient outer bloom extending smoothly into surrounding space.
  const bloomRadius = radius + pad * (0.68 + rms * 0.28);
  const bloomGradient = ctx.createRadialGradient(cx, cy, radius * 0.35, cx, cy, bloomRadius);
  bloomGradient.addColorStop(0, rgba(palette.bloom, (0.34 + rms * 0.28) * masterAlpha));
  bloomGradient.addColorStop(0.5, rgba(palette.secondary, (0.16 + rms * 0.14) * masterAlpha));
  bloomGradient.addColorStop(1, rgba(palette.bloom, 0));
  ctx.fillStyle = bloomGradient;
  ctx.beginPath();
  ctx.arc(cx, cy, bloomRadius, 0, Math.PI * 2);
  ctx.fill();

  // Layer 2: Spherical glass core clipped to orb perimeter.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();

  const coreGradient = ctx.createRadialGradient(
    cx - radius * 0.18,
    cy - radius * 0.22,
    radius * 0.08,
    cx,
    cy,
    radius * 1.05,
  );
  coreGradient.addColorStop(0, rgba(palette.coreTint, 0.78 * masterAlpha));
  coreGradient.addColorStop(0.7, rgba(palette.coreTint, 0.9 * masterAlpha));
  coreGradient.addColorStop(1, rgba([6, 10, 22], 0.94 * masterAlpha));
  ctx.fillStyle = coreGradient;
  ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);

  // Layer 3: Orbiting translucent fluid blobs with additive screen blending.
  ctx.globalCompositeOperation = "lighter";
  const energyBoost = 1 + rms * 0.65;
  for (const blob of FLUID_BLOBS) {
    const angle = time * blob.orbitFreq * palette.speed + blob.phaseOffset;
    const orbitDist = radius * blob.orbitRatio * palette.swirlAmp * (0.85 + rms * 0.45);
    const bx = cx + Math.cos(angle) * orbitDist;
    const by = cy + Math.sin(angle * 1.15) * orbitDist;
    const br = radius * blob.radiusRatio * energyBoost;
    const rgb = palette[blob.colorKey];

    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(angle * 0.5);
    ctx.scale(blob.stretchX, blob.stretchY);
    const blobGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, br);
    blobGrad.addColorStop(0, rgba(rgb, blob.alpha * masterAlpha));
    blobGrad.addColorStop(0.45, rgba(rgb, blob.alpha * 0.42 * masterAlpha));
    blobGrad.addColorStop(1, rgba(rgb, 0));
    ctx.fillStyle = blobGrad;
    ctx.beginPath();
    ctx.arc(0, 0, br, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Harmonic fluid ribbons drifting across the equator.
  for (let ribbonIdx = 0; ribbonIdx < 2; ribbonIdx += 1) {
    const ribbonPhase = time * (1.2 + ribbonIdx * 0.55) * palette.speed + ribbonIdx * 1.9;
    const waveAmp = radius * (0.14 + rms * 0.24) * palette.swirlAmp;
    const ribbonColor = ribbonIdx === 0 ? palette.accent : palette.primary;
    const ribbonGrad = ctx.createLinearGradient(cx - radius, cy, cx + radius, cy);
    ribbonGrad.addColorStop(0, rgba(ribbonColor, 0));
    ribbonGrad.addColorStop(0.3, rgba(ribbonColor, 0.55 * masterAlpha));
    ribbonGrad.addColorStop(0.5, rgba([255, 255, 255], (0.5 + rms * 0.35) * masterAlpha));
    ribbonGrad.addColorStop(0.7, rgba(palette.secondary, 0.55 * masterAlpha));
    ribbonGrad.addColorStop(1, rgba(palette.secondary, 0));

    ctx.beginPath();
    const steps = 24;
    for (let step = 0; step <= steps; step += 1) {
      const frac = step / steps;
      const x = cx - radius + frac * radius * 2;
      const envelope = Math.sin(frac * Math.PI);
      const y =
        cy +
        Math.sin(frac * Math.PI * (2.2 + ribbonIdx * 0.6) + ribbonPhase) *
          waveAmp *
          envelope *
          (ribbonIdx === 0 ? 1 : -0.85);
      if (step === 0) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.strokeStyle = ribbonGrad;
    ctx.lineWidth = Math.max(1.5, radius * (0.09 + rms * 0.06));
    ctx.lineCap = "round";
    ctx.stroke();
  }

  // Layer 4: Inner spherical Fresnel rim & soft optical glass specular highlight.
  ctx.globalCompositeOperation = "screen";
  const fresnelGrad = ctx.createRadialGradient(cx, cy, radius * 0.55, cx, cy, radius);
  fresnelGrad.addColorStop(0, rgba(palette.accent, 0));
  fresnelGrad.addColorStop(0.84, rgba(palette.primary, 0.22 * masterAlpha));
  fresnelGrad.addColorStop(1, rgba([255, 255, 255], (0.48 + rms * 0.2) * masterAlpha));
  ctx.fillStyle = fresnelGrad;
  ctx.fillRect(cx - radius - 2, cy - radius - 2, radius * 2 + 4, radius * 2 + 4);

  const specX = cx - radius * 0.3;
  const specY = cy - radius * 0.34;
  const specGrad = ctx.createRadialGradient(specX, specY, 0, specX, specY, radius * 0.58);
  specGrad.addColorStop(0, rgba([255, 255, 255], 0.48 * masterAlpha));
  specGrad.addColorStop(0.45, rgba([255, 255, 255], 0.14 * masterAlpha));
  specGrad.addColorStop(1, rgba([255, 255, 255], 0));
  ctx.fillStyle = specGrad;
  ctx.beginPath();
  ctx.arc(specX, specY, radius * 0.58, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  // Crisp subtle edge hairline for contrast on bright wallpapers.
  ctx.beginPath();
  ctx.arc(cx, cy, radius - 0.4, 0, Math.PI * 2);
  ctx.strokeStyle = rgba([255, 255, 255], 0.24 * masterAlpha);
  ctx.lineWidth = 0.85;
  ctx.stroke();

  // Layer 5: Razor-thin follow-up countdown arc around the perimeter.
  if (phase === "follow_up" && followUpProgress !== null && followUpProgress > 0) {
    const clampedProgress = clamp01(followUpProgress);
    const arcRadius = radius + 4.5;
    ctx.beginPath();
    ctx.arc(cx, cy, arcRadius, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const arcGrad = ctx.createLinearGradient(
      cx - arcRadius,
      cy - arcRadius,
      cx + arcRadius,
      cy + arcRadius,
    );
    arcGrad.addColorStop(0, rgba(palette.primary, 0.95));
    arcGrad.addColorStop(1, rgba(palette.secondary, 0.95));

    ctx.beginPath();
    ctx.arc(cx, cy, arcRadius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clampedProgress, false);
    ctx.strokeStyle = arcGrad;
    ctx.lineWidth = 1.75;
    ctx.lineCap = "round";
    ctx.stroke();
  }
}

interface OrbTarget {
  readonly phase: OrbisVoiceOrbPhase;
  readonly rms: number;
  readonly followUpProgress: number | null;
  readonly coreSize: number;
  readonly canvasSize: number;
  readonly pad: number;
}

function syncCanvasBackingStore(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  canvasSize: number,
): void {
  const dpr =
    typeof window !== "undefined" ? Math.min(3, Math.max(1, window.devicePixelRatio || 1)) : 1;
  const targetWidth = Math.round(canvasSize * dpr);
  const targetHeight = Math.round(canvasSize * dpr);
  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function createDrawState(target: OrbTarget): DrawState {
  return {
    phase: target.phase,
    rms: target.rms,
    followUpProgress: target.followUpProgress,
    coreSize: target.coreSize,
    canvasSize: target.canvasSize,
    pad: target.pad,
    time: 0.4,
    palette: clonePalette(PHASE_PALETTES[target.phase]),
  };
}

function renderStaticCanvas(
  canvas: HTMLCanvasElement,
  drawStateRef: React.RefObject<DrawState | null>,
  target: OrbTarget,
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  syncCanvasBackingStore(canvas, ctx, target.canvasSize);

  const state = drawStateRef.current ?? createDrawState(target);
  state.phase = target.phase;
  state.rms = target.rms;
  state.followUpProgress = target.followUpProgress;
  state.coreSize = target.coreSize;
  state.canvasSize = target.canvasSize;
  state.pad = target.pad;
  state.palette = clonePalette(PHASE_PALETTES[target.phase]);
  drawStateRef.current = state;
  drawOrbFrame(ctx, state);
}

export function OrbisVoiceOrb({
  phase,
  rmsLevel,
  size = 68,
  active,
  followUpProgress = null,
  onClick,
  ariaLabel,
  disabled = false,
  tabIndex,
  buttonRef,
}: OrbisVoiceOrbProps) {
  const coreSize = Math.max(24, Math.round(size));
  const pad = Math.round(coreSize * 0.42);
  const canvasSize = coreSize + pad * 2;
  const clampedRms = clamp01(rmsLevel);
  const normalizedFollowUp =
    followUpProgress === null || followUpProgress === undefined ? null : clamp01(followUpProgress);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawStateRef = useRef<DrawState | null>(null);
  const targetRef = useRef<OrbTarget>({
    phase,
    rms: clampedRms,
    followUpProgress: normalizedFollowUp,
    coreSize,
    canvasSize,
    pad,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors latest orb props into rAF target state and draws a single static frame when inactive or reduced-motion
  useEffect(() => {
    const nextTarget: OrbTarget = {
      phase,
      rms: clampedRms,
      followUpProgress: normalizedFollowUp,
      coreSize,
      canvasSize,
      pad,
    };
    targetRef.current = nextTarget;

    const motionReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if ((!active || motionReduced) && canvasRef.current) {
      renderStaticCanvas(canvasRef.current, drawStateRef, nextTarget);
    }
  }, [active, phase, clampedRms, normalizedFollowUp, coreSize, canvasSize, pad]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs 60fps canvas animation loop strictly while active and not reduced-motion (0% idle GPU)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !active) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const motionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    if (motionQuery?.matches) {
      renderStaticCanvas(canvas, drawStateRef, targetRef.current);
      return;
    }

    let rafId: number | null = null;
    let lastTimestamp = performance.now();
    let cancelled = false;

    const tick = (now: number) => {
      if (cancelled) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      const target = targetRef.current;
      const state = drawStateRef.current ?? createDrawState(target);
      drawStateRef.current = state;

      const targetPalette = PHASE_PALETTES[target.phase];
      state.phase = target.phase;
      state.followUpProgress = target.followUpProgress;
      state.coreSize = target.coreSize;
      state.canvasSize = target.canvasSize;
      state.pad = target.pad;

      const rmsLerp = Math.min(1, dt * 12);
      state.rms = lerp(state.rms, target.rms, rmsLerp);

      const paletteLerp = Math.min(1, dt * 5.5);
      lerpRgb(state.palette.primary, targetPalette.primary, paletteLerp);
      lerpRgb(state.palette.secondary, targetPalette.secondary, paletteLerp);
      lerpRgb(state.palette.accent, targetPalette.accent, paletteLerp);
      lerpRgb(state.palette.bloom, targetPalette.bloom, paletteLerp);
      lerpRgb(state.palette.coreTint, targetPalette.coreTint, paletteLerp);
      state.palette.speed = lerp(state.palette.speed, targetPalette.speed, paletteLerp);
      state.palette.swirlAmp = lerp(state.palette.swirlAmp, targetPalette.swirlAmp, paletteLerp);
      state.palette.breathFreq = lerp(
        state.palette.breathFreq,
        targetPalette.breathFreq,
        paletteLerp,
      );
      state.palette.alpha = lerp(state.palette.alpha, targetPalette.alpha, paletteLerp);

      state.time += dt * (0.9 + state.rms * 0.75);

      syncCanvasBackingStore(canvas, ctx, target.canvasSize);
      drawOrbFrame(ctx, state);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    const handleMotionPreferenceChange = () => {
      if (motionQuery?.matches && rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
        renderStaticCanvas(canvas, drawStateRef, targetRef.current);
      } else if (!motionQuery?.matches && rafId === null && !cancelled) {
        lastTimestamp = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    };
    motionQuery?.addEventListener("change", handleMotionPreferenceChange);

    return () => {
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      motionQuery?.removeEventListener("change", handleMotionPreferenceChange);
    };
  }, [active]);

  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      onClick={onClick}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-visible rounded-full border-0 bg-transparent p-0 outline-none select-none",
        disabled ? "cursor-default" : "cursor-pointer",
        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60",
      )}
      style={{ width: coreSize, height: coreSize }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
        style={{ width: canvasSize, height: canvasSize }}
      />
    </button>
  );
}
