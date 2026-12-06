/* eslint-disable @next/next/no-img-element -- small static brand files; next/image adds nothing here */
import { ANIMATED_MARK_URL, PACKAGED_BRANDING } from "@/lib/branding";
import { cn } from "@/lib/utils";

/**
 * The Neusaat Avenza mark on a white plate. Both files are drawn for a light
 * background (the deep-blue base of the mark disappears on dark surfaces), so
 * the plate stays white in dark mode too.
 *
 * `animated` shows the GIF (a glow sweeping along the arrow). Use it where the
 * product introduces itself or waits (sign-in, loading), not in dense chrome.
 */
export function AvenzaLogo({ size = 40, animated = false, className }: { size?: number; animated?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden border border-(--pr-border) bg-white shadow-(--pr-shadow-sm)", className)}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.28), padding: Math.round(size * 0.08) }}
    >
      <img
        src={animated ? ANIMATED_MARK_URL : PACKAGED_BRANDING.iconUrl}
        alt=""
        width={size}
        height={size}
        className="h-full w-full object-contain"
        decoding="async"
      />
    </span>
  );
}
