"use client";

import { useEffect } from "react";
import { clearSupportSession } from "@/lib/supportSession";
import { useAuthStore } from "@/stores/authStore";

/** Shown in a support tab once its one-hour session has ended or was closed. */
export default function SupportEndedPage() {
  useEffect(() => {
    useAuthStore.getState().clear();
    clearSupportSession();
  }, []);
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-md space-y-3 text-center">
        <h1 className="text-lg font-semibold">Support session ended</h1>
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>
          Support sessions last one hour. To continue, open the company again from the platform console. You can close this tab.
        </p>
        <a href="/platform/tenants" className="inline-block text-sm font-medium" style={{ color: "var(--pr-brand-600)" }}>Back to the platform console</a>
      </div>
    </main>
  );
}
