"use client";

import { useEffect, useRef, useState } from "react";

/*
 * Hover explanations (owner request, 2026-12-12; D-034). Any element with `data-tip` (or a `title`, which is
 * moved to `data-tip` so the browser's own tooltip does not also appear) says what clicking it will do:
 * - with a mouse, after a short pause on it;
 * - with the keyboard, as soon as it receives visible focus;
 * - on a touch screen, with a long press (the click that would follow is cancelled).
 * The tooltip stays while the pointer is on the element or on the tooltip, and Escape closes it
 * (WCAG 2.2 SC 1.4.13). While shown, the element is described by it (aria-describedby).
 */

export const HINT_ID = "kinetics-hint";
const SHOW_DELAY_MS = 350;
const HIDE_DELAY_MS = 150;
const LONG_PRESS_MS = 500;

interface Tip {
  text: string;
  /** The theme colours where the element is (the tooltip lives outside the themed screen). */
  colors: { background: string; color: string; borderColor: string };
  x: number;
  /** Distance from the top (below the element) or from the bottom (above it), px. */
  y: number;
  above: boolean;
  /** Shown by a pointer hover: the pointer may move onto it. Otherwise it never takes the pointer. */
  hover: boolean;
}

const findTarget = (t: EventTarget | null): HTMLElement | null =>
  t instanceof Element ? t.closest<HTMLElement>("[data-tip], [title]:not(svg *, title)") : null;

function tipText(el: HTMLElement): string | null {
  const title = el.getAttribute("title");
  if (title) {
    el.dataset.tip = title;
    el.removeAttribute("title");
  }
  return el.dataset.tip?.trim() || null;
}

export function Hints() {
  const [tip, setTip] = useState<Tip | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let target: HTMLElement | null = null;
    let prevDescribedBy: string | null = null;
    let showTimer: ReturnType<typeof setTimeout> | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    let pressTimer: ReturnType<typeof setTimeout> | undefined;
    let swallowClick = false;

    const hide = () => {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
      if (target) {
        if (prevDescribedBy) target.setAttribute("aria-describedby", prevDescribedBy);
        else target.removeAttribute("aria-describedby");
      }
      target = null;
      setTip(null);
    };
    const show = (el: HTMLElement, hover = false) => {
      const text = tipText(el);
      if (!text || !el.isConnected) return;
      if (target && target !== el) hide();
      clearTimeout(hideTimer);
      target = el;
      const r = el.getBoundingClientRect();
      const above = r.top > 96;
      const cs = getComputedStyle(el);
      const v = (n: string, f: string) => cs.getPropertyValue(n).trim() || f;
      setTip({
        text,
        colors: { background: v("--surface", "#1b231a"), color: v("--text", "#ecf2e9"), borderColor: v("--border", "#384636") },
        x: Math.min(Math.max(r.left + r.width / 2, 168), window.innerWidth - 168),
        y: above ? window.innerHeight - r.top + 6 : r.bottom + 6,
        above,
        hover,
      });
      const d = el.getAttribute("aria-describedby");
      prevDescribedBy = d && d !== HINT_ID ? d : null;
      el.setAttribute("aria-describedby", prevDescribedBy ? `${prevDescribedBy} ${HINT_ID}` : HINT_ID);
    };
    const onTip = (n: EventTarget | null) => n instanceof Node && !!tipRef.current?.contains(n);

    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (onTip(e.target)) {
        clearTimeout(hideTimer);
        return;
      }
      const el = findTarget(e.target);
      if (!el) return;
      if (el === target) {
        clearTimeout(hideTimer);
        return;
      }
      clearTimeout(showTimer);
      showTimer = setTimeout(() => show(el, true), target ? 0 : SHOW_DELAY_MS);
    };
    const out = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const to = e.relatedTarget;
      if (to instanceof Node && (target?.contains(to) || onTip(to))) return;
      clearTimeout(showTimer);
      if (target) hideTimer = setTimeout(hide, HIDE_DELAY_MS);
    };
    const focusIn = (e: FocusEvent) => {
      const el = findTarget(e.target);
      if (el && e.target instanceof Element && e.target.matches(":focus-visible")) show(el);
    };
    const focusOut = () => hide();
    const touchStart = (e: TouchEvent) => {
      const el = findTarget(e.target);
      swallowClick = false;
      if (target && el !== target) hide();
      clearTimeout(pressTimer);
      if (!el) return;
      pressTimer = setTimeout(() => {
        show(el);
        swallowClick = true;
      }, LONG_PRESS_MS);
    };
    const touchEnd = () => clearTimeout(pressTimer);
    const click = (e: MouseEvent) => {
      if (swallowClick) {
        swallowClick = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (target) hide();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && target && hide();
    const scroll = () => target && hide();
    // The element can disappear under the pointer (a live list changes): its tooltip goes with it.
    const sweep = setInterval(() => target && !target.isConnected && hide(), 500);

    const opts = { capture: true } as const;
    document.addEventListener("pointerover", over, opts);
    document.addEventListener("pointerout", out, opts);
    document.addEventListener("focusin", focusIn, opts);
    document.addEventListener("focusout", focusOut, opts);
    document.addEventListener("touchstart", touchStart, { capture: true, passive: true });
    document.addEventListener("touchend", touchEnd, opts);
    document.addEventListener("touchmove", touchEnd, { capture: true, passive: true });
    document.addEventListener("click", click, opts);
    document.addEventListener("keydown", key, opts);
    window.addEventListener("scroll", scroll, opts);
    return () => {
      hide();
      clearInterval(sweep);
      clearTimeout(pressTimer);
      document.removeEventListener("pointerover", over, opts);
      document.removeEventListener("pointerout", out, opts);
      document.removeEventListener("focusin", focusIn, opts);
      document.removeEventListener("focusout", focusOut, opts);
      document.removeEventListener("touchstart", touchStart, opts);
      document.removeEventListener("touchend", touchEnd, opts);
      document.removeEventListener("touchmove", touchEnd, opts);
      document.removeEventListener("click", click, opts);
      document.removeEventListener("keydown", key, opts);
      window.removeEventListener("scroll", scroll, opts);
    };
  }, []);

  return (
    <aside aria-label="Control hint" hidden={!tip}>
      <div
        ref={tipRef}
        id={HINT_ID}
        role="tooltip"
        hidden={!tip}
        className="hint"
        data-testid="hint"
        style={tip ? { left: tip.x, pointerEvents: tip.hover ? "auto" : "none", ...tip.colors, ...(tip.above ? { bottom: tip.y } : { top: tip.y }) } : undefined}
      >
        {tip?.text}
      </div>
    </aside>
  );
}
