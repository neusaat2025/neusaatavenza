"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { PlatformApiError } from "@/lib/platform";

/** Open work a plan change or feature switch-off would leave behind (API: downgrade-impact). */
export interface DowngradeImpactItem {
  featureKey: string;
  featureName: string;
  count: number;
  message: string;
}

/** The items from a save refused with DOWNGRADE_IMPACT, or null for any other error. */
export function impactFromError(e: unknown): DowngradeImpactItem[] | null {
  if (!(e instanceof PlatformApiError) || e.code !== "DOWNGRADE_IMPACT") return null;
  const impact = (e.details as { impact?: DowngradeImpactItem[] } | undefined)?.impact;
  return Array.isArray(impact) ? impact : [];
}

export function DowngradeImpactList({ items }: { items: DowngradeImpactItem[] }) {
  return (
    <ul className="space-y-2 text-sm">
      {items.map((i) => (
        <li key={i.featureKey}>
          <span className="font-medium">{i.featureName}:</span> {i.message}
        </li>
      ))}
    </ul>
  );
}

/** Inline note shown while the operator is choosing, before they save. */
export function DowngradeImpactNote({ items }: { items: DowngradeImpactItem[] }) {
  if (!items.length) return null;
  return (
    <div role="status" className="pr-alert pr-alert-warning text-sm">
      <AlertTriangle size={16} className="pr-alert-icon" aria-hidden />
      <div className="space-y-2">
        <p className="font-medium">This change leaves open work behind</p>
        <DowngradeImpactList items={items} />
      </div>
    </div>
  );
}

/** Asked again when the save was refused: go ahead, or go back and tidy up first. */
export function DowngradeImpactModal({ items, onCancel, onConfirm, pending }: {
  items: DowngradeImpactItem[] | null;
  onCancel: () => void;
  onConfirm: () => void;
  pending?: boolean;
}) {
  return (
    <Modal
      open={!!items}
      onClose={onCancel}
      title="This change leaves open work behind"
      description="Nothing is deleted. People keep what they have, but nobody can finish this work until the feature is back."
    >
      {items && <DowngradeImpactList items={items} />}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>Go back</Button>
        <Button variant="destructive" loading={pending} onClick={onConfirm}>Change anyway</Button>
      </div>
    </Modal>
  );
}
