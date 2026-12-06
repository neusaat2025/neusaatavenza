"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { AvenzaLogo } from "@/components/brand/AvenzaLogo";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { PlatformApiError, platformApi, platformSession, type PlatformAdminInfo } from "@/lib/platform";

export default function PlatformLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await platformApi<{ accessToken: string; admin: PlatformAdminInfo }>("/auth/login", {
        method: "POST",
        body: { email, password },
      });
      platformSession.set(res.accessToken, res.admin);
      router.replace("/platform/tenants");
    } catch (err) {
      setError(
        err instanceof PlatformApiError && err.status === 429
          ? "Too many attempts. Wait a minute and try again."
          : "Email or password is incorrect.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4" style={{ background: "var(--pr-surface-tint)" }}>
      <form onSubmit={submit} className="pr-panel w-full max-w-100 space-y-5 p-6 sm:p-8" aria-labelledby="pf-title">
        <div>
          <div className="mb-4"><AvenzaLogo size={56} animated /></div>
          <div className="text-xs font-semibold uppercase tracking-[0.16em]" style={{ color: "var(--pr-text-muted)" }}>Neusaat Avenza</div>
          <h1 id="pf-title" className="mt-2 text-2xl font-semibold tracking-tight">Platform console</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--pr-text-secondary)" }}>For the product owner only. Organisation users sign in at the main login.</p>
        </div>
        <FormError message={error} />
        <Field label="Email" htmlFor="pf-email" required>
          <input id="pf-email" type="email" autoComplete="username" required className="pr-input" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password" htmlFor="pf-password" required>
          <input id="pf-password" type="password" autoComplete="current-password" required className="pr-input" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Button type="submit" className="w-full" loading={busy}>Sign in</Button>
      </form>
    </main>
  );
}
