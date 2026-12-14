"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Circle,
  MapContainer,
  Marker,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import L from "leaflet";
import { mapColors } from "@/lib/tokens";
import { useClientRadiusRule, type ClientKind } from "@/lib/clientLocation";
import { Expand, Loader2, LocateFixed, Search, X } from "lucide-react";

export interface GeofenceLocationValue {
  latitude: number;
  longitude: number;
  geofenceRadiusMeters: number;
  address: string;
}

export interface ResolvedLocationMeta {
  address: string;
  city: string | null;
  street: string | null;
  district: string | null;
  state: string | null;
  postcode: string | null;
  country: string | null;
}

interface GeofencePickerProps {
  initialLat?: number | null;
  initialLng?: number | null;
  initialRadius?: number | null;
  initialAddress?: string | null;
  minRadius?: number;
  maxRadius?: number;
  radiusStep?: number;
  /**
   * False where the company lets only managers and admins set a client's
   * radius: the slider becomes a fixed line and the radius is left as given.
   */
  radiusEditable?: boolean;
  /** For a client's pin: applies the company's rule on who may set the radius. */
  clientKind?: ClientKind;
  onChange: (value: GeofenceLocationValue) => void;
  onResolvedMeta?: (meta: ResolvedLocationMeta) => void;
}

interface NominatimSearchResult {
  lat: string;
  lon: string;
  display_name: string;
}

const DEFAULT_CENTER: [number, number] = [12.9716, 77.5946];
const DEFAULT_RADIUS = 500;

const markerIcon = L.icon({
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconAnchor: [12, 41],
  iconSize: [25, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

async function reverseGeocode(lat: number, lng: number): Promise<ResolvedLocationMeta> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&lat=${lat}&lon=${lng}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Reverse geocoding failed");
  const data = (await res.json()) as {
    display_name?: string;
    address?: {
      city?: string;
      town?: string;
      village?: string;
      municipality?: string;
      city_district?: string;
      locality?: string;
      state_district?: string;
      district?: string;
      county?: string;
      road?: string;
      pedestrian?: string;
      residential?: string;
      house_number?: string;
      state?: string;
      postcode?: string;
      country?: string;
    };
  };
  const city =
    data.address?.city
    ?? data.address?.town
    ?? data.address?.village
    ?? data.address?.municipality
    ?? data.address?.city_district
    ?? data.address?.locality
    ?? null;
  const road = data.address?.road ?? data.address?.pedestrian ?? data.address?.residential ?? null;
  return {
    address: data.display_name ?? `${lat.toFixed(6)}, ${lng.toFixed(6)}`,
    city,
    street: [data.address?.house_number, road].filter(Boolean).join(" ") || null,
    district: data.address?.state_district ?? data.address?.county ?? data.address?.district ?? null,
    state: data.address?.state ?? null,
    postcode: data.address?.postcode ?? null,
    country: data.address?.country ?? null,
  };
}

function PickerEvents({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({
    click: (e) => onPick(e.latlng.lat, e.latlng.lng),
  });
  return null;
}

function RecenterMap({ lat, lng }: { lat: number | null; lng: number | null }) {
  const map = useMap();
  useEffect(() => {
    if (lat == null || lng == null) return;
    map.setView([lat, lng], Math.max(map.getZoom(), 14), { animate: true });
  }, [lat, lng, map]);
  return null;
}

function MapAutoResize() {
  const map = useMap();

  useEffect(() => {
    const t1 = setTimeout(() => map.invalidateSize(), 120);
    const t2 = setTimeout(() => map.invalidateSize(), 320);
    const onFullscreen = () => map.invalidateSize();
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      document.removeEventListener("fullscreenchange", onFullscreen);
    };
  }, [map]);

  return null;
}

export function LocationGeofencePicker({
  initialLat,
  initialLng,
  initialRadius,
  initialAddress,
  onChange,
  onResolvedMeta,
  minRadius = 50,
  maxRadius = 5000,
  radiusStep = 10,
  radiusEditable: radiusEditableProp = true,
  clientKind,
}: GeofencePickerProps) {
  const rule = useClientRadiusRule(clientKind ?? null);
  const radiusEditable = radiusEditableProp && rule.editable;
  const [lat, setLat] = useState<number | null>(initialLat ?? null);
  const [lng, setLng] = useState<number | null>(initialLng ?? null);
  const [radius, setRadius] = useState<number>(initialRadius ?? DEFAULT_RADIUS);
  // A new pin placed by someone who cannot choose the radius gets the
  // company default, which is also what the server saves.
  useEffect(() => {
    if (!radiusEditable && initialLat == null && rule.defaultRadius != null) setRadius(rule.defaultRadius);
  }, [radiusEditable, initialLat, rule.defaultRadius]);
  const [address, setAddress] = useState<string>(initialAddress ?? "");
  const [isResolving, setIsResolving] = useState(false);
  const [isLocating, setIsLocating] = useState(false);

  const [searchTerm, setSearchTerm] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<NominatimSearchResult[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isMapExpanded, setIsMapExpanded] = useState(false);
  const mapShellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (searchTerm.trim().length < 3) {
      setSearchResults([]);
      setSearchError(null);
      return;
    }

    const timer = setTimeout(() => {
      void runSearch(searchTerm);
    }, 300);

    return () => clearTimeout(timer);
  }, [searchTerm]);

  const center = useMemo<[number, number]>(() => {
    if (lat != null && lng != null) return [lat, lng];
    return DEFAULT_CENTER;
  }, [lat, lng]);

  async function resolveAndEmit(nextLat: number, nextLng: number, nextRadius = radius) {
    setLat(nextLat);
    setLng(nextLng);
    setIsResolving(true);
    try {
      const nextMeta = await reverseGeocode(nextLat, nextLng);
      setAddress(nextMeta.address);
      onChange({
        latitude: nextLat,
        longitude: nextLng,
        geofenceRadiusMeters: nextRadius,
        address: nextMeta.address,
      });
      onResolvedMeta?.(nextMeta);
    } finally {
      setIsResolving(false);
    }
  }

  function emitWithRadius(nextRadius: number) {
    setRadius(nextRadius);
    if (lat == null || lng == null) return;
    onChange({
      latitude: lat,
      longitude: lng,
      geofenceRadiusMeters: nextRadius,
      address,
    });
  }

  async function runSearch(term: string) {
    const q = term.trim();
    if (!q) return;
    setSearching(true);
    setSearchError(null);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&limit=6&addressdetails=1`;
      const res = await fetch(url);
      if (!res.ok) throw new Error("Location search failed");
      const data = (await res.json()) as NominatimSearchResult[];
      setSearchResults(data);
      if (data.length === 0) setSearchError("No locations found.");
    } catch {
      setSearchError("Unable to fetch suggestions. Try again in a moment.");
    } finally {
      setSearching(false);
    }
  }

  function useCurrentLocation() {
    if (!navigator.geolocation) return;
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void resolveAndEmit(pos.coords.latitude, pos.coords.longitude).finally(() => setIsLocating(false));
      },
      () => setIsLocating(false),
      { timeout: 10_000 },
    );
  }

  async function expandMap() {
    setIsMapExpanded(true);
    const el = mapShellRef.current;
    if (!el) return;
    if (document.fullscreenElement) return;
    try {
      await el.requestFullscreen();
    } catch {
      // Non-blocking fallback: keep expanded in-page mode.
    }
  }

  function closeExpandedMap() {
    setIsMapExpanded(false);
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex gap-2 flex-wrap">
        <div className="relative flex-1 min-w-55">
          <input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search place (Nominatim)"
            className="w-full rounded-(--pr-radius-md) border px-3 py-2 text-sm"
            style={{
              background: "var(--pr-surface)",
              borderColor: "var(--pr-border)",
              color: "var(--pr-text-primary)",
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void runSearch(searchTerm);
              }
            }}
          />

          {searchResults.length > 0 && (
            <div
              className="absolute z-1001 mt-1 w-full rounded-(--pr-radius-md) border p-1 max-h-56 overflow-auto"
              style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface)", boxShadow: "var(--pr-shadow-md)" }}
            >
              {searchResults.map((r) => (
                <button
                  key={`${r.lat}-${r.lon}`}
                  type="button"
                  onClick={() => {
                    setSearchResults([]);
                    setSearchTerm(r.display_name);
                    void resolveAndEmit(Number(r.lat), Number(r.lon));
                  }}
                  className="block w-full text-left rounded-(--pr-radius-sm) px-2 py-1.5 text-xs hover:bg-(--pr-surface-raised)"
                >
                  {r.display_name}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void runSearch(searchTerm)}
          className="cursor-pointer inline-flex items-center gap-1 rounded-(--pr-radius-md) border px-3 py-2 text-sm transition-opacity hover:opacity-80"
          style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
        >
          {searching ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}
          Search
        </button>
        <button
          type="button"
          onClick={useCurrentLocation}
          disabled={isLocating}
          className="cursor-pointer inline-flex items-center gap-1 rounded-(--pr-radius-md) border px-3 py-2 text-sm transition-opacity hover:opacity-80 disabled:opacity-60 disabled:cursor-wait"
          style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
        >
          {isLocating ? <Loader2 size={14} className="animate-spin" /> : <LocateFixed size={14} />}
          {isLocating ? "Locating…" : "Use current location"}
        </button>
        <button
          type="button"
          onClick={() => void expandMap()}
          className="cursor-pointer inline-flex items-center gap-1 rounded-(--pr-radius-md) border px-3 py-2 text-sm transition-opacity hover:opacity-80"
          style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
        >
          <Expand size={14} />
          Expand map
        </button>
      </div>

      {searchError && (
        <div className="text-xs" style={{ color: "var(--pr-danger)" }}>
          {searchError}
        </div>
      )}

      <div
        ref={mapShellRef}
        className="rounded-(--pr-radius-lg) overflow-hidden border relative"
        style={{ borderColor: "var(--pr-border)", height: isMapExpanded ? "70vh" : 320 }}
      >
        {isMapExpanded && (
          <button
            type="button"
            onClick={closeExpandedMap}
            className="cursor-pointer absolute top-2 right-2 z-1002 inline-flex items-center gap-1 rounded-(--pr-radius-md) border px-2 py-1 text-xs hover:opacity-80 transition-opacity"
            style={{ background: "var(--pr-surface)", borderColor: "var(--pr-border)" }}
          >
            <X size={12} />
            Close full map
          </button>
        )}

        <MapContainer center={center} zoom={13} style={{ height: "100%", width: "100%" }}>
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapAutoResize />
          <PickerEvents onPick={(nextLat, nextLng) => void resolveAndEmit(nextLat, nextLng)} />
          <RecenterMap lat={lat} lng={lng} />
          {lat != null && lng != null && (
            <>
              <Marker
                position={[lat, lng]}
                icon={markerIcon}
                draggable
                eventHandlers={{
                  dragend: (e) => {
                    const target = e.target as L.Marker;
                    const p = target.getLatLng();
                    void resolveAndEmit(p.lat, p.lng);
                  },
                }}
              />
              <Circle center={[lat, lng]} radius={radius} pathOptions={{ color: mapColors.route, fillOpacity: 0.15 }} />
            </>
          )}
        </MapContainer>
      </div>

      {radiusEditable ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs" style={{ color: "var(--pr-text-secondary)" }}>
            <span>Geofence radius</span>
            <span>{radius} m</span>
          </div>
          <input
            type="range"
            min={minRadius}
            max={maxRadius}
            step={radiusStep}
            value={radius}
            onChange={(e) => emitWithRadius(Number(e.target.value))}
            className="w-full"
          />
        </div>
      ) : (
        <p className="text-xs" style={{ color: "var(--pr-text-secondary)" }}>
          Radius: {radius} m, set by your company. A manager or admin can widen it.
        </p>
      )}

      <div className="rounded-(--pr-radius-md) border px-3 py-2 text-xs" style={{ borderColor: "var(--pr-border)", background: "var(--pr-surface-raised)", color: "var(--pr-text-secondary)" }}>
        {lat == null || lng == null
          ? "Pick a location using map click, marker drag, search, or current location."
          : `Lat: ${lat.toFixed(6)}, Lng: ${lng.toFixed(6)}${isResolving ? " (resolving address...)" : ""}`}
        {address ? <div className="mt-1" style={{ color: "var(--pr-text-primary)" }}>{address}</div> : null}
      </div>
    </div>
  );
}
