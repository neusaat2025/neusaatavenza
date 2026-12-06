"use client";

import { useEffect, useMemo } from "react";
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from "react-leaflet";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import "leaflet/dist/leaflet.css";
import type { DailyPlan } from "@/lib/api";

type Stop = DailyPlan["plannedStops"][number];

/**
 * The day's approved stops, in visiting order.
 *
 * Built on the same Leaflet setup as `RoutePlannerMap` and `NearbyStopsMap` —
 * same tiles, same divIcon approach — because this is another view of tour-plan
 * data, not a new mapping stack.
 *
 * It shows the plan; it does not re-plan. The order is the plan's own
 * (`routeOrder`, which the server already applied), and the polyline joins those
 * points in that sequence. It is deliberately not a driving line: road geometry
 * would need a routing call per render, and this is an overview of sequence.
 */

/** Status drives colour, so plan adherence reads at a glance. */
const STATUS_COLOR: Record<Stop["status"], string> = {
  completed: mapColors.completed,
  missed: mapColors.missed,
  in_progress: mapColors.inProgress,
  planned: mapColors.planned,
};

function stopIcon(stop: Stop, order: number): L.DivIcon {
  const color = STATUS_COLOR[stop.status] ?? STATUS_COLOR.planned;
  return L.divIcon({
    className: "pr-day-stop-marker",
    html: `<div style="
      display:flex;align-items:center;justify-content:center;
      width:28px;height:28px;border-radius:50%;
      background:${color};color:#fff;font-weight:700;font-size:12px;
      border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);
    ">${order}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
}

function FitToStops({ points }: { points: Array<[number, number]> }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 0) return;
    map.fitBounds(L.latLngBounds(points), { padding: [40, 40], maxZoom: 15 });
  }, [points, map]);
  return null;
}

/**
 * The stops that can be drawn, numbered contiguously.
 *
 * Numbering by array index would leave gaps where an ungeocoded stop sat, and a
 * pin labelled 3 with no 2 anywhere reads as a missing pin rather than a client
 * without coordinates.
 */
export function plottableDayStops(stops: Stop[]): Array<{ stop: Stop; order: number }> {
  const out: Array<{ stop: Stop; order: number }> = [];
  for (const stop of stops) {
    if (typeof stop.lat === "number" && typeof stop.lng === "number") {
      out.push({ stop, order: out.length + 1 });
    }
  }
  return out;
}

export function DayStopsMap({ stops, height = 420 }: { stops: Stop[]; height?: number }) {
  const plotted = useMemo(() => plottableDayStops(stops), [stops]);
  const points = useMemo(
    () => plotted.map(({ stop }) => [stop.lat as number, stop.lng as number] as [number, number]),
    [plotted],
  );

  if (plotted.length === 0) {
    // Said plainly rather than showing an empty world view: a plan whose
    // clients were never geocoded is a data problem someone can act on.
    return (
      <div
        className="flex items-center justify-center rounded-xl border text-sm"
        style={{ height, borderColor: "var(--pr-border)", color: "var(--pr-text-muted)" }}
      >
        {stops.length === 0
          ? "No stops planned for this day."
          : "None of this day's stops have a saved location yet."}
      </div>
    );
  }

  return (
    <div style={{ height, borderRadius: 12, overflow: "hidden" }}>
      <MapContainer center={points[0]} zoom={13} style={{ height: "100%", width: "100%" }} scrollWheelZoom>
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        />
        <FitToStops points={points} />

        {points.length > 1 && (
          <Polyline positions={points} pathOptions={{ color: mapColors.planned, weight: 3, opacity: 0.55 }} />
        )}

        {plotted.map(({ stop, order }) => (
          <Marker
            key={`${stop.type}:${stop.id}`}
            position={[stop.lat as number, stop.lng as number]}
            icon={stopIcon(stop, order)}
          >
            <Popup>
              <div style={{ minWidth: 150 }}>
                <strong>{stop.name}</strong>
                <div style={{ textTransform: "capitalize", opacity: 0.7 }}>
                  {stop.type} · {stop.status.replace("_", " ")}
                </div>
                {stop.code && <div style={{ opacity: 0.7 }}>{stop.code}</div>}
              </div>
            </Popup>
          </Marker>
        ))}
      </MapContainer>
    </div>
  );
}

export default DayStopsMap;
