"use client";

// Colours and small animation helpers shared by the intro sections.

import { useEffect, useRef, useState, type ReactNode } from "react";

export const INK = "#0c1317";
export const PAPER = "#eef2fb";
export const BLUE = "#4d8dff";
export const CORAL = "#ff5c63";
export const GREEN = "#2fd08a";
export const SUN = "#ffd166";
export const LILAC = "#9d8cff";

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** True once the element has scrolled into view (stays true). */
export function useInView<T extends Element>(threshold = 0.2) {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reducedMotion()) {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setInView(true);
          io.disconnect();
        }
      },
      { threshold, rootMargin: "0px 0px -8% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, inView] as const;
}

export function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  const [ref, shown] = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className={`reveal ${shown ? "is-shown" : ""} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

/** Closeline's mark: a price line over a dashed level. */
export function Mark({ size = 40, bg = "#1a252d" }: { size?: number; bg?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" aria-hidden="true" className="inline-block align-middle">
      <rect width="28" height="28" rx="8" fill={bg} />
      <path d="M5 18 L11 12 L15 15 L23 7" fill="none" stroke={BLUE} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="5" y1="21.5" x2="23" y2="21.5" stroke={CORAL} strokeWidth="2" strokeLinecap="round" strokeDasharray="2 3" />
    </svg>
  );
}

/** A headline whose words light up as it scrolls through the screen. "@mark" becomes the logo. */
export function ScrollWords({ text, className = "", dim = 0.14 }: { text: string; className?: string; dim?: number }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [p, setP] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reducedMotion()) {
      setP(1);
      return;
    }
    let raf = 0;
    const update = () => {
      raf = 0;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      setP(Math.max(0, Math.min(1, (vh * 0.92 - r.top) / (vh * 0.5))));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);
  const words = text.split(" ");
  return (
    <h2 ref={ref} className={className}>
      {words.map((w, i) => {
        const o = Math.max(dim, Math.min(1, p * words.length * 1.2 - i));
        return (
          <span key={i} style={{ opacity: o, transition: "opacity 0.2s linear" }}>
            {w === "@mark" ? <Mark size={56} /> : w}
            {i < words.length - 1 ? " " : ""}
          </span>
        );
      })}
    </h2>
  );
}

/** A number that glides to its new value. */
export function useTween(target: number | null, ms = 450) {
  const [v, setV] = useState(target ?? 0);
  const from = useRef(target ?? 0);
  useEffect(() => {
    if (target == null) return;
    if (reducedMotion()) {
      setV(target);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const x = a + (target - a) * e;
      setV(x);
      from.current = x;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}
