"use client";

import { useQuery } from "@tanstack/react-query";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { fetchTargetDetail, type TargetPeriodType } from "@/lib/api";
import { Attainment, formatInr } from "./TargetGrid";
import { quantityText, packContents } from '@/lib/product-units';

/**
 * The drill-through behind one rep's or territory's figure: what was sold of
 * each product, beside any product target set for it.
 */
export function ProductBreakdown({
  owner, periodType, periodKey, onClose,
}: {
  owner: { ownerType: "rep" | "territory"; ownerId: string; ownerName: string } | null;
  periodType: TargetPeriodType;
  periodKey: string;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: ["sales-targets", "detail", owner?.ownerType === "rep" ? "rep_products" : "territory_products", periodType, periodKey, owner?.ownerId],
    queryFn: () => fetchTargetDetail({
      kind: owner!.ownerType === "rep" ? "rep_products" : "territory_products", periodType, periodKey, ownerId: owner!.ownerId,
    }),
    enabled: !!owner,
  });
  const detail = query.data;
  const lines = (detail?.owner?.lines ?? []).filter((l) => l.target || l.achieved.units > 0 || l.achieved.amount > 0)
    .sort((a, b) => b.achieved.amount - a.achieved.amount || (b.target?.amount ?? 0) - (a.target?.amount ?? 0));
  const totalTarget = lines.reduce((s, l) => s + (l.target?.amount ?? 0), 0);
  const totalSold = lines.reduce((s, l) => s + l.achieved.amount, 0);

  return (
    <Modal
      open={!!owner}
      onClose={onClose}
      maxWidth={760}
      title={owner ? `${owner.ownerName} — by product` : ""}
      description={detail ? `${detail.period.label} · ${owner?.ownerType === "territory" ? "orders for customers in this territory" : "orders this rep booked"}` : undefined}
    >
      {query.isLoading ? (
        <div className="space-y-2"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
      ) : lines.length === 0 ? (
        <p className="text-sm" style={{ color: "var(--pr-text-secondary)" }}>No product targets and no sales in this period.</p>
      ) : (
        <div className="max-h-[60vh] overflow-auto rounded-(--pr-radius-sm) border" style={{ borderColor: "var(--pr-border)" }}>
          <table className="w-full text-sm" aria-label="Sales by product">
            <thead className="sticky top-0" style={{ background: "var(--pr-surface-raised)" }}>
              <tr className="text-left text-xs uppercase tracking-wider">
                <th className="px-3 py-2">Product</th>
                <th className="px-3 py-2 text-right">Target units</th>
                <th className="px-3 py-2 text-right">Target ₹</th>
                <th className="px-3 py-2 text-right">Sold units</th>
                <th className="px-3 py-2 text-right">Sold ₹</th>
                <th className="px-3 py-2 text-right">%</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.productId} className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                  <td className="px-3 py-2">{l.productName}<small className="block">{packContents(l.target?.unitSnapshot ?? l)}</small></td>
                  <td className="px-3 py-2 text-right tabular-nums">{l.target?.units == null ? '—' : quantityText(l.target.units, l.target.unitSnapshot)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{l.target ? formatInr(l.target.amount) : "—"}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{l.achieved.unitBreakdown?.map(item => item.label).join(' · ') || quantityText(l.achieved.units)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatInr(l.achieved.amount)}</td>
                  <td className="px-3 py-2 text-right"><Attainment achieved={l.achieved.amount} target={l.target?.amount ?? 0} elapsed={detail!.elapsed} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t font-semibold" style={{ borderColor: "var(--pr-border)" }}>
                <td className="px-3 py-2">Total</td>
                <td className="px-3 py-2" />
                <td className="px-3 py-2 text-right tabular-nums">{totalTarget ? formatInr(totalTarget) : "—"}</td>
                <td className="px-3 py-2" />
                <td className="px-3 py-2 text-right tabular-nums">{formatInr(totalSold)}</td>
                <td className="px-3 py-2 text-right"><Attainment achieved={totalSold} target={totalTarget} elapsed={detail!.elapsed} bold /></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </Modal>
  );
}
