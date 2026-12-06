import { VENDOR_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";

/** "Powered by Neusaat Technologies" — small, muted, never a link. */
export function PoweredBy({ className }: { className?: string }) {
  return (
    <p className={cn("text-[11px] leading-4", className)} style={{ color: "var(--pr-text-muted)" }}>
      Powered by <span className="font-medium">{VENDOR_NAME}</span>
    </p>
  );
}
