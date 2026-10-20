import type { Mode } from "./theme.js";

// Placeholder neutrals. Core owns the real card surfaces and will replace these in Phase 2.
export const CARD_SURFACE_LIGHT = "#FFFFFF";
export const CARD_SURFACE_DARK = "#111418";

// WCAG 2.1 AA for marks (non-text) and focus indicators.
export const MARK_MIN_CONTRAST = 3;

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: string): boolean {
  return HEX.test(value);
}

function parseHex(hex: string): [number, number, number] {
  if (!isHexColor(hex)) throw new Error(`Invalid hex color: ${hex}`);
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function linearize(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

export function cardSurface(mode: Mode): string {
  return mode === "light" ? CARD_SURFACE_LIGHT : CARD_SURFACE_DARK;
}

function hexToHsl(hex: string): [number, number, number] {
  const [r8, g8, b8] = parseHex(hex);
  const r = r8 / 255;
  const g = g8 / 255;
  const b = b8 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb: [number, number, number];
  if (h < 60) rgb = [c, x, 0];
  else if (h < 120) rgb = [x, c, 0];
  else if (h < 180) rgb = [0, c, x];
  else if (h < 240) rgb = [0, x, c];
  else if (h < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const toHex = (v: number): string =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`.toUpperCase();
}

const STEP = 0.02;
const MAX_STEPS = 40;

/**
 * Returns the brand color if it already reaches 3:1 on the given mode's card surface,
 * otherwise the first variant (HSL lightness nudged in 2% steps, up to 40 steps)
 * that does. Light surfaces darken, dark surfaces lighten. Null if none reaches 3:1.
 */
export function contrastSafeVariant(brand: string, mode: Mode): string | null {
  const surface = cardSurface(mode);
  if (contrastRatio(brand, surface) >= MARK_MIN_CONTRAST) return brand.toUpperCase();
  const [h, s, l] = hexToHsl(brand);
  const direction = mode === "light" ? -1 : 1;
  for (let i = 1; i <= MAX_STEPS; i++) {
    const nextL = Math.min(1, Math.max(0, l + direction * STEP * i));
    const candidate = hslToHex(h, s, nextL);
    if (contrastRatio(candidate, surface) >= MARK_MIN_CONTRAST) return candidate;
  }
  return null;
}
