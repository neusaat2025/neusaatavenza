export interface AppBranding {
  appName: string;
  title: string;
  subtitle: string;
  browserTitle: string;
  iconText: string;
  iconUrl?: string;
}

/** Immediate, build-time identity used before tenant branding is available. */
export const PACKAGED_BRANDING = {
  appName: "Neusaat Avenza",
  title: "Neusaat Avenza",
  subtitle: "Field intelligence suite",
  browserTitle: "Neusaat Avenza",
  iconText: "NA",
  iconUrl: "/brand/avenza-mark.png",
} satisfies AppBranding;

/**
 * The animated Neusaat Avenza mark (a glow sweeping along the arrow), on a
 * white square. It is drawn for a white background, so always show it on a
 * white plate, including in dark mode.
 */
export const ANIMATED_MARK_URL = "/brand/avenza-logo-animated.gif";

export function resolveBranding(remote?: Partial<AppBranding> | null): AppBranding {
  return {
    ...PACKAGED_BRANDING,
    ...(remote ?? {}),
    iconUrl: remote?.iconUrl?.trim() || PACKAGED_BRANDING.iconUrl,
  };
}
