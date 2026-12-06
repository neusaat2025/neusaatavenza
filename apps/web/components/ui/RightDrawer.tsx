"use client";

import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { useRef } from "react";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { duration, seconds } from "@/lib/tokens";

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  "aria-label"?: string;
}

export function RightDrawer({
  open,
  onClose,
  title,
  description,
  icon,
  children,
  footer,
  width = 520,
  "aria-label": ariaLabel,
}: Props) {
  const drawerRef = useRef<HTMLElement>(null);
  useFocusTrap(drawerRef, open, onClose);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: seconds(duration.fast) }}
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/40"
            style={{ pointerEvents: open ? "auto" : "none" }}
            aria-hidden
          />
          <motion.aside
            ref={drawerRef}
            initial={{ x: width }}
            animate={{ x: 0 }}
            exit={{ x: width }}
            transition={{ type: "spring", stiffness: 360, damping: 32 }}
            className="pr-drawer fixed top-0 right-0 bottom-0 z-50 flex flex-col"
            style={{
              width: `min(100vw, ${width}px)`,
              background: "var(--pr-surface)",
              boxShadow: "var(--pr-shadow-xl)",
              pointerEvents: open ? "auto" : "none",
            }}
            role="dialog"
            aria-modal="true"
            aria-label={ariaLabel ?? title}
          >
            {/* Header */}
            <div
              className="pr-drawer-header"
              style={{ borderColor: "var(--pr-border)" }}
            >
              <div className="flex items-center gap-3 min-w-0">
                {icon && (
                  <span className="shrink-0" style={{ color: "var(--pr-brand-600)" }}>
                    {icon}
                  </span>
                )}
                <div className="min-w-0">
                  <div
                    className="text-sm font-semibold truncate"
                    style={{ color: "var(--pr-text-primary)" }}
                  >
                    {title}
                  </div>
                  {description && (
                    <div
                      className="text-xs truncate"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      {description}
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="ml-3 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-(--pr-radius-sm) transition hover:bg-(--pr-surface-raised)"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="pr-drawer-body">{children}</div>

            {/* Footer */}
            {footer && (
              <div
                className="pr-drawer-footer"
                style={{ borderColor: "var(--pr-border)" }}
              >
                {footer}
              </div>
            )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
