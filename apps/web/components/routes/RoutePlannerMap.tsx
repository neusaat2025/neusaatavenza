"use client";

import { useEffect, useMemo } from "react";
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMap } from "react-leaflet";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import "leaflet/dist/leaflet.css";

const DEFAULT_ICON = L.icon({
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

L.Marker.prototype.options.icon = DEFAULT_ICON;

const TIER_COLOR: Record<string, string> = {
  A: mapColors.chemist,
  B: mapColors.stockist,
  C: mapColors.offline,
};

function markerIcon(label: string, color: string): L.DivIcon {
  return L.divIcon({
    className: "pr-route-marker",
    html: `<div style="
      display:flex;align-items:center;justify-content:center;
      width:28px;height:28px;border-radius:50%;
      background:${color};color:#fff;font-weight:700;font-size:12px;
      border:3px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);
    ">${label}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
  });
}

export interface RouteMapWaypoint {
  id: string;
  order: number;
  doctorName: string;
  specialty: string;
  tier: string;
  lat: number;
  lng: number;
  visited?: boolean;
}

interface Props {
  waypoints: RouteMapWaypoint[];
  selectedId?: string | null;
}

function FitToBounds({ wps }: { wps: RouteMapWaypoint[] }) {
  const map = useMap();
  useEffect(() => {
    if (wps.length === 0) return;
    const bounds = L.latLngBounds(wps.map((w) => [w.lat, w.lng] as [number, number]));
    map.fitBounds(bounds, { padding: [40, 40] });
  }, [wps, map]);
  return null;
}

export function RoutePlannerMap({ waypoints, selectedId }: Props) {
  const sorted = useMemo(
    () => [...waypoints].sort((a, b) => a.order - b.order),
    [waypoints],
  );

  const center: [number, number] =
    sorted[0] ? [sorted[0].lat, sorted[0].lng] : [12.9716, 77.5946];

  const polyline = sorted.map((w) => [w.lat, w.lng] as [number, number]);

  return (
    <MapContainer
      center={center}
      zoom={12}
      scrollWheelZoom
      style={{ height: "100%", width: "100%" }}
      aria-label="Route planner map"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {sorted.length > 0 && <FitToBounds wps={sorted} />}
      {polyline.length > 1 && (
        <Polyline
          positions={polyline}
          pathOptions={{ color: mapColors.route, weight: 4, opacity: 0.7, dashArray: "8 6" }}
        />
      )}
      {sorted.map((w) => {
        const isSelected = w.id === selectedId;
        const isVisited = !!w.visited;
        const color = isSelected ? mapColors.route : isVisited ? mapColors.completed : (TIER_COLOR[w.tier] ?? mapColors.route);
        const label = isVisited ? "✓" : String(w.order);
        return (
          <Marker
            key={w.id}
            position={[w.lat, w.lng]}
            icon={markerIcon(label, color)}
          >
            <Popup>
              <div className="space-y-1">
                <div className="font-semibold text-sm">
                  #{w.order} · {w.doctorName}
                </div>
                <div className="text-xs">{w.specialty}</div>
                <div className="text-xs">Category {w.tier}{isVisited ? " · Visited ✓" : ""}</div>
              </div>
            </Popup>
          </Marker>
        );
      })}
    </MapContainer>
  );
}
