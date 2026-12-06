"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Circle, MapContainer, TileLayer, Marker, Popup, Polyline, Tooltip, useMap } from "react-leaflet";
import type { TravelGapView } from "@/lib/travelSummary";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import "leaflet/dist/leaflet.css";
import { fetchCheckpointPhoto, type LiveRep, type TrailSegment, type TrailVisit } from "@/lib/api";
import { asLatLng, isPlottable, plottableTrail, toLatLngs, type TrailTuple } from "@/lib/geo";

const DEFAULT_ICON = L.icon({
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

function makeCircleIcon(color: string, pulse = false): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<span style="display:block;width:22px;height:22px;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.35);${pulse ? "animation:pulse 1.5s ease infinite;" : ""}"></span>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
    popupAnchor: [0, -12],
  });
}

function makeNumberedIcon(n: number, color: string): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<span style="display:flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.3);font-size:11px;font-weight:700;color:#fff;">${n}</span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -14],
  });
}

function makePinIcon(color: string, label: string): L.DivIcon {
  return L.divIcon({
    className: "",
    html: `<div style="display:flex;flex-direction:column;align-items:center;gap:2px;"><div style="padding:2px 6px;border-radius:4px;background:${color};color:#fff;font-size:10px;font-weight:600;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.25);">${label}</div><div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:6px solid ${color};"></div></div>`,
    iconSize: [60, 28],
    iconAnchor: [30, 28],
    popupAnchor: [0, -30],
  });
}

const STATUS_COLORS: Record<LiveRep["status"], string> = {
  online: mapColors.online,
  away: mapColors.away,
  offline: mapColors.offline,
};

const VISIT_STATUS_COLORS: Record<string, string> = {
  completed: mapColors.completed,
  in_progress: mapColors.inProgress,
  planned: mapColors.planned,
  missed: mapColors.missed,
};

interface Props {
  reps: LiveRep[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  trail?: TrailTuple[];
  /**
   * The day split into check-in → check-out sessions. Each is drawn as its own
   * polyline so the break between them stays a visible gap instead of a
   * straight line across the city.
   */
  segments?: TrailSegment[];
  trailVisits?: TrailVisit[];
  /** Index of the last trail point to draw. Undefined draws the whole route. */
  playbackIndex?: number;
  routeMode?: "display" | "gps";
  /**
   * Periods the phone sent no location. Drawn dashed along the estimated road
   * route so a manager can see where the trail was interrupted, rather than a
   * route that simply stops and restarts somewhere else.
   */
  gaps?: TravelGapView[];
}

function FlyToSelected({ reps, selectedId, trail }: { reps: LiveRep[]; selectedId: string | null; trail?: TrailTuple[] }) {
  const map = useMap();
  useEffect(() => {
    // Filtered first: Leaflet throws on an empty bounds, and a single NaN
    // coordinate silently corrupts the fit for every other point.
    const usable = plottableTrail(trail);
    if (usable.length > 1) {
      map.fitBounds(L.latLngBounds(toLatLngs(usable)), { padding: [40, 40], maxZoom: 14, animate: true });
      return;
    }
    // One point has no span to fit — centre on it instead.
    if (usable.length === 1) {
      map.flyTo([usable[0]![0], usable[0]![1]], 14, { duration: 0.6 });
      return;
    }
    const rep = reps.find((r) => r.mrId === selectedId);
    // A selected rep may legitimately have no fix yet — checked in, first
    // batch still uploading. Flying to nothing would throw.
    const at = rep ? asLatLng(rep.lat, rep.lng) : null;
    if (!at) return;
    map.flyTo(at, 14, { duration: 0.6 });
  }, [selectedId, reps, trail, map]);
  return null;
}

function fmtTime(unixSec: number | null): string {
  if (!unixSec) return "—";
  return new Date(unixSec * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
}

function CheckpointPhoto({ id }: { id: string }) {
  const [show, setShow] = useState(false);
  const photo = useQuery({ queryKey: ["checkpoint-photo", id], queryFn: () => fetchCheckpointPhoto(id), enabled: show, staleTime: 60_000 });
  if (!show) return <button type="button" className="font-medium text-blue-700 underline" onClick={() => setShow(true)}>View checkpoint photo</button>;
  if (photo.isLoading) return <div>Loading checkpoint photo...</div>;
  if (!photo.data) return <div>Checkpoint photo unavailable</div>;
  return <img src={`data:${photo.data.mimeType};base64,${photo.data.imageBase64}`} alt="Verified checkpoint" className="mt-1 h-28 w-full rounded-md object-cover" />;
}

export function TrackingMap({ reps, selectedId, onSelect, trail, segments, trailVisits, playbackIndex, routeMode = "display", gaps }: Props) {
  const usableTrail = useMemo(() => plottableTrail(trail), [trail]);

  const center = useMemo<[number, number]>(() => {
    if (usableTrail.length > 0) return [usableTrail[0]![0], usableTrail[0]![1]];
    const first = reps.map((r) => asLatLng(r.lat, r.lng)).find((p) => p !== null);
    if (first) return first;
    return [12.9716, 77.5946];
  }, [reps, usableTrail]);

  L.Marker.prototype.options.icon = DEFAULT_ICON;

  /**
   * One polyline per work session, falling back to the flat trail for a day
   * recorded before sessions were split out.
   */
  const legs = useMemo<{ id: string; points: [number, number][] }[]>(() => {
    if (segments && segments.length > 0) {
      return segments.flatMap((segment) => {
        const source = routeMode === "display"
          ? segment.displayLegs ?? (segment.displayTrail ? [segment.displayTrail] : [])
          : segment.verifiedLegs ?? (segment.verifiedTrail ? [segment.verifiedTrail] : [segment.trail]);
        return source.map((leg, index) => ({
          id: `${segment.id}:${index}`,
          points: toLatLngs(plottableTrail(leg)),
        }));
      })
        .filter((leg) => leg.points.length > 1);
    }
    return usableTrail.length > 1 ? [{ id: "day", points: toLatLngs(usableTrail) }] : [];
  }, [segments, usableTrail, routeMode]);

  /** First and last usable fix of each work session, for the pin pair. */
  const endpoints = useMemo(() => {
    const source = segments && segments.length > 0
      ? segments.map((segment) => ({ id: segment.id, sequence: segment.sequence, points: plottableTrail(segment.trail) }))
      : [{ id: "day", sequence: 1, points: usableTrail }];
    const multi = source.filter((leg) => leg.points.length > 0).length > 1;
    return source.flatMap((leg) => {
      if (leg.points.length === 0) return [];
      return [{
        id: leg.id,
        label: multi ? `Check-in ${leg.sequence}` : "Check",
        start: leg.points[0]!,
        end: leg.points.length > 1 ? leg.points[leg.points.length - 1]! : null,
      }];
    });
  }, [segments, usableTrail]);

  const polylinePoints = useMemo<[number, number][]>(() => toLatLngs(usableTrail), [usableTrail]);

  // Playback draws the route twice: the full day faint underneath, and the
  // portion travelled so far solid on top, with a marker at the head. That
  // keeps the shape of the whole day visible while the scrubber moves.
  const travelledLegs = useMemo<[number, number][][]>(() => {
    if (playbackIndex == null) return [];
    if (!segments?.length) return [polylinePoints.slice(0, playbackIndex + 1)];
    let remaining = playbackIndex + 1;
    const result: [number, number][][] = [];
    for (const segment of segments) {
      const source = segment.verifiedLegs ?? (segment.verifiedTrail ? [segment.verifiedTrail] : [segment.trail]);
      for (const leg of source) {
        if (remaining <= 0) return result;
        const points = toLatLngs(plottableTrail(leg));
        const visible = points.slice(0, Math.min(points.length, remaining));
        if (visible.length > 1) result.push(visible);
        remaining -= points.length;
      }
    }
    return result;
  }, [segments, polylinePoints, playbackIndex]);
  // Indexed into the *filtered* list, the same one `travelled` slices —
  // reading the raw trail here put the head marker on a different point
  // whenever any fix had been dropped.
  const head = playbackIndex != null ? usableTrail[playbackIndex] : undefined;

  return (
    <MapContainer
      center={center}
      zoom={11}
      scrollWheelZoom
      style={{ height: "100%", width: "100%" }}
      aria-label="Live rep tracking map"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FlyToSelected reps={reps} selectedId={selectedId} trail={trail} />

      {/* One polyline per check-in — dimmed while scrubbing so the head stands
          out. Drawn separately so a lunch break reads as a gap, not a drive. */}
      {legs.map((leg) => (
        <Polyline
          key={leg.id}
          positions={leg.points}
          color={mapColors.inProgress}
          weight={3}
          opacity={playbackIndex == null ? 0.8 : 0.25}
        />
      ))}

      {gaps?.filter((gap) => gap.path.length > 1).map((gap) => (
        <Polyline
          key={`gap-${gap.from}`}
          positions={gap.path}
          color={mapColors.away}
          weight={3}
          opacity={playbackIndex == null ? 0.9 : 0.35}
          dashArray="6 8"
        >
          <Tooltip sticky>
            {gap.classification === "capture_interruption"
              ? "GPS capture stopped"
              : gap.classification === "weak_gps_interval"
                ? "Weak GPS evidence"
                : "Estimated interval"}{" "}
            {new Date(gap.from).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true })}
            {"–"}{new Date(gap.to).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true })}
            {gap.estimatedKm > 0 && ` · ~${gap.estimatedKm.toFixed(1)} km ${gap.source === "road" ? "by road" : "straight line"} (estimated)`}
          </Tooltip>
        </Polyline>
      ))}

      {/* Route travelled up to the scrubber position */}
      {travelledLegs.map((points, index) => (
        <Polyline key={`playback-${index}`} positions={points} color={mapColors.route} weight={5} opacity={0.95} />
      ))}

      {head && (
        <Marker
          position={[head[0], head[1]]}
          icon={makePinIcon(mapColors.route, `${fmtTime(head[2])} · ${Math.round(head[3])} km/h`)}
        >
          <Popup>
            <div className="text-xs">
              <div className="font-semibold">{fmtTime(head[2])}</div>
              <div>{Math.round(head[3])} km/h</div>
            </div>
          </Popup>
        </Marker>
      )}

      {/* Check-in and check-out markers, one pair per work session. A single
          pair for the whole day hid every point where the rep actually paused. */}
      {endpoints.map((leg) => (
        <Fragment key={`ends-${leg.id}`}>
          <Marker
            position={[leg.start[0], leg.start[1]]}
            icon={makePinIcon(mapColors.completed, `${leg.label} in ${fmtTime(leg.start[2])}`)}
          />
          {leg.end && (
            <Marker
              position={[leg.end[0], leg.end[1]]}
              icon={makePinIcon(mapColors.missed, `${leg.label} out ${fmtTime(leg.end[2])}`)}
            />
          )}
        </Fragment>
      ))}

      {/* Visit markers (numbered) */}
      {trailVisits?.map((v, idx) => {
        const at = asLatLng(v.lat, v.lng);
        if (!at) return null;
        const color = VISIT_STATUS_COLORS[v.status] ?? mapColors.planned;
        return (
          <Marker key={v.id} position={at} icon={makeNumberedIcon(idx + 1, color)}>
            <Popup>
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-sm">{v.doctorName}</div>
                <div>Status: <span className="capitalize">{v.status.replace("_", " ")}</span></div>
                {v.arriveTs && <div>Arrived: {fmtTime(v.arriveTs)}</div>}
                {v.departTs && v.departTs !== v.arriveTs && <div>Left: {fmtTime(v.departTs)}</div>}
                {v.arriveTs && v.departTs && v.departTs > v.arriveTs && (
                  <div>Dwell: {Math.round((v.departTs - v.arriveTs) / 60)} min</div>
                )}
                {v.distanceFromStopM != null && <div>Distance from stop: {Math.round(v.distanceFromStopM)} m</div>}
                {v.accuracy != null && <div>GPS accuracy: +/-{Math.round(v.accuracy)} m</div>}
                {v.photoVerificationId && <CheckpointPhoto id={v.photoVerificationId} />}
                {v.deviationReason && <div>Route change: {v.deviationReason}</div>}
              </div>
            </Popup>
          </Marker>
        );
      })}

      {/* Rep live position markers */}
      {selectedId && (() => {
        const rep = reps.find((item) => item.mrId === selectedId);
        const at = rep ? asLatLng(rep.lat, rep.lng) : null;
        if (!rep || !at || !rep.accuracy || rep.accuracy <= 0) return null;
        return <Circle center={at} radius={Math.min(rep.accuracy, 500)} pathOptions={{
          color: STATUS_COLORS[rep.status], fillColor: STATUS_COLORS[rep.status], fillOpacity: 0.1, weight: 1,
        }} />;
      })()}
      {reps.map((r) => {
        // A rep with no fix yet reports 0,0. Rendering that puts a pin off the
        // coast of Africa and drags any bounds fit with it.
        // No marker for a rep with no fix. They still appear in the list
        // beside the map as "waiting for location", which is the honest
        // rendering — a pin needs coordinates.
        const at = asLatLng(r.lat, r.lng);
        if (!at) return null;
        const color = STATUS_COLORS[r.status];
        const active = selectedId === r.mrId;
        return (
          <Marker
            key={r.mrId}
            position={at}
            icon={makeCircleIcon(color, r.status === "online")}
            zIndexOffset={active ? 1000 : 0}
            eventHandlers={{ click: () => onSelect(r.mrId) }}
          >
            <Popup>
              <div className="space-y-1 text-xs">
                <div className="font-semibold text-sm">{r.name}</div>
                {r.territory && <div>{r.territory.name}</div>}
                <div className="capitalize">
                  Status: {r.status}
                  {r.battery != null && ` · 🔋${r.battery}%`}
                </div>
                <div>Visits today: {r.todayVisits}</div>
                {r.fieldDay && <div>Field day: {r.fieldDay.status.replaceAll("_", " ")} ({r.fieldDay.completedStops}/{r.fieldDay.plannedStops} stops)</div>}
                {r.fieldDay?.nextStop && <div>Next: {r.fieldDay.nextStop}</div>}
                {r.speed != null && r.speed > 1 && <div>Speed: {r.speed.toFixed(1)} km/h</div>}
              </div>
            </Popup>
          </Marker>
        );
      })}
    </MapContainer>
  );
}
