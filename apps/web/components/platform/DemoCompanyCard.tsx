"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { platformApi } from "@/lib/platform";
import { OpenAsSupportButton } from "./OpenAsSupportButton";

interface DemoInfo {
  tenant: { id: string; name: string } | null;
  logins: Array<{ email: string; name: string; as: string }>;
  nightlyReset: boolean;
}

/**
 * The shared demo company for prospects: its logins to share, and a reset.
 * The password is the DEMO_PASSWORD set on the server; it is never shown here.
 */
export function DemoCompanyCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["platform", "demo"], queryFn: () => platformApi<DemoInfo>("/demo") });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!q.data) return null;
  const { tenant, logins, nightlyReset } = q.data;

  async function reset() {
    if (tenant && !window.confirm("Delete the demo company and build it again? Anything visitors changed is lost.")) return;
    setBusy(true); setMessage(null);
    try {
      await platformApi("/demo/reset", { method: "POST" });
      setMessage("The demo company was rebuilt.");
      await qc.invalidateQueries({ queryKey: ["platform"] });
    } catch (err) {
      setMessage((err as Error).message || "The demo company could not be rebuilt.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="pr-panel space-y-3 p-4" aria-label="Demo company">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Demo company for prospects</h2>
          <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            {tenant ? <>Share these logins. </> : <>Not built yet. </>}
            {nightlyReset ? "Rebuilt every night at 02:30, so visitors' changes are undone." : "Nightly rebuild is off on this server (DEMO_COMPANY is not 1)."}
            {" "}Password: the one set as DEMO_PASSWORD on the server.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {tenant && <Link className="text-sm font-medium hover:underline" href={`/platform/tenants/${tenant.id}`}>{tenant.name}</Link>}
          {tenant && <OpenAsSupportButton tenantId={tenant.id} />}
          <Button size="sm" variant="secondary" onClick={reset} disabled={busy}>
            <RotateCcw size={14} aria-hidden /> {busy ? "Working…" : tenant ? "Reset now" : "Build demo company"}
          </Button>
        </div>
      </div>
      {message && <p role="status" className="text-xs">{message}</p>}
      <table className="w-full text-left text-sm">
        <tbody>
          {logins.map((l) => (
            <tr key={l.email} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
              <td className="py-1.5 pr-4 font-mono text-xs">{l.email}</td>
              <td className="py-1.5 pr-4">{l.name}</td>
              <td className="py-1.5 text-xs" style={{ color: "var(--pr-text-secondary)" }}>{l.as}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
