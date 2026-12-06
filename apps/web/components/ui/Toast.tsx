"use client";

import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { duration, easingPoints, seconds } from "@/lib/tokens";

type ToastTone = "neutral" | "success" | "warning" | "danger" | "info";

interface ToastInput {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** Auto-dismiss after this many ms. Pass 0 to keep until dismissed. Default 4500. */
  duration?: number;
}

interface ToastItem extends Required<Omit<ToastInput, "description" | "duration">> {
  id: string;
  description?: string;
  duration: number;
}

interface ToastContextValue {
  toast: (input: ToastInput) => string;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const toneStyle: Record<ToastTone, { color: string; bg: string; border: string; Icon: LucideIcon }> = {
  neutral: { color: "var(--pr-text-secondary)", bg: "var(--pr-surface)", border: "var(--pr-border)", Icon: Info },
  success: { color: "var(--pr-success-500)", bg: "var(--pr-surface)", border: "color-mix(in srgb, var(--pr-success-500) 28%, var(--pr-border))", Icon: CheckCircle2 },
  warning: { color: "var(--pr-warning-500)", bg: "var(--pr-surface)", border: "color-mix(in srgb, var(--pr-warning-500) 28%, var(--pr-border))", Icon: AlertTriangle },
  danger: { color: "var(--pr-danger-500)", bg: "var(--pr-surface)", border: "color-mix(in srgb, var(--pr-danger-500) 28%, var(--pr-border))", Icon: XCircle },
  info: { color: "var(--pr-info-500)", bg: "var(--pr-surface)", border: "color-mix(in srgb, var(--pr-info-500) 28%, var(--pr-border))", Icon: Info },
};

/**
 * Toast provider — mount once near the app root. Exposes `useToast()` so any
 * client component can surface transient feedback without hand-rolling banners.
 */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const toast = useCallback(
    (input: ToastInput) => {
      const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const item: ToastItem = {
        id,
        title: input.title,
        description: input.description,
        tone: input.tone ?? "neutral",
        duration: input.duration ?? 4500,
      };
      setItems((prev) => [...prev, item]);
      if (item.duration > 0) {
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), item.duration),
        );
      }
      return id;
    },
    [dismiss],
  );

  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <Toaster items={items} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

function Toaster({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: string) => void }) {
  return (
    <div
      className="fixed inset-x-4 bottom-4 z-[100] ml-auto flex max-w-sm flex-col gap-2 sm:left-auto"
      role="region"
      aria-label="Notifications"
    >
      <AnimatePresence initial={false}>
        {items.map((t) => {
          const s = toneStyle[t.tone];
          return (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 24, scale: 0.96, transition: { duration: seconds(duration.fast) } }}
              transition={{ duration: seconds(duration.base), ease: easingPoints }}
              role="status"
              aria-live="polite"
              className="flex items-start gap-3 rounded-(--pr-radius-sm) border p-3.5 shadow-(--pr-shadow-lg)"
              style={{ background: s.bg, borderColor: s.border }}
            >
              <s.Icon size={18} aria-hidden className="mt-0.5 shrink-0" style={{ color: s.color }} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold" style={{ color: s.color }}>
                  {t.title}
                </p>
                {t.description && (
                  <p className="mt-0.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
                    {t.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => onDismiss(t.id)}
                className={cn("inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-(--pr-radius-sm) transition-colors hover:bg-(--pr-surface-raised)")}
                style={{ color: s.color }}
              >
                <X size={14} />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

/** Access the toast dispatcher. Must be used under `<ToastProvider>`. */
export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within <ToastProvider>");
  return ctx;
}
