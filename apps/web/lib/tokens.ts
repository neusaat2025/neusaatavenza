

/** Light theme. Mirrors the `:root` block. */
export const colors = {
  brand: {
    50: "#eff6ff",
    100: "#dbeafe",
    200: "#bfdbfe",
    300: "#93c5fd",
    400: "#60a5fa",
    500: "#2563eb",
    600: "#1d4ed8",
    700: "#1e40af",
  },
  accent: { 400: "#7A6DD4", 500: "#5B4BC4" },
  violet: { 500: "#5B4BC4" },
  medical: { 50: "#E7F7EF", 500: "#26A269" },
  info: { 400: "#1971C2", 500: "#2563C9", 600: "#1E4FA3" },
  success: { 400: "#2F9E44", 500: "#218358", 600: "#1A6845" },
  warning: { 400: "#E67700", 500: "#A86100", 600: "#8A5000" },
  danger: { 400: "#C92A2A", 500: "#B4232F", 600: "#8F1B25" },
  surface: "#FFFFFF",
  surfaceTint: "#fafbfc",
  surfaceRaised: "#f9fafb",
  surfaceSoft: "#f3f4f6",
  nav: "#ffffff",
  border: "#e5e7eb",
  borderStrong: "#D1D5DB",
  text: {
    primary: "#111827",
    secondary: "#4b5563",
    muted: "#6B7280",
  },
} as const;

export const darkColors = {
  brand: {
    50: "#172554",
    100: "#1e3a5f",
    200: "#1e4070",
    300: "#3b82f6",
    400: "#60a5fa",
    500: "#93c5fd",
    600: "#bfdbfe",
    700: "#dbeafe",
  },
  accent: { 400: "#C0B6FF", 500: "#A99CFF" },
  violet: { 500: "#A99CFF" },
  medical: { 50: "#10291D", 500: "#51CF8F" },
  info: { 400: "#74C0FC", 500: "#4DABF7", 600: "#A5D8FF" },
  success: { 400: "#69DB7C", 500: "#51CF66", 600: "#8CE99A" },
  warning: { 400: "#FFC078", 500: "#FFA94D", 600: "#FFD8A8" },
  danger: { 400: "#FF8787", 500: "#FF6B6B", 600: "#FFA8A8" },
  surface: "#111827",
  surfaceTint: "#182235",
  surfaceRaised: "#030712",
  surfaceSoft: "#1f2937",
  nav: "#111827",
  border: "#374151",
  borderStrong: "#4b5563",
  text: {
    primary: "#F3F4F6",
    secondary: "#D1D5DB",
    muted: "#9CA3AF",
  },
} as const;

export type Palette = typeof colors | typeof darkColors;

/** Pick the palette matching the active theme. */
export function paletteFor(theme: "light" | "dark"): Palette {
  return theme === "dark" ? darkColors : colors;
}

export const typography = {
  fontFamily: "var(--font-inter), system-ui, -apple-system, 'Segoe UI', sans-serif",
  displayFamily: "var(--font-inter), system-ui, sans-serif",
  /** Upper bound of each fluid step — what these resolve to on a desktop viewport. */
  size: {
    xs: "12px",
    sm: "13px",
    base: "14px",
    lg: "18px",
    xl: "20px",
    "2xl": "24px",
    "3xl": "28px",
  },
} as const;

export const spacing = {
  1: "4px",
  2: "8px",
  3: "12px",
  4: "16px",
  6: "24px",
  8: "32px",
  12: "48px",
  16: "64px",
} as const;

/** Mobile's `AppRadius`. Controls tighter than cards, cards tighter than sheets. */
export const radius = {
  xs: "4px",
  sm: "8px",
  md: "8px",
  lg: "12px",
  xl: "12px",
  "2xl": "16px",
  full: "999px",
} as const;

/** Two-layer contact + ambient, per mobile's `AppElevation`. */
export const shadow = {
  sm: "0 1px 2px rgba(16, 24, 40, 0.04)",
  md: "0 2px 6px rgba(16, 24, 40, 0.06)",
  lg: "0 8px 20px -4px rgba(16, 24, 40, 0.12)",
  xl: "0 16px 40px -8px rgba(16, 24, 40, 0.18)",
} as const;

export const shadowDark = {
  sm: "0 1px 3px rgba(0, 0, 0, 0.25)",
  md: "0 4px 10px -2px rgba(0, 0, 0, 0.30)",
  lg: "0 12px 24px -4px rgba(0, 0, 0, 0.35)",
  xl: "0 24px 48px -12px rgba(0, 0, 0, 0.45)",
} as const;

export const easingPoints = [0.16, 1, 0.3, 1] as const;

/** Material 3 "emphasized". Mobile names this its default for page-level motion. */
export const easingEmphasizedPoints = [0.2, 0, 0, 1] as const;

/** Page *exit*: accelerate away. The one curve that is not an ease-out. */
export const easingExitPoints = [0.4, 0, 1, 1] as const;

type Bezier = readonly [number, number, number, number];
const bezier = (p: Bezier) => `cubic-bezier(${p.join(", ")})`;

export const easing = bezier(easingPoints);
export const easingEmphasized = bezier(easingEmphasizedPoints);
export const easingExit = bezier(easingExitPoints);

/** Milliseconds, mirroring `--pr-dur-*`. Mobile's `AppMotion` scale. */
export const duration = {
  instant: 90,
  fast: 180,
  base: 180,
  slow: 240,
  xslow: 320,
} as const;

/** motion/react takes seconds; the tokens are authored in milliseconds. */
export const seconds = (ms: number) => ms / 1000;

export function chartPaletteFor(theme: "light" | "dark") {
  const c = paletteFor(theme);
  return [
    c.brand[500],
    c.accent[500],
    c.medical[500],
    c.warning[400],
    c.danger[500],
    c.info[500],
  ] as const;
}

/** Light-theme chart palette. Prefer `chartPaletteFor(theme)` in new code. */
export const chartPalette = chartPaletteFor("light");

export const mapColors = {
  /** Visit / stop lifecycle. */
  completed: colors.success[400],
  missed: colors.danger[400],
  inProgress: colors.warning[400],
  planned: colors.info[400],
  /** Presence. */
  online: colors.success[400],
  away: colors.warning[400],
  offline: "#94A3B8",
  /** Geometry drawn over tiles. */
  geofence: colors.medical[500],
  trail: colors.accent[500],
  checkIn: colors.danger[400],
  route: colors.brand[500],
  /** Entity kinds on the nearby-stops and route maps. */
  doctor: colors.info[400],
  chemist: colors.success[400],
  stockist: colors.warning[400],
  farm: colors.violet[500],
  /** Selected-pin ink. Near-black by design: it must out-rank every hue above. */
  pinSelected: "#111827",
  /** Coverage heat, low to high. */
  heatNone: "#94A3B8",
  heatLow: colors.success[400],
  heatMid: colors.warning[400],
  heatHigh: colors.danger[400],
} as const;

/**
 * Avatar background ramp, cycled by name hash.
 *
 * Held the previous indigo brand and the previous teal accent, so team avatars
 * kept painting the old identity after the retheme.
 */
export const avatarColors = [
  colors.brand[500],
  colors.accent[500],
  colors.medical[500],
  colors.info[500],
  colors.danger[500],
  colors.warning[400],
  colors.brand[700],
  "#B02A69",
] as const;

export type ColorToken = keyof typeof colors;
