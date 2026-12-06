"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { api } from "@/lib/apiClient";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { email } });
      setSent(true);
    } catch {
      setError("Could not send the email. Please try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="pr-panel w-full max-w-115 space-y-4 p-6 sm:p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Check your email</h1>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          If an account exists for <strong>{email}</strong>, we have sent a link to reset the password. It works for one hour.
        </p>
        <Link className="text-sm underline" href="/login">Back to sign in</Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="pr-panel w-full max-w-115 space-y-5 p-6 sm:p-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Forgot your password?</h1>
        <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>Enter your email and we will send you a reset link.</p>
      </div>
      <FormError message={error} />
      <Field label="Email" htmlFor="fp-email" required>
        <input id="fp-email" type="email" autoComplete="email" required className="pr-input" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Button type="submit" className="w-full" loading={busy}>Send reset link</Button>
      <Link className="block text-center text-sm underline" href="/login">Back to sign in</Link>
    </form>
  );
}
