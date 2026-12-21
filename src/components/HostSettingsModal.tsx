import { useState, type FormEvent } from 'react';
import { X, Save, Route, Loader2, AlertCircle, CheckCircle2 } from 'lucide-react';
import { LocationInput, type LocationValue } from './LocationInput';
import { fetchRoadRoute, formatDistance, formatTravelTime } from '../lib/geo';
import type { Trip } from '../types';
import type { UpdateTripInput } from '../services/types';

interface HostSettingsModalProps {
  trip: Trip;
  hostLat: number | null;
  hostLng: number | null;
  dark: boolean;
  onSave: (input: UpdateTripInput) => Promise<void>;
  onClose: () => void;
}

export function HostSettingsModal({
  trip,
  hostLat,
  hostLng,
  dark,
  onSave,
  onClose,
}: HostSettingsModalProps) {
  const [tripName, setTripName] = useState(trip.trip_name);
  const [start, setStart] = useState<LocationValue>({
    name: trip.start_name || '',
    lat: trip.start_lat,
    lng: trip.start_lng,
  });
  const [dest, setDest] = useState<LocationValue>({
    name: trip.destination_name,
    lat: trip.destination_lat,
    lng: trip.destination_lng,
  });
  const [distanceKm, setDistanceKm] = useState(
    trip.route_distance_m ? (trip.route_distance_m / 1000).toFixed(1) : ''
  );
  const [durationMin, setDurationMin] = useState(
    trip.estimated_duration_s ? String(Math.round(trip.estimated_duration_s / 60)) : ''
  );
  const [lagKm, setLagKm] = useState(String((trip.lag_threshold_m || 2000) / 1000));
  const [previewRoute, setPreviewRoute] = useState(trip.route_geojson);
  const [calculatingRoute, setCalculatingRoute] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [routeMsg, setRouteMsg] = useState<string | null>(null);

  const handleRecalculateRoute = async () => {
    setError(null);
    setRouteMsg(null);
    const originLat = start.lat ?? hostLat;
    const originLng = start.lng ?? hostLng;
    if (originLat === null || originLng === null) {
      return setError('Set a starting location (or wait for your GPS fix) first.');
    }
    if (dest.lat === null || dest.lng === null) {
      return setError('Select a pinned destination or paste a Google Maps destination link first.');
    }
    setCalculatingRoute(true);
    try {
      const route = await fetchRoadRoute(originLat, originLng, dest.lat, dest.lng);
      if (!route) {
        setError('Could not fetch road route between those two points.');
        return;
      }
      setPreviewRoute(route);
      if (route.distance_m) setDistanceKm((route.distance_m / 1000).toFixed(1));
      if (route.duration_s) setDurationMin(String(Math.round(route.duration_s / 60)));
      setRouteMsg(
        `Route calculated: ${formatDistance(route.distance_m)} · ${formatTravelTime(route.duration_s)}`
      );
    } finally {
      setCalculatingRoute(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (tripName.trim().length < 2) return setError('Trip name must be at least 2 characters.');
    if (!dest.name.trim()) return setError('Destination is required.');

    setSaving(true);
    try {
      let finalRoute = previewRoute;
      let routeDistanceM =
        distanceKm.trim() !== '' && Number.isFinite(Number(distanceKm))
          ? Math.max(0, Number(distanceKm) * 1000)
          : trip.route_distance_m;
      let estimatedDurationS =
        durationMin.trim() !== '' && Number.isFinite(Number(durationMin))
          ? Math.max(0, Number(durationMin) * 60)
          : trip.estimated_duration_s;

      const coordsChanged =
        start.lat !== trip.start_lat ||
        start.lng !== trip.start_lng ||
        dest.lat !== trip.destination_lat ||
        dest.lng !== trip.destination_lng;

      // Auto-recompute road route when host changed start/destination pins without manually clicking Calculate
      if (coordsChanged && dest.lat !== null && dest.lng !== null) {
        const originLat = start.lat ?? hostLat;
        const originLng = start.lng ?? hostLng;
        if (originLat !== null && originLng !== null) {
          const fetched = await fetchRoadRoute(originLat, originLng, dest.lat, dest.lng);
          if (fetched) {
            finalRoute = fetched;
            if (distanceKm.trim() === '' || distanceKm === (trip.route_distance_m ? (trip.route_distance_m / 1000).toFixed(1) : '')) {
              routeDistanceM = fetched.distance_m ?? routeDistanceM;
            }
            if (durationMin.trim() === '' || durationMin === (trip.estimated_duration_s ? String(Math.round(trip.estimated_duration_s / 60)) : '')) {
              estimatedDurationS = fetched.duration_s ?? estimatedDurationS;
            }
          }
        }
      }

      await onSave({
        trip_name: tripName.trim(),
        start_name: start.name.trim() || null,
        start_lat: start.lat,
        start_lng: start.lng,
        destination_name: dest.name.trim(),
        destination_lat: dest.lat,
        destination_lng: dest.lng,
        route_geojson: finalRoute,
        route_distance_m: routeDistanceM,
        estimated_duration_s: estimatedDurationS,
        lag_threshold_m: Math.max(250, Math.min(50000, Number(lagKm || 2) * 1000)),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save trip settings.');
    } finally {
      setSaving(false);
    }
  };

  const card = dark
    ? 'bg-slate-900 border-slate-700 text-slate-100'
    : 'bg-white border-slate-200 text-slate-900';
  const inputCls = dark
    ? 'w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20'
    : 'w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
      <form
        onSubmit={handleSubmit}
        className={`animate-slide-up max-h-[90dvh] w-full max-w-lg overflow-y-auto custom-scroll rounded-3xl border p-5 shadow-2xl space-y-4 ${card}`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-lg font-extrabold">Trip Settings (Host Only)</h3>
            <p className={`text-xs ${muted}`}>
              Changes sync instantly to every rider on the map
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-full p-1.5 hover:bg-slate-500/20 ${muted}`}
            aria-label="Close trip settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs font-medium text-red-500">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {routeMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs font-medium text-emerald-500">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{routeMsg}</span>
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-semibold">Trip Name</label>
          <input
            className={inputCls}
            value={tripName}
            onChange={(e) => setTripName(e.target.value)}
            required
          />
        </div>

        <LocationInput
          label="Starting Location"
          placeholder="Place name or Google Maps link..."
          value={start}
          onChange={setStart}
          dark={dark}
          accent="emerald"
          helperText="Leave blank to use host's live GPS location."
        />

        <LocationInput
          label="Destination"
          placeholder="Place name or Google Maps link..."
          value={dest}
          onChange={setDest}
          dark={dark}
          accent="orange"
          required
        />

        <button
          type="button"
          onClick={handleRecalculateRoute}
          disabled={calculatingRoute}
          className={`flex w-full items-center justify-center gap-2 rounded-xl border py-2.5 text-xs font-bold transition ${
            dark
              ? 'border-orange-500/40 bg-orange-500/10 text-orange-400 hover:bg-orange-500/20'
              : 'border-orange-300 bg-orange-50 text-orange-600 hover:bg-orange-100'
          }`}
        >
          {calculatingRoute ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Route className="h-3.5 w-3.5" />
          )}
          {calculatingRoute ? 'Calculating road route...' : 'Calculate Road Route & ETA'}
        </button>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-semibold">Total Distance (km)</label>
            <input
              type="number"
              min="0"
              step="0.1"
              placeholder="Auto from route"
              className={`${inputCls} font-mono-num`}
              value={distanceKm}
              onChange={(e) => setDistanceKm(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold">Travel Time (min)</label>
            <input
              type="number"
              min="0"
              step="1"
              placeholder="Auto from route"
              className={`${inputCls} font-mono-num`}
              value={durationMin}
              onChange={(e) => setDurationMin(e.target.value)}
            />
          </div>
        </div>

        <div>
          <label className="mb-1 flex items-center justify-between text-xs font-semibold">
            <span>Fall-behind Alert Distance</span>
            <span className="font-mono-num text-orange-500">{lagKm} km</span>
          </label>
          <input
            type="range"
            min="0.5"
            max="20"
            step="0.5"
            value={lagKm}
            onChange={(e) => setLagKm(e.target.value)}
            className="w-full accent-orange-500"
          />
        </div>

        <div className="flex gap-2.5 pt-1">
          <button
            type="button"
            onClick={onClose}
            className={`flex-1 rounded-xl border py-2.5 text-sm font-bold ${
              dark ? 'border-slate-700 hover:bg-slate-800' : 'border-slate-200 hover:bg-slate-100'
            }`}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-orange-500 py-2.5 text-sm font-bold text-white shadow-lg shadow-orange-500/25 hover:bg-orange-600 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {saving ? 'Saving...' : 'Save & Sync'}
          </button>
        </div>
      </form>
    </div>
  );
}
