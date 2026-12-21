import { useEffect, useState, type FormEvent } from 'react';
import {
  Bike,
  Plus,
  Users,
  ArrowRight,
  Search,
  ShieldCheck,
  Loader2,
  Sun,
  Moon,
  CheckCircle2,
  Navigation,
  AlertCircle,
  X,
} from 'lucide-react';
import { backend } from '../services/backend';
import { fetchRoadRoute } from '../lib/geo';
import { LocationInput, type LocationValue } from './LocationInput';
import type {
  MapTheme,
  Participant,
  Trip,
  TripLookupPreview,
} from '../types';

interface LandingViewProps {
  initialJoinCode: string | null;
  notice?: string | null;
  onDismissNotice?: () => void;
  theme: MapTheme;
  onToggleTheme: () => void;
  onEnteredTrip: (trip: Trip, participant: Participant, startGpsImmediately: boolean) => void;
}

type Mode = 'home' | 'create' | 'join';

export function LandingView({
  initialJoinCode,
  notice,
  onDismissNotice,
  theme,
  onToggleTheme,
  onEnteredTrip,
}: LandingViewProps) {
  const dark = theme === 'dark';
  const [mode, setMode] = useState<Mode>(initialJoinCode ? 'join' : 'home');

  // Create Trip Form
  const [tripName, setTripName] = useState('');
  const [hostName, setHostName] = useState('');
  const [hostBike, setHostBike] = useState('');
  const [startLocation, setStartLocation] = useState<LocationValue>({ name: '', lat: null, lng: null });
  const [destLocation, setDestLocation] = useState<LocationValue>({ name: '', lat: null, lng: null });
  const [lagKm, setLagKm] = useState('2');

  // Join Trip Form
  const [joinCode, setJoinCode] = useState(initialJoinCode || '');
  const [joinPreview, setJoinPreview] = useState<TripLookupPreview | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [riderName, setRiderName] = useState('');
  const [riderBike, setRiderBike] = useState('');
  const [grantGps, setGrantGps] = useState(true);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Auto-lookup invite link trip code
  useEffect(() => {
    if (!initialJoinCode) return;
    setMode('join');
    setJoinCode(initialJoinCode.toUpperCase());
    setLookingUp(true);
    backend
      .lookupTripByCode(initialJoinCode)
      .then((preview) => {
        setJoinPreview(preview);
        setError(null);
      })
      .catch((err) => {
        setJoinPreview(null);
        setError(err instanceof Error ? err.message : 'Trip not found.');
      })
      .finally(() => setLookingUp(false));
  }, [initialJoinCode]);

  const handleLookup = async () => {
    const code = joinCode.trim().toUpperCase();
    if (!code) {
      setError('Enter a Trip ID (e.g. RIDE-7K4M).');
      return;
    }
    setLookingUp(true);
    setError(null);
    try {
      const preview = await backend.lookupTripByCode(code);
      setJoinPreview(preview);
    } catch (err) {
      setJoinPreview(null);
      setError(err instanceof Error ? err.message : 'Trip not found.');
    } finally {
      setLookingUp(false);
    }
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (tripName.trim().length < 2) return setError('Please enter a trip name.');
    if (!hostName.trim()) return setError('Please enter your name.');
    if (!destLocation.name.trim()) return setError('Please enter a destination or Google Maps link.');

    setSubmitting(true);
    try {
      let routeGeoJson = null;
      let routeDistanceM: number | null = null;
      let estimatedDurationS: number | null = null;
      if (
        startLocation.lat !== null &&
        startLocation.lng !== null &&
        destLocation.lat !== null &&
        destLocation.lng !== null
      ) {
        const route = await fetchRoadRoute(
          startLocation.lat,
          startLocation.lng,
          destLocation.lat,
          destLocation.lng
        );
        if (route) {
          routeGeoJson = route;
          routeDistanceM = route.distance_m ?? null;
          estimatedDurationS = route.duration_s ?? null;
        }
      }

      const { trip, participant } = await backend.createTrip({
        trip_name: tripName.trim(),
        host_name: hostName.trim(),
        bike_name: hostBike.trim() || 'Lead Bike',
        start_name: startLocation.name.trim() || null,
        start_lat: startLocation.lat,
        start_lng: startLocation.lng,
        destination_name: destLocation.name.trim(),
        destination_lat: destLocation.lat,
        destination_lng: destLocation.lng,
        route_geojson: routeGeoJson,
        route_distance_m: routeDistanceM,
        estimated_duration_s: estimatedDurationS,
        lag_threshold_m: Math.max(500, Math.min(50000, Number(lagKm || 2) * 1000)),
      });
      onEnteredTrip(trip, participant, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create trip.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const code = joinCode.trim().toUpperCase();
    if (!code) return setError('Please enter a Trip ID.');
    if (!riderName.trim()) return setError('Please enter your name.');
    if (!riderBike.trim()) return setError('Please enter your bike name or number.');

    setSubmitting(true);
    try {
      const { trip, participant } = await backend.joinTrip({
        trip_code: code,
        participant_name: riderName.trim(),
        bike_name: riderBike.trim(),
      });
      onEnteredTrip(trip, participant, grantGps);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to join trip.');
    } finally {
      setSubmitting(false);
    }
  };

  const bg = dark
    ? 'bg-slate-950 text-slate-100'
    : 'bg-slate-50 text-slate-900';
  const card = dark
    ? 'bg-slate-900/85 border-slate-800 shadow-2xl shadow-black/40'
    : 'bg-white border-slate-200 shadow-xl shadow-slate-200/70';
  const inputCls = dark
    ? 'w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20'
    : 'w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';

  return (
    <div className={`relative min-h-dvh w-full overflow-y-auto ${bg}`}>
      {/* Subtle topo/road radial ambient background */}
      <div
        className="pointer-events-none fixed inset-0 overflow-hidden"
        aria-hidden="true"
      >
        <div
          className={`absolute -top-32 left-1/2 h-[420px] w-[680px] -translate-x-1/2 rounded-full blur-3xl ${
            dark ? 'bg-orange-500/12' : 'bg-orange-400/15'
          }`}
        />
        <div
          className={`absolute bottom-0 right-0 h-[320px] w-[420px] rounded-full blur-3xl ${
            dark ? 'bg-cyan-500/10' : 'bg-cyan-400/12'
          }`}
        />
      </div>

      <div className="relative mx-auto flex min-h-dvh w-full max-w-lg flex-col px-4 py-6 safe-top safe-bottom">
        {/* Top bar */}
        <header className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setMode('home');
              setError(null);
            }}
            className="flex items-center gap-2.5 text-left"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-500 to-amber-600 text-white shadow-lg shadow-orange-500/30">
              <Bike className="h-5 w-5" />
            </div>
            <div>
              <div className="text-lg font-extrabold tracking-tight leading-none">
                Pack<span className="text-orange-500">Ride</span>
              </div>
              <div className={`text-[11px] font-medium ${muted}`}>
                Live group bike tracking
              </div>
            </div>
          </button>

          <div className="flex items-center gap-2">
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${
                dark
                  ? 'border-slate-800 bg-slate-900/70 text-slate-300'
                  : 'border-slate-200 bg-white text-slate-600'
              }`}
              title={`Connected backend: ${backend.label}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {backend.mode === 'supabase' ? 'Supabase Live' : 'Live Cloud'}
            </span>
            <button
              type="button"
              onClick={onToggleTheme}
              className={`flex h-9 w-9 items-center justify-center rounded-xl border transition ${
                dark
                  ? 'border-slate-800 bg-slate-900 text-slate-300 hover:text-white'
                  : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
              }`}
              aria-label="Toggle theme"
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        {/* Main Content */}
        <main className="my-auto py-8">
          {notice && (
            <div className="mb-5 flex items-center justify-between gap-2 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs font-semibold text-emerald-500">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{notice}</span>
              </div>
              {onDismissNotice && (
                <button
                  type="button"
                  onClick={onDismissNotice}
                  className="shrink-0 rounded-full p-0.5 hover:bg-emerald-500/20"
                  aria-label="Dismiss message"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          {mode === 'home' && (
            <div className="space-y-6">
              <div className="text-center space-y-2.5">
                <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-tight">
                  See every bike on one{' '}
                  <span className="text-orange-500">live map.</span>
                </h1>
                <p className={`mx-auto max-w-sm text-sm leading-relaxed ${muted}`}>
                  Create a trip, drop the link in WhatsApp, and ride together in real time without stopping to call.
                </p>
              </div>

              <div className={`rounded-3xl border p-5 backdrop-blur-xl space-y-3 ${card}`}>
                <button
                  type="button"
                  onClick={() => {
                    setMode('create');
                    setError(null);
                  }}
                  className="group flex w-full items-center justify-between rounded-2xl bg-gradient-to-r from-orange-500 to-orange-600 px-5 py-4 text-left text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-orange-700 active:scale-[0.99]"
                >
                  <div className="flex items-center gap-3.5">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/20">
                      <Plus className="h-6 w-6" />
                    </div>
                    <div>
                      <div className="text-base font-bold">Start a New Trip</div>
                      <div className="text-xs text-orange-100">Create as host & invite friends</div>
                    </div>
                  </div>
                  <ArrowRight className="h-5 w-5 transition group-hover:translate-x-0.5" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setMode('join');
                    setError(null);
                  }}
                  className={`group flex w-full items-center justify-between rounded-2xl border px-5 py-4 text-left transition active:scale-[0.99] ${
                    dark
                      ? 'border-slate-700 bg-slate-800/70 hover:bg-slate-800'
                      : 'border-slate-200 bg-slate-50 hover:bg-slate-100'
                  }`}
                >
                  <div className="flex items-center gap-3.5">
                    <div
                      className={`flex h-11 w-11 items-center justify-center rounded-xl ${
                        dark ? 'bg-cyan-500/15 text-cyan-400' : 'bg-cyan-100 text-cyan-700'
                      }`}
                    >
                      <Users className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="text-base font-bold">Join Existing Trip</div>
                      <div className={`text-xs ${muted}`}>Enter a Trip ID or open an invite link</div>
                    </div>
                  </div>
                  <ArrowRight className={`h-5 w-5 transition group-hover:translate-x-0.5 ${muted}`} />
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center">
                {[
                  { icon: Navigation, label: 'Real GPS', desc: 'Adaptive live sync' },
                  { icon: ShieldCheck, label: 'Private', desc: 'Invite-only access' },
                  { icon: Bike, label: '50–100+', desc: 'Bikes per trip' },
                ].map(({ icon: Icon, label, desc }) => (
                  <div
                    key={label}
                    className={`rounded-2xl border p-3 ${
                      dark ? 'border-slate-800/80 bg-slate-900/50' : 'border-slate-200/80 bg-white/80'
                    }`}
                  >
                    <Icon className="mx-auto h-4 w-4 text-orange-500" />
                    <div className="mt-1 text-xs font-bold">{label}</div>
                    <div className={`text-[10px] ${muted}`}>{desc}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {mode === 'create' && (
            <form onSubmit={handleCreateSubmit} className={`rounded-3xl border p-5 backdrop-blur-xl space-y-4 ${card}`}>
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-extrabold">Create a Group Trip</h2>
                  <p className={`text-xs ${muted}`}>You will be the Host & Lead Bike</p>
                </div>
                <button
                  type="button"
                  onClick={() => setMode('home')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${muted} hover:bg-slate-500/15`}
                >
                  Back
                </button>
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs font-medium text-red-500">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Trip Name</label>
                  <input
                    className={inputCls}
                    placeholder="e.g. Nandi Hills Dawn Ride"
                    value={tripName}
                    onChange={(e) => setTripName(e.target.value)}
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Your Name (Host)</label>
                    <input
                      className={inputCls}
                      placeholder="e.g. Bhuvan"
                      value={hostName}
                      onChange={(e) => setHostName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Bike Name / Plate</label>
                    <input
                      className={inputCls}
                      placeholder="e.g. Duke 390"
                      value={hostBike}
                      onChange={(e) => setHostBike(e.target.value)}
                    />
                  </div>
                </div>

                <LocationInput
                  label="Starting Location (Optional)"
                  placeholder="Place name or Google Maps link..."
                  value={startLocation}
                  onChange={setStartLocation}
                  dark={dark}
                  accent="emerald"
                  helperText="Leave blank to start from your live GPS location."
                />

                <LocationInput
                  label="Destination"
                  placeholder="Place name or Google Maps link..."
                  value={destLocation}
                  onChange={setDestLocation}
                  dark={dark}
                  accent="orange"
                  required
                />

                <div>
                  <label className="mb-1 flex items-center justify-between text-xs font-semibold">
                    <span>Fall-behind Alert Distance</span>
                    <span className="font-mono-num text-orange-500">{lagKm} km</span>
                  </label>
                  <input
                    type="range"
                    min="0.5"
                    max="10"
                    step="0.5"
                    value={lagKm}
                    onChange={(e) => setLagKm(e.target.value)}
                    className="w-full accent-orange-500"
                  />
                  <p className={`text-[10px] ${muted}`}>
                    Notify the host if any bike falls more than {lagKm} km behind the lead bike.
                  </p>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-orange-500/25 transition hover:bg-orange-600 disabled:opacity-60"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                {submitting ? 'Creating trip...' : 'Create Trip & Generate Invite Link'}
              </button>
            </form>
          )}

          {mode === 'join' && (
            <form onSubmit={handleJoinSubmit} className={`rounded-3xl border p-5 backdrop-blur-xl space-y-4 ${card}`}>
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-extrabold">Join a Group Trip</h2>
                  <p className={`text-xs ${muted}`}>No complex signup required</p>
                </div>
                <button
                  type="button"
                  onClick={() => setMode('home')}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${muted} hover:bg-slate-500/15`}
                >
                  Back
                </button>
              </div>

              {error && (
                <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs font-medium text-red-500">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <div className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Trip ID</label>
                  <div className="flex gap-2">
                    <input
                      className={`${inputCls} font-mono-num uppercase tracking-wider font-bold`}
                      placeholder="RIDE-XXXX"
                      value={joinCode}
                      onChange={(e) => {
                        setJoinCode(e.target.value.toUpperCase());
                        setJoinPreview(null);
                      }}
                      required
                    />
                    <button
                      type="button"
                      onClick={handleLookup}
                      disabled={lookingUp}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-bold transition ${
                        dark
                          ? 'border-slate-700 bg-slate-800 hover:bg-slate-700'
                          : 'border-slate-300 bg-slate-100 hover:bg-slate-200'
                      }`}
                    >
                      {lookingUp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                      Find
                    </button>
                  </div>
                </div>

                {joinPreview && (
                  <div
                    className={`rounded-2xl border p-3.5 ${
                      dark
                        ? 'border-emerald-500/30 bg-emerald-500/10'
                        : 'border-emerald-200 bg-emerald-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-emerald-500 uppercase tracking-wider">
                        Trip Found
                      </span>
                      <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-500">
                        {joinPreview.status}
                      </span>
                    </div>
                    <div className="mt-1 text-base font-extrabold">{joinPreview.trip_name}</div>
                    <div className={`mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs ${muted}`}>
                      <span>Host: {joinPreview.host_name}</span>
                      <span>To: {joinPreview.destination_name}</span>
                      <span>{joinPreview.participant_count} rider(s)</span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Your Name</label>
                    <input
                      className={inputCls}
                      placeholder="e.g. Rahul"
                      value={riderName}
                      onChange={(e) => setRiderName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold">Bike Name / Number</label>
                    <input
                      className={inputCls}
                      placeholder="e.g. Himalayan 450"
                      value={riderBike}
                      onChange={(e) => setRiderBike(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <label
                  className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 text-xs ${
                    dark ? 'border-slate-800 bg-slate-950/50' : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={grantGps}
                    onChange={(e) => setGrantGps(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded accent-orange-500"
                  />
                  <span>
                    <strong className="block font-semibold">Share my live GPS location with this group</strong>
                    <span className={muted}>
                      Explicit permission required. You can pause or stop sharing anytime, and tracking stops automatically when you leave or the trip ends.
                    </span>
                  </span>
                </label>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-orange-500/25 transition hover:bg-orange-600 disabled:opacity-60"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Users className="h-4 w-4" />}
                {submitting ? 'Joining trip...' : 'Join Trip Map'}
              </button>
            </form>
          )}
        </main>

        <footer className={`text-center text-[11px] ${muted}`}>
          Temporary active trips only — all data is cleared when the Host ends the trip.
        </footer>
      </div>
    </div>
  );
}
