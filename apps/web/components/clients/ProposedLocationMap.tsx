"use client";

import { useMemo } from "react";
import { MapContainer, TileLayer, Marker, Polyline, Tooltip } from "react-leaflet";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import "leaflet/dist/leaflet.css";
import { metresBetween } from "@/components/clients/clientPoint";

/**
 * Where a client is being proposed to sit, against where it sits today.
 *
 * A coordinate pair rendered as text is two numbers nobody checks. The reason
 * somebody opens a client change request is usually to answer "is this really
 * where that clinic is" — and for an edit, "how far has it moved". Both are
 * questions about a place, so they are answered with a place.
 *
 * Read-only, and on the same Leaflet setup as every other map here: same tiles,
 * same `divIcon` approach, same colour tokens. Nothing is draggable, because an
 * approver who disagrees with a location returns the request to the rep who
 * filed it rather than quietly editing the coordinates under them.
 */

interface Props {
  proposed: { lat: number; lng: number };
  /** Where the record sits today. Absent for a new client. */
  current?: { lat: number; lng: number } | null;
  height?: number;
}

function pin(colour: string, faded: boolean) {
  return L.divIcon({
    className: "",
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    html: `<span style="
      display:block;width:18px;height:18px;border-radius:9999px;
      background:${colour};border:3px solid #fff;
      box-shadow:0 1px 4px rgba(0,0,0,.4);
      opacity:${faded ? 0.55 : 1};
    "></span>`,
  });
}

export function ProposedLocationMap({ proposed, current, height = 240 }: Props) {
  // Sub-metre differences are GPS noise on a re-save, not a move worth drawing.
  const moved = useMemo(() => {
    if (!current) return null;
    const metres = metresBetween(current, proposed);
    return metres < 1 ? null : metres;
  }, [current, proposed]);

  const centre = useMemo<[number, number]>(
    () =>
      current && moved
        ? [(current.lat + proposed.lat) / 2, (current.lng + proposed.lng) / 2]
        : [proposed.lat, proposed.lng],
    [current, moved, proposed],
  );

  // Close in on a single pin; pull back far enough to hold both when the record
  // has moved, so the size of the move is visible rather than implied.
  const zoom = useMemo(() => {
    if (!moved) return 15;
    if (moved < 200) return 16;
    if (moved < 1000) return 14;
    if (moved < 5000) return 12;
    if (moved < 25_000) return 10;
    return 7;
  }, [moved]);

  const distance =
    moved === null
      ? null
      : moved >= 1000
        ? `${(moved / 1000).toFixed(moved >= 10_000 ? 0 : 1)} km`
        : `${Math.round(moved)} m`;

  return (
    <div>
      <div className="overflow-hidden rounded-xl" style={{ height }}>
        <MapContainer
          center={centre}
          zoom={zoom}
          scrollWheelZoom={false}
          style={{ height: "100%", width: "100%" }}
        >
          <TileLayer
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            attribution="&copy; OpenStreetMap"
          />
          {current && moved && (
            <>
              <Polyline
                positions={[
                  [current.lat, current.lng],
                  [proposed.lat, proposed.lng],
                ]}
                pathOptions={{ color: mapColors.offline, weight: 2, dashArray: "6 4" }}
              />
              <Marker position={[current.lat, current.lng]} icon={pin(mapColors.offline, true)}>
                <Tooltip>Published location</Tooltip>
              </Marker>
            </>
          )}
          <Marker
            position={[proposed.lat, proposed.lng]}
            icon={pin(mapColors.geofence, false)}
          >
            <Tooltip>{current && moved ? "Proposed location" : "Location"}</Tooltip>
          </Marker>
        </MapContainer>
      </div>
      <p className="mt-2 text-xs" style={{ color: "var(--pr-text-secondary)" }}>
        {distance
          ? `Moved ${distance} from the published location · `
          : ""}
        {proposed.lat.toFixed(6)}, {proposed.lng.toFixed(6)}
      </p>
    </div>
  );
}
