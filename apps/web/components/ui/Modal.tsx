"use client";

import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { fadeIn, scaleIn } from "@/lib/animations";
import { Button } from "@/components/ui/Button";

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  description?: string;
  maxWidth?: number;
  /**
   * Protect user-entered values from accidental backdrop, Escape, close-button
   * and marked Cancel-button dismissal. Changes are detected from form events
   * unless an explicit dirty value is supplied.
   */
  protectUnsaved?: boolean;
  dirty?: boolean;
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  maxWidth = 520,
  protectUnsaved = false,
  dirty,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [interactionDirty, setInteractionDirty] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const hasUnsavedChanges = dirty ?? interactionDirty;

  useEffect(() => {
    if (!open) {
      setInteractionDirty(false);
      setConfirmingDiscard(false);
    }
  }, [open]);

  const requestClose = useCallback(() => {
    if (protectUnsaved && hasUnsavedChanges) {
      setConfirmingDiscard(true);
      return;
    }
    onClose();
  }, [hasUnsavedChanges, onClose, protectUnsaved]);

  const discardAndClose = useCallback(() => {
    setInteractionDirty(false);
    setConfirmingDiscard(false);
    onClose();
  }, [onClose]);

  const dismissCurrentLayer = useCallback(() => {
    if (confirmingDiscard) {
      setConfirmingDiscard(false);
      return;
    }
    requestClose();
  }, [confirmingDiscard, requestClose]);

  useFocusTrap(ref as React.RefObject<HTMLElement>, open, dismissCurrentLayer);

  function markDirty() {
    if (protectUnsaved && dirty === undefined) setInteractionDirty(true);
  }

  function interceptMarkedDismiss(event: React.MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (!target.closest("[data-modal-close]")) return;
    event.preventDefault();
    event.stopPropagation();
    requestClose();
  }

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            variants={fadeIn}
            initial="hidden"
            animate="visible"
            exit="hidden"
            onClick={dismissCurrentLayer}
            className="fixed inset-0 z-50 bg-black/40"
            aria-hidden
          />
          <motion.div
            ref={ref}
            variants={scaleIn}
            initial="hidden"
            animate="visible"
            exit="exit"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
            aria-describedby={confirmingDiscard || description ? "modal-description" : undefined}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none"
          >
            <div
              className="pr-modal-surface"
              style={{
                background: "var(--pr-grad-surface)",
                borderColor: "var(--pr-border)",
                maxWidth,
                maxHeight: "90vh",
                boxShadow: "var(--pr-shadow-xl)",
              }}
            >
              {/* sticky header */}
              <div
                className="pr-modal-header"
                style={{ borderColor: "var(--pr-border)" }}
              >
                <div>
                  <h2 id="modal-title" className="text-lg font-semibold">
                    {confirmingDiscard ? "Discard changes?" : title}
                  </h2>
                  {confirmingDiscard ? (
                    <p
                      id="modal-description"
                      className="text-sm mt-1 max-w-xl"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      Your unsaved entries will be lost.
                    </p>
                  ) : description ? (
                    <p
                      id="modal-description"
                      className="text-sm mt-1 max-w-xl"
                      style={{ color: "var(--pr-text-secondary)" }}
                    >
                      {description}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label={confirmingDiscard ? "Keep editing" : "Close dialog"}
                  onClick={dismissCurrentLayer}
                  className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-(--pr-radius-sm) hover:bg-(--pr-surface-raised)"
                >
                  <X size={16} />
                </button>
              </div>
              {/* scrollable body */}
              {confirmingDiscard ? (
                <div className="pr-modal-body">
                  <div className="flex items-start gap-3 rounded-(--pr-radius-md) p-4"
                    style={{ background: "var(--pr-warning-subtle)", border: "1px solid var(--pr-border)" }}>
                    <AlertTriangle className="mt-0.5 shrink-0" size={18} style={{ color: "var(--pr-warning)" }} />
                    <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                      You have changes that have not been saved. Discard them, or return to the form and continue editing.
                    </p>
                  </div>
                  <div className="mt-5 flex justify-end gap-3">
                    <Button variant="secondary" onClick={() => setConfirmingDiscard(false)}>Keep editing</Button>
                    <Button variant="destructive" onClick={discardAndClose}>Discard changes</Button>
                  </div>
                </div>
              ) : (
                <div
                  className="pr-modal-body"
                  onInputCapture={markDirty}
                  onChangeCapture={markDirty}
                  onClickCapture={interceptMarkedDismiss}
                >
                  {children}
                </div>
              )}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
