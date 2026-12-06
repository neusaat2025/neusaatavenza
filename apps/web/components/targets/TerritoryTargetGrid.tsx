"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MapPin, Save } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { saveTerritoryTargets, type TargetDetail } from "@/lib/api";
import { Attainment, formatInr } from "./TargetGrid";

/**
 * Territory · total ₹ — one number per territory, tracked against orders for
 * the doctors, chemists and farms in it, whoever booked them.
 */
export function TerritoryTargetGrid({
  detail, onOpenProducts, onBusy,
}: {
  detail: TargetDetail;
  onOpenProducts: (territoryId: string) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Record<string, string>>({});

  const changed = detail.owners.filter((o) => {
    const typed = draft[o.ownerId!];
    return typed !== undefined && Number(typed || 0) !== o.target;
  });

  const save = useMutation({
    mutationFn: () => saveTerritoryTargets({
      periodType: detail.period.type,
      periodKey: detail.period.key,
      entries: changed.map((o) => ({ territoryId: o.ownerId!, amount: Number(draft[o.ownerId!] || 0) })),
    }),
    onMutate: () => onBusy?.(true),
    onSettled: () => onBusy?.(false),
    onSuccess: async (result) => {
      setDraft({});
      await qc.invalidateQueries({ queryKey: ["sales-targets"] });
      toast({
        tone: result.skipped > 0 ? "warning" : "success",
        title: `${result.saved} territory target${result.saved === 1 ? "" : "s"} saved`,
        description: result.skipped > 0
          ? `${result.skipped} not saved${result.lockedByProducts ? ` — ${result.lockedByProducts} are the sum of product targets` : ""}.`
          : `${result.period.label} is updated.`,
      });
    },
    onError: (err: unknown) => toast({ tone: "danger", title: "Could not save", description: err instanceof Error ? err.message : "Please try again" }),
  });

  return (
    <div className="pr-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3" style={{ borderColor: "var(--pr-border)" }}>
        <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          A territory&apos;s sales are the orders for customers in it, whoever booked them.
          {detail.editable && " A territory with product targets takes their sum."}
        </p>
        {detail.editable && (
          <Button size="sm" loading={save.isPending} disabled={!changed.length || save.isPending} onClick={() => save.mutate()}>
            <Save size={14} /> {changed.length ? `Save ${changed.length} change${changed.length === 1 ? "" : "s"}` : "Saved"}
          </Button>
        )}
      </div>
      <div className="pr-table-scroll">
        <table className="w-full text-sm" aria-label="Headquarter targets">
          <thead className="pr-table-sticky-header">
            <tr className="text-left" style={{ background: "var(--pr-surface-raised)" }}>
              <th className={TH}>Headquarter</th>
              <th className={`${TH} text-right`}>Target (₹)</th>
              <th className={`${TH} text-right`}>Achieved</th>
              <th className={`${TH} text-right`}>%</th>
            </tr>
          </thead>
          <tbody>
            {detail.owners.map((o) => {
              const id = o.ownerId!;
              const typed = draft[id];
              const target = typed !== undefined ? Number(typed || 0) : o.target;
              return (
                <tr key={id} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="pr-td">
                    <span className="flex items-center gap-2">
                      <MapPin size={16} style={{ color: "var(--pr-text-muted)" }} aria-hidden="true" />
                      <span>
                        <span className="block font-medium">{o.ownerName}</span>
                        <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                          {o.orders} order{o.orders === 1 ? "" : "s"}
                        </span>
                      </span>
                    </span>
                  </td>
                  <td className="pr-td text-right">
                    {o.fromProducts ? (
                      <span className="inline-flex flex-col items-end gap-0.5">
                        <span className="font-medium tabular-nums">{formatInr(o.target)}</span>
                        <button type="button" className="text-[11px] font-medium hover:underline" style={{ color: "var(--pr-brand-600)" }}
                          onClick={() => onOpenProducts(id)}>
                          Sum of {o.productCount} product target{o.productCount === 1 ? "" : "s"}
                        </button>
                      </span>
                    ) : (
                      <input
                        className="pr-input w-32 text-right tabular-nums"
                        inputMode="numeric"
                        disabled={!detail.editable || save.isPending}
                        value={typed ?? (o.target ? String(o.target) : "")}
                        placeholder="0"
                        aria-label={`Target for ${o.ownerName}`}
                        onChange={(e) => setDraft((prev) => ({ ...prev, [id]: e.target.value.replace(/[^\d.]/g, "") }))}
                      />
                    )}
                  </td>
                  <td className="pr-td text-right tabular-nums">{formatInr(o.achieved)}</td>
                  <td className="pr-td text-right"><Attainment achieved={o.achieved} target={target} elapsed={detail.elapsed} /></td>
                </tr>
              );
            })}
            {detail.unassigned && detail.unassigned.orders > 0 && (
              <tr className="border-t" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
                <td className="pr-td" colSpan={2}>
                  <span className="block font-medium">Customers with no territory</span>
                  <span className="text-xs" style={{ color: "var(--pr-text-muted)" }}>
                    {detail.unassigned.orders} order{detail.unassigned.orders === 1 ? "" : "s"} not counted to any territory — set the territory on those doctors, chemists or farms.
                  </span>
                </td>
                <td className="pr-td text-right tabular-nums">{formatInr(detail.unassigned.achieved)}</td>
                <td className="pr-td" />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const TH = "pr-th text-xs font-semibold uppercase tracking-[0.14em]";
