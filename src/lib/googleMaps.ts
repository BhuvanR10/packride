import type { RouteGeoJson } from '../types';

export const GOOGLE_MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();

export function hasGoogleMapsApiKey(): boolean {
  return GOOGLE_MAPS_API_KEY.length > 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GoogleGlobal = any;

declare global {
  interface Window {
    google?: {
      maps?: GoogleGlobal;
    };
  }
}

let loadPromise: Promise<GoogleGlobal> | null = null;

/**
 * Dynamically loads the official Google Maps JavaScript API (with places & geometry libraries).
 */
export function loadGoogleMapsApi(): Promise<GoogleGlobal> {
  if (!hasGoogleMapsApiKey()) {
    return Promise.reject(new Error('VITE_GOOGLE_MAPS_API_KEY is not configured.'));
  }
  if (window.google?.maps?.Map) {
    return Promise.resolve(window.google.maps);
  }
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-packride-gmaps="true"]');
    if (existing) {
      existing.addEventListener('load', () => {
        if (window.google?.maps) resolve(window.google.maps);
        else reject(new Error('Google Maps failed to initialize.'));
      });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Maps script.')));
      return;
    }

    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      GOOGLE_MAPS_API_KEY
    )}&libraries=places,geometry&v=weekly`;
    script.async = true;
    script.defer = true;
    script.setAttribute('data-packride-gmaps', 'true');
    script.onload = () => {
      if (window.google?.maps) resolve(window.google.maps);
      else reject(new Error('Google Maps loaded without google.maps object.'));
    };
    script.onerror = () => {
      loadPromise = null;
      reject(new Error('Failed to load Google Maps JavaScript API. Verify your API key and billing.'));
    };
    document.head.appendChild(script);
  });

  return loadPromise;
}

/**
 * Calculate actual road-based route via Google Maps Directions API.
 */
export async function fetchGoogleDirections(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): Promise<RouteGeoJson | null> {
  if (!hasGoogleMapsApiKey()) return null;
  try {
    const maps = await loadGoogleMapsApi();
    const service = new maps.DirectionsService();
    const result = await new Promise<GoogleGlobal>((resolve, reject) => {
      service.route(
        {
          origin: { lat: fromLat, lng: fromLng },
          destination: { lat: toLat, lng: toLng },
          travelMode: maps.TravelMode.DRIVING,
          provideRouteAlternatives: false,
        },
        (res: GoogleGlobal, status: string) => {
          if (status === 'OK' && res?.routes?.[0]) resolve(res);
          else reject(new Error(`Directions API status: ${status}`));
        }
      );
    });

    const route = result.routes[0];
    const leg = route.legs?.[0];
    const path: GoogleGlobal[] = route.overview_path || [];
    const coordinates: [number, number][] = path.map((pt) => [pt.lng(), pt.lat()]);
    if (coordinates.length < 2) return null;

    return {
      type: 'LineString',
      coordinates,
      distance_m: leg?.distance?.value ?? undefined,
      duration_s: leg?.duration?.value ?? undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Crisp Google Maps Dark / Night-Ride Style (high-contrast roads & labels for riding).
 */
export const GOOGLE_DARK_MAP_STYLE = [
  { elementType: 'geometry', stylers: [{ color: '#0f172a' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0f172a' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#94a3b8' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#f8fafc' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#64748b' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#132a23' }] },
  { featureType: 'poi.park', elementType: 'labels.text.fill', stylers: [{ color: '#4ade80' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#1e293b' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#0b1220' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#cbd5e1' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#334155' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#0f172a' }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: '#fde68a' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0c2238' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#38bdf8' }] },
];
