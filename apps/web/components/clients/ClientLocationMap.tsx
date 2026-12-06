"use client";

import { ExternalLink, MapPin } from "lucide-react";
import { ProposedLocationMap } from "./ProposedLocationMap";

interface Props {
  latitude?: number | null;
  longitude?: number | null;
  height?: number;
  onEdit?: () => void;
}

export function validClientPoint(latitude: unknown, longitude: unknown) {
  return typeof latitude === "number" && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
    && typeof longitude === "number" && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
}

/** Read-only location used by every published client profile. */
export function ClientLocationMap({ latitude, longitude, height = 220, onEdit }: Props) {
  if (!validClientPoint(latitude, longitude)) {
    return (
      <div className="rounded-xl border p-4 text-sm" style={{ borderColor: "var(--pr-border)", color: "var(--pr-text-secondary)" }}>
        <div className="flex items-center gap-2"><MapPin size={15} /> No map location recorded</div>
        {onEdit && <button type="button" className="mt-2 text-xs font-semibold" style={{ color: "var(--pr-brand-600)" }} onClick={onEdit}>Edit location</button>}
      </div>
    );
  }
  const lat = latitude as number;
  const lng = longitude as number;
  return (
    <div>
      <ProposedLocationMap proposed={{ lat, lng }} height={height} />
      <a href={`https://www.google.com/maps/search/?api=1&query=${lat},${lng}`} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-semibold" style={{ color: "var(--pr-brand-600)" }}>
        <ExternalLink size={12} /> Open in Maps
      </a>
    </div>
  );
}
