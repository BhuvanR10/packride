import { useCallback, useEffect, useRef, useState } from 'react';
import { calculateBearing, haversineMeters } from '../lib/geo';
import type { BatteryMode } from '../types';

export type GpsPermissionState = 'prompt' | 'granted' | 'denied' | 'unsupported' | 'unknown';

export interface GpsFix {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null; // m/s
  heading: number | null; // deg
  timestamp: number;
}

interface UseGpsTrackerOptions {
  enabled: boolean;
  mode: BatteryMode;
  onFix: (fix: GpsFix, recordHistory: boolean) => void;
}

export function useGpsTracker({ enabled, mode, onFix }: UseGpsTrackerOptions) {
  const [permission, setPermission] = useState<GpsPermissionState>(() =>
    typeof navigator !== 'undefined' && 'geolocation' in navigator ? 'unknown' : 'unsupported'
  );
  const [isWatching, setIsWatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFix, setLastFix] = useState<GpsFix | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const lastEmittedRef = useRef<GpsFix | null>(null);
  const lastHistoryRef = useRef<{ lat: number; lng: number; ts: number } | null>(null);
  const onFixRef = useRef(onFix);
  onFixRef.current = onFix;

  // Query permission status when available
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('permissions' in navigator)) return;
    let mounted = true;
    navigator.permissions
      .query({ name: 'geolocation' })
      .then((status) => {
        if (!mounted) return;
        setPermission(status.state as GpsPermissionState);
        status.onchange = () => {
          if (mounted) setPermission(status.state as GpsPermissionState);
        };
      })
      .catch(() => {
        // Safari/older browsers may not support permissions.query for geolocation
      });
    return () => {
      mounted = false;
    };
  }, []);

  const stop = useCallback(() => {
    if (watchIdRef.current !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setIsWatching(false);
  }, []);

  const requestSingleFix = useCallback((): Promise<GpsFix> => {
    return new Promise((resolve, reject) => {
      if (!('geolocation' in navigator)) {
        setPermission('unsupported');
        reject(new Error('GPS Geolocation is not supported in this browser.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setPermission('granted');
          setError(null);
          const fix: GpsFix = {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
            speed: pos.coords.speed !== null && Number.isFinite(pos.coords.speed) ? pos.coords.speed : null,
            heading: pos.coords.heading !== null && Number.isFinite(pos.coords.heading) ? pos.coords.heading : null,
            timestamp: pos.timestamp || Date.now(),
          };
          setLastFix(fix);
          resolve(fix);
        },
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            setPermission('denied');
            const msg = 'Location permission denied. Enable GPS access in your browser settings to share your live position.';
            setError(msg);
            reject(new Error(msg));
          } else if (err.code === err.POSITION_UNAVAILABLE) {
            const msg = 'GPS signal unavailable. Move to an open area or check device location services.';
            setError(msg);
            reject(new Error(msg));
          } else {
            const msg = 'GPS lookup timed out. Retrying automatically...';
            setError(msg);
            reject(new Error(msg));
          }
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
      );
    });
  }, []);

  useEffect(() => {
    if (!enabled) {
      stop();
      return;
    }
    if (!('geolocation' in navigator)) {
      setPermission('unsupported');
      setError('Geolocation is not supported on this device/browser.');
      return;
    }

    const minDistanceM = mode === 'saver' ? 25 : 8;
    const movingIntervalMs = mode === 'saver' ? 15000 : 3000;
    const stationaryIntervalMs = mode === 'saver' ? 30000 : 12000;
    const maxAccuracyM = mode === 'saver' ? 300 : 200;

    setIsWatching(true);
    setError(null);

    const restartWatch = () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      watchIdRef.current = navigator.geolocation.watchPosition(
        handlePosition,
        handleError,
        {
          enableHighAccuracy: mode === 'accurate',
          maximumAge: mode === 'saver' ? 10000 : 2500,
          timeout: 20000,
        }
      );
    };

    const handlePosition = (pos: GeolocationPosition) => {
        setPermission('granted');
        setError(null);

        const ts = pos.timestamp || Date.now();
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null;

        // Reject excessively noisy GPS fixes (keep first fix unconditionally so rider shows up)
        if (lastEmittedRef.current && accuracy !== null && accuracy > maxAccuracyM) {
          return;
        }

        const prev = lastEmittedRef.current;
        let speed =
          pos.coords.speed !== null && Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0
            ? pos.coords.speed
            : null;
        let heading =
          pos.coords.heading !== null && Number.isFinite(pos.coords.heading) && pos.coords.heading >= 0
            ? pos.coords.heading
            : null;

        if (prev) {
          const dist = haversineMeters(prev.latitude, prev.longitude, lat, lng);
          const dtSec = Math.max(0.5, (ts - prev.timestamp) / 1000);

          // Reject impossible teleport jumps (> 270 km/h)
          if (dist / dtSec > 75) return;

          if (speed === null && dist > 3) {
            speed = dist / dtSec;
          }
          if (heading === null && dist > 5) {
            heading = calculateBearing(prev.latitude, prev.longitude, lat, lng);
          }

          const headingChanged =
            heading !== null && prev.heading !== null && Math.abs(heading - prev.heading) >= 15;
          const isMoving = (speed ?? 0) > 1.2 || dist >= minDistanceM;
          const minElapsed = isMoving ? movingIntervalMs : stationaryIntervalMs;

          if (dist < minDistanceM && !headingChanged && ts - prev.timestamp < minElapsed) {
            return;
          }
        }

        const fix: GpsFix = { latitude: lat, longitude: lng, accuracy, speed, heading, timestamp: ts };
        lastEmittedRef.current = fix;
        setLastFix(fix);

        // Decide whether to persist a breadcrumb point to location_history
        const lh = lastHistoryRef.current;
        const recordHistory =
          !lh || haversineMeters(lh.lat, lh.lng, lat, lng) >= 25 || ts - lh.ts >= 20000;
        if (recordHistory) {
          lastHistoryRef.current = { lat, lng, ts };
        }

        onFixRef.current(fix, recordHistory);
    };

    const handleError = (err: GeolocationPositionError) => {
        if (err.code === err.PERMISSION_DENIED) {
          setPermission('denied');
          setError('Location permission denied. Grant location access so your pack can see you.');
          stop();
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setError('GPS signal unavailable. Retrying...');
        } else {
          setError('Waiting for stronger GPS fix...');
        }
    };

    // Immediately grab a fresh fix & restart watch when returning from background / screen unlock / online
    const handleResume = () => {
      if (document.visibilityState === 'hidden') return;
      navigator.geolocation.getCurrentPosition(handlePosition, () => {}, {
        enableHighAccuracy: mode === 'accurate',
        maximumAge: 5000,
        timeout: 15000,
      });
      restartWatch();
    };

    restartWatch();
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    window.addEventListener('pageshow', handleResume);
    window.addEventListener('online', handleResume);

    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('online', handleResume);
      stop();
    };
  }, [enabled, mode, stop]);

  return {
    permission,
    isWatching,
    error,
    lastFix,
    requestSingleFix,
    stop,
  };
}
