import type { Theme, ThemeInput } from "./theme.js";
import { validateTheme } from "./validate.js";

/**
 * Validates a theme and returns it with brand.colorContrastSafe computed.
 * Object literals with keys outside ThemeInput (layout, spacing, radius, semantic colors)
 * are compile errors; unknown keys also fail at runtime.
 */
export function defineTheme(input: ThemeInput): Theme {
  const result = validateTheme(input);
  if (!result.ok) {
    throw new Error(`Invalid theme:\n- ${result.errors.join("\n- ")}`);
  }
  return result.theme;
}
