import { useEffect, useRef, useState } from 'react';
import { GOOGLE_DARK_MAP_STYLE, loadGoogleMapsApi } from '../lib/googleMaps';
import { formatDistance, haversineMeters } from '../lib/geo';
import type { MapTheme, RiderViewModel, Trip } from '../types';

interface GoogleLiveMapProps {
  trip: Trip;
  riders: RiderViewModel[];
  myParticipantId: string | null;
  selectedRiderId: string | null;
  onSelectRider: (participantId: string | null) => void;
  mapTheme: MapTheme;
  comparePair?: [string, string] | null;
  focusTrigger?: { lat: number; lng: number; zoom?: number; seq: number } | null;
  fitPackSeq?: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GMaps = any;

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createHtmlOverlay(maps: GMaps, map: GMaps, lat: number, lng: number, html: string, onClick?: () => void) {
  class HtmlOverlay extends maps.OverlayView {
    private pos: GMaps;
    private div: HTMLDivElement | null = null;
    private currentHtml: string;

    constructor(position: GMaps, markup: string) {
      super();
      this.pos = position;
      this.currentHtml = markup;
    }

    onAdd() {
      const el = document.createElement('div');
      el.style.position = 'absolute';
      el.style.transform = 'translate(-50%, -50%)';
      el.style.cursor = onClick ? 'pointer' : 'default';
      el.innerHTML = this.currentHtml;
      if (onClick) {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          onClick();
        });
      }
      this.div = el;
      this.getPanes()?.overlayMouseTarget.appendChild(el);
    }

    draw() {
      const proj = this.getProjection();
      if (!proj || !this.div) return;
      const point = proj.fromLatLngToDivPixel(this.pos);
      if (point) {
        this.div.style.left = `${point.x}px`;
        this.div.style.top = `${point.y}px`;
      }
    }

    onRemove() {
      if (this.div?.parentNode) {
        this.div.parentNode.removeChild(this.div);
      }
      this.div = null;
    }

    setPosition(position: GMaps) {
      this.pos = position;
      this.draw();
    }

    getPosition(): GMaps {
      return this.pos;
    }

    setHtml(markup: string) {
      this.currentHtml = markup;
      if (this.div) this.div.innerHTML = markup;
    }

    setZIndex(z: number) {
      if (this.div) this.div.style.zIndex = String(z);
    }
  }

  const overlay = new HtmlOverlay(new maps.LatLng(lat, lng), html);
  overlay.setMap(map);
  return overlay;
}

function buildBikeHtml(rider: RiderViewModel, isSelected: boolean, isMe: boolean, mapTheme: MapTheme): string {
  const { participant, location, health, hasActiveSos } = rider;
  const color = hasActiveSos ? '#EF4444' : participant.marker_color;
  const isOffline = health === 'offline' || health === 'unavailable';
  const isLive = health === 'live';
  const heading = location?.heading ?? null;

  const headingHtml =
    heading !== null && !isOffline
      ? `<div style="position:absolute;inset:-2px;transform:rotate(${Math.round(heading)}deg);pointer-events:none;">
           <div class="bike-marker-heading"></div>
         </div>`
      : '';
  const pulseHtml = hasActiveSos
    ? `<div class="bike-marker-sos-ring"></div>`
    : isLive
      ? `<div class="bike-marker-pulse" style="color:${color};"></div>`
      : '';

  const hostBadge = participant.role === 'host' ? `<span class="host-tag">HOST</span>` : '';
  const meTag = isMe ? ` <span style="opacity:0.65;font-weight:600;">(You)</span>` : '';
  const sosBadge = hasActiveSos ? `<span class="sos-tag">SOS</span>` : '';

  return `
    <div class="bike-marker-root ${isSelected ? 'is-selected' : ''} ${isOffline ? 'is-offline' : ''}">
      ${pulseHtml}
      <div class="bike-marker-dot" style="background:${color};color:${color};">
        ${headingHtml}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="5.5" cy="17.5" r="3.5"></circle>
          <circle cx="18.5" cy="17.5" r="3.5"></circle>
          <path d="M15 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" fill="#ffffff"></path>
          <path d="M12 17.5V14l-3-3 4-3 2 3h2"></path>
        </svg>
      </div>
      <div class="bike-marker-label ${mapTheme}">
        <span>${escapeHtml(participant.participant_name)}</span>${meTag}${hostBadge}${sosBadge}
      </div>
    </div>
  `;
}

function buildPinHtml(name: string, kind: 'start' | 'dest', mapTheme: MapTheme): string {
  const labelBg = mapTheme === 'dark' ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.96)';
  const labelColor = mapTheme === 'dark' ? '#f8fafc' : '#0f172a';
  if (kind === 'start') {
    return `
      <div style="display:flex;flex-direction:column;align-items:center;transform:translateY(-14px);">
        <div style="background:${labelBg};color:${labelColor};font-size:10px;font-weight:700;padding:2px 8px;border-radius:999px;margin-bottom:3px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.3);border:1px solid rgba(16,185,129,0.55);">
          <span style="color:#10b981;font-weight:800;margin-right:3px;">START</span>${escapeHtml(name)}
        </div>
        <div style="width:24px;height:24px;border-radius:999px;background:#10b981;border:2.5px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 5px 14px rgba(16,185,129,0.45);">
          <div style="width:7px;height:7px;border-radius:999px;background:#fff;"></div>
        </div>
      </div>
    `;
  }
  return `
    <div style="display:flex;flex-direction:column;align-items:center;transform:translateY(-18px);">
      <div style="background:${labelBg};color:${labelColor};font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;margin-bottom:3px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.3);border:1px solid rgba(249,115,22,0.55);">
        ${escapeHtml(name)}
      </div>
      <div style="width:30px;height:30px;border-radius:999px;background:#0f172a;border:2.5px solid #f97316;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 16px rgba(0,0,0,0.4);">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f97316" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
          <line x1="4" y1="22" x2="4" y2="15"></line>
        </svg>
      </div>
    </div>
  `;
}

interface RiderAnim {
  overlay: GMaps;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  start: number;
  duration: number;
  rafId: number | null;
}

export function GoogleLiveMap({
  trip,
  riders,
  myParticipantId,
  selectedRiderId,
  onSelectRider,
  mapTheme,
  comparePair,
  focusTrigger,
  fitPackSeq,
}: GoogleLiveMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapsRef = useRef<GMaps>(null);
  const mapRef = useRef<GMaps>(null);
  const directionsRendererRef = useRef<GMaps>(null);
  const fallbackRouteLineRef = useRef<GMaps>(null);
  const startOverlayRef = useRef<GMaps>(null);
  const destOverlayRef = useRef<GMaps>(null);
  const compareLineRef = useRef<GMaps>(null);
  const compareLabelRef = useRef<GMaps>(null);
  const riderOverlaysRef = useRef<Map<string, RiderAnim>>(new Map());
  const initialFitDoneRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  // Load & initialize Google Map
  useEffect(() => {
    let cancelled = false;
    loadGoogleMapsApi()
      .then((maps) => {
        if (cancelled || !containerRef.current || mapRef.current) return;
        mapsRef.current = maps;

        const center =
          trip.destination_lat !== null && trip.destination_lng !== null
            ? { lat: trip.destination_lat, lng: trip.destination_lng }
            : trip.start_lat !== null && trip.start_lng !== null
              ? { lat: trip.start_lat, lng: trip.start_lng }
              : { lat: 20.5937, lng: 78.9629 };

        const map = new maps.Map(containerRef.current, {
          center,
          zoom: trip.destination_lat !== null ? 11 : 5,
          disableDefaultUI: true,
          gestureHandling: 'greedy',
          clickableIcons: false,
          styles: mapTheme === 'dark' ? GOOGLE_DARK_MAP_STYLE : [],
        });

        directionsRendererRef.current = new maps.DirectionsRenderer({
          map,
          suppressMarkers: true,
          polylineOptions: {
            strokeColor: '#F97316',
            strokeOpacity: 0.9,
            strokeWeight: 5,
          },
        });

        map.addListener('click', () => onSelectRider(null));
        mapRef.current = map;
        setReady(true);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : 'Unable to load Google Maps.');
      });

    return () => {
      cancelled = true;
      riderOverlaysRef.current.forEach((st) => {
        if (st.rafId !== null) cancelAnimationFrame(st.rafId);
        st.overlay.setMap(null);
      });
      riderOverlaysRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Theme style update
  useEffect(() => {
    if (!mapRef.current) return;
    mapRef.current.setOptions({
      styles: mapTheme === 'dark' ? GOOGLE_DARK_MAP_STYLE : [],
    });
  }, [mapTheme, ready]);

  // Render Start & Destination pins + actual Google Maps Directions route (NO straight lines!)
  useEffect(() => {
    const maps = mapsRef.current;
    const map = mapRef.current;
    if (!ready || !maps || !map) return;

    if (startOverlayRef.current) {
      startOverlayRef.current.setMap(null);
      startOverlayRef.current = null;
    }
    if (destOverlayRef.current) {
      destOverlayRef.current.setMap(null);
      destOverlayRef.current = null;
    }
    if (fallbackRouteLineRef.current) {
      fallbackRouteLineRef.current.setMap(null);
      fallbackRouteLineRef.current = null;
    }

    if (trip.start_lat !== null && trip.start_lng !== null) {
      startOverlayRef.current = createHtmlOverlay(
        maps,
        map,
        trip.start_lat,
        trip.start_lng,
        buildPinHtml(trip.start_name || 'Start', 'start', mapTheme)
      );
      startOverlayRef.current.setZIndex(180);
    }

    if (trip.destination_lat !== null && trip.destination_lng !== null) {
      destOverlayRef.current = createHtmlOverlay(
        maps,
        map,
        trip.destination_lat,
        trip.destination_lng,
        buildPinHtml(trip.destination_name, 'dest', mapTheme)
      );
      destOverlayRef.current.setZIndex(200);
    }

    const hostLoc = riders.find((r) => r.participant.role === 'host' && r.location)?.location;
    const originLat = trip.start_lat ?? hostLoc?.latitude ?? null;
    const originLng = trip.start_lng ?? hostLoc?.longitude ?? null;

    if (originLat !== null && originLng !== null && trip.destination_lat !== null && trip.destination_lng !== null) {
      const service = new maps.DirectionsService();
      service.route(
        {
          origin: { lat: originLat, lng: originLng },
          destination: { lat: trip.destination_lat, lng: trip.destination_lng },
          travelMode: maps.TravelMode.DRIVING,
        },
        (res: GMaps, status: string) => {
          if (status === 'OK' && directionsRendererRef.current) {
            directionsRendererRef.current.setDirections(res);
          } else if (trip.route_geojson?.coordinates?.length) {
            // Fall back to saved road-route geometry (still road-based, never straight-line)
            fallbackRouteLineRef.current = new maps.Polyline({
              map,
              path: trip.route_geojson.coordinates.map(([lng, lat]) => ({ lat, lng })),
              strokeColor: '#F97316',
              strokeOpacity: 0.9,
              strokeWeight: 5,
            });
          }
        }
      );
    } else if (trip.route_geojson?.coordinates?.length) {
      fallbackRouteLineRef.current = new maps.Polyline({
        map,
        path: trip.route_geojson.coordinates.map(([lng, lat]) => ({ lat, lng })),
        strokeColor: '#F97316',
        strokeOpacity: 0.9,
        strokeWeight: 5,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ready,
    trip.start_lat,
    trip.start_lng,
    trip.start_name,
    trip.destination_lat,
    trip.destination_lng,
    trip.destination_name,
    trip.route_geojson,
    mapTheme,
  ]);

  // Smoothly update moving bike markers
  useEffect(() => {
    const maps = mapsRef.current;
    const map = mapRef.current;
    if (!ready || !maps || !map) return;

    const withLoc = riders.filter((r) => r.location !== null);
    const activeIds = new Set<string>();

    for (const r of withLoc) {
      const pid = r.participant.id;
      activeIds.add(pid);
      const lat = r.location!.latitude;
      const lng = r.location!.longitude;
      const isSelected = pid === selectedRiderId;
      const isMe = pid === myParticipantId;
      const html = buildBikeHtml(r, isSelected, isMe, mapTheme);
      const z = r.hasActiveSos ? 1000 : isSelected ? 800 : r.participant.role === 'host' ? 600 : 400;

      const existing = riderOverlaysRef.current.get(pid);
      if (!existing) {
        const overlay = createHtmlOverlay(maps, map, lat, lng, html, () => onSelectRider(pid));
        overlay.setZIndex(z);
        riderOverlaysRef.current.set(pid, {
          overlay,
          fromLat: lat,
          fromLng: lng,
          toLat: lat,
          toLng: lng,
          start: performance.now(),
          duration: 600,
          rafId: null,
        });
      } else {
        existing.overlay.setHtml(html);
        existing.overlay.setZIndex(z);
        const moved = haversineMeters(existing.toLat, existing.toLng, lat, lng);
        if (moved > 0.5) {
          if (existing.rafId !== null) cancelAnimationFrame(existing.rafId);
          const cur = existing.overlay.getPosition();
          existing.fromLat = cur.lat();
          existing.fromLng = cur.lng();
          existing.toLat = lat;
          existing.toLng = lng;
          existing.start = performance.now();
          existing.duration = moved > 1500 ? 150 : 750;

          const animate = (now: number) => {
            const t = Math.min(1, (now - existing.start) / existing.duration);
            const eased = 1 - Math.pow(1 - t, 3);
            const curLat = existing.fromLat + (existing.toLat - existing.fromLat) * eased;
            const curLng = existing.fromLng + (existing.toLng - existing.fromLng) * eased;
            existing.overlay.setPosition(new maps.LatLng(curLat, curLng));
            if (t < 1) {
              existing.rafId = requestAnimationFrame(animate);
            } else {
              existing.rafId = null;
            }
          };
          existing.rafId = requestAnimationFrame(animate);
        }
      }
    }

    riderOverlaysRef.current.forEach((st, pid) => {
      if (!activeIds.has(pid)) {
        if (st.rafId !== null) cancelAnimationFrame(st.rafId);
        st.overlay.setMap(null);
        riderOverlaysRef.current.delete(pid);
      }
    });

    if (!initialFitDoneRef.current && withLoc.length > 0) {
      initialFitDoneRef.current = true;
      const bounds = new maps.LatLngBounds();
      withLoc.forEach((r) => bounds.extend({ lat: r.location!.latitude, lng: r.location!.longitude }));
      if (trip.start_lat !== null && trip.start_lng !== null) {
        bounds.extend({ lat: trip.start_lat, lng: trip.start_lng });
      }
      if (trip.destination_lat !== null && trip.destination_lng !== null) {
        bounds.extend({ lat: trip.destination_lat, lng: trip.destination_lng });
      }
      if (withLoc.length === 1 && trip.destination_lat === null) {
        map.setCenter({ lat: withLoc[0].location!.latitude, lng: withLoc[0].location!.longitude });
        map.setZoom(15);
      } else {
        map.fitBounds(bounds, 70);
      }
    }
  }, [ready, riders, selectedRiderId, myParticipantId, mapTheme, onSelectRider, trip.start_lat, trip.start_lng, trip.destination_lat, trip.destination_lng]);

  // Distance line between two selected bikes
  useEffect(() => {
    const maps = mapsRef.current;
    const map = mapRef.current;
    if (!ready || !maps || !map) return;

    if (compareLineRef.current) {
      compareLineRef.current.setMap(null);
      compareLineRef.current = null;
    }
    if (compareLabelRef.current) {
      compareLabelRef.current.setMap(null);
      compareLabelRef.current = null;
    }
    if (!comparePair) return;

    const a = riders.find((r) => r.participant.id === comparePair[0] && r.location);
    const b = riders.find((r) => r.participant.id === comparePair[1] && r.location);
    if (!a?.location || !b?.location) return;

    const p1 = { lat: a.location.latitude, lng: a.location.longitude };
    const p2 = { lat: b.location.latitude, lng: b.location.longitude };
    const dist = haversineMeters(p1.lat, p1.lng, p2.lat, p2.lng);

    compareLineRef.current = new maps.Polyline({
      map,
      path: [p1, p2],
      strokeColor: '#06B6D4',
      strokeOpacity: 0.9,
      strokeWeight: 3,
      icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 1, scale: 3 }, offset: '0', repeat: '14px' }],
    });
    compareLabelRef.current = createHtmlOverlay(
      maps,
      map,
      (p1.lat + p2.lat) / 2,
      (p1.lng + p2.lng) / 2,
      `<div style="background:#0f172a;color:#38bdf8;border:1.5px solid #06b6d4;font-size:11px;font-weight:800;padding:2px 9px;border-radius:999px;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.4);">${formatDistance(dist)}</div>`
    );
  }, [ready, comparePair, riders]);

  // Explicit focus trigger
  useEffect(() => {
    if (!ready || !mapRef.current || !focusTrigger) return;
    mapRef.current.panTo({ lat: focusTrigger.lat, lng: focusTrigger.lng });
    if (focusTrigger.zoom) mapRef.current.setZoom(focusTrigger.zoom);
  }, [ready, focusTrigger]);

  // Explicit fit-all-bikes trigger
  useEffect(() => {
    const maps = mapsRef.current;
    const map = mapRef.current;
    if (!ready || !maps || !map || !fitPackSeq) return;
    const bounds = new maps.LatLngBounds();
    let count = 0;
    riders.forEach((r) => {
      if (r.location) {
        bounds.extend({ lat: r.location.latitude, lng: r.location.longitude });
        count++;
      }
    });
    if (trip.start_lat !== null && trip.start_lng !== null) {
      bounds.extend({ lat: trip.start_lat, lng: trip.start_lng });
      count++;
    }
    if (trip.destination_lat !== null && trip.destination_lng !== null) {
      bounds.extend({ lat: trip.destination_lat, lng: trip.destination_lng });
      count++;
    }
    if (count === 0) return;
    if (count === 1) {
      map.panTo(bounds.getCenter());
      map.setZoom(15);
    } else {
      map.fitBounds(bounds, 70);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, fitPackSeq]);

  if (loadError) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-950 p-6 text-center text-sm text-red-400">
        {loadError}
      </div>
    );
  }

  return (
    <div className="relative h-full w-full isolate overflow-hidden">
      <div ref={containerRef} className="h-full w-full" aria-label="Google Maps live group bike tracker" />
    </div>
  );
}
