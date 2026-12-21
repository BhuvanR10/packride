import { useMemo, useState } from 'react';
import {
  Search,
  Users,
  Bike,
  Wifi,
  WifiOff,
  Clock,
  Route,
  MapPin,
  Navigation,
  Play,
  Pause,
  Square,
  LogOut,
  Share2,
  UserMinus,
  ShieldAlert,
  Battery,
  Crosshair,
  SunMedium,
  ArrowLeftRight,
  SlidersHorizontal,
  Lock,
  History,
  Route as RouteIcon,
} from 'lucide-react';
import type {
  BatteryMode,
  Participant,
  RiderViewModel,
  Trip,
  TripAlert,
  TripStatus,
} from '../types';
import {
  formatDistance,
  formatDuration,
  formatRelativeTime,
  formatSpeedKmh,
  formatTravelTime,
  haversineMeters,
  type NavigationProgress,
} from '../lib/geo';
import {
  isNativeAndroidTrackingAvailable,
  requestNativeBatteryExemption,
} from '../services/nativeTracking';

export type PanelTab = 'riders' | 'stats' | 'trip';

interface TripDashboardPanelProps {
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  trip: Trip;
  riders: RiderViewModel[];
  leftParticipants: Participant[];
  alerts: TripAlert[];
  myParticipantId: string | null;
  selectedRiderId: string | null;
  isHost: boolean;
  dark: boolean;
  sharingEnabled: boolean;
  batteryMode: BatteryMode;
  wakeLockEnabled: boolean;
  wakeLockSupported: boolean;
  stats: {
    totalParticipants: number;
    totalBikes: number;
    liveCount: number;
    delayedCount: number;
    unavailableCount: number;
    pausedCount: number;
    nearestToHost: RiderViewModel | null;
    farthestFromHost: RiderViewModel | null;
    totalDistanceM: number;
    durationSec: number;
  };
  navigation: NavigationProgress;
  comparePair: [string, string] | null;
  onComparePairChange: (pair: [string, string] | null) => void;
  onSelectAndFocusRider: (rider: RiderViewModel) => void;
  onSetTripStatus: (status: TripStatus) => void;
  onRemoveParticipant: (participantId: string) => void;
  onLeaveTrip: () => void;
  onToggleSharing: () => void;
  onBatteryModeChange: (mode: BatteryMode) => void;
  onToggleWakeLock: () => void;
  onOpenShare: () => void;
  onOpenSettings: () => void;
  showingTrail: boolean;
  onToggleTrail: () => void;
  onAckAlert: (alertId: string) => void;
}

const STATUS_BADGE: Record<RiderViewModel['health'], { label: string; dot: string; text: string }> = {
  live: { label: 'Live', dot: 'bg-emerald-500', text: 'text-emerald-500' },
  delayed: { label: 'Recent', dot: 'bg-emerald-400', text: 'text-emerald-400' },
  paused: { label: 'Paused', dot: 'bg-sky-400', text: 'text-sky-400' },
  offline: { label: 'Last known', dot: 'bg-slate-400', text: 'text-slate-400' },
  unavailable: { label: 'Waiting GPS', dot: 'bg-slate-500', text: 'text-slate-400' },
};

export function TripDashboardPanel({
  tab,
  onTabChange,
  trip,
  riders,
  leftParticipants,
  alerts,
  myParticipantId,
  selectedRiderId,
  isHost,
  dark,
  sharingEnabled,
  batteryMode,
  wakeLockEnabled,
  wakeLockSupported,
  stats,
  navigation,
  comparePair,
  onComparePairChange,
  onSelectAndFocusRider,
  onSetTripStatus,
  onRemoveParticipant,
  onLeaveTrip,
  onToggleSharing,
  onBatteryModeChange,
  onToggleWakeLock,
  onOpenShare,
  onOpenSettings,
  showingTrail,
  onToggleTrail,
  onAckAlert,
}: TripDashboardPanelProps) {
  const [search, setSearch] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [confirmHostLeave, setConfirmHostLeave] = useState(false);

  const filteredRiders = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return riders;
    return riders.filter(
      (r) =>
        r.participant.participant_name.toLowerCase().includes(q) ||
        r.participant.bike_name.toLowerCase().includes(q) ||
        `bike ${r.participant.bike_number}`.includes(q)
    );
  }, [riders, search]);

  const compareDistance = useMemo(() => {
    if (!comparePair) return null;
    const a = riders.find((r) => r.participant.id === comparePair[0] && r.location);
    const b = riders.find((r) => r.participant.id === comparePair[1] && r.location);
    if (!a?.location || !b?.location) return null;
    return {
      a,
      b,
      meters: haversineMeters(
        a.location.latitude,
        a.location.longitude,
        b.location.latitude,
        b.location.longitude
      ),
    };
  }, [comparePair, riders]);

  const muted = dark ? 'text-slate-400' : 'text-slate-500';
  const tile = dark ? 'bg-slate-800/75 border-slate-700/60' : 'bg-slate-100/90 border-slate-200/80';
  const inputCls = dark
    ? 'w-full rounded-xl border border-slate-700 bg-slate-950/70 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none'
    : 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none';

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Segmented Tabs */}
      <div
        className={`flex shrink-0 gap-1 rounded-xl p-1 mb-3 ${
          dark ? 'bg-slate-800/80' : 'bg-slate-100'
        }`}
      >
        {(
          [
            { id: 'riders', label: `Riders (${stats.totalParticipants})` },
            { id: 'stats', label: 'Stats' },
            { id: 'trip', label: 'Trip' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onTabChange(t.id)}
            className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${
              tab === t.id
                ? 'bg-orange-500 text-white shadow-sm'
                : dark
                  ? 'text-slate-400 hover:text-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto custom-scroll pr-0.5 space-y-3">
        {/* ================= RIDERS TAB ================= */}
        {tab === 'riders' && (
          <>
            {riders.length >= 6 && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by rider or bike..."
                  className={`${inputCls} pl-8`}
                />
              </div>
            )}

            <div className="space-y-1.5">
              {filteredRiders.map((r) => {
                const { participant, location, health, distanceFromHostM, isLagging, hasActiveSos } = r;
                const badge = STATUS_BADGE[health];
                const isSelected = participant.id === selectedRiderId;
                const isMe = participant.id === myParticipantId;

                return (
                  <div
                    key={participant.id}
                    onClick={() => onSelectAndFocusRider(r)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') onSelectAndFocusRider(r);
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-2xl border p-2.5 transition ${
                      hasActiveSos
                        ? 'border-red-500/70 bg-red-500/10'
                        : isSelected
                          ? 'border-orange-500 bg-orange-500/10'
                          : dark
                            ? 'border-slate-800 bg-slate-800/50 hover:bg-slate-800'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold text-white shadow"
                        style={{ backgroundColor: hasActiveSos ? '#EF4444' : participant.marker_color }}
                      >
                        B{participant.bike_number}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 ${
                            dark ? 'border-slate-900' : 'border-white'
                          } ${badge.dot} ${health === 'live' ? 'animate-pulse' : ''}`}
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-bold">
                            Bike {participant.bike_number} – {participant.participant_name}
                          </span>
                          {isMe && <span className={`text-[10px] ${muted}`}>(You)</span>}
                          {participant.role === 'host' && (
                            <span className="rounded bg-orange-500/20 px-1 py-0.2 text-[9px] font-extrabold uppercase text-orange-500">
                              Host
                            </span>
                          )}
                          {hasActiveSos && (
                            <span className="rounded bg-red-500 px-1 text-[9px] font-extrabold text-white">
                              SOS
                            </span>
                          )}
                        </div>
                        <div className={`flex items-center gap-1.5 text-[11px] ${muted}`}>
                          <span className="truncate">{participant.bike_name}</span>
                          <span>·</span>
                          <span className={`font-semibold ${badge.text}`}>{badge.label}</span>
                          {isLagging && (
                            <span className="font-bold text-amber-500">· Lagging</span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <div className="text-right font-mono-num">
                        <div className="text-[11px] font-bold">
                          {participant.role === 'host'
                            ? location
                              ? formatSpeedKmh(location.speed)
                              : 'Lead'
                            : formatDistance(distanceFromHostM)}
                        </div>
                        <div className={`text-[10px] ${muted}`}>
                          {location ? formatRelativeTime(location.updated_at) : 'No GPS'}
                        </div>
                      </div>

                      {isHost && participant.role !== 'host' && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveParticipant(participant.id);
                          }}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-red-500/15 hover:text-red-500"
                          title={`Remove ${participant.participant_name}`}
                          aria-label={`Remove ${participant.participant_name}`}
                        >
                          <UserMinus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {filteredRiders.length === 0 && (
                <div className={`py-6 text-center text-xs ${muted}`}>
                  No matching riders found.
                </div>
              )}
            </div>

            {leftParticipants.length > 0 && (
              <div className="pt-2 border-t border-slate-500/15 space-y-1.5">
                <div className={`text-[10px] font-bold uppercase tracking-wider ${muted}`}>
                  Left Trip ({leftParticipants.length})
                </div>
                {leftParticipants.map((p) => (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between rounded-xl border px-2.5 py-2 text-[11px] opacity-70 ${
                      dark ? 'border-slate-800 bg-slate-900/40' : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <span className="truncate font-semibold">
                      Bike {p.bike_number} – {p.participant_name} ({p.bike_name})
                    </span>
                    <span className="shrink-0 font-bold text-slate-400">
                      Left · {formatRelativeTime(p.last_seen_at)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {riders.length === 1 && (
              <div
                className={`rounded-2xl border border-dashed p-3.5 text-center ${
                  dark ? 'border-slate-700 bg-slate-900/40' : 'border-slate-300 bg-slate-50'
                }`}
              >
                <p className={`text-xs ${muted}`}>Waiting for friends to join your ride.</p>
                <button
                  type="button"
                  onClick={onOpenShare}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-orange-500 px-3.5 py-2 text-xs font-bold text-white hover:bg-orange-600"
                >
                  <Share2 className="h-3.5 w-3.5" /> Share Invite Link
                </button>
              </div>
            )}
          </>
        )}

        {/* ================= STATS TAB ================= */}
        {tab === 'stats' && (
          <div className="space-y-3">
            {/* Google Maps-style Navigation & Progress Card */}
            <div className={`rounded-2xl border p-3.5 space-y-2.5 ${tile}`}>
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-orange-500">
                  <Route className="h-3.5 w-3.5" /> Route & ETA
                </span>
                <span className="font-mono-num text-[11px] font-bold text-emerald-500">
                  {Math.round(navigation.progressPct)}% done
                </span>
              </div>

              <div className="space-y-1 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500" />
                  <span className={`text-[10px] font-bold uppercase shrink-0 ${muted}`}>Start</span>
                  <span className="truncate font-semibold">{trip.start_name || 'Host Live GPS'}</span>
                </div>
                <div className="flex items-center gap-2 min-w-0">
                  <MapPin className="h-3 w-3 shrink-0 text-orange-500" />
                  <span className={`text-[10px] font-bold uppercase shrink-0 ${muted}`}>Dest</span>
                  <span className="truncate font-semibold">{trip.destination_name}</span>
                </div>
              </div>

              <div className={`h-2 w-full overflow-hidden rounded-full ${dark ? 'bg-slate-700' : 'bg-slate-300'}`}>
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-orange-500 transition-all duration-500"
                  style={{ width: `${Math.max(2, navigation.progressPct)}%` }}
                />
              </div>

              <div className="grid grid-cols-3 gap-1.5 pt-0.5 text-center">
                <div>
                  <div className={`text-[9px] font-bold uppercase ${muted}`}>Total</div>
                  <div className="font-mono-num text-xs font-extrabold">
                    {formatDistance(navigation.totalDistanceM)}
                  </div>
                </div>
                <div>
                  <div className={`text-[9px] font-bold uppercase ${muted}`}>Covered</div>
                  <div className="font-mono-num text-xs font-extrabold text-emerald-500">
                    {formatDistance(navigation.distanceCoveredM)}
                  </div>
                </div>
                <div>
                  <div className={`text-[9px] font-bold uppercase ${muted}`}>Left</div>
                  <div className="font-mono-num text-xs font-extrabold text-orange-500">
                    {formatDistance(navigation.remainingDistanceM)}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-slate-500/15 pt-2 text-xs">
                <div>
                  <span className={`text-[10px] font-semibold uppercase ${muted}`}>Est. Time: </span>
                  <span className="font-mono-num font-bold">
                    {formatTravelTime(navigation.remainingDurationS ?? navigation.totalDurationS)}
                  </span>
                </div>
                <div>
                  <span className={`text-[10px] font-semibold uppercase ${muted}`}>ETA: </span>
                  <span className="font-mono-num font-extrabold text-orange-500">
                    {navigation.etaClock}
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className={`rounded-2xl border p-3 ${tile}`}>
                <div className={`flex items-center gap-1 text-[10px] font-bold uppercase ${muted}`}>
                  <Users className="h-3 w-3" /> Riders / Bikes
                </div>
                <div className="font-mono-num mt-1 text-xl font-extrabold">{stats.totalBikes}</div>
              </div>
              <div className={`rounded-2xl border p-3 ${tile}`}>
                <div className={`flex items-center gap-1 text-[10px] font-bold uppercase text-emerald-500`}>
                  <Wifi className="h-3 w-3" /> Active Live
                </div>
                <div className="font-mono-num mt-1 text-xl font-extrabold text-emerald-500">
                  {stats.liveCount}
                </div>
              </div>
              <div className={`rounded-2xl border p-3 ${tile}`}>
                <div className={`flex items-center gap-1 text-[10px] font-bold uppercase ${muted}`}>
                  <WifiOff className="h-3 w-3" /> GPS Unavailable
                </div>
                <div className="font-mono-num mt-1 text-xl font-extrabold">
                  {stats.unavailableCount}
                </div>
              </div>
              <div className={`rounded-2xl border p-3 ${tile}`}>
                <div className={`flex items-center gap-1 text-[10px] font-bold uppercase ${muted}`}>
                  <Clock className="h-3 w-3" /> Duration
                </div>
                <div className="font-mono-num mt-1 text-xl font-extrabold">
                  {formatDuration(stats.durationSec)}
                </div>
              </div>
            </div>

            <div className={`rounded-2xl border p-3 space-y-2 ${tile}`}>
              <div className="flex items-center justify-between text-xs">
                <span className={`inline-flex items-center gap-1.5 ${muted}`}>
                  <Route className="h-3.5 w-3.5 text-orange-500" /> Total Distance
                </span>
                <span className="font-mono-num font-bold">{formatDistance(stats.totalDistanceM)}</span>
              </div>
              <div className="flex items-center justify-between gap-3 text-xs">
                <span className={`inline-flex items-center gap-1.5 shrink-0 ${muted}`}>
                  <MapPin className="h-3.5 w-3.5 text-orange-500" /> Destination
                </span>
                <span className="truncate font-bold">{trip.destination_name}</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className={`inline-flex items-center gap-1.5 ${muted}`}>
                  <Bike className="h-3.5 w-3.5 text-orange-500" /> Host
                </span>
                <span className="font-bold">{trip.host_name}</span>
              </div>
            </div>

            {/* Nearest & Farthest */}
            <div className="grid grid-cols-2 gap-2">
              <div className={`rounded-2xl border p-3 ${tile}`}>
                <div className={`text-[10px] font-bold uppercase ${muted}`}>Nearest to Host</div>
                {stats.nearestToHost ? (
                  <>
                    <div className="mt-1 truncate text-xs font-bold">
                      {stats.nearestToHost.participant.participant_name}
                    </div>
                    <div className="font-mono-num text-xs font-semibold text-emerald-500">
                      {formatDistance(stats.nearestToHost.distanceFromHostM)}
                    </div>
                  </>
                ) : (
                  <div className={`mt-1 text-xs ${muted}`}>Waiting GPS</div>
                )}
              </div>
              <div className={`rounded-2xl border p-3 ${tile}`}>
                <div className={`text-[10px] font-bold uppercase ${muted}`}>Farthest from Host</div>
                {stats.farthestFromHost ? (
                  <>
                    <div className="mt-1 truncate text-xs font-bold">
                      {stats.farthestFromHost.participant.participant_name}
                    </div>
                    <div
                      className={`font-mono-num text-xs font-semibold ${
                        stats.farthestFromHost.isLagging ? 'text-amber-500' : 'text-cyan-400'
                      }`}
                    >
                      {formatDistance(stats.farthestFromHost.distanceFromHostM)}
                    </div>
                  </>
                ) : (
                  <div className={`mt-1 text-xs ${muted}`}>Waiting GPS</div>
                )}
              </div>
            </div>

            {/* Distance Between Any Two Participants */}
            {riders.length >= 2 && (
              <div className={`rounded-2xl border p-3 space-y-2 ${tile}`}>
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold">
                    <ArrowLeftRight className="h-3.5 w-3.5 text-cyan-400" /> Distance Between Two Bikes
                  </span>
                  {comparePair && (
                    <button
                      type="button"
                      onClick={() => onComparePairChange(null)}
                      className={`text-[10px] font-semibold ${muted} hover:text-orange-500`}
                    >
                      Clear line
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={comparePair?.[0] || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return onComparePairChange(null);
                      const other = comparePair?.[1] || riders.find((x) => x.participant.id !== val)?.participant.id || '';
                      onComparePairChange(other ? [val, other] : null);
                    }}
                    className={inputCls}
                    aria-label="First rider"
                  >
                    <option value="">Select bike A</option>
                    {riders.map((r) => (
                      <option key={r.participant.id} value={r.participant.id}>
                        B{r.participant.bike_number} {r.participant.participant_name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={comparePair?.[1] || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return onComparePairChange(null);
                      const first = comparePair?.[0] || riders.find((x) => x.participant.id !== val)?.participant.id || '';
                      onComparePairChange(first ? [first, val] : null);
                    }}
                    className={inputCls}
                    aria-label="Second rider"
                  >
                    <option value="">Select bike B</option>
                    {riders.map((r) => (
                      <option key={r.participant.id} value={r.participant.id}>
                        B{r.participant.bike_number} {r.participant.participant_name}
                      </option>
                    ))}
                  </select>
                </div>
                {compareDistance ? (
                  <div className="rounded-xl bg-cyan-500/10 border border-cyan-500/30 px-3 py-2 text-center">
                    <span className="font-mono-num text-base font-extrabold text-cyan-400">
                      {formatDistance(compareDistance.meters)}
                    </span>
                    <span className={`ml-2 text-[11px] ${muted}`}>straight-line · shown on map</span>
                  </div>
                ) : comparePair ? (
                  <p className={`text-[11px] ${muted}`}>Both selected bikes need a GPS fix to measure distance.</p>
                ) : null}
              </div>
            )}
          </div>
        )}

        {/* ================= TRIP CONTROLS TAB ================= */}
        {tab === 'trip' && (
          <div className="space-y-3">
            {/* Location Privacy / Sharing Controls */}
            <div className={`rounded-2xl border p-3.5 space-y-3 ${tile}`}>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold">My Live GPS Sharing</div>
                  <div className={`text-[11px] ${muted}`}>
                    {trip.status === 'ended'
                      ? 'Stopped — trip has ended'
                      : sharingEnabled
                        ? 'Broadcasting to this trip group'
                        : 'Paused — others see last known pin'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={trip.status === 'ended'}
                  onClick={onToggleSharing}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-bold transition disabled:opacity-50 ${
                    sharingEnabled && trip.status !== 'ended'
                      ? 'bg-emerald-500 text-white hover:bg-emerald-600'
                      : dark
                        ? 'bg-slate-700 text-slate-200 hover:bg-slate-600'
                        : 'bg-slate-300 text-slate-800 hover:bg-slate-400'
                  }`}
                >
                  {sharingEnabled && trip.status !== 'ended' ? 'ON' : 'PAUSED'}
                </button>
              </div>

              <div className="flex items-center justify-between pt-1 border-t border-slate-500/15">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                  <Battery className="h-3.5 w-3.5 text-orange-500" /> GPS Mode
                </span>
                <div className="flex gap-1 rounded-lg bg-slate-500/15 p-0.5">
                  <button
                    type="button"
                    onClick={() => onBatteryModeChange('accurate')}
                    className={`rounded-md px-2.5 py-1 text-[10px] font-bold transition ${
                      batteryMode === 'accurate' ? 'bg-orange-500 text-white' : muted
                    }`}
                  >
                    <Crosshair className="inline h-3 w-3 mr-0.5" /> Accurate
                  </button>
                  <button
                    type="button"
                    onClick={() => onBatteryModeChange('saver')}
                    className={`rounded-md px-2.5 py-1 text-[10px] font-bold transition ${
                      batteryMode === 'saver' ? 'bg-emerald-600 text-white' : muted
                    }`}
                  >
                    Eco Saver
                  </button>
                </div>
              </div>

              {wakeLockSupported && (
                <div className="flex items-center justify-between pt-1 border-t border-slate-500/15">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                    <SunMedium className="h-3.5 w-3.5 text-amber-500" /> Keep Screen Awake
                  </span>
                  <button
                    type="button"
                    onClick={onToggleWakeLock}
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                      wakeLockEnabled ? 'bg-amber-500/20 text-amber-500' : 'bg-slate-500/20 text-slate-400'
                    }`}
                  >
                    {wakeLockEnabled ? 'Active' : 'Off'}
                  </button>
                </div>
              )}

              <div className="pt-2 border-t border-slate-500/15 text-[11px] leading-snug">
                {isNativeAndroidTrackingAvailable() ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-emerald-500">
                      Android Foreground Service active (screen-off GPS)
                    </span>
                    <button
                      type="button"
                      onClick={() => requestNativeBatteryExemption()}
                      className="shrink-0 rounded-lg bg-emerald-500/15 px-2 py-1 text-[10px] font-bold text-emerald-400 hover:bg-emerald-500/25"
                    >
                      Allow Bg
                    </button>
                  </div>
                ) : (
                  <p className={muted}>
                    <strong className={dark ? 'text-slate-300' : 'text-slate-700'}>Background note:</strong>{' '}
                    Mobile browsers pause GPS when the screen locks. Your last known pin always stays visible and resumes automatically on unlock. For continuous locked-screen tracking, install the Android APK built with the included Foreground Location Service.
                  </p>
                )}
              </div>
            </div>

            {/* Host Trip Lifecycle Controls */}
            {isHost && trip.status !== 'ended' && (
              <div className={`rounded-2xl border p-3.5 space-y-2 ${tile}`}>
                <div className="text-[11px] font-bold uppercase tracking-wider text-orange-500">
                  Host Controls
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {trip.status !== 'active' ? (
                    <button
                      type="button"
                      onClick={() => onSetTripStatus('active')}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      <Play className="h-3.5 w-3.5" /> {trip.status === 'paused' ? 'Resume Trip' : 'Start Trip'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSetTripStatus('paused')}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2.5 text-xs font-bold text-white hover:bg-amber-600"
                    >
                      <Pause className="h-3.5 w-3.5" /> Pause Trip
                    </button>
                  )}

                  {!confirmEnd ? (
                    <button
                      type="button"
                      onClick={() => setConfirmEnd(true)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-2.5 text-xs font-bold text-red-500 hover:bg-red-500/20"
                    >
                      <Square className="h-3.5 w-3.5" /> End & Clear
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmEnd(false);
                        onSetTripStatus('ended');
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-600 px-3 py-2.5 text-xs font-extrabold text-white hover:bg-red-700"
                    >
                      Confirm Clear
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-orange-500 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-orange-600"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" /> Edit Trip, Route & Google Maps Links
                </button>
                <button
                  type="button"
                  onClick={onOpenShare}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-xl border py-2 text-xs font-bold ${
                    dark ? 'border-slate-700 hover:bg-slate-800' : 'border-slate-300 bg-white hover:bg-slate-50'
                  }`}
                >
                  <Share2 className="h-3.5 w-3.5" /> Share Trip Link ({trip.trip_code})
                </button>
              </div>
            )}

            {/* Receiver View-Only Notice */}
            {!isHost && (
              <div
                className={`flex items-start gap-2.5 rounded-2xl border p-3 text-xs ${
                  dark
                    ? 'border-slate-700/80 bg-slate-800/60 text-slate-300'
                    : 'border-slate-200 bg-slate-50 text-slate-700'
                }`}
              >
                <Lock className="h-4 w-4 shrink-0 mt-0.5 text-orange-500" />
                <div>
                  <div className="font-bold">Receiver · View-Only Trip Access</div>
                  <p className={`mt-0.5 text-[11px] leading-snug ${muted}`}>
                    Only the Host ({trip.host_name}) can edit trip details, start/destination, route, distance, or ETA. You can view live updates and share your own GPS location.
                  </p>
                </div>
              </div>
            )}

            {/* Leave active trip (Host leaving closes entire session; Receiver leaving only removes self) */}
            {isHost ? (
              !confirmHostLeave ? (
                <button
                  type="button"
                  onClick={() => setConfirmHostLeave(true)}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 py-2.5 text-xs font-bold text-red-500 hover:bg-red-500/20"
                >
                  <LogOut className="h-3.5 w-3.5" /> Leave & Close Trip for All
                </button>
              ) : (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmHostLeave(false)}
                    className={`flex-1 rounded-xl border py-2.5 text-xs font-bold ${
                      dark ? 'border-slate-700 hover:bg-slate-800' : 'border-slate-300 bg-white hover:bg-slate-50'
                    }`}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmHostLeave(false);
                      onLeaveTrip();
                    }}
                    className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-extrabold text-white hover:bg-red-700"
                  >
                    Close Session
                  </button>
                </div>
              )
            ) : (
              <button
                type="button"
                onClick={onLeaveTrip}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 py-2.5 text-xs font-bold text-red-500 hover:bg-red-500/20"
              >
                <LogOut className="h-3.5 w-3.5" /> Leave Trip
              </button>
            )}

            {/* Temporary Active-Session Trip History */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className={`flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider ${muted}`}>
                    <History className="h-3 w-3 text-orange-500" /> Temporary Trip History
                  </div>
                  <div className={`text-[10px] ${muted}`}>
                    Active session only · cleared when Host ends or leaves
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onToggleTrail}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-bold transition ${
                    showingTrail
                      ? 'border-orange-500 bg-orange-500/20 text-orange-500'
                      : dark
                        ? 'border-slate-700 bg-slate-800 text-slate-300 hover:border-orange-500/50'
                        : 'border-slate-300 bg-white text-slate-600 hover:border-orange-400'
                  }`}
                >
                  <RouteIcon className="h-3 w-3" /> {showingTrail ? 'Hide Trail' : 'Show Trail'}
                </button>
              </div>
              <div className="space-y-1.5">
                {alerts.slice(0, 20).map((a) => {
                  const isSos = a.type === 'sos';
                  const isAck = a.acknowledged_by.length > 0;
                  return (
                    <div
                      key={a.id}
                      className={`rounded-xl border p-2.5 text-xs ${
                        isSos && !isAck
                          ? 'border-red-500/60 bg-red-500/15 text-red-400'
                          : dark
                            ? 'border-slate-800 bg-slate-800/40'
                            : 'border-slate-200 bg-slate-50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5">
                          {isSos ? (
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5 text-red-500" />
                          ) : (
                            <Navigation className="h-3 w-3 shrink-0 mt-0.5 text-orange-500" />
                          )}
                          <span className="font-medium leading-snug">{a.message}</span>
                        </div>
                        {isSos && !isAck && (
                          <button
                            type="button"
                            onClick={() => onAckAlert(a.id)}
                            className="shrink-0 rounded-md bg-red-500 px-2 py-0.5 text-[10px] font-bold text-white"
                          >
                            Ack
                          </button>
                        )}
                      </div>
                      <div className={`mt-1 text-[10px] ${muted}`}>{formatRelativeTime(a.created_at)}</div>
                    </div>
                  );
                })}
                {alerts.length === 0 && (
                  <p className={`py-4 text-center text-xs ${muted}`}>No alerts yet.</p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
