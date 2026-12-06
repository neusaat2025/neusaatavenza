import { AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";

interface FieldProps {
  label?: React.ReactNode;
  /** id of the control this field wraps — links label, hint, and error for a11y. */
  htmlFor?: string;
  icon?: React.ReactNode;
  required?: boolean;
  hint?: string;
  error?: string | null;
  className?: string;
  children: React.ReactNode;
}

/**
 * Form field wrapper: label + control + hint/error with consistent spacing.
 *
 * Pass `htmlFor` matching the control's `id` so the label, hint, and error are
 * associated. When `error` is set, wire the control with
 * `aria-invalid` + `aria-describedby={`${id}-error`}` and add the
 * `pr-input--error` class for the red border.
 */
export function Field({ label, htmlFor, icon, required, hint, error, className, children }: FieldProps) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label && (
        <label htmlFor={htmlFor} className="flex items-center gap-2 text-sm font-medium">
          {icon}
          {label}
          {required && (
            <span aria-hidden style={{ color: "var(--pr-danger-500)" }}>
              *
            </span>
          )}
        </label>
      )}
      {children}
      {hint && !error && (
        <p id={htmlFor ? `${htmlFor}-hint` : undefined} className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          {hint}
        </p>
      )}
      {error && (
        <p
          id={htmlFor ? `${htmlFor}-error` : undefined}
          role="alert"
          className="pr-field-error flex items-center gap-1 text-xs font-medium"
        >
          <AlertCircle size={12} aria-hidden className="shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}

/** Form-level error banner — reuses the shared `.pr-alert` danger treatment. */
export function FormError({ message, className }: { message?: string | null; className?: string }) {
  if (!message) return null;
  return (
    <div role="alert" className={cn("pr-alert pr-alert-danger text-sm", className)}>
      <AlertCircle size={16} className="pr-alert-icon" aria-hidden />
      <span>{message}</span>
    </div>
  );
}
