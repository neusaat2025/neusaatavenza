"use client";

import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

type Variant = "primary" | "secondary" | "ghost" | "destructive" | "outline";
type Size = "sm" | "md" | "lg";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  magnetic?: boolean;
  shine?: boolean;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  { variant = "primary", size = "md", magnetic = false, shine = false, loading = false, className, children, disabled, ...rest },
  forwardedRef,
) {
  // Retain the legacy decoration props for callers; enterprise controls stay still.
  void magnetic;
  void shine;
  const isDisabled = disabled || loading;

  const base =
    "pr-button cursor-pointer inline-flex items-center justify-center gap-2 rounded-(--pr-radius-sm) font-medium transition-[box-shadow,background-color,border-color,color,opacity] duration-(--pr-dur-fast) disabled:opacity-50 disabled:pointer-events-none";

  const sizeClass: Record<Size, string> = {
    sm: "min-h-9 px-3 text-sm",
    md: "min-h-10 px-4 text-sm",
    lg: "min-h-11 px-5 text-sm",
  };

  const variantClass: Record<Variant, string> = {
    primary: "text-white hover:brightness-95",
    secondary: "border hover:bg-(--pr-surface-raised)",
    ghost: "border border-transparent hover:border-(--pr-border) hover:bg-(--pr-surface-raised)",
    destructive: "text-white hover:brightness-95",
    outline: "border hover:bg-(--pr-surface-raised)",
  };

  const style: React.CSSProperties =
    variant === "primary"
      ? {
          background: "var(--pr-grad-primary)",
          boxShadow: "var(--pr-shadow-primary)",
        }
      : variant === "destructive"
        ? {
            background: "var(--pr-grad-danger)",
            boxShadow: "var(--pr-shadow-danger)",
          }
        : variant === "secondary"
          ? {
              background: "var(--pr-surface)",
              borderColor: "var(--pr-border)",
              color: "var(--pr-text-primary)",
              boxShadow: "var(--pr-shadow-sm)",
            }
          : variant === "outline"
            ? {
                background: "transparent",
                borderColor: "var(--pr-border-strong)",
                color: "var(--pr-text-primary)",
              }
            : {
                color: "var(--pr-text-primary)",
              };

  const spinnerSize: Record<Size, number> = { sm: 12, md: 14, lg: 15 };
  const spinner = loading ? (
    <svg
      aria-hidden
      width={spinnerSize[size]}
      height={spinnerSize[size]}
      viewBox="0 0 16 16"
      fill="none"
      style={{ animation: "spin 0.75s linear infinite", flexShrink: 0 }}
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  ) : null;


  return (
    <button
      ref={forwardedRef}
      style={style}
      className={cn(base, sizeClass[size], variantClass[variant], className)}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      {...rest}
    >
      {spinner}
      {children}
    </button>
  );
});
