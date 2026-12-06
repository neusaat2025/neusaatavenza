import { AvenzaLogo } from "@/components/brand/AvenzaLogo";

export default function Loading() {
  return (
    <div
      className="min-h-[60vh] flex flex-col items-center justify-center gap-4"
      role="status"
      aria-live="polite"
    >
      <AvenzaLogo size={64} animated />
      <span className="text-sm" style={{ color: "var(--pr-text-muted)" }}>
        Loading…
      </span>
    </div>
  );
}
