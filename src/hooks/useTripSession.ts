import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backend } from '../services/backend';
import type { UpdateTripInput } from '../services/types';
import type {
  BatteryMode,
  ComputedHealth,
  ConnectionState,
  LiveLocation,
  Participant,
  RiderViewModel,
  Trip,
  TripAlert,
  TripStatus,
} from '../types';
import { haversineMeters, fetchRoadRoute, computeNavigationProgress } from '../lib/geo';
import { playAlertChime } from '../lib/sound';
import {
  isNativeAndroidTrackingAvailable,
  startNativeForegroundTracking,
  stopNativeForegroundTracking,
  updateNativeTrackingMode,
} from '../services/nativeTracking';
import { useGpsTracker, type GpsFix } from './useGpsTracker';

// Relaxed thresholds avoid false "Delayed/Offline" flaps when switching apps or locking screens.
// Riders' last known marker ALWAYS remains visible on the map until the trip ends.
const LIVE_THRESHOLD_SEC = 45;
const DELAYED_THRESHOLD_SEC = 180; // 3 minutes without GPS -> accurately show offline/last known

interface UseTripSessionParams {
  tripId: string | null;
  myParticipantId: string | null;
  sharingEnabled: boolean;
  batteryMode: BatteryMode;
  onRemovedOrLeft?: (notice?: string) => void;
}

export function useTripSession({
  tripId,
  myParticipantId,
  sharingEnabled,
  batteryMode,
  onRemovedOrLeft,
}: UseTripSessionParams) {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [locationsMap, setLocationsMap] = useState<Record<string, LiveLocation>>({});
  const [alerts, setAlerts] = useState<TripAlert[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [hostLastHeartbeat, setHostLastHeartbeat] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Array<{ id: string; type: TripAlert['type']; message: string }>>([]);

  const subscriptionRef = useRef<ReturnType<typeof backend.subscribeToTrip> | null>(null);
  const lastDbPersistRef = useRef<number>(0);
  const pendingUploadRef = useRef<(Parameters<typeof backend.upsertLocation>[1] & { updated_at: string }) | null>(null);
  const nativeActiveRef = useRef<boolean>(false);
  const localDistanceRef = useRef<number>(0);
  const localMaxSpeedRef = useRef<number>(0);
  const lastLocalFixRef = useRef<GpsFix | null>(null);
  const alertedLagRef = useRef<Map<string, number>>(new Map());
  const alertedOfflineRef = useRef<Set<string>>(new Set());
  const routeFetchedRef = useRef<string | null>(null);

  const pushToast = useCallback((type: TripAlert['type'], message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [{ id, type, message }, ...prev].slice(0, 4));
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, type === 'sos' ? 9000 : 5000);
  }, []);

  // Tick every 2s so relative timestamps, trip timer, and GPS staleness stay accurate
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 2000);
    return () => window.clearInterval(id);
  }, []);

  // Initial load + realtime subscription
  useEffect(() => {
    if (!tripId) {
      setTrip(null);
      setParticipants([]);
      setLocationsMap({});
      setAlerts([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    alertedLagRef.current.clear();
    alertedOfflineRef.current.clear();
    localDistanceRef.current = 0;
    localMaxSpeedRef.current = 0;
    lastLocalFixRef.current = null;

    backend
      .getTripState(tripId)
      .then((state) => {
        if (cancelled) return;
        setTrip(state.trip);
        setHostLastHeartbeat(state.trip.host_last_heartbeat || state.trip.updated_at);
        setParticipants(state.participants);
        const locMap: Record<string, LiveLocation> = {};
        for (const loc of state.locations) {
          locMap[loc.participant_id] = loc;
        }
        setLocationsMap(locMap);
        setAlerts(state.alerts);
        if (myParticipantId && locMap[myParticipantId]) {
          localDistanceRef.current = locMap[myParticipantId].distance_traveled_m || 0;
          localMaxSpeedRef.current = locMap[myParticipantId].max_speed || 0;
        }
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to load trip.');
        setLoading(false);
      });

    const sub = backend.subscribeToTrip(tripId, {
      onConnectionChange: (st) => {
        if (!cancelled) setConnectionState(st);
      },
      onTripUpdate: (updatedTrip) => {
        if (cancelled) return;
        setTrip(updatedTrip);
        if (updatedTrip.host_last_heartbeat) setHostLastHeartbeat(updatedTrip.host_last_heartbeat);
      },
      onHostHeartbeat: (ts) => {
        if (!cancelled) setHostLastHeartbeat(ts);
      },
      onTripEnded: (message) => {
        if (cancelled) return;
        setTrip(null);
        setParticipants([]);
        setLocationsMap({});
        setAlerts([]);
        onRemovedOrLeft?.(message);
      },
      onParticipantUpsert: (updated) => {
        if (cancelled) return;
        setParticipants((prev) => {
          const exists = prev.some((p) => p.id === updated.id);
          const next = exists ? prev.map((p) => (p.id === updated.id ? updated : p)) : [...prev, updated];
          return next.sort((a, b) => a.bike_number - b.bike_number);
        });
        if (updated.id === myParticipantId && updated.tracking_status === 'removed') {
          onRemovedOrLeft?.();
        }
      },
      onLocationUpdate: (loc) => {
        if (cancelled) return;
        setLocationsMap((prev) => {
          const existing = prev[loc.participant_id];
          if (existing && new Date(existing.updated_at).getTime() > new Date(loc.updated_at).getTime()) {
            return prev;
          }
          return { ...prev, [loc.participant_id]: loc };
        });
        alertedOfflineRef.current.delete(loc.participant_id);
      },
      onAlertNew: (alert) => {
        if (cancelled) return;
        setAlerts((prev) => {
          if (prev.some((a) => a.id === alert.id)) return prev;
          return [alert, ...prev].slice(0, 80);
        });
        pushToast(alert.type, alert.message);
        if (alert.type === 'sos') {
          playAlertChime(true);
        } else if (alert.type === 'lagging' || alert.type === 'gps_lost') {
          playAlertChime(false);
        }
      },
      onAlertUpdate: (alert) => {
        if (cancelled) return;
        setAlerts((prev) => prev.map((a) => (a.id === alert.id ? alert : a)));
      },
    });
    subscriptionRef.current = sub;

    return () => {
      cancelled = true;
      sub.unsubscribe();
      subscriptionRef.current = null;
    };
  }, [tripId, myParticipantId, pushToast, onRemovedOrLeft]);

  const myParticipant = useMemo(
    () => participants.find((p) => p.id === myParticipantId) || null,
    [participants, myParticipantId]
  );

  const isHost = myParticipant?.role === 'host';
  const isTripEnded = trip?.status === 'ended';

  const handleLocalGpsFix = useCallback(
    (fix: GpsFix, recordHistory: boolean) => {
      if (!tripId || !myParticipantId || isTripEnded) return;

      const prevFix = lastLocalFixRef.current;
      if (prevFix && trip?.status !== 'paused') {
        const d = haversineMeters(prevFix.latitude, prevFix.longitude, fix.latitude, fix.longitude);
        if (d >= 4) localDistanceRef.current += d;
      }
      if (fix.speed !== null && fix.speed > localMaxSpeedRef.current && fix.speed <= 75) {
        localMaxSpeedRef.current = fix.speed;
      }
      lastLocalFixRef.current = fix;

      const updatedAt = new Date(fix.timestamp).toISOString();
      const payload = {
        participant_id: myParticipantId,
        latitude: fix.latitude,
        longitude: fix.longitude,
        accuracy: fix.accuracy,
        speed: fix.speed,
        heading: fix.heading,
        distance_traveled_m: localDistanceRef.current,
        max_speed: localMaxSpeedRef.current,
        record_history: recordHistory,
        updated_at: updatedAt,
      };

      // Optimistic local update for zero-latency self marker
      setLocationsMap((prev) => ({
        ...prev,
        [myParticipantId]: {
          id: prev[myParticipantId]?.id || myParticipantId,
          trip_id: tripId,
          participant_id: myParticipantId,
          latitude: fix.latitude,
          longitude: fix.longitude,
          accuracy: fix.accuracy,
          speed: fix.speed,
          heading: fix.heading,
          distance_traveled_m: localDistanceRef.current,
          max_speed: localMaxSpeedRef.current,
          updated_at: updatedAt,
        },
      }));

      // Keep latest pending fix buffered so brief network drops automatically flush on reconnect
      pendingUploadRef.current = payload;

      // Low-latency realtime broadcast
      subscriptionRef.current?.broadcastLocation(payload);

      // Always persist on Supabase throttled interval (or when offline in local mode)
      if (backend.mode === 'supabase') {
        const now = Date.now();
        if (now - lastDbPersistRef.current >= 5000 || recordHistory) {
          lastDbPersistRef.current = now;
          backend
            .upsertLocation(tripId, payload)
            .then(() => {
              pendingUploadRef.current = null;
            })
            .catch(() => {});
        }
      } else if (connectionState === 'connected') {
        pendingUploadRef.current = null;
      }
    },
    [tripId, myParticipantId, isTripEnded, trip?.status, connectionState]
  );

  // Flush any buffered location fix and pull freshest pack locations upon reconnect or foreground resume
  useEffect(() => {
    if (!tripId || !myParticipantId) return;
    const syncNow = () => {
      if (document.visibilityState === 'hidden') return;
      if (pendingUploadRef.current && sharingEnabled && !isTripEnded) {
        const pending = pendingUploadRef.current;
        subscriptionRef.current?.broadcastLocation(pending);
        backend
          .upsertLocation(tripId, pending)
          .then(() => {
            if (pendingUploadRef.current === pending) pendingUploadRef.current = null;
          })
          .catch(() => {});
      }
      backend
        .getTripState(tripId)
        .then((state) => {
          setTrip(state.trip);
          setParticipants(state.participants);
          setLocationsMap((prev) => {
            const next = { ...prev };
            for (const loc of state.locations) {
              const cur = next[loc.participant_id];
              if (!cur || new Date(loc.updated_at).getTime() >= new Date(cur.updated_at).getTime()) {
                next[loc.participant_id] = loc;
              }
            }
            return next;
          });
        })
        .catch(() => {});
    };

    window.addEventListener('online', syncNow);
    document.addEventListener('visibilitychange', syncNow);
    window.addEventListener('focus', syncNow);
    return () => {
      window.removeEventListener('online', syncNow);
      document.removeEventListener('visibilitychange', syncNow);
      window.removeEventListener('focus', syncNow);
    };
  }, [tripId, myParticipantId, sharingEnabled, isTripEnded]);

  // Automatically start/stop Native Android Foreground Location Service when running in Capacitor APK
  useEffect(() => {
    if (!isNativeAndroidTrackingAvailable()) return;
    const shouldRun = Boolean(tripId && myParticipantId && trip && sharingEnabled && !isTripEnded);

    if (shouldRun && trip) {
      const token = localStorage.getItem('packride_session_token') || '';
      const apiBaseUrl = import.meta.env.VITE_API_BASE_URL || window.location.origin;
      if (!nativeActiveRef.current) {
        nativeActiveRef.current = true;
        startNativeForegroundTracking({
          tripId: trip.id,
          tripName: trip.trip_name,
          tripCode: trip.trip_code,
          participantId: myParticipantId!,
          apiBaseUrl,
          authToken: token,
          mode: batteryMode,
        }).catch(() => {
          nativeActiveRef.current = false;
        });
      } else {
        updateNativeTrackingMode(batteryMode).catch(() => {});
      }
    } else if (nativeActiveRef.current) {
      nativeActiveRef.current = false;
      stopNativeForegroundTracking().catch(() => {});
    }

    return () => {
      if (!shouldRun && nativeActiveRef.current) {
        nativeActiveRef.current = false;
        stopNativeForegroundTracking().catch(() => {});
      }
    };
  }, [tripId, myParticipantId, trip, sharingEnabled, isTripEnded, batteryMode]);

  const gps = useGpsTracker({
    enabled: Boolean(tripId && myParticipantId && sharingEnabled && !isTripEnded),
    mode: batteryMode,
    onFix: handleLocalGpsFix,
  });

  // Update server participant tracking_status when pausing/resuming location sharing
  const prevSharingRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!tripId || !myParticipantId || isTripEnded) return;
    if (prevSharingRef.current === null) {
      prevSharingRef.current = sharingEnabled;
      return;
    }
    if (prevSharingRef.current !== sharingEnabled) {
      prevSharingRef.current = sharingEnabled;
      backend
        .updateParticipantStatus(tripId, myParticipantId, sharingEnabled ? 'live' : 'paused')
        .catch(() => {});
    }
  }, [tripId, myParticipantId, sharingEnabled, isTripEnded]);

  // Host automatically fetches road route from Start (or Host GPS) -> Destination when missing
  useEffect(() => {
    if (!trip || !isHost || trip.route_geojson || trip.destination_lat === null || trip.destination_lng === null) return;
    const hostLoc = myParticipantId ? locationsMap[myParticipantId] : null;
    const originLat = trip.start_lat ?? hostLoc?.latitude ?? null;
    const originLng = trip.start_lng ?? hostLoc?.longitude ?? null;
    if (originLat === null || originLng === null) return;
    const key = `${trip.id}:${originLat.toFixed(4)},${originLng.toFixed(4)}->${trip.destination_lat.toFixed(4)},${trip.destination_lng.toFixed(4)}`;
    if (routeFetchedRef.current === key) return;
    routeFetchedRef.current = key;

    fetchRoadRoute(originLat, originLng, trip.destination_lat, trip.destination_lng)
      .then((route) => {
        if (route) {
          backend
            .updateTrip(trip.id, {
              route_geojson: route,
              route_distance_m: trip.route_distance_m ?? route.distance_m ?? null,
              estimated_duration_s: trip.estimated_duration_s ?? route.duration_s ?? null,
              notify: false,
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, [trip, isHost, myParticipantId, locationsMap]);

  // Compute enriched view models for every active participant
  const riders: RiderViewModel[] = useMemo(() => {
    const activeParts = participants.filter(
      (p) => p.tracking_status !== 'left' && p.tracking_status !== 'removed'
    );
    const hostPart = activeParts.find((p) => p.role === 'host');
    const hostLoc = hostPart ? locationsMap[hostPart.id] || null : null;
    const myLoc = myParticipantId ? locationsMap[myParticipantId] || null : null;
    const lagThreshold = trip?.lag_threshold_m ?? 2000;
    const activeSosIds = new Set(
      alerts
        .filter((a) => a.type === 'sos' && a.participant_id && a.acknowledged_by.length === 0)
        .map((a) => a.participant_id as string)
    );

    return activeParts.map((p) => {
      const loc = locationsMap[p.id] || null;
      const secondsSinceUpdate = loc
        ? Math.max(0, Math.floor((nowMs - new Date(loc.updated_at).getTime()) / 1000))
        : null;

      let health: ComputedHealth = 'unavailable';
      if (isTripEnded) {
        health = 'offline';
      } else if (p.tracking_status === 'paused') {
        health = 'paused';
      } else if (!loc || secondsSinceUpdate === null) {
        health = 'unavailable';
      } else if (secondsSinceUpdate <= LIVE_THRESHOLD_SEC) {
        health = 'live';
      } else if (secondsSinceUpdate <= DELAYED_THRESHOLD_SEC) {
        health = 'delayed';
      } else {
        health = 'offline';
      }

      const distanceFromHostM =
        loc && hostLoc && p.id !== hostPart?.id
          ? haversineMeters(hostLoc.latitude, hostLoc.longitude, loc.latitude, loc.longitude)
          : p.id === hostPart?.id && loc
            ? 0
            : null;

      const distanceFromMeM =
        loc && myLoc && p.id !== myParticipantId
          ? haversineMeters(myLoc.latitude, myLoc.longitude, loc.latitude, loc.longitude)
          : p.id === myParticipantId && loc
            ? 0
            : null;

      const isLagging =
        !isTripEnded &&
        p.role !== 'host' &&
        distanceFromHostM !== null &&
        distanceFromHostM >= lagThreshold;

      return {
        participant: p,
        location: loc,
        health,
        distanceFromHostM,
        distanceFromMeM,
        secondsSinceUpdate,
        isLagging,
        hasActiveSos: activeSosIds.has(p.id),
      };
    });
  }, [participants, locationsMap, myParticipantId, nowMs, trip?.lag_threshold_m, alerts, isTripEnded]);

  // Host monitors lagging & GPS-lost participants and raises rate-limited notifications
  useEffect(() => {
    if (!isHost || !trip || trip.status !== 'active') return;
    const now = Date.now();
    for (const r of riders) {
      if (r.participant.role === 'host') continue;

      if (r.isLagging && r.distanceFromHostM !== null) {
        const lastAlert = alertedLagRef.current.get(r.participant.id) || 0;
        if (now - lastAlert > 180000) {
          alertedLagRef.current.set(r.participant.id, now);
          const km = (r.distanceFromHostM / 1000).toFixed(1);
          pushToast('lagging', `${r.participant.participant_name} is ${km} km behind the host`);
          backend
            .createAlert(trip.id, {
              participant_id: r.participant.id,
              type: 'lagging',
              message: `${r.participant.participant_name} (${r.participant.bike_name}) is ${km} km behind the lead bike`,
              latitude: r.location?.latitude ?? null,
              longitude: r.location?.longitude ?? null,
            })
            .catch(() => {});
        }
      }

      if (r.health === 'offline' && r.location && !alertedOfflineRef.current.has(r.participant.id)) {
        alertedOfflineRef.current.add(r.participant.id);
        pushToast('gps_lost', `Lost GPS signal from ${r.participant.participant_name}`);
      }
    }
  }, [isHost, trip, riders, pushToast]);

  const activeSosAlerts = useMemo(
    () => alerts.filter((a) => a.type === 'sos' && a.acknowledged_by.length === 0),
    [alerts]
  );

  // Actions
  const setTripStatus = useCallback(
    async (status: TripStatus) => {
      if (!trip) return;
      if (status === 'ended') {
        gps.stop();
        stopNativeForegroundTracking().catch(() => {});
        await backend.endAndPurgeTrip(trip.id);
        setTrip(null);
        setParticipants([]);
        setLocationsMap({});
        setAlerts([]);
        onRemovedOrLeft?.('Trip ended — all temporary trip and location data has been cleared.');
        return;
      }
      const updated = await backend.updateTrip(trip.id, { status });
      setTrip(updated);
    },
    [trip, gps, onRemovedOrLeft]
  );

  const updateTripSettings = useCallback(
    async (input: UpdateTripInput) => {
      if (!trip) return null;
      const updated = await backend.updateTrip(trip.id, input);
      setTrip(updated);
      return updated;
    },
    [trip]
  );

  const removeParticipant = useCallback(
    async (participantId: string) => {
      if (!trip) return;
      const updated = await backend.updateParticipantStatus(trip.id, participantId, 'removed');
      setParticipants((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    },
    [trip]
  );

  // Host sends periodic heartbeat so temporary network drops never close the trip,
  // while definitively abandoned sessions are cleaned up automatically by the backend.
  useEffect(() => {
    if (!tripId || !isHost || isTripEnded) return;
    const beat = () => {
      backend
        .sendHostHeartbeat(tripId)
        .then(() => setHostLastHeartbeat(new Date().toISOString()))
        .catch(() => {});
    };
    beat();
    const id = window.setInterval(beat, 20000);
    window.addEventListener('online', beat);
    document.addEventListener('visibilitychange', beat);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('online', beat);
      document.removeEventListener('visibilitychange', beat);
    };
  }, [tripId, isHost, isTripEnded]);

  const leaveTrip = useCallback(async () => {
    if (!trip || !myParticipantId) return;
    stopNativeForegroundTracking().catch(() => {});
    gps.stop();
    if (isHost) {
      // Host leaving closes & purges the entire trip session and temporary history for everyone
      await backend.updateParticipantStatus(trip.id, myParticipantId, 'left');
      onRemovedOrLeft?.('Host left the trip. The session has been closed and all temporary trip history cleared.');
    } else {
      // Receiver leaving removes only themselves; trip & temporary history stay alive for Host & others
      await backend.updateParticipantStatus(trip.id, myParticipantId, 'left');
      onRemovedOrLeft?.('You left the trip. Other participants continue normally.');
    }
  }, [trip, myParticipantId, isHost, gps, onRemovedOrLeft]);

  const sendSos = useCallback(
    async (note?: string) => {
      if (!trip || !myParticipant) return;
      const loc = locationsMap[myParticipant.id] || null;
      const message = note?.trim()
        ? `SOS from ${myParticipant.participant_name} (${myParticipant.bike_name}): ${note.trim()}`
        : `EMERGENCY SOS from ${myParticipant.participant_name} (${myParticipant.bike_name})! Needs immediate help.`;
      const created = await backend.createAlert(trip.id, {
        participant_id: myParticipant.id,
        type: 'sos',
        message,
        latitude: loc?.latitude ?? gps.lastFix?.latitude ?? null,
        longitude: loc?.longitude ?? gps.lastFix?.longitude ?? null,
      });
      setAlerts((prev) => (prev.some((a) => a.id === created.id) ? prev : [created, ...prev]));
      playAlertChime(true);
    },
    [trip, myParticipant, locationsMap, gps.lastFix]
  );

  const acknowledgeAlert = useCallback(
    async (alertId: string) => {
      if (!trip) return;
      const updated = await backend.acknowledgeAlert(trip.id, alertId);
      setAlerts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    },
    [trip]
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Computed pack stats
  const stats = useMemo(() => {
    const liveCount = riders.filter((r) => r.health === 'live' || r.health === 'delayed').length;
    const delayedCount = riders.filter((r) => r.health === 'delayed').length;
    const unavailableCount = riders.filter((r) => r.health === 'unavailable' || r.health === 'offline').length;
    const pausedCount = riders.filter((r) => r.health === 'paused').length;

    const othersWithDist = riders.filter(
      (r) => r.participant.role !== 'host' && r.distanceFromHostM !== null
    );
    const sorted = [...othersWithDist].sort(
      (a, b) => (a.distanceFromHostM ?? 0) - (b.distanceFromHostM ?? 0)
    );
    const nearestToHost = sorted[0] || null;
    const farthestFromHost = sorted.length > 0 ? sorted[sorted.length - 1] : null;

    const maxRiderDist = Math.max(
      trip?.total_distance_m ?? 0,
      ...riders.map((r) => r.location?.distance_traveled_m ?? 0),
      0
    );

    const startMs = trip?.started_at ? new Date(trip.started_at).getTime() : null;
    const endMs = trip?.ended_at ? new Date(trip.ended_at).getTime() : nowMs;
    const durationSec = startMs ? Math.max(0, Math.floor((endMs - startMs) / 1000)) : 0;

    return {
      totalParticipants: riders.length,
      totalBikes: riders.length,
      liveCount,
      delayedCount,
      unavailableCount,
      pausedCount,
      nearestToHost,
      farthestFromHost,
      totalDistanceM: maxRiderDist,
      durationSec,
    };
  }, [riders, trip, nowMs]);

  // Live Google Maps-style navigation progress
  const navigation = useMemo(() => {
    const hostRider = riders.find((r) => r.participant.role === 'host');
    const hostLoc = hostRider?.location ?? null;
    return computeNavigationProgress({
      routeDistanceM: trip?.route_distance_m ?? trip?.route_geojson?.distance_m ?? null,
      routeDurationS: trip?.estimated_duration_s ?? trip?.route_geojson?.duration_s ?? null,
      startLat: trip?.start_lat ?? null,
      startLng: trip?.start_lng ?? null,
      destLat: trip?.destination_lat ?? null,
      destLng: trip?.destination_lng ?? null,
      coveredM: stats.totalDistanceM,
      hostLat: hostLoc?.latitude ?? null,
      hostLng: hostLoc?.longitude ?? null,
      hostSpeedMs: hostLoc?.speed ?? null,
      tripEnded: isTripEnded,
      nowMs,
    });
  }, [trip, riders, stats.totalDistanceM, isTripEnded, nowMs]);

  const leftParticipants = useMemo(
    () => participants.filter((p) => p.tracking_status === 'left'),
    [participants]
  );

  // Calm temporary disconnect detection for Receivers (trip stays alive during brief Host drops)
  const hostReconnecting = useMemo(() => {
    if (isHost || !trip || !hostLastHeartbeat) return false;
    const ageSec = Math.floor((nowMs - new Date(hostLastHeartbeat).getTime()) / 1000);
    return ageSec > 65;
  }, [isHost, trip, hostLastHeartbeat, nowMs]);

  return {
    trip,
    participants,
    leftParticipants,
    riders,
    locationsMap,
    alerts,
    activeSosAlerts,
    toasts,
    dismissToast,
    loading,
    error,
    connectionState,
    hostReconnecting,
    myParticipant,
    isHost,
    stats,
    navigation,
    gps,
    setTripStatus,
    updateTripSettings,
    removeParticipant,
    leaveTrip,
    sendSos,
    acknowledgeAlert,
  };
}
