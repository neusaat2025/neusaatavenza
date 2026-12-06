"use client";

import { useEffect, useMemo } from "react";
import { MapContainer, TileLayer, Marker, Popup, Circle, useMap } from "react-leaflet";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import "leaflet/dist/leaflet.css";
import type { NearbyStop } from "@/lib/api";

/**
 * The map behind Tour Plan's location-based planning.
 *
 * Built on the same Leaflet setup as `RoutePlannerMap` — same tile source, same
 * divIcon approach — because this is another view of the same tour-plan data,
 * not a new mapping stack.
 *
 * It renders what `GET /tour-plan/nearby` already returns and reports clicks
 * back up; selection state lives in the page alongside the list, so a stop
 * picked on the map and one ticked in the list are the same selection.
 */

/** One colour per entity type, matching how each is coloured elsewhere. */
const TYPE_COLOR: Record<NearbyStop["type"], string> = {
  doctor: mapColors.doctor,
  chemist: mapColors.chemist,
  stockist: mapColors.stockist,
  farm: mapColors.farm,
};

/** Single letter, because a 28px circle has no room for a word. */
const TYPE_LETTER: Record<NearbyStop["type"], string> = {
  doctor: "D",
  chemist: "C",
  stockist: "S",
  farm: "F",
};

function stopIcon(stop: NearbyStop, selected: boolean): L.DivIcon {
  const color = TYPE_COLOR[stop.type];
  // Selected stops invert to a filled white ring and grow slightly: on a dense
  // city map, colour alone is not enough to see what you have already picked.
  const size = selected ? 32 : 26;
  return L.divIcon({
    className: "pr-nearby-marker",
    html: `<div style="
      display:flex;align-items:center;justify-content:center;
      width:${size}px;height:${size}px;border-radius:50%;
      background:${selected ? mapColors.pinSelected : color};color:#fff;
      font-weight:700;font-size:${selected ? 13 : 11}px;
      border:${selected ? 4 : 3}px solid ${selected ? color : "#fff"};
      box-shadow:0 2px 6px rgba(0,0,0,0.35);
    ">${TYPE_LETTER[stop.type]}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
  });
}

/** The chosen place marker — a small ring, visually distinct from a stop. */
const CENTRE_ICON = L.divIcon({
  className: "pr-nearby-centre",
  html: `<div style="
    width:16px;height:16px;border-radius:50%;
    background:${mapColors.checkIn};border:3px solid #fff;
    box-shadow:0 2px 6px rgba(0,0,0,0.4);
  "></div>`,
  iconSize: [16, 16],
  iconAnchor: [8, 8],
});

/**
 * Recentres when the searched place changes, and frames the results.
 *
 * Two separate effects on purpose. Picking a place must move the map even when
 * that place has no clients nearby — otherwise searching somewhere empty leaves
 * the map sitting where it was and looks broken. Once stops arrive, the view
 * widens to fit them.
 */
function MapCamera({ centre, stops }: { centre: { lat: number; lng: number }; stops: NearbyStop[] }) {
  const map = useMap();

  useEffect(() => {
    map.setView([centre.lat, centre.lng], map.getZoom() < 11 ? 13 : map.getZoom());
  }, [centre.lat, centre.lng, map]);

  useEffect(() => {
    if (stops.length === 0) return;
    const bounds = L.latLngBounds([
      [centre.lat, centre.lng],
      ...stops.map((s) => [s.lat, s.lng] as [number, number]),
    ]);
    map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
  }, [stops, centre.lat, centre.lng, map]);

  return null;
}

export interface NearbyStopsMapProps {
  centre: { lat: number; lng: number; label: string };
  stops: NearbyStop[];
  /** `type:id` keys — the same identity the list and the page state use. */
  selectedKeys: Set<string>;
  radiusKm: number;
  onToggle: (stop: NearbyStop) => void;
  height?: number;
}

export function NearbyStopsMap({
  centre,
  stops,
  selectedKeys,
  radiusKm,
  onToggle,
  height = 420,
}: NearbyStopsMapProps) {
  const plotted = useMemo(
    () => stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng)),
    [stops],
  );

  return (
    <div style={{ height, borderRadius: 12, overflow: "hidden" }}>
      <MapContainer
        center={[centre.lat, centre.lng]}
        zoom={13}
        style={{ height: "100%", width: "100%" }}
        scrollWheelZoom
      >
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        />
        <MapCamera centre={centre} stops={plotted} />

        {/* The search radius, so "nothing nearby" reads as a real answer
            rather than a map that failed to load anything. */}
        <Circle
          center={[centre.lat, centre.lng]}
          radius={radiusKm * 1000}
          pathOptions={{ color: mapColors.doctor, weight: 1, fillOpacity: 0.05 }}
        />

        <Marker position={[centre.lat, centre.lng]} icon={CENTRE_ICON}>
          <Popup>{centre.label}</Popup>
        </Marker>

        {plotted.map((stop) => {
          const key = `${stop.type}:${stop.id}`;
          const selected = selectedKeys.has(key);
          return (
            <Marker
              key={key}
              position={[stop.lat, stop.lng]}
              icon={stopIcon(stop, selected)}
              eventHandlers={{ click: () => onToggle(stop) }}
            >
              <Popup>
                <div style={{ minWidth: 160 }}>
                  <strong>{stop.name}</strong>
                  <div style={{ textTransform: "capitalize", opacity: 0.7 }}>
                    {stop.type}
                    {stop.city ? ` · ${stop.city}` : ""}
                  </div>
                  <div style={{ opacity: 0.7 }}>{stop.distanceKm} km away</div>
                  <button
                    type="button"
                    onClick={() => onToggle(stop)}
                    style={{
                      marginTop: 6,
                      padding: "4px 10px",
                      borderRadius: 8,
                      border: `1px solid ${TYPE_COLOR[stop.type]}`,
                      background: selected ? TYPE_COLOR[stop.type] : "transparent",
                      color: selected ? "#fff" : TYPE_COLOR[stop.type],
                      cursor: "pointer",
                      fontWeight: 600,
                    }}
                  >
                    {selected ? "Remove from plan" : "Add to plan"}
                  </button>
                </div>
              </Popup>
            </Marker>
          );
        })}
      </MapContainer>
    </div>
  );
}

export default NearbyStopsMap;
