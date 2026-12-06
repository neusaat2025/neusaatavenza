"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { KeyRound, Send, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { ApiError } from "@/lib/apiClient";
import {
  fetchOrderConfirmationCode,
  sendOrderConfirmationCode,
  type OtpChallenge,
} from "@/lib/api";

/**
 * The customer's sign-off on an order leaving draft.
 *
 * The code is texted to the number on the customer's own master record and read
 * back to whoever is operating this screen. Nothing here chooses the destination
 * and nothing here ever sees the code before it is typed: both are the server's,
 * because the person at this screen is the person the control exists to
 * constrain.
 *
 * So the dialog's job is narrow — say which phone to check, take six digits, and
 * be honest about what is left. It deliberately shows the attempts remaining: a
 * customer reading digits down a bad line gets them wrong, and "incorrect code"
 * with no count is how someone burns a challenge without realising.
 */
export function OrderConfirmationDialog({
  kind,
  orderId,
  targetStatus,
  statusLabel,
  /** Runs with the code once it has been typed. Throws to keep the dialog open. */
  onConfirm,
  onClose,
}: {
  kind: "primary" | "secondary";
  orderId: string;
  targetStatus: string;
  statusLabel: string;
  onConfirm: (otp: string) => Promise<void>;
  onClose: () => void;
}) {
  const [code, setCode] = useState("");
  const [challenge, setChallenge] = useState<OtpChallenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const send = useMutation({
    mutationFn: () => sendOrderConfirmationCode(kind, orderId, targetStatus),
    onSuccess: ({ challenge: next }) => {
      setChallenge(next);
      setCooldown(next.resendAfterSeconds);
      setError(null);
      setCode("");
      inputRef.current?.focus();
    },
    onError: (err: unknown) => setError(messageOf(err)),
  });

  // Adopt a code that is already in flight rather than sending a second SMS.
  //
  // Reopening this dialog — or reloading the page mid-confirmation — used to be
  // indistinguishable from starting over, and every "start over" is another
  // message to a real customer and another of a finite number of resends.
  useEffect(() => {
    let cancelled = false;
    fetchOrderConfirmationCode(kind, orderId, targetStatus)
      .then(({ challenge: existing }) => {
        if (cancelled) return;
        if (existing) {
          setChallenge(existing);
          setCooldown(existing.resendAfterSeconds);
        } else {
          send.mutate();
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(messageOf(err));
      });
    return () => { cancelled = true; };
    // Deliberately once per dialog: re-running this would resend.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const confirm = useMutation({
    mutationFn: () => onConfirm(code.replace(/\D/g, "")),
    onError: (err: unknown) => {
      setError(messageOf(err));
      // The server counts the attempt, so its number is the true one.
      const remaining = attemptsRemainingOf(err);
      if (remaining !== null) {
        setChallenge((c) => (c ? { ...c, attemptsRemaining: remaining } : c));
      }
      setCode("");
      inputRef.current?.focus();
    },
  });

  const ready = code.replace(/\D/g, "").length >= 4;
  const busy = confirm.isPending || send.isPending;

  return (
    <Modal open onClose={onClose} title={`${statusLabel} — customer confirmation`}>
      <div className="space-y-4">
        <p className="flex items-start gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          <ShieldCheck size={16} className="mt-0.5 shrink-0" style={{ color: "var(--pr-brand-600)" }} />
          {challenge ? (
            <span>
              A confirmation code has been sent to{" "}
              <strong style={{ color: "var(--pr-text-primary)" }}>{challenge.customerName}</strong> on
              the mobile number ending{" "}
              <strong style={{ color: "var(--pr-text-primary)" }}>{challenge.maskedPhone}</strong>. Ask
              them to read it back.
            </span>
          ) : (
            <span>Sending a confirmation code to the customer…</span>
          )}
        </p>

        <label className="block">
          <span className="pr-field-label">Code from the customer</span>
          <input
            ref={inputRef}
            className="pr-input mt-1 text-center text-lg tracking-[0.4em] tabular-nums"
            // `numeric` rather than `number`: a spinner on an OTP field is
            // meaningless, and leading zeros are legitimate codes.
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={8}
            value={code}
            onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setError(null); }}
            onKeyDown={(e) => { if (e.key === "Enter" && ready && !busy) confirm.mutate(); }}
            placeholder="······"
            aria-label="Confirmation code from the customer"
          />
        </label>

        {challenge && (
          <p className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
            {challenge.attemptsRemaining} attempt{challenge.attemptsRemaining === 1 ? "" : "s"} left ·{" "}
            {challenge.resendsRemaining} resend{challenge.resendsRemaining === 1 ? "" : "s"} left
          </p>
        )}

        {error && (
          <p role="alert" className="text-sm" style={{ color: "var(--pr-danger-600)" }}>
            {error}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="secondary"
            disabled={busy || cooldown > 0 || (challenge?.resendsRemaining ?? 1) <= 0}
            onClick={() => send.mutate()}
          >
            <Send size={14} />
            {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
          </Button>
          <div className="flex items-center gap-2">
            <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button disabled={!ready || busy} onClick={() => confirm.mutate()}>
              <KeyRound size={14} /> {confirm.isPending ? "Confirming…" : statusLabel}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** The server's sentence, which is written for a rep, in preference to ours. */
function messageOf(err: unknown): string {
  if (err instanceof ApiError) {
    const details = err.details as { message?: string } | undefined;
    return details?.message ?? err.message;
  }
  return err instanceof Error ? err.message : "Something went wrong";
}

/** The attempt count the server reports, when it reports one. */
function attemptsRemainingOf(err: unknown): number | null {
  if (!(err instanceof ApiError)) return null;
  const details = err.details as { attemptsRemaining?: unknown } | undefined;
  return typeof details?.attemptsRemaining === "number" ? details.attemptsRemaining : null;
}

/**
 * Whether a failed transition was refused for want of a customer's code.
 *
 * Exported so the order pages can react to the server's refusal instead of
 * deciding for themselves whether a code is needed — the tenant setting, the
 * transition table and the provider's health all live server-side, and a client
 * that guessed would be wrong the moment any of them changed.
 */
export function needsCustomerConfirmation(err: unknown): boolean {
  return err instanceof ApiError && err.status === 428 &&
    (err.details as { error?: string } | undefined)?.error === "otp_required";
}
