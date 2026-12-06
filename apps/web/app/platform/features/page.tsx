"use client";

import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/ui/PageHeader";
import { Badge } from "@/components/ui/Badge";
import { platformApi, type CatalogueFeature } from "@/lib/platform";

export default function FeatureCataloguePage() {
  const q = useQuery({ queryKey: ["platform", "features"], queryFn: () => platformApi<{ features: CatalogueFeature[] }>("/features") });
  const nameOf = (key: string) => q.data?.features.find((f) => f.key === key)?.name ?? key;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Settings"
        title="Feature catalogue"
        description="Every feature that can be sold. The list is fixed by the product; plans and organisations choose from it."
      />
      {q.isError ? (
        <div role="alert" className="pr-alert pr-alert-danger text-sm">Could not load the catalogue.</div>
      ) : !q.data ? (
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>Loading…</p>
      ) : (
        <div className="pr-panel overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b text-xs uppercase tracking-wide" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
                <th className="px-4 py-3">Feature</th><th className="px-4 py-3">Group</th><th className="px-4 py-3">Needs</th>
                <th className="px-4 py-3">Where</th><th className="px-4 py-3 text-right">Organisations</th>
              </tr>
            </thead>
            <tbody>
              {q.data.features.map((f) => (
                <tr key={f.key} className="border-b align-top last:border-0" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-4 py-3">
                    <div className="font-medium">{f.name} {!f.wired && <Badge tone="neutral">Not built yet</Badge>}</div>
                    <div className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>{f.description}</div>
                    <code className="text-xs" style={{ color: "var(--pr-text-muted)" }}>{f.key}</code>
                  </td>
                  <td className="px-4 py-3">{f.product === "sfa" ? "Field force" : "HRMS"} · {f.group}</td>
                  <td className="px-4 py-3">{f.dependsOn.length ? f.dependsOn.map(nameOf).join(", ") : "—"}</td>
                  <td className="px-4 py-3">{f.mobile ? "Web and mobile" : "Web only"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{f.tenantCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
