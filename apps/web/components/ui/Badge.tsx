import { AlertTriangle, CheckCircle2, Circle, Info, Sparkles, XCircle, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

type Tone = "neutral" | "brand" | "success" | "warning" | "danger" | "info";

const styles: Record<Tone, { bg: string; color: string; border: string }> = {
  neutral: { bg: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)", border: "var(--pr-border)" },
  brand: { bg: "var(--pr-brand-subtle)", color: "var(--pr-brand-600)", border: "color-mix(in srgb, var(--pr-brand-500) 22%, transparent)" },
  success: { bg: "var(--pr-success-subtle)", color: "var(--pr-success-600)", border: "color-mix(in srgb, var(--pr-success-500) 24%, transparent)" },
  warning: { bg: "var(--pr-warning-subtle)", color: "var(--pr-warning-600)", border: "color-mix(in srgb, var(--pr-warning-500) 25%, transparent)" },
  danger: { bg: "var(--pr-danger-subtle)", color: "var(--pr-danger-600)", border: "color-mix(in srgb, var(--pr-danger-500) 24%, transparent)" },
  info: { bg: "var(--pr-info-subtle)", color: "var(--pr-info-600)", border: "color-mix(in srgb, var(--pr-info-500) 24%, transparent)" },
};

// Per-tone glyph so status is legible without relying on color alone (a11y).
const toneIcon: Record<Tone, LucideIcon> = {
  neutral: Circle,
  brand: Sparkles,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
  info: Info,
};

export function Badge({
  children,
  tone = "neutral",
  className,
  withIcon = false,
}: {
  children: React.ReactNode;
  tone?: Tone;
  className?: string;
  /** Render a tone glyph before the label so meaning survives in grayscale. */
  withIcon?: boolean;
}) {
  const s = styles[tone];
  const Icon = toneIcon[tone];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-xs border px-2 py-0.5 text-xs font-semibold",
        className,
      )}
      style={{ background: s.bg, color: s.color, borderColor: s.border }}
    >
      {withIcon && <Icon size={11} strokeWidth={2.4} aria-hidden className="shrink-0" />}
      {children}
    </span>
  );
}
