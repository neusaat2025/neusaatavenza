"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { api } from "@/lib/apiClient";

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordForm />
    </Suspense>
  );
}

function ResetPasswordForm() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const invite = params.get("invite") === "1";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== confirm) return setError("The two passwords do not match.");
    setBusy(true);
    try {
      await api("/auth/reset-password", { method: "POST", body: { token, password } });
      setDone(true);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(
        status === 400
          ? "This link has expired or was already used. Ask your administrator to send a new invitation."
          : status === 409
            ? "This account is managed by the HR system, so its password cannot be changed here."
            : "Could not set the password. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <div className="pr-panel w-full max-w-115 space-y-4 p-6 sm:p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Link not valid</h1>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Open the link from your email again, or request a new one.</p>
        <Link className="text-sm underline" href="/forgot-password">Request a reset link</Link>
      </div>
    );
  }

  if (done) {
    return (
      <div className="pr-panel w-full max-w-115 space-y-4 p-6 sm:p-8">
        <h1 className="text-2xl font-semibold tracking-tight">Password saved</h1>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>You can now sign in with your email and new password.</p>
        <Link href="/login"><Button className="w-full">Go to sign in</Button></Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="pr-panel w-full max-w-115 space-y-5 p-6 sm:p-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{invite ? "Choose your password" : "Reset your password"}</h1>
        <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          {invite ? "Welcome to Neusaat Avenza. Set a password to finish creating your account." : "Enter a new password for your account."}
        </p>
      </div>
      <FormError message={error} />
      <Field label="New password" htmlFor="rp-pass" required hint="At least 8 characters.">
        <input id="rp-pass" type="password" autoComplete="new-password" required minLength={8} maxLength={128} className="pr-input" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Field label="Confirm password" htmlFor="rp-confirm" required>
        <input id="rp-confirm" type="password" autoComplete="new-password" required className="pr-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </Field>
      <Button type="submit" className="w-full" loading={busy}>{invite ? "Save password" : "Reset password"}</Button>
    </form>
  );
}
