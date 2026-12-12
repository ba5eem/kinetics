import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Contrast guard for the live-session design tokens (docs/design/live-session.md §Colour).
 * Reads the real stylesheet, so a token change that breaks a pair fails here.
 * WCAG 2.2: text ≥ 4.5:1 (7:1 in Outdoor, our own stricter rule); graphics
 * that carry meaning (markers, lines, rings) ≥ 3:1 against what they sit on.
 */

const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");

/** Every hex token set by rules whose selector list contains `selector`, in stylesheet order. */
function block(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  let found = false;
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const selectors = m[1]!.replace(/\/\*[\s\S]*?\*\//g, "").split(",").map((x) => x.trim());
    if (!selectors.includes(selector)) continue;
    found = true;
    for (const t of m[2]!.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) out[t[1]!] = t[2]!.toLowerCase();
  }
  if (!found) throw new Error(`no block ${selector}`);
  return out;
}

// "Light" is the default: the shared tokens (:root, .concept), restyled 2026-12-12 (Node-inspired theme).
const base = block(".concept");
const themes = {
  light: base,
  dark: { ...base, ...block('.concept[data-theme="dark"]') },
  outdoor: { ...base, ...block('.concept[data-theme="outdoor"]') },
};

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// [foreground, background, kind]
const TEXT: [string, string][] = [
  ["text", "surface"],
  ["text-2", "surface"],
  ["text", "page"],
  ["text-2", "page"],
  ["up", "surface"],
  ["attn", "surface"],
  ["warn-fg", "warn-bg"],
  ["down", "surface"],
  ["r-mk-text", "r-mk-fill"], // marker number
  ["r-plate-fg", "r-plate-bg"], // selected athlete plate
  ["r-num", "r-surround"], // speed labels (drawn with a surround-coloured halo)
  ["r-mk2-text", "r-mk2-fill"], // second team's marker number (P04-M01)
];
const GRAPHICS: [string, string][] = [
  ["r-line", "r-turf"],
  ["r-mk-ring", "r-turf"],
  ["r-mk-fill", "r-turf"],
  ["r-sel", "r-turf"],
  ["r-attn", "r-turf"], // dashed outline of a stale / offline marker
  ["r-attn", "r-surround"], // its number inside the hollow marker
  ["r-acc", "r-turf"], // accuracy ring
  ["trail", "r-turf"],
  ["r-mk2-fill", "r-turf"], // second team's marker (P04-M01)
  ["r-dir", "r-turf"], // direction pointer
  ["r-mk-fill", "r-mk2-fill"], // the two teams' markers differ in lightness, not hue
  // P04-M02: speed / heart-rate bands on the movement history, coverage and spacing outlines
  ["r-band-0", "r-turf"],
  ["r-band-1", "r-turf"],
  ["r-band-2", "r-turf"],
  ["r-band-3", "r-turf"],
  ["r-band-4", "r-turf"],
  ["r-band-none", "r-turf"],
  ["r-space", "r-turf"],
  ["sel", "surface"], // roster selection bar, focus outline
  ["attn", "surface"], // roster attention bar
];

describe("design token contrast", () => {
  for (const [theme, t] of Object.entries(themes)) {
    const minText = theme === "outdoor" ? 7 : 4.5;
    for (const [fg, bg] of TEXT)
      it(`${theme}: text ${fg} on ${bg} ≥ ${minText}`, () => {
        expect(t[fg], fg).toBeDefined();
        expect(t[bg], bg).toBeDefined();
        expect(contrast(t[fg], t[bg])).toBeGreaterThanOrEqual(minText);
      });
    for (const [fg, bg] of GRAPHICS)
      it(`${theme}: graphic ${fg} on ${bg} ≥ 3`, () => {
        expect(contrast(t[fg], t[bg])).toBeGreaterThanOrEqual(3);
      });
  }
});

describe("default (Light) theme: accent and solid buttons", () => {
  it("primary actions and selected controls: on-accent on accent ≥ 4.5", () => expect(contrast(base["on-accent"]!, base.accent!)).toBeGreaterThanOrEqual(4.5));
  it("destructive buttons: on-solid on down ≥ 4.5", () => expect(contrast(base["on-solid"]!, base.down!)).toBeGreaterThanOrEqual(4.5));
  it("keyboard focus: focus on page and surface ≥ 3", () => {
    expect(contrast(base.focus!, base.page!)).toBeGreaterThanOrEqual(3);
    expect(contrast(base.focus!, base.surface!)).toBeGreaterThanOrEqual(3);
  });
  it("accent on page (lime text, prompt) ≥ 4.5", () => expect(contrast(base.accent!, base.page!)).toBeGreaterThanOrEqual(4.5));
});
