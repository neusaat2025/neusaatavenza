/**
 * The web app's Content-Security-Policy, built from the API address so a
 * production build only talks to its own API.
 *
 * Kept deliberately pragmatic: the dashboard relies on inline styles (Tailwind
 * arbitrary values, style={{…}}), Leaflet map tiles and marker images, and
 * images served from the storage bucket, so script/style allow 'unsafe-inline'
 * and img-src allows https:. The hard wins are object-src/base-uri/
 * frame-ancestors/form-action lockdown and, in production, connect-src limited
 * to the API and the address search (OpenStreetMap Nominatim) used by the
 * geofence picker. Dev adds 'unsafe-eval' for HMR and any http/ws origin.
 */
export const ADDRESS_SEARCH_ORIGIN = "https://nominatim.openstreetmap.org";

export function apiOrigin(apiUrl: string | undefined): string {
  return new URL(apiUrl || "http://localhost:4000/api/v1", "http://localhost:3000").origin;
}

export function buildCsp({ isDev, apiUrl }: { isDev: boolean; apiUrl: string | undefined }): string {
  const api = apiOrigin(apiUrl);
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    // The API's own address too: uploaded logos come from it, and locally it is plain http.
    `img-src 'self' data: blob: https: ${api}`,
    // Media is privately streamed by the API (a different origin in production).
    `media-src 'self' blob: ${api}`,
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    isDev ? "connect-src 'self' https: wss: http: ws:" : `connect-src 'self' ${api} ${ADDRESS_SEARCH_ORIGIN}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    // Only behind https; a local production build against http://localhost would break.
    ...(!isDev && api.startsWith("https:") ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
