import { cn } from "@/lib/utils";

type Variant = "text" | "rect" | "circle" | "card";

interface Props {
  variant?: Variant;
  width?: number | string;
  height?: number | string;
  count?: number;
  className?: string;
}

export function Skeleton({
  variant = "text",
  width,
  height,
  count = 1,
  className,
}: Props) {
  const items = Array.from({ length: count });
  return (
    <>
      {items.map((_, i) => (
        <span
          key={i}
          aria-hidden
          className={cn(
            "pr-shimmer inline-block",
            variant === "circle" && "rounded-full",
            variant === "rect" && "rounded-md",
            variant === "card" && "rounded-(--pr-radius-sm)",
            variant === "text" && "rounded-sm",
            className,
          )}
          style={{
            width:
              width ??
              (variant === "circle"
                ? 32
                : variant === "card"
                  ? "100%"
                  : variant === "rect"
                    ? "100%"
                    : "60%"),
            height:
              height ??
              (variant === "circle"
                ? 32
                : variant === "card"
                  ? 140
                  : variant === "rect"
                    ? 16
                    : 12),
            display: variant === "text" ? "block" : undefined,
            marginBottom: variant === "text" && count > 1 ? 8 : undefined,
          }}
        />
      ))}
    </>
  );
}
