"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { AuditList } from "@/components/platform/AuditList";
import { platformApi, type AuditRow } from "@/lib/platform";

interface AuditPage { total: number; page: number; pageSize: number; items: AuditRow[] }

export default function AuditPageView() {
  const [view, setView] = useState("requests");
  const [page, setPage] = useState(1);
  const action = view === "requests" ? "feature_request" : undefined;
  const q = useQuery({
    queryKey: ["platform", "audit", view, page],
    queryFn: () => platformApi<AuditPage>("/audit", { query: { action, page, pageSize: 50 } }),
    placeholderData: (prev) => prev,
  });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Platform"
        title="Audit and requests"
        description="Feature requests from customer admins, and a record of every change made in this console."
      />
      <Tabs
        tabs={[{ id: "requests", label: "Feature requests" }, { id: "all", label: "All changes" }]}
        value={view}
        onChange={(v) => { setView(v); setPage(1); }}
        aria-label="Audit views"
      />
      {q.isError ? <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load the audit log.</div> : !q.data ? (
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>
      ) : (
        <>
          <AuditList rows={q.data.items} />
          {q.data.total > q.data.pageSize && (
            <div className="flex items-center justify-end gap-2 text-sm">
              <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span>Page {page} of {pages}</span>
              <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
