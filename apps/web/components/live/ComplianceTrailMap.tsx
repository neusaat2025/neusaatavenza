"use client";

import { useMemo } from "react";
import { MapContainer, TileLayer, Marker, Polyline, Circle, useMap } from "react-leaflet";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import "leaflet/dist/leaflet.css";
import type { ComplianceTrail } from "@/lib/api";

/**
 * Phase 6/7 — Location-trail map for the compliance review.
 *
 * Renders the GPS breadcrumb captured during a flagged visit, the check-in
 * point, and the doctor's registered clinic location, so a reviewer can see at
 * a glance whether the rep was actually near the clinic.
 *
 * Must be loaded via `next/dynamic` with `ssr: false` (Leaflet touches
 * `window`).
 */

function pin(color: string, label: string): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<div style="display:flex;flex-direction:column;align-items:center;gap:2px;"><div style="padding:2px 6px;border-radius:4px;background:${color};color:#fff;font-size:10px;font-weight:600;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.25);">${label}</div><div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:6px solid ${color};"></div></div>`,
    iconSize: [60, 28],
    iconAnchor: [30, 28],
  });
}

function FitBounds({ points }: { points: [number, number][] }) {
  const map = useMap();
  useMemo(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      const point = points[0];
      if (point) map.setView(point, 15);
      return;
    }
    map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 16 });
  }, [points, map]);
  return null;
}

export function ComplianceTrailMap({ data }: { data: ComplianceTrail }) {
  const trailPoints = useMemo<[number, number][]>(
    () => data.trail.map((t) => [t.lat, t.lng]),
    [data.trail],
  );

  const allPoints = useMemo<[number, number][]>(() => {
    const pts = [...trailPoints];
    if (data.checkIn) pts.push([data.checkIn.lat, data.checkIn.lng]);
    if (data.doctor.lat != null && data.doctor.lng != null) {
      pts.push([data.doctor.lat, data.doctor.lng]);
    }
    return pts;
  }, [trailPoints, data.checkIn, data.doctor]);

  const center = allPoints[0] ?? [12.9716, 77.5946];

  if (allPoints.length === 0) {
    return (
      <div
        className="flex h-full items-center justify-center text-sm"
        style={{ color: "var(--pr-text-secondary)" }}
      >
        No location data was captured for this visit.
      </div>
    );
  }

  return (
    <MapContainer
      center={center}
      zoom={14}
      scrollWheelZoom
      style={{ height: "100%", width: "100%" }}
      aria-label="Visit location trail map"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FitBounds points={allPoints} />

      {/* Doctor clinic geofence + marker */}
      {data.doctor.lat != null && data.doctor.lng != null && (
        <>
          <Circle
            center={[data.doctor.lat, data.doctor.lng]}
            radius={300}
            pathOptions={{ color: mapColors.geofence, fillColor: mapColors.geofence, fillOpacity: 0.08 }}
          />
          <Marker position={[data.doctor.lat, data.doctor.lng]} icon={pin(mapColors.geofence, data.doctor.name)} />
        </>
      )}

      {/* GPS breadcrumb */}
      {trailPoints.length > 1 && (
        <Polyline positions={trailPoints} color={mapColors.trail} weight={3} opacity={0.85} />
      )}

      {/* Check-in marker */}
      {data.checkIn && <Marker position={[data.checkIn.lat, data.checkIn.lng]} icon={pin(mapColors.checkIn, "Check-in")} />}
    </MapContainer>
  );
}
