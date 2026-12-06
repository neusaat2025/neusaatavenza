"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "motion/react";
import { z } from "zod";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { LogIn, ArrowRight } from "lucide-react";
import { login as loginApi } from "@/lib/api";
import { api } from "@/lib/apiClient";
import { useAuthStore } from "@/stores/authStore";
import { duration, easingPoints, seconds } from "@/lib/tokens";
import { PoweredBy } from "@/components/layout/PoweredBy";
import { resolveBranding, type AppBranding } from "@/lib/branding";

const LoginSchema = z.object({
  email: z.string().trim().email("Enter a valid email"),
  password: z.string().min(1, "Password is required"),
});

type Branding = AppBranding;

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginPageFallback />}>
      <LoginPageContent />
    </Suspense>
  );
}

function LoginPageFallback() {
  return (
    <div className="pr-panel w-full max-w-115 p-6 sm:p-8">
      <div className="text-xs font-semibold uppercase tracking-[0.16em]" style={{ color: "var(--pr-text-muted)" }}>
        Welcome back
      </div>
      <h1 className="mt-4 text-3xl font-semibold tracking-tight">Your field operations workspace</h1>
    </div>
  );
}

function LoginPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const setSession = useAuthStore((s) => s.setSession);
  const showDemoLogin = process.env.NEXT_PUBLIC_SHOW_DEMO_LOGIN === "true";
  const [email, setEmail] = useState(showDemoLogin ? "admin@pharmarep.local" : "");
  const [password, setPassword] = useState(showDemoLogin ? "Admin@1234" : "");
  const [loading, setLoading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<"email" | "password", string>>>({});
  const [error, setError] = useState<string | null>(searchParams.get("inactive") === "1" ? "Your company's Neusaat Avenza plan has ended or is paused, so nobody can sign in for now. Your data is kept. Ask your administrator to renew it." : null);
  const { data: brandingData } = useQuery({
    queryKey: ["public", "branding", searchParams.get("tenant") ?? ""],
    queryFn: () => {
      const tenant = searchParams.get("tenant");
      return api<{ branding: Branding }>("/auth/branding", {
        query: tenant ? { tenant } : undefined,
      });
    },
  });
  const branding = resolveBranding(brandingData?.branding);

  const nextPath = searchParams.get("next");

  useEffect(() => {
    document.title = branding.browserTitle;
    if (!branding.iconUrl) return;
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = branding.iconUrl;
  }, [branding.browserTitle, branding.iconUrl]);

  function resolveNextPath() {
    if (nextPath && nextPath.startsWith("/") && !nextPath.startsWith("//")) {
      return nextPath;
    }
    return "/dashboard";
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErrors({});
    const parsed = LoginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const fe: typeof fieldErrors = {};
      for (const issue of parsed.error.issues) {
        const k = issue.path[0] as "email" | "password";
        fe[k] = issue.message;
      }
      setFieldErrors(fe);
      return;
    }
    setLoading(true);
    try {
      const res = await loginApi(parsed.data.email, parsed.data.password);
      setSession(
        {
          id: res.user.id,
          name: res.user.name,
          email: res.user.email,
          role: res.user.role,
          tenantId: res.user.tenantId,
          tenantName: res.user.tenantName,
          designation: res.user.designation,
          departmentName: res.user.departmentName,
          roleDashboardEnabled: res.user.roleDashboardEnabled,
          accessScopeRevision: res.user.accessScopeRevision,
          permissions: [],
          effectiveAccess: res.user.effectiveAccess,
          complianceStatus: res.user.complianceStatus,
        },
        res.accessToken,
      );
      router.replace(res.user.effectiveAccess === "restricted" ? "/access-status" : resolveNextPath());
    } catch (err) {
      const msg = (err as { status?: number; message?: string }).status === 401
        ? "Invalid email or password"
        : (err as Error).message || "Login failed";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: seconds(duration.slow), ease: easingPoints }}
      className="pr-panel w-full max-w-115 p-6 sm:p-8"
    >
      <div className="flex items-center justify-between gap-3 mb-7">
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className="inline-flex h-10 w-10 items-center justify-center overflow-hidden rounded-(--pr-radius-md) text-white shadow-(--pr-shadow-md)"
            style={{
              // A logo gets a white plate (it is drawn for a light background);
              // initials keep the brand gradient.
              background: branding.iconUrl
                ? "#fff"
                : "linear-gradient(135deg, var(--pr-ink-900), var(--pr-brand-500) 60%, var(--pr-accent-500))",
            }}
          >
            {branding.iconUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={branding.iconUrl} alt="" className="h-full w-full object-contain p-1" />
            ) : (
              branding.iconText.slice(0, 3).toUpperCase()
            )}
          </span>
          <div>
            <div className="text-xs font-semibold uppercase tracking-[0.16em]" style={{ color: "var(--pr-text-muted)" }}>
              {branding.appName}
            </div>
            <span className="font-semibold">Sign in to continue</span>
          </div>
        </div>
      </div>
      <h1 className="text-3xl font-semibold tracking-tight">{branding.title}</h1>
      <p className="text-sm mt-2 leading-6" style={{ color: "var(--pr-text-secondary)" }}>
        {branding.subtitle}
      </p>

      <form onSubmit={onSubmit} className="mt-6 space-y-4" noValidate>
        {searchParams.get("reason") === "timeout" && (
          <div role="status" className="pr-alert pr-alert-warning text-sm">
            <span>You were signed out due to inactivity. Please sign in again.</span>
          </div>
        )}
        <Field label="Email" htmlFor="login-email" error={fieldErrors.email}>
          <input
            id="login-email"
            type="email"
            required
            value={email}
            aria-invalid={!!fieldErrors.email}
            aria-describedby={fieldErrors.email ? "login-email-error" : undefined}
            onChange={(e) => setEmail(e.target.value)}
            className={fieldErrors.email ? "pr-input pr-input--error" : "pr-input"}
            placeholder="name@company.com"
          />
        </Field>
        <Field label="Password" htmlFor="login-password" error={fieldErrors.password}>
          <input
            id="login-password"
            type="password"
            required
            value={password}
            aria-invalid={!!fieldErrors.password}
            aria-describedby={fieldErrors.password ? "login-password-error" : undefined}
            onChange={(e) => setPassword(e.target.value)}
            className={fieldErrors.password ? "pr-input pr-input--error" : "pr-input"}
            placeholder="Enter your password"
          />
        </Field>

        <FormError message={error} />

        <div className="flex items-center justify-between text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          <span>Tenant-secured access</span>
          <span className="inline-flex items-center gap-1">
            Continue
            <ArrowRight size={12} />
          </span>
        </div>

        <Button magnetic shine size="lg" className="w-full" type="submit" disabled={loading}>
          {loading ? (
            <span
              className="inline-block w-4 h-4 rounded-full border-2 border-white border-r-transparent animate-spin"
              aria-hidden
            />
          ) : (
            <LogIn size={15} />
          )}
          {loading ? "Signing in…" : "Sign in"}
        </Button>
        <p className="text-center text-sm">
          <Link href="/forgot-password" className="underline">Forgot your password?</Link>
        </p>
        {showDemoLogin && (
          <p className="rounded-(--pr-radius-md) px-4 py-3 text-xs text-center border" style={{ color: "var(--pr-text-muted)", borderColor: "var(--pr-border)", background: "var(--pr-surface-tint)" }}>
            Demo: admin@pharmarep.local / Admin@1234
          </p>
        )}
      </form>
      <PoweredBy className="mt-6 text-center" />
    </motion.div>
  );
}
