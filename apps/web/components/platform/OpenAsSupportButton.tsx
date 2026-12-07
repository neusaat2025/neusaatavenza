"use client";

import { useState } from "react";
import { LifeBuoy } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { platformApi } from "@/lib/platform";
import { supportHandoffUrl } from "@/lib/supportSession";

interface Session { accessToken: string; expiresAt: string; tenant: { id: string; name: string } }

/**
 * Opens the company in a new tab as "Neusaat Support" (full owner access for
 * one hour). The company sees nothing; the visit and every change are in this
 * console's audit log.
 */
export function OpenAsSupportButton({ tenantId }: { tenantId: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function open() {
    setProblem(null);
    // Opened now, inside the click, or the browser blocks it as a pop-up.
    const tab = window.open("about:blank", "_blank");
    setBusy(true);
    try {
      const s = await platformApi<Session>(`/tenants/${tenantId}/support-session`, { method: "POST" });
      const url = supportHandoffUrl({ token: s.accessToken, expiresAt: s.expiresAt, tenantName: s.tenant.name });
      if (tab) tab.location.href = url; else window.location.href = url;
    } catch (err) {
      tab?.close();
      setProblem((err as Error).message || "Could not open the company.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="inline-flex items-center gap-2">
      <Button size="sm" variant="secondary" onClick={open} disabled={busy} title="Open this company as its owner, as Neusaat Support, for one hour">
        <LifeBuoy size={14} aria-hidden /> {busy ? "Opening…" : "Open as Neusaat Support"}
      </Button>
      {problem && <span role="alert" className="text-xs" style={{ color: "var(--pr-danger)" }}>{problem}</span>}
    </span>
  );
}
