"use client";

import { useEffect, useMemo } from "react";
import { MapContainer, TileLayer, Rectangle, Circle, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import type { Territory } from "@/lib/api";

interface Props {
  territories: Territory[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** Compute a heatmap color (green→amber→red) by visit density. */
function densityColor(monthVisits: number, max: number): string {
  if (max === 0) return mapColors.heatNone;
  const t = Math.min(1, monthVisits / max);
  if (t < 0.33) return mapColors.heatLow;
  if (t < 0.66) return mapColors.heatMid;
  return mapColors.heatHigh;
}

function FitToBounds({ territories, selectedId }: { territories: Territory[]; selectedId: string | null }) {
  const map = useMap();
  useEffect(() => {
    const targets = selectedId
      ? territories.filter((t) => t.id === selectedId)
      : territories;
    if (targets.length === 0) return;
    const coordPairs = targets.flatMap((t) => {
      if (t.latitude != null && t.longitude != null && t.geofenceRadiusMeters != null) {
        const r = t.geofenceRadiusMeters / 111320; // degrees approx
        return [
          [t.latitude - r, t.longitude - r] as [number, number],
          [t.latitude + r, t.longitude + r] as [number, number],
        ];
      }
      if (
        t.bounds.latMin == null || t.bounds.lngMin == null
        || t.bounds.latMax == null || t.bounds.lngMax == null
      ) return [];
      return [
        [t.bounds.latMin, t.bounds.lngMin] as [number, number],
        [t.bounds.latMax, t.bounds.lngMax] as [number, number],
      ];
    });
    if (coordPairs.length === 0) return;
    map.fitBounds(L.latLngBounds(coordPairs), { padding: [60, 60] });
  }, [territories, selectedId, map]);
  return null;
}

export function TerritoriesMap({ territories, selectedId, onSelect }: Props) {
  const maxVisits = useMemo(
    () => territories.reduce((m, t) => Math.max(m, t.monthVisits), 0),
    [territories],
  );

  // When a territory is selected, show only that one; otherwise show all.
  const visible = useMemo(
    () => (selectedId ? territories.filter((t) => t.id === selectedId) : territories),
    [territories, selectedId],
  );

  const center: [number, number] = [22.5937, 78.9629]; // India

  return (
    <MapContainer
      center={center}
      zoom={5}
      scrollWheelZoom
      style={{ height: "100%", width: "100%" }}
      aria-label="Headquarters map"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FitToBounds territories={territories} selectedId={selectedId} />
      {visible.map((t) => {
        const color = densityColor(t.monthVisits, maxVisits);
        const hasGeofence =
          t.latitude != null && t.longitude != null && t.geofenceRadiusMeters != null;

        if (hasGeofence) {
          return (
            <Circle
              key={t.id}
              center={[t.latitude!, t.longitude!]}
              radius={t.geofenceRadiusMeters!}
              pathOptions={{
                color: mapColors.route,
                weight: 3,
                fillColor: color,
                fillOpacity: 0.38,
              }}
              eventHandlers={{ click: () => onSelect(t.id) }}
            >
              <Tooltip direction="center" permanent={false}>
                <div className="text-xs font-semibold">{t.name}</div>
                <div className="text-[10px]">
                  {t.monthVisits} visits · {t.reps.length} reps
                </div>
              </Tooltip>
            </Circle>
          );
        }

        if (
          t.bounds.latMin == null || t.bounds.lngMin == null
          || t.bounds.latMax == null || t.bounds.lngMax == null
        ) return null;
        const bounds: [[number, number], [number, number]] = [
          [t.bounds.latMin, t.bounds.lngMin],
          [t.bounds.latMax, t.bounds.lngMax],
        ];

        return (
          <Rectangle
            key={t.id}
            bounds={bounds}
            pathOptions={{
              color: mapColors.route,
              weight: 3,
              fillColor: color,
              fillOpacity: 0.45,
            }}
            eventHandlers={{ click: () => onSelect(t.id) }}
          >
            <Tooltip direction="center" permanent={false}>
              <div className="text-xs font-semibold">{t.name}</div>
              <div className="text-[10px]">
                {t.monthVisits} visits · {t.reps.length} reps
              </div>
            </Tooltip>
          </Rectangle>
        );
      })}
    </MapContainer>
  );
}
