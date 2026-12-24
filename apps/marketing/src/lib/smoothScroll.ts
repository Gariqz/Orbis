import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger);

let activeCleanup: (() => void) | null = null;

function revealImmediately(elements: Element[]) {
  for (const el of elements) {
    if (el instanceof HTMLElement) {
      el.style.opacity = "1";
      el.style.transform = "none";
    }
  }
}

export function initOrbisMotion(): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  activeCleanup?.();

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isCoarsePointer = window.matchMedia("(pointer: coarse)").matches;
  const smoothScrollDisabled =
    document.documentElement.dataset.disableSmoothScroll === "true" ||
    document.body?.dataset.disableSmoothScroll === "true";

  const revealTargets = Array.from(document.querySelectorAll("[data-reveal]"));
  const staggerContainers = Array.from(document.querySelectorAll("[data-stagger]"));
  const heroStages = Array.from(document.querySelectorAll("[data-hero-stage]"));

  if (prefersReducedMotion) {
    revealImmediately(revealTargets);
    for (const container of staggerContainers) {
      const items = container.querySelectorAll("[data-stagger-item]");
      revealImmediately(items.length > 0 ? Array.from(items) : Array.from(container.children));
    }
    revealImmediately(heroStages);
    activeCleanup = () => {};
    return activeCleanup;
  }

  let lenis: Lenis | null = null;
  let onTick: ((time: number) => void) | null = null;

  if (!isCoarsePointer && !smoothScrollDisabled) {
    lenis = new Lenis({
      lerp: 0.1,
      smoothWheel: true,
    });

    lenis.on("scroll", ScrollTrigger.update);

    onTick = (time: number) => {
      lenis?.raf(time * 1000);
    };

    gsap.ticker.add(onTick);
    gsap.ticker.lagSmoothing(0);
  }

  const ctx = gsap.context(() => {
    for (const el of revealTargets) {
      gsap.fromTo(
        el,
        { y: 20, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.7,
          ease: "power3.out",
          clearProps: "transform",
          scrollTrigger: {
            trigger: el,
            start: "top 88%",
            once: true,
          },
        },
      );
    }

    for (const container of staggerContainers) {
      const explicitItems = container.querySelectorAll("[data-stagger-item]");
      const items =
        explicitItems.length > 0 ? Array.from(explicitItems) : Array.from(container.children);
      if (items.length === 0) continue;

      gsap.fromTo(
        items,
        { y: 18, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.65,
          stagger: 0.08,
          ease: "power3.out",
          clearProps: "transform",
          scrollTrigger: {
            trigger: container,
            start: "top 86%",
            once: true,
          },
        },
      );
    }

    for (const stage of heroStages) {
      gsap.fromTo(
        stage,
        { y: 18, scale: 0.985 },
        {
          y: 0,
          scale: 1,
          ease: "none",
          scrollTrigger: {
            trigger: stage,
            start: "top 85%",
            end: "top 25%",
            scrub: 0.6,
          },
        },
      );
    }
  });

  const handleAnchorClick = (event: MouseEvent) => {
    if (!lenis) return;
    const target = event.target instanceof Element ? event.target.closest("a[href^='#']") : null;
    if (!(target instanceof HTMLAnchorElement)) return;
    const hash = target.getAttribute("href");
    if (!hash || hash === "#") return;
    const dest = document.querySelector(hash);
    if (!dest) return;
    event.preventDefault();
    lenis.scrollTo(dest as HTMLElement, { offset: -64 });
    history.replaceState(null, "", hash);
  };

  document.addEventListener("click", handleAnchorClick);

  activeCleanup = () => {
    document.removeEventListener("click", handleAnchorClick);
    ctx.revert();
    if (onTick) {
      gsap.ticker.remove(onTick);
    }
    lenis?.destroy();
    activeCleanup = null;
  };

  return activeCleanup;
}
