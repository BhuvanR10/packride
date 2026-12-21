import type { PlaceSuggestion, RouteGeoJson } from '../types';
import { fetchGoogleDirections, hasGoogleMapsApiKey } from './googleMaps';

const EARTH_RADIUS_M = 6371000;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/**
 * Great-circle Haversine distance in meters between two GPS coordinates.
 */
export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Bearing (0-360°) from point 1 to point 2.
 */
export function calculateBearing(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function formatDistance(meters: number | null | undefined): string {
  if (meters === null || meters === undefined || !Number.isFinite(meters)) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  if (meters < 10000) return `${(meters / 1000).toFixed(2)} km`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatSpeedKmh(speedMs: number | null | undefined): string {
  if (speedMs === null || speedMs === undefined || !Number.isFinite(speedMs) || speedMs < 0) return '—';
  const kmh = speedMs * 3.6;
  return `${Math.round(kmh)} km/h`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return 'Never';
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(iso).getTime()) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(iso).toLocaleDateString();
}

export function formatCoords(lat: number, lng: number): string {
  return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
}

/**
 * Search places via OpenStreetMap Nominatim (no API key needed).
 */
export async function searchPlaces(query: string, signal?: AbortSignal): Promise<PlaceSuggestion[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&addressdetails=1&accept-language=en&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as Array<{
    display_name: string;
    lat: string;
    lon: string;
    address?: { state?: string; county?: string; country?: string };
  }>;
  return data.map((item) => {
    const parts = item.display_name.split(',').map((s) => s.trim());
    const primary = parts[0] || item.display_name;
    const region = item.address?.state || item.address?.county || item.address?.country || parts[1];
    return {
      display_name: item.display_name,
      short_name: region && region !== primary ? `${primary}, ${region}` : primary,
      lat: Number(item.lat),
      lng: Number(item.lon),
    };
  });
}

/**
 * Fetch accurate road-based route polyline.
 * Uses Google Maps Directions API when VITE_GOOGLE_MAPS_API_KEY is configured,
 * otherwise uses OSRM road routing (always road-based, never straight-line).
 */
export async function fetchRoadRoute(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  signal?: AbortSignal
): Promise<RouteGeoJson | null> {
  if (hasGoogleMapsApiKey()) {
    const gRoute = await fetchGoogleDirections(fromLat, fromLng, toLat, toLng);
    if (gRoute) return gRoute;
  }
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      routes?: Array<{
        geometry: { type: 'LineString'; coordinates: [number, number][] };
        distance: number;
        duration: number;
      }>;
    };
    const route = data.routes?.[0];
    if (!route?.geometry?.coordinates?.length) return null;
    return {
      type: 'LineString',
      coordinates: route.geometry.coordinates,
      distance_m: route.distance,
      duration_s: route.duration,
    };
  } catch {
    return null;
  }
}

export function buildInviteUrl(tripCode: string): string {
  const origin = window.location.origin;
  return `${origin}/?join=${encodeURIComponent(tripCode.toUpperCase())}`;
}

export function buildWhatsAppShareUrl(tripName: string, destination: string, tripCode: string): string {
  const link = buildInviteUrl(tripCode);
  const text = [
    `Join my group bike ride on PackRide!`,
    ``,
    `Trip: ${tripName}`,
    `Destination: ${destination}`,
    `Trip ID: ${tripCode}`,
    ``,
    `Open to share live GPS & see all bikes on the map:`,
    link,
  ].join('\n');
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

// ============================================================================
// Google Maps Location URL Parsing & Navigation Progress Helpers
// ============================================================================

export function isLikelyGoogleMapsOrCoords(input: string): boolean {
  const s = input.trim();
  if (!s) return false;
  if (/^-?\d{1,2}\.\d+\s*,\s*-?\d{1,3}\.\d+$/.test(s)) return true;
  if (/^https?:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/maps|(?:www\.|maps\.)?google\.[a-z.]+\/maps)/i.test(s)) {
    return true;
  }
  return false;
}

export interface ParsedLocation {
  lat: number;
  lng: number;
  name: string | null;
  needsServerResolve?: boolean;
}

export function parseGoogleMapsUrl(input: string): ParsedLocation | null {
  const raw = input.trim();
  if (!raw) return null;

  const valid = (lat: number, lng: number) =>
    Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

  // Direct "lat, lng" coordinates
  const plain = raw.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (plain) {
    const lat = Number(plain[1]);
    const lng = Number(plain[2]);
    if (valid(lat, lng)) return { lat, lng, name: null };
  }

  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }

  let name: string | null = null;
  const placeMatch = decoded.match(/\/maps\/place\/([^/@?]+)/i);
  if (placeMatch?.[1]) {
    name = placeMatch[1].replace(/\+/g, ' ').trim();
  } else {
    const searchMatch = decoded.match(/\/maps\/search\/([^/@?]+)/i);
    if (searchMatch?.[1] && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(searchMatch[1].trim())) {
      name = searchMatch[1].replace(/\+/g, ' ').trim();
    }
  }

  // 1) Most accurate pin coordinates: !3d<lat>!4d<lng>
  const pinMatch = decoded.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (pinMatch) {
    const lat = Number(pinMatch[1]);
    const lng = Number(pinMatch[2]);
    if (valid(lat, lng)) return { lat, lng, name };
  }

  // 2) Viewport / place coordinates: /@lat,lng
  const atMatch = decoded.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
  if (atMatch) {
    const lat = Number(atMatch[1]);
    const lng = Number(atMatch[2]);
    if (valid(lat, lng)) return { lat, lng, name };
  }

  // 3) Query params: ?q=lat,lng, ?ll=lat,lng, ?destination=lat,lng, etc.
  try {
    const u = new URL(raw);
    for (const key of ['q', 'query', 'll', 'destination', 'daddr', 'saddr', 'center']) {
      const val = u.searchParams.get(key);
      if (!val) continue;
      const m = val.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (m) {
        const lat = Number(m[1]);
        const lng = Number(m[2]);
        if (valid(lat, lng)) return { lat, lng, name };
      }
      if (!name && key === 'q' && !/^loc:/i.test(val)) {
        name = val.trim();
      }
    }
  } catch {
    // ignore URL errors
  }

  // 4) /maps/search/lat,lng or /maps/dir/.../lat,lng
  const pathCoordMatch = decoded.match(/\/maps\/(?:search|dir)\/.*?(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/i);
  if (pathCoordMatch) {
    const lat = Number(pathCoordMatch[1]);
    const lng = Number(pathCoordMatch[2]);
    if (valid(lat, lng)) return { lat, lng, name };
  }

  return null;
}

export async function reverseGeocodeLabel(lat: number, lng: number): Promise<string | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&zoom=14&accept-language=en&lat=${lat}&lon=${lng}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = (await res.json()) as { name?: string; display_name?: string; address?: { city?: string; town?: string; state?: string } };
    if (data.name && data.address?.state) return `${data.name}, ${data.address.state}`;
    if (data.display_name) return data.display_name.split(',').slice(0, 2).join(',').trim();
    return null;
  } catch {
    return null;
  }
}

export function formatTravelTime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const totalMins = Math.round(seconds / 60);
  if (totalMins < 1) return '< 1 min';
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs === 0) return `${mins} min`;
  if (mins === 0) return `${hrs} hr`;
  return `${hrs} hr ${mins} min`;
}

export function formatEtaClock(remainingSeconds: number | null | undefined, nowMs = Date.now()): string {
  if (remainingSeconds === null || remainingSeconds === undefined || !Number.isFinite(remainingSeconds) || remainingSeconds < 0) {
    return '—';
  }
  const etaDate = new Date(nowMs + remainingSeconds * 1000);
  return etaDate.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export interface NavigationProgress {
  totalDistanceM: number | null;
  distanceCoveredM: number;
  remainingDistanceM: number | null;
  progressPct: number;
  totalDurationS: number | null;
  remainingDurationS: number | null;
  etaClock: string;
}

export function computeNavigationProgress(params: {
  routeDistanceM: number | null;
  routeDurationS: number | null;
  startLat: number | null;
  startLng: number | null;
  destLat: number | null;
  destLng: number | null;
  coveredM: number;
  hostLat: number | null;
  hostLng: number | null;
  hostSpeedMs: number | null;
  tripEnded: boolean;
  nowMs?: number;
}): NavigationProgress {
  const {
    routeDistanceM,
    routeDurationS,
    startLat,
    startLng,
    destLat,
    destLng,
    coveredM,
    hostLat,
    hostLng,
    hostSpeedMs,
    tripEnded,
    nowMs = Date.now(),
  } = params;

  const fallbackTotalM =
    startLat !== null && startLng !== null && destLat !== null && destLng !== null
      ? haversineMeters(startLat, startLng, destLat, destLng)
      : hostLat !== null && hostLng !== null && destLat !== null && destLng !== null
        ? haversineMeters(hostLat, hostLng, destLat, destLng) + coveredM
        : null;

  const totalDistanceM = routeDistanceM && routeDistanceM > 0 ? routeDistanceM : fallbackTotalM;
  const distanceCoveredM = Math.max(0, coveredM);

  let remainingDistanceM: number | null = null;
  if (tripEnded) {
    remainingDistanceM = 0;
  } else if (totalDistanceM !== null && totalDistanceM > 0) {
    // Prefer host distance to destination when we have coordinates & haven't used road distance yet
    const straightToDest =
      hostLat !== null && hostLng !== null && destLat !== null && destLng !== null
        ? haversineMeters(hostLat, hostLng, destLat, destLng)
        : null;
    const byOdometer = Math.max(0, totalDistanceM - distanceCoveredM);
    if (routeDistanceM && routeDistanceM > 0 && distanceCoveredM > 0) {
      remainingDistanceM = byOdometer;
    } else if (straightToDest !== null) {
      remainingDistanceM = straightToDest;
    } else {
      remainingDistanceM = byOdometer;
    }
  } else if (hostLat !== null && hostLng !== null && destLat !== null && destLng !== null) {
    remainingDistanceM = haversineMeters(hostLat, hostLng, destLat, destLng);
  }

  const progressPct =
    totalDistanceM && totalDistanceM > 0
      ? Math.max(0, Math.min(100, (distanceCoveredM / totalDistanceM) * 100))
      : tripEnded
        ? 100
        : 0;

  // Estimate travel time using configured route duration ratio or real-time speed
  const totalDurationS =
    routeDurationS && routeDurationS > 0
      ? routeDurationS
      : totalDistanceM && totalDistanceM > 0
        ? totalDistanceM / (45 / 3.6) // reasonable 45 km/h motorcycle touring baseline
        : null;

  let remainingDurationS: number | null = null;
  if (tripEnded || remainingDistanceM === 0) {
    remainingDurationS = 0;
  } else if (remainingDistanceM !== null) {
    if (totalDurationS && totalDistanceM && totalDistanceM > 0) {
      remainingDurationS = (remainingDistanceM / totalDistanceM) * totalDurationS;
    } else if (hostSpeedMs && hostSpeedMs > 3) {
      remainingDurationS = remainingDistanceM / hostSpeedMs;
    } else {
      remainingDurationS = remainingDistanceM / (45 / 3.6);
    }
  }

  return {
    totalDistanceM,
    distanceCoveredM,
    remainingDistanceM,
    progressPct,
    totalDurationS,
    remainingDurationS,
    etaClock: remainingDurationS !== null ? formatEtaClock(remainingDurationS, nowMs) : '—',
  };
}
