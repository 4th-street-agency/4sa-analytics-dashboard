import {
  CARD_SURFACE_DARK,
  CARD_SURFACE_LIGHT,
  MARK_MIN_CONTRAST,
  contrastRatio,
  contrastSafeVariant,
  isHexColor,
} from "./contrast.js";
import type { FontWeight, FontWeightSpec, LeadEventKey, Mode, Theme } from "./theme.js";

const ALLOWED_KEYS = new Set([
  "clientName",
  "timeZone",
  "senderName",
  "brand",
  "logo",
  "fonts",
  "defaultMode",
  "leadEvents",
  "defaults",
]);
const ALLOWED_WEIGHTS: readonly number[] = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const LEAD_KEYS: readonly string[] = ["form_submit", "phone_click", "email_click"];

type Result = { ok: true; theme: Theme } | { ok: false; errors: string[] };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function checkFont(path: string, v: unknown, errors: string[]): void {
  if (!isRecord(v)) {
    errors.push(`${path} must be an object`);
    return;
  }
  if (!isNonEmptyString(v["family"])) errors.push(`${path}.family must be a non-empty string`);
  const w = v["weights"];
  if (!Array.isArray(w) || w.length === 0) {
    errors.push(`${path}.weights must be a non-empty array`);
  } else if (!w.every((x) => typeof x === "number" && ALLOWED_WEIGHTS.includes(x))) {
    errors.push(`${path}.weights must only contain 100, 200, ... 900`);
  }
}

export function validateTheme(input: unknown): Result {
  if (!isRecord(input)) return { ok: false, errors: ["theme must be an object"] };
  const errors: string[] = [];

  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) errors.push(`Unknown theme key: ${key}`);
  }

  for (const key of ["clientName", "senderName"] as const) {
    if (!isNonEmptyString(input[key])) errors.push(`${key} must be a non-empty string`);
  }

  const tz = input["timeZone"];
  if (!isNonEmptyString(tz)) errors.push("timeZone must be a non-empty string");
  else if (!validTimeZone(tz)) errors.push(`timeZone ${tz} is not a valid IANA time zone`);

  const mode = input["defaultMode"];
  const modeOk = mode === "light" || mode === "dark";
  if (!modeOk) errors.push('defaultMode must be "light" or "dark"');

  const brand = input["brand"];
  if (!isRecord(brand)) {
    errors.push("brand must be an object");
  } else if (Object.keys(brand).some((k) => k !== "color")) {
    // colorContrastSafe is computed, so authoring it is rejected too
    const bad = Object.keys(brand).filter((k) => k !== "color");
    errors.push(`Unknown brand key: ${bad.join(", ")}`);
  } else if (typeof brand["color"] !== "string" || !isHexColor(brand["color"])) {
    errors.push("brand.color must be a #RRGGBB hex color");
  } else {
    // Both surfaces are checked, since the dashboard can render in either mode.
    const surfaces: readonly [string, string][] = [
      ["light", CARD_SURFACE_LIGHT],
      ["dark", CARD_SURFACE_DARK],
    ];
    for (const [name, surface] of surfaces) {
      const ratio = contrastRatio(brand["color"], surface);
      if (ratio < MARK_MIN_CONTRAST) {
        errors.push(
          `brand.color ${brand["color"]} is ${ratio.toFixed(2)}:1 against the ${name} card surface; minimum ${MARK_MIN_CONTRAST}:1`,
        );
      }
    }
  }

  const logo = input["logo"];
  if (!isRecord(logo)) {
    errors.push("logo must be an object");
  } else {
    if (!isNonEmptyString(logo["svgPath"])) errors.push("logo.svgPath must be a non-empty string");
    if (!isNonEmptyString(logo["faviconPath"])) errors.push("logo.faviconPath must be a non-empty string");
  }

  const fonts = input["fonts"];
  if (!isRecord(fonts)) {
    errors.push("fonts must be an object");
  } else {
    checkFont("fonts.display", fonts["display"], errors);
    checkFont("fonts.body", fonts["body"], errors);
  }

  const defaults = input["defaults"];
  if (!isRecord(defaults)) {
    errors.push("defaults must be an object");
  } else {
    const t = defaults["kpiTarget"];
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 1) {
      errors.push("defaults.kpiTarget must be a number between 0 and 1");
    }
    if (!isNonEmptyString(defaults["defaultFunnel"])) {
      errors.push("defaults.defaultFunnel must be a non-empty string");
    }
  }

  const lead = input["leadEvents"];
  if (lead !== undefined) {
    if (!isRecord(lead)) {
      errors.push("leadEvents must be an object");
    } else {
      for (const [k, v] of Object.entries(lead)) {
        if (!LEAD_KEYS.includes(k)) errors.push(`Unknown leadEvents key: ${k}`);
        else if (!isNonEmptyString(v)) errors.push(`leadEvents.${k} must be a non-empty string`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  // All checks passed, so these assertions reflect what was validated above.
  const b = brand as Record<string, string>;
  const l = logo as Record<string, string>;
  const f = fonts as Record<string, FontWeightSpec>;
  const d = defaults as Record<string, unknown>;
  const m = mode as Mode;
  const brandColor = (b["color"] as string).toUpperCase();
  // Safe variant is for the other mode, since the default mode already passed at 3:1.
  const otherMode: Mode = m === "light" ? "dark" : "light";
  const colorContrastSafe = contrastSafeVariant(brandColor, otherMode) ?? brandColor;

  const theme: Theme = {
    clientName: input["clientName"] as string,
    timeZone: tz as string,
    senderName: input["senderName"] as string,
    brand: { color: brandColor, colorContrastSafe },
    logo: { svgPath: l["svgPath"] as string, faviconPath: l["faviconPath"] as string },
    fonts: {
      display: copyFont(f["display"] as FontWeightSpec),
      body: copyFont(f["body"] as FontWeightSpec),
    },
    defaultMode: m,
    ...(lead === undefined
      ? {}
      : { leadEvents: { ...(lead as Partial<Record<LeadEventKey, string>>) } }),
    defaults: {
      kpiTarget: d["kpiTarget"] as number,
      defaultFunnel: d["defaultFunnel"] as string,
    },
  };
  return { ok: true, theme };
}

function copyFont(spec: FontWeightSpec): FontWeightSpec {
  return { family: spec.family, weights: [...spec.weights] as FontWeight[] };
}
