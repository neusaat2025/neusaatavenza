"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useAuthStore } from "@/stores/authStore";
import { useRenewalStore } from "@/stores/renewalStore";
import { dismissKey, renewalBanner, renewalMessage } from "@/lib/renewal";

const TONE_CLASS = { info: "pr-alert-info", warning: "pr-alert-warning", danger: "pr-alert-danger" } as const;

/**
 * Tells people the plan is about to end: admins from a month before, with a
 * link to My plan; everybody else for the last week. Dismissed for one day.
 */
export function RenewalBanner() {
  const renewal = useRenewalStore((s) => s.renewal);
  const role = useAuthStore((s) => s.user?.role);
  const admin = role === "admin" || role === "super_admin";
  const today = new Date().toISOString().slice(0, 10);
  const [dismissed, setDismissed] = useState(true);
  const key = renewal?.validUntil ? dismissKey(renewal.validUntil, today) : null;
  useEffect(() => {
    setDismissed(!!key && window.localStorage.getItem(key) === "1");
  }, [key]);

  const banner = renewal ? renewalBanner(renewal.daysLeft, admin) : null;
  if (!renewal?.validUntil || renewal.daysLeft === null || !banner || dismissed) return null;
  return (
    <div role="status" className={`pr-alert ${TONE_CLASS[banner.tone]} mb-4 flex items-start justify-between gap-3 text-sm`}>
      <div>
        {renewalMessage({ validUntil: renewal.validUntil, daysLeft: renewal.daysLeft, planName: renewal.planName }, admin)}
        {admin && <> <Link href="/settings/plan" className="font-medium underline">See my plan</Link></>}
      </div>
      <button
        type="button"
        aria-label="Hide until tomorrow"
        title="Hide until tomorrow"
        className="shrink-0 rounded p-1 hover:bg-black/5"
        onClick={() => { if (key) window.localStorage.setItem(key, "1"); setDismissed(true); }}
      >
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
