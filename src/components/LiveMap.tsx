import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import type { MapTheme, RiderViewModel, SessionTrailPoint, Trip } from '../types';
import { formatDistance, haversineMeters } from '../lib/geo';

interface LiveMapProps {
  trip: Trip;
  riders: RiderViewModel[];
  myParticipantId: string | null;
  selectedRiderId: string | null;
  onSelectRider: (participantId: string | null) => void;
  mapTheme: MapTheme;
  comparePair?: [string, string] | null;
  sessionTrail?: SessionTrailPoint[];
  focusTrigger?: { lat: number; lng: number; zoom?: number; seq: number } | null;
  fitPackSeq?: number;
}

const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

const TILE_ATTR =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildBikeIcon(
  rider: RiderViewModel,
  isSelected: boolean,
  isMe: boolean,
  mapTheme: MapTheme
): L.DivIcon {
  const { participant, location, health, hasActiveSos } = rider;
  const color = hasActiveSos ? '#EF4444' : participant.marker_color;
  const isOffline = health === 'offline' || health === 'unavailable';
  const isLive = health === 'live';
  const heading = location?.heading ?? null;

  const dotStyle = `background:${color}; color:${color};`;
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

  const html = `
    <div class="bike-marker-root ${isSelected ? 'is-selected' : ''} ${isOffline ? 'is-offline' : ''}">
      ${pulseHtml}
      <div class="bike-marker-dot" style="${dotStyle}">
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

  return L.divIcon({
    className: 'bike-marker-icon',
    html,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
}

function buildStartIcon(name: string, mapTheme: MapTheme): L.DivIcon {
  const labelBg = mapTheme === 'dark' ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.96)';
  const labelColor = mapTheme === 'dark' ? '#f8fafc' : '#0f172a';
  return L.divIcon({
    className: 'bike-marker-icon',
    html: `
      <div class="dest-marker-root" style="width:140px;margin-left:-70px;margin-top:-44px;">
        <div style="background:${labelBg};color:${labelColor};font-size:10px;font-weight:700;padding:2px 8px;border-radius:999px;margin-bottom:3px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.3);border:1px solid rgba(16,185,129,0.55);">
          <span style="color:#10b981;font-weight:800;margin-right:3px;">START</span>${escapeHtml(name)}
        </div>
        <div style="width:26px;height:26px;border-radius:999px;background:#10b981;border:2.5px solid #ffffff;display:flex;align-items:center;justify-content:center;box-shadow:0 5px 14px rgba(16,185,129,0.45);">
          <div style="width:8px;height:8px;border-radius:999px;background:#ffffff;"></div>
        </div>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function buildDestIcon(name: string, mapTheme: MapTheme): L.DivIcon {
  const labelBg = mapTheme === 'dark' ? 'rgba(15,23,42,0.92)' : 'rgba(255,255,255,0.96)';
  const labelColor = mapTheme === 'dark' ? '#f8fafc' : '#0f172a';
  return L.divIcon({
    className: 'bike-marker-icon',
    html: `
      <div class="dest-marker-root" style="width:140px;margin-left:-70px;margin-top:-44px;">
        <div style="background:${labelBg};color:${labelColor};font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;margin-bottom:3px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.3);border:1px solid rgba(249,115,22,0.5);">
          ${escapeHtml(name)}
        </div>
        <div style="width:30px;height:30px;border-radius:999px;background:#0f172a;border:2.5px solid #f97316;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 16px rgba(0,0,0,0.4);">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f97316" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
            <line x1="4" y1="22" x2="4" y2="15"></line>
          </svg>
        </div>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function buildClusterIcon(count: number): L.DivIcon {
  const size = count >= 20 ? 48 : 40;
  return L.divIcon({
    className: 'bike-marker-icon',
    html: `<div class="cluster-marker" style="width:${size}px;height:${size}px;">${count}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

interface AnimatedMarkerState {
  marker: L.Marker;
  fromLat: number;
  fromLng: number;
  toLat: number;
  toLng: number;
  startTime: number;
  duration: number;
  rafId: number | null;
}

export function LiveMap({
  trip,
  riders,
  myParticipantId,
  selectedRiderId,
  onSelectRider,
  mapTheme,
  comparePair,
  sessionTrail,
  focusTrigger,
  fitPackSeq,
}: LiveMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const routeLayerRef = useRef<L.Polyline | null>(null);
  const startMarkerRef = useRef<L.Marker | null>(null);
  const destMarkerRef = useRef<L.Marker | null>(null);
  const compareLayerRef = useRef<L.LayerGroup | null>(null);
  const trailLayerRef = useRef<L.LayerGroup | null>(null);
  const clusterLayerRef = useRef<L.LayerGroup | null>(null);
  const animatedMarkersRef = useRef<Map<string, AnimatedMarkerState>>(new Map());
  const accuracyCirclesRef = useRef<Map<string, L.Circle>>(new Map());
  const initialFitDoneRef = useRef<boolean>(false);
  const [zoom, setZoom] = useState(13);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const initialCenter: [number, number] =
      trip.destination_lat && trip.destination_lng
        ? [trip.destination_lat, trip.destination_lng]
        : [20.5937, 78.9629]; // Neutral initial globe center until real GPS fix arrives

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: trip.destination_lat ? 11 : 5,
      zoomControl: false,
      attributionControl: true,
    });

    tileLayerRef.current = L.tileLayer(OSM_TILE_URL, {
      attribution: TILE_ATTR,
      maxZoom: 19,
    }).addTo(map);

    compareLayerRef.current = L.layerGroup().addTo(map);
    trailLayerRef.current = L.layerGroup().addTo(map);
    clusterLayerRef.current = L.layerGroup().addTo(map);

    map.on('zoomend', () => setZoom(map.getZoom()));
    map.on('click', () => onSelectRider(null));

    mapRef.current = map;

    // Ensure Leaflet recalculates tile bounds cleanly after layout/viewport changes
    const rafId = requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
    });
    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      animatedMarkersRef.current.forEach((m) => {
        if (m.rafId !== null) cancelAnimationFrame(m.rafId);
      });
      animatedMarkersRef.current.clear();
      accuracyCirclesRef.current.clear();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Render start marker, destination marker & route polyline
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (startMarkerRef.current) {
      map.removeLayer(startMarkerRef.current);
      startMarkerRef.current = null;
    }
    if (destMarkerRef.current) {
      map.removeLayer(destMarkerRef.current);
      destMarkerRef.current = null;
    }
    if (routeLayerRef.current) {
      map.removeLayer(routeLayerRef.current);
      routeLayerRef.current = null;
    }

    if (trip.start_lat !== null && trip.start_lng !== null) {
      startMarkerRef.current = L.marker([trip.start_lat, trip.start_lng], {
        icon: buildStartIcon(trip.start_name || 'Start', mapTheme),
        zIndexOffset: 190,
      }).addTo(map);
    }

    if (trip.destination_lat !== null && trip.destination_lng !== null) {
      destMarkerRef.current = L.marker([trip.destination_lat, trip.destination_lng], {
        icon: buildDestIcon(trip.destination_name, mapTheme),
        zIndexOffset: 200,
      }).addTo(map);
    }

    // Render only actual road-based route geometry (never misleading straight-line fallbacks)
    if (trip.route_geojson?.coordinates?.length) {
      const latLngs: [number, number][] = trip.route_geojson.coordinates.map(([lng, lat]) => [lat, lng]);
      routeLayerRef.current = L.polyline(latLngs, {
        color: '#F97316',
        weight: 5,
        opacity: 0.85,
        lineJoin: 'round',
        lineCap: 'round',
      }).addTo(map);
    }
  }, [
    trip.start_lat,
    trip.start_lng,
    trip.start_name,
    trip.destination_lat,
    trip.destination_lng,
    trip.destination_name,
    trip.route_geojson,
    mapTheme,
  ]);

  // Render active-session temporary trail (cleared when Host ends or leaves trip)
  useEffect(() => {
    const group = trailLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (!sessionTrail?.length) return;

    const byRider = new Map<string, [number, number][]>();
    for (const pt of sessionTrail) {
      const arr = byRider.get(pt.participant_id) || [];
      arr.push([pt.latitude, pt.longitude]);
      byRider.set(pt.participant_id, arr);
    }
    byRider.forEach((pts, pid) => {
      if (pts.length < 2) return;
      const rider = riders.find((r) => r.participant.id === pid);
      L.polyline(pts, {
        color: rider?.participant.marker_color || '#38bdf8',
        weight: 3.5,
        opacity: 0.78,
        dashArray: '4 6',
      }).addTo(group);
    });
  }, [sessionTrail, riders]);

  // Smoothly update rider bike markers (with zoom-aware clustering for 50-100+ bikes)
  useEffect(() => {
    const map = mapRef.current;
    const clusterGroup = clusterLayerRef.current;
    if (!map || !clusterGroup) return;

    const ridersWithLoc = riders.filter((r) => r.location !== null);
    const shouldCluster = ridersWithLoc.length >= 12 && zoom <= 11;

    clusterGroup.clearLayers();

    if (shouldCluster) {
      // Hide individual animated markers while clustered
      animatedMarkersRef.current.forEach((st) => {
        if (st.rafId !== null) cancelAnimationFrame(st.rafId);
        map.removeLayer(st.marker);
      });
      animatedMarkersRef.current.clear();
      accuracyCirclesRef.current.forEach((c) => map.removeLayer(c));
      accuracyCirclesRef.current.clear();

      // Simple pixel-grid clustering — fast & zero external plugin issues
      const buckets = new Map<string, { sumLat: number; sumLng: number; items: RiderViewModel[] }>();
      const cellPx = 56;
      for (const r of ridersWithLoc) {
        const pt = map.latLngToContainerPoint([r.location!.latitude, r.location!.longitude]);
        const key = `${Math.floor(pt.x / cellPx)}:${Math.floor(pt.y / cellPx)}`;
        const bucket = buckets.get(key) || { sumLat: 0, sumLng: 0, items: [] };
        bucket.sumLat += r.location!.latitude;
        bucket.sumLng += r.location!.longitude;
        bucket.items.push(r);
        buckets.set(key, bucket);
      }

      buckets.forEach((b) => {
        const center: [number, number] = [b.sumLat / b.items.length, b.sumLng / b.items.length];
        if (b.items.length === 1) {
          const r = b.items[0];
          const m = L.marker([r.location!.latitude, r.location!.longitude], {
            icon: buildBikeIcon(r, r.participant.id === selectedRiderId, r.participant.id === myParticipantId, mapTheme),
          }).on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            onSelectRider(r.participant.id);
          });
          m.addTo(clusterGroup);
        } else {
          const m = L.marker(center, { icon: buildClusterIcon(b.items.length) }).on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            const bounds = L.latLngBounds(b.items.map((x) => [x.location!.latitude, x.location!.longitude]));
            map.fitBounds(bounds.pad(0.35), { maxZoom: 15 });
          });
          m.addTo(clusterGroup);
        }
      });
      return;
    }

    const activeIds = new Set<string>();

    for (const r of ridersWithLoc) {
      const pid = r.participant.id;
      activeIds.add(pid);
      const lat = r.location!.latitude;
      const lng = r.location!.longitude;
      const isSelected = pid === selectedRiderId;
      const isMe = pid === myParticipantId;
      const icon = buildBikeIcon(r, isSelected, isMe, mapTheme);

      const existing = animatedMarkersRef.current.get(pid);
      if (!existing) {
        const marker = L.marker([lat, lng], {
          icon,
          zIndexOffset: r.hasActiveSos ? 1000 : isSelected ? 800 : r.participant.role === 'host' ? 600 : 400,
        })
          .on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            onSelectRider(pid);
          })
          .addTo(map);

        animatedMarkersRef.current.set(pid, {
          marker,
          fromLat: lat,
          fromLng: lng,
          toLat: lat,
          toLng: lng,
          startTime: performance.now(),
          duration: 600,
          rafId: null,
        });
      } else {
        existing.marker.setIcon(icon);
        existing.marker.setZIndexOffset(
          r.hasActiveSos ? 1000 : isSelected ? 800 : r.participant.role === 'host' ? 600 : 400
        );

        const movedDist = haversineMeters(existing.toLat, existing.toLng, lat, lng);
        if (movedDist > 0.5) {
          if (existing.rafId !== null) cancelAnimationFrame(existing.rafId);
          const cur = existing.marker.getLatLng();
          existing.fromLat = cur.lat;
          existing.fromLng = cur.lng;
          existing.toLat = lat;
          existing.toLng = lng;
          existing.startTime = performance.now();
          existing.duration = movedDist > 1500 ? 150 : 750;

          const animate = (now: number) => {
            const t = Math.min(1, (now - existing.startTime) / existing.duration);
            const eased = 1 - Math.pow(1 - t, 3);
            const curLat = existing.fromLat + (existing.toLat - existing.fromLat) * eased;
            const curLng = existing.fromLng + (existing.toLng - existing.fromLng) * eased;
            existing.marker.setLatLng([curLat, curLng]);
            if (t < 1) {
              existing.rafId = requestAnimationFrame(animate);
            } else {
              existing.rafId = null;
            }
          };
          existing.rafId = requestAnimationFrame(animate);
        }
      }

      // Show accuracy halo for self or selected rider when accuracy is known
      const showAccuracy = (isMe || isSelected) && r.location?.accuracy && r.location.accuracy < 300;
      const existingCircle = accuracyCirclesRef.current.get(pid);
      if (showAccuracy) {
        if (existingCircle) {
          existingCircle.setLatLng([lat, lng]);
          existingCircle.setRadius(r.location!.accuracy!);
          existingCircle.setStyle({ color: r.participant.marker_color });
        } else {
          const c = L.circle([lat, lng], {
            radius: r.location!.accuracy!,
            color: r.participant.marker_color,
            weight: 1,
            opacity: 0.35,
            fillColor: r.participant.marker_color,
            fillOpacity: 0.08,
            interactive: false,
          }).addTo(map);
          accuracyCirclesRef.current.set(pid, c);
        }
      } else if (existingCircle) {
        map.removeLayer(existingCircle);
        accuracyCirclesRef.current.delete(pid);
      }
    }

    // Remove markers for riders who left or were removed
    animatedMarkersRef.current.forEach((st, pid) => {
      if (!activeIds.has(pid)) {
        if (st.rafId !== null) cancelAnimationFrame(st.rafId);
        map.removeLayer(st.marker);
        animatedMarkersRef.current.delete(pid);
      }
    });
    accuracyCirclesRef.current.forEach((c, pid) => {
      if (!activeIds.has(pid)) {
        map.removeLayer(c);
        accuracyCirclesRef.current.delete(pid);
      }
    });

    // Auto-fit once when first real GPS fix arrives
    if (!initialFitDoneRef.current && ridersWithLoc.length > 0) {
      initialFitDoneRef.current = true;
      const points: [number, number][] = ridersWithLoc.map((r) => [r.location!.latitude, r.location!.longitude]);
      if (trip.destination_lat !== null && trip.destination_lng !== null) {
        points.push([trip.destination_lat, trip.destination_lng]);
      }
      if (points.length === 1) {
        map.setView(points[0], 15, { animate: true });
      } else {
        map.fitBounds(L.latLngBounds(points).pad(0.28), { maxZoom: 15, animate: true });
      }
    }
  }, [riders, selectedRiderId, myParticipantId, mapTheme, zoom, onSelectRider, trip.destination_lat, trip.destination_lng]);

  // Draw pair-wise distance connector line
  useEffect(() => {
    const group = compareLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (!comparePair) return;
    const [idA, idB] = comparePair;
    const a = riders.find((r) => r.participant.id === idA && r.location);
    const b = riders.find((r) => r.participant.id === idB && r.location);
    if (!a?.location || !b?.location) return;

    const p1: [number, number] = [a.location.latitude, a.location.longitude];
    const p2: [number, number] = [b.location.latitude, b.location.longitude];
    const dist = haversineMeters(p1[0], p1[1], p2[0], p2[1]);

    L.polyline([p1, p2], {
      color: '#06B6D4',
      weight: 3,
      dashArray: '6 8',
      opacity: 0.9,
    }).addTo(group);

    const mid: [number, number] = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    L.marker(mid, {
      interactive: false,
      icon: L.divIcon({
        className: 'bike-marker-icon',
        html: `<div style="background:#0f172a;color:#38bdf8;border:1.5px solid #06b6d4;font-size:11px;font-weight:800;padding:2px 9px;border-radius:999px;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.4);transform:translate(-50%,-50%);">${formatDistance(dist)}</div>`,
        iconSize: [0, 0],
      }),
    }).addTo(group);
  }, [comparePair, riders]);

  // Handle explicit focus trigger (e.g. clicking a participant card)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusTrigger) return;
    map.flyTo([focusTrigger.lat, focusTrigger.lng], focusTrigger.zoom ?? Math.max(map.getZoom(), 15), {
      duration: 0.65,
    });
  }, [focusTrigger]);

  // Fit all riders on explicit button click
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitPackSeq) return;
    const points: [number, number][] = riders
      .filter((r) => r.location)
      .map((r) => [r.location!.latitude, r.location!.longitude]);
    if (trip.start_lat !== null && trip.start_lng !== null) {
      points.push([trip.start_lat, trip.start_lng]);
    }
    if (trip.destination_lat !== null && trip.destination_lng !== null) {
      points.push([trip.destination_lat, trip.destination_lng]);
    }
    if (points.length === 0) return;
    if (points.length === 1) {
      map.flyTo(points[0], 15, { duration: 0.6 });
    } else {
      map.fitBounds(L.latLngBounds(points).pad(0.28), { maxZoom: 16, animate: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitPackSeq]);

  return (
    <div
      className={`relative h-full w-full isolate overflow-hidden ${mapTheme === 'light' ? 'map-light' : 'map-dark'}`}
    >
      {/* Keep className static on Leaflet's root element so React never strips leaflet-container */}
      <div
        ref={containerRef}
        className="h-full w-full"
        aria-label="Live group bike tracking map"
      />
    </div>
  );
}
