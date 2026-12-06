"use client";

import Link from "next/link";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { useAuthStore } from "@/stores/authStore";

const steps = [
  { label: "Invite your first rep", href: "/admin?tab=users" },
  { label: "Add your first doctor", href: "/doctors" },
  { label: "Plan a visit", href: "/visits" },
  { label: "Download the mobile app", href: "#mobile" },
];

export default function OnboardingWelcomePage() {
  return (
    <Suspense fallback={<OnboardingWelcomeFallback />}>
      <OnboardingWelcomeContent />
    </Suspense>
  );
}

function OnboardingWelcomeFallback() {
  return (
    <div className="pr-card-glass p-8 rounded-(--pr-radius-md)">
      <h1 className="text-2xl font-semibold tracking-tight">Welcome to Neusaat Avenza</h1>
    </div>
  );
}

function OnboardingWelcomeContent() {
  const params = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const companyName = user?.tenantName ?? params.get("slug") ?? "your team";

  return (
    <div className="pr-card-glass p-8 rounded-(--pr-radius-md)">
      <div className="text-3xl mb-2">🎉</div>
      <h1 className="text-2xl font-semibold tracking-tight">Welcome to Neusaat Avenza, {companyName}!</h1>
      <p className="mt-2 text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        Your workspace is ready. Here&apos;s how to get the most out of it.
      </p>

      <ul className="mt-6 space-y-3">
        {steps.map((s) => (
          <li key={s.label} className="flex items-center justify-between rounded-lg border px-3 py-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)" }}>
            <div className="flex items-center gap-3">
              <span className="h-5 w-5 rounded-full border" style={{ borderColor: "var(--pr-border)" }} />
              <span className="text-sm">{s.label}</span>
            </div>
            <Link href={s.href} className="text-xs font-medium" style={{ color: "var(--pr-brand-600)" }}>
              Open →
            </Link>
          </li>
        ))}
      </ul>

      <div id="mobile" className="mt-6 rounded-(--pr-radius-md) p-4 text-sm" style={{ background: "color-mix(in oklab, var(--pr-brand-500) 8%, transparent)", color: "var(--pr-text-primary)" }}>
        <strong>Mobile app:</strong> Reps log visits and expenses, even offline.
        Coming soon to the Play Store. Use the dev build until then.
      </div>

      <div className="mt-8 flex justify-end">
        <Link href="/dashboard">
          <Button magnetic shine>Go to dashboard →</Button>
        </Link>
      </div>
    </div>
  );
}
