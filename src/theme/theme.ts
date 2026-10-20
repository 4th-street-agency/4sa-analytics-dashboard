export type Mode = "light" | "dark";

export type FontWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;

export interface FontWeightSpec {
  family: string;
  weights: readonly FontWeight[];
}

export type LeadEventKey = "form_submit" | "phone_click" | "email_click";

export interface Theme {
  readonly clientName: string;
  readonly timeZone: string; // IANA, validated with Intl.DateTimeFormat
  readonly senderName: string;
  readonly brand: {
    readonly color: string; // #RRGGBB
    readonly colorContrastSafe?: string; // computed, never authored
  };
  readonly logo: { readonly svgPath: string; readonly faviconPath: string };
  readonly fonts: { readonly display: FontWeightSpec; readonly body: FontWeightSpec };
  readonly defaultMode: Mode;
  readonly leadEvents?: Partial<Record<LeadEventKey, string>>; // event-name overrides
  readonly defaults: { readonly kpiTarget: number /* 0..1 */; readonly defaultFunnel: string };
}

/**
 * What a theme author writes. Layout, sizes, spacing, radius and semantic colors
 * are not part of the shape, so object literals carrying them fail excess property checks.
 */
export type ThemeInput = Omit<Theme, "brand"> & {
  readonly brand: { readonly color: string };
};

/** Resolves to T only when T has no keys beyond Shape; otherwise never. */
export type Exact<T, Shape> = T extends Shape
  ? Exclude<keyof T, keyof Shape> extends never
    ? T
    : never
  : never;
