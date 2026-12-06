"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Button } from "@/components/ui/Button";
import { useAuthStore } from "@/stores/authStore";
import { API_BASE_URL } from "@/lib/apiClient";
import { duration, seconds } from "@/lib/tokens";

interface SignupResp {
  accessToken: string;
  tenant: { id: string; slug: string; name: string; plan: string };
  user: { id: string; name: string; email: string; role: string; tenantId: string };
}

const BASE_URL = API_BASE_URL;

const plans = [
  { id: "free", name: "Free", price: "₹0", details: "3 users · 100 visits/month", highlight: false },
  { id: "starter", name: "Starter", price: "₹2,999/mo", details: "10 users · 500 visits/month", highlight: true },
  { id: "growth", name: "Growth", price: "₹9,999/mo", details: "50 users · unlimited visits", highlight: false },
] as const;

export default function OnboardingSetupPage() {
  const router = useRouter();
  const setSession = useAuthStore((s) => s.setSession);
  const [step, setStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [company, setCompany] = useState({ name: "", industry: "pharma", size: "1-10", country: "India" });
  const [admin, setAdmin] = useState({ name: "", email: "", phone: "", password: "", confirm: "" });
  const [plan, setPlan] = useState<"free" | "starter" | "growth">("free");
  const [acceptTerms, setAcceptTerms] = useState(false);

  const canNext1 = company.name.trim().length >= 2;
  const canNext2 =
    admin.name.trim().length >= 2 &&
    /.+@.+\..+/.test(admin.email) &&
    admin.password.length >= 8 &&
    admin.password === admin.confirm;

  async function submit() {
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(`${BASE_URL}/onboarding/signup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          company,
          admin: { name: admin.name, email: admin.email, phone: admin.phone, password: admin.password },
          plan,
          acceptTerms,
        }),
      });
      const data = (await res.json()) as SignupResp | { error: unknown };
      if (!res.ok) {
        const msg = typeof (data as { error?: unknown }).error === "string"
          ? ((data as { error: string }).error)
          : "Signup failed";
        throw new Error(msg);
      }
      const ok = data as SignupResp;
      setSession(
        {
          id: ok.user.id,
          name: ok.user.name,
          email: ok.user.email,
          role: ok.user.role as "admin",
          tenantId: ok.tenant.id,
          tenantName: ok.tenant.name,
          permissions: [],
        },
        ok.accessToken,
      );
      router.replace(`/welcome?slug=${encodeURIComponent(ok.tenant.slug)}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="pr-card-glass p-8 rounded-(--pr-radius-md)">
      <div className="mb-6 flex items-center gap-2">
        {[1, 2, 3].map((n) => (
          <div
            key={n}
            className="h-2 flex-1 rounded-full transition-colors"
            style={{ background: n <= step ? "var(--pr-brand-500)" : "var(--pr-border)" }}
          />
        ))}
      </div>
      <AnimatePresence mode="wait">
        <motion.div
          key={step}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: seconds(duration.fast) }}
        >
          {step === 1 && (
            <div className="space-y-4">
              <h1 className="text-2xl font-semibold tracking-tight">Tell us about your company</h1>
              <Field label="Company name" value={company.name} onChange={(v) => setCompany({ ...company, name: v })} placeholder="e.g. Acme Pharma" />
              <Select label="Industry" value={company.industry} onChange={(v) => setCompany({ ...company, industry: v })} options={[
                { value: "pharma", label: "Pharma" },
                { value: "medical_devices", label: "Medical Devices" },
                { value: "other", label: "Other" },
              ]} />
              <Select label="Company size" value={company.size} onChange={(v) => setCompany({ ...company, size: v })} options={[
                { value: "1-10", label: "1–10" },
                { value: "11-50", label: "11–50" },
                { value: "51-200", label: "51–200" },
                { value: "200+", label: "200+" },
              ]} />
              <Select label="Country" value={company.country} onChange={(v) => setCompany({ ...company, country: v })} options={[
                { value: "India", label: "India" },
              ]} />
            </div>
          )}
          {step === 2 && (
            <div className="space-y-4">
              <h1 className="text-2xl font-semibold tracking-tight">Create your admin account</h1>
              <Field label="Full name" value={admin.name} onChange={(v) => setAdmin({ ...admin, name: v })} />
              <Field label="Work email" type="email" value={admin.email} onChange={(v) => setAdmin({ ...admin, email: v })} />
              <Field label="Phone number" value={admin.phone} onChange={(v) => setAdmin({ ...admin, phone: v })} />
              <Field label="Password" type="password" value={admin.password} onChange={(v) => setAdmin({ ...admin, password: v })} />
              <Field label="Confirm password" type="password" value={admin.confirm} onChange={(v) => setAdmin({ ...admin, confirm: v })} />
              <label className="flex items-start gap-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
                <input type="checkbox" className="mt-1" checked={acceptTerms} onChange={(e) => setAcceptTerms(e.target.checked)} />
                <span>By signing up you agree to the Terms of Service and Privacy Policy.</span>
              </label>
            </div>
          )}
          {step === 3 && (
            <div className="space-y-4">
              <h1 className="text-2xl font-semibold tracking-tight">Choose your plan</h1>
              <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>14-day free trial. No credit card required.</p>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {plans.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPlan(p.id)}
                    className="rounded-(--pr-radius-md) border p-4 text-left transition-colors"
                    style={{
                      borderColor: plan === p.id ? "var(--pr-brand-500)" : "var(--pr-border)",
                      background: plan === p.id ? "color-mix(in oklab, var(--pr-brand-500) 8%, transparent)" : "var(--pr-surface)",
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{p.name}</span>
                      {p.highlight && <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "var(--pr-brand-500)", color: "var(--pr-on-brand-500)" }}>Recommended</span>}
                    </div>
                    <div className="mt-2 text-xl font-semibold">{p.price}</div>
                    <div className="text-xs mt-1" style={{ color: "var(--pr-text-secondary)" }}>{p.details}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </motion.div>
      </AnimatePresence>

      {error && (
        <div className="mt-4 text-sm rounded-md px-3 py-2" style={{ background: "color-mix(in oklab, var(--pr-danger-500) 10%, transparent)", color: "var(--pr-danger-500)" }}>
          {error}
        </div>
      )}

      <div className="mt-6 flex justify-between">
        <Button variant="ghost" onClick={() => setStep((s) => Math.max(1, s - 1))} disabled={step === 1 || submitting}>
          Back
        </Button>
        {step < 3 ? (
          <Button
            magnetic
            onClick={() => setStep((s) => s + 1)}
            disabled={(step === 1 && !canNext1) || (step === 2 && (!canNext2 || !acceptTerms))}
          >
            Continue
          </Button>
        ) : (
          <Button magnetic shine onClick={submit} disabled={submitting}>
            {submitting ? "Creating workspace…" : "Start free trial"}
          </Button>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
}) {
  return (
    <label className="block">
      <span className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
      />
    </label>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="block">
      <span className="text-xs uppercase tracking-wider" style={{ color: "var(--pr-text-secondary)" }}>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border px-3 py-2 text-sm"
        style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)", color: "var(--pr-text-primary)" }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );
}
