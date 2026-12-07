"use client";

import { useEffect, useState } from "react";
import { readSupportSession, type SupportSession } from "@/lib/supportSession";

/**
 * Shown only in a platform admin's "Neusaat Support" tab, never to the
 * company: which company this is, when the session ends, and a way out.
 */
export function SupportBanner() {
  const [session, setSession] = useState<SupportSession | null>(null);
  useEffect(() => {
    const tick = () => {
      const s = readSupportSession();
      setSession(s);
      if (!s && sessionStorage.getItem("pr_support")) window.location.href = "/support-ended";
    };
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  if (!session) return null;
  const ends = new Date(session.expiresAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  return (
    <div role="status" className="flex items-center justify-center gap-3 px-4 py-1.5 text-xs font-medium text-white" style={{ background: "#7c2d12" }}>
      <span>Neusaat Support · {session.tenantName} · ends {ends}</span>
      <a href="/support-ended" className="underline underline-offset-2">End session</a>
    </div>
  );
}
