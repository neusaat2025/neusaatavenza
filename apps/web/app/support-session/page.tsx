"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { API_BASE_URL } from "@/lib/apiClient";
import { parseSupportHandoff, saveSupportSession } from "@/lib/supportSession";
import { useAuthStore, type AuthUser } from "@/stores/authStore";

/**
 * Landing page for a platform admin's "Neusaat Support" session. The console
 * opens it in a new tab with the one-hour token in the URL fragment; this page
 * keeps it for the tab only, removes it from the address bar and opens the
 * company's dashboard.
 */
export default function SupportSessionPage() {
  const router = useRouter();
  const setSession = useAuthStore((s) => s.setSession);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const handoff = parseSupportHandoff(window.location.hash);
    window.history.replaceState(null, "", "/support-session");
    if (!handoff) {
      setProblem("This support link is incomplete or was already used. Open the company again from the platform console.");
      return;
    }
    (async () => {
      const res = await fetch(`${API_BASE_URL}/users/me`, { headers: { Authorization: `Bearer ${handoff.token}` } });
      const body = res.ok ? ((await res.json()) as { user: (AuthUser & Record<string, unknown>) | null }) : null;
      if (!body?.user) {
        setProblem("The support session could not be opened. It may have expired; open the company again from the platform console.");
        return;
      }
      const user: AuthUser = {
        id: body.user.id, name: body.user.name, email: body.user.email, role: body.user.role,
        tenantId: body.user.tenantId, tenantName: body.user.tenantName, designation: body.user.designation,
        departmentName: body.user.departmentName, roleDashboardEnabled: body.user.roleDashboardEnabled,
        accessScopeRevision: body.user.accessScopeRevision, permissions: [], effectiveAccess: "full",
      };
      saveSupportSession({ ...handoff, user });
      setSession(user, handoff.token);
      router.replace("/dashboard");
    })().catch(() => setProblem("The support session could not be opened. Check the connection and try again."));
  }, [router, setSession]);

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <p className="max-w-md text-center text-sm" style={{ color: "var(--pr-text-secondary)" }}>
        {problem ?? "Opening the company as Neusaat Support…"}
      </p>
    </main>
  );
}
