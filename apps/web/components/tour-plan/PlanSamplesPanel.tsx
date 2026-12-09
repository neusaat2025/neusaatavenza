"use client";

import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { fetchSampleAvailability, type TourPlanSampleSelection } from "@/lib/api";
import { maxPlannable, setPlannedQuantity } from "./planSamples";

/**
 * Plan sample quantities for one doctor on one tour-plan day.
 *
 * Draws on the same Headquarter shelf the save checks (GET /samples/availability),
 * like the mobile planner. Batches are chosen by the server, earliest expiry first.
 */
export function PlanSamplesPanel({ date, doctor, saved, value, onChange, onClose }: {
  date: string;
  doctor: { id: string; name: string };
  /** What the saved plan already reserves, so an edit can keep it. */
  saved: TourPlanSampleSelection[];
  value: TourPlanSampleSelection[];
  onChange: (rows: TourPlanSampleSelection[]) => void;
  onClose: () => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["samples", "availability", date, doctor.id],
    queryFn: () => fetchSampleAvailability({ date, doctorId: doctor.id }),
  });
  const products = data?.products ?? [];
  const mine = value.filter((row) => row.doctorId === doctor.id);
  const muted = { color: "var(--pr-text-muted)" };

  return (
    <div className="mt-3 rounded-(--pr-radius-md) border p-3" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)" }}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">Plan samples · {doctor.name}</p>
          <p className="text-xs" style={muted}>
            {data?.territoryName ? `From ${data.territoryName} stock. ` : ""}Batches are picked at save, earliest expiry first.
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close sample planner"><X size={16} /></button>
      </div>
      {isLoading && <p className="p-2 text-sm" style={muted}>Loading Headquarter stock…</p>}
      {error && <p className="p-2 text-sm" style={{ color: "var(--pr-danger)" }}>Could not load Headquarter stock.</p>}
      {data?.message && <p className="p-2 text-sm" style={muted}>{data.message}</p>}
      {!isLoading && !error && !data?.message && products.length === 0 && (
        <p className="p-2 text-sm" style={muted}>No sample stock on this Headquarter shelf.</p>
      )}
      <div className="max-h-64 divide-y overflow-auto rounded-md border" style={{ borderColor: "var(--pr-border)" }}>
        {products.map((product) => {
          const max = maxPlannable(product, saved, doctor.id);
          const qty = mine.find((row) => row.productId === product.productId)?.quantity ?? 0;
          return (
            <label key={product.productId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium">{product.productName}</span>
                <span className="text-xs" style={muted}>{max} available</span>
              </span>
              <input
                type="number" min={0} max={max} step={1} value={qty || ""} placeholder="0"
                className="pr-input w-20 text-right"
                aria-label={`Quantity of ${product.productName}`}
                onChange={(event) => onChange(setPlannedQuantity(value, doctor.id,
                  { productId: product.productId, productName: product.productName },
                  Math.min(max, Number(event.target.value) || 0)))}
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
