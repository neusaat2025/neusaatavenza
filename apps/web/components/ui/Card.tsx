import { cn } from "@/lib/utils";

type Variant = "resting" | "elevated" | "flat";

type Tone = "brand" | "accent" | "success" | "warning" | "danger" | "info";

export function Card({
  children,
  variant = "resting",
  tone,
  className,
  as: Tag = "div",
  style,
  ...rest
}: {
  children?: React.ReactNode;

  variant?: Variant;

  tone?: Tone;
  className?: string;
  as?: "div" | "section" | "article" | "li";
} & React.HTMLAttributes<HTMLElement>) {
  const tonal = tone
    ? {
        background: `color-mix(in srgb, var(--pr-${tone}-500) 5%, var(--pr-surface))`,
        borderColor: `color-mix(in srgb, var(--pr-${tone}-500) 22%, transparent)`,
      }
    : undefined;

  return (
    <Tag
      className={cn(
        "pr-panel",
        variant === "elevated" && "shadow-(--pr-shadow-lg)",
        variant === "flat" && "shadow-none",
        className,
      )}
      // `style` is destructured out of `rest` above; spreading `rest` after
      // this attribute would otherwise put the caller's style back on top and
      // silently drop the tonal fill.
      style={{ ...tonal, ...style }}
      {...rest}
    >
      {children}
    </Tag>
  );
}

export function CardBody({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  return <div className={cn("p-4 sm:p-5", className)}>{children}</div>;
}
