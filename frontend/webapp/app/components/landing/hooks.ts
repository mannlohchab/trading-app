// Small motion helpers for the landing page: scroll reveals, count-ups, parallax, a seeded PRNG for the
// sample charts. Everything checks prefers-reduced-motion and does nothing when it is set.
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

/** Inline CSS custom properties without fighting React's CSSProperties type. */
export const cssVars = (vars: Record<string, string | number>): CSSProperties => vars as CSSProperties;

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** Adds `is-in` to every [data-reveal] descendant the first time it scrolls into view. */
export function useReveal<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const els = Array.from(root.querySelectorAll<HTMLElement>("[data-reveal]"));
    if (!("IntersectionObserver" in window)) {
      els.forEach((el) => el.classList.add("is-in"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("is-in");
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.1 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return ref;
}

/** True once the element has been on screen (and stays true). */
export function useInView<T extends HTMLElement>(threshold = 0.3): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!("IntersectionObserver" in window)) {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, inView];
}

/** Eases from 0 to `target` once `go` turns true. */
export function useCountUp(target: number, go: boolean, duration = 1800): number {
  const [value, setValue] = useState(0);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    if (!go) return;
    if (reduced) {
      setValue(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 4);
      setValue(target * eased);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [go, target, duration, reduced]);
  return value;
}

/** Types `text` out character by character once `go` turns true. */
export function useTypewriter(text: string, go: boolean, cps = 48): { shown: string; done: boolean } {
  const [n, setN] = useState(0);
  const reduced = usePrefersReducedMotion();
  useEffect(() => {
    if (!go) return;
    if (reduced) {
      setN(text.length);
      return;
    }
    let i = 0;
    const id = window.setInterval(() => {
      i += 1;
      setN(i);
      if (i >= text.length) window.clearInterval(id);
    }, 1000 / cps);
    return () => window.clearInterval(id);
  }, [go, text, cps, reduced]);
  return { shown: text.slice(0, n), done: n >= text.length };
}

/** Pointer parallax: writes --px / --py in [-1, 1] on the element (mouse only, not touch). */
export function usePointerParallax(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion() || window.matchMedia("(pointer: coarse)").matches) return;
    let raf = 0;
    let x = 0;
    let y = 0;
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      x = ((e.clientX - r.left) / r.width - 0.5) * 2;
      y = ((e.clientY - r.top) / r.height - 0.5) * 2;
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          el.style.setProperty("--px", x.toFixed(3));
          el.style.setProperty("--py", y.toFixed(3));
        });
      }
    };
    const onLeave = () => {
      el.style.setProperty("--px", "0");
      el.style.setProperty("--py", "0");
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
    };
  }, [ref]);
}

/** Scroll-driven tilt: --tilt goes from `max` degrees to 0 as the element rises into the viewport. */
export function useScrollTilt(ref: RefObject<HTMLElement | null>, max = 12) {
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion()) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const p = Math.min(1, Math.max(0, (r.top + r.height * 0.35 - vh * 0.5) / (vh * 0.55)));
      el.style.setProperty("--tilt", `${(p * max).toFixed(2)}deg`);
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
    };
  }, [ref, max]);
}

/** Deterministic PRNG so the sample charts look the same on every visit. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Candle {
  id: number;
  o: number;
  h: number;
  l: number;
  c: number;
  /** Added after mount: pops in at once instead of waiting its turn in the intro stagger. */
  fresh?: boolean;
}

/** A gently trending random walk of `n` candles starting near `start`; `vol` is the step as a fraction. */
export function genCandles(n: number, seed: number, start: number, vol = 0.006): Candle[] {
  const rnd = mulberry32(seed);
  const out: Candle[] = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    const drift = (Math.sin(i / 8) * 0.35 + 0.12) * vol * start;
    const o = p;
    const c = o + (rnd() - 0.5) * 2 * vol * start + drift;
    const h = Math.max(o, c) + rnd() * vol * start * 0.8;
    const l = Math.min(o, c) - rnd() * vol * start * 0.8;
    out.push({ id: i, o, h, l, c });
    p = c;
  }
  return out;
}

/** Exponential moving average of the closes. */
export function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0] ?? 0;
  for (const v of values) {
    prev = v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function fmt(n: number, digits = 2): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtPrice(n: number): string {
  if (n >= 1000) return fmt(n, 2);
  if (n >= 1) return fmt(n, 2);
  return fmt(n, 4);
}

export function signed(n: number, digits = 2, suffix = ""): string {
  return `${n >= 0 ? "+" : "−"}${fmt(Math.abs(n), digits)}${suffix}`;
}
