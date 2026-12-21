import { useCallback, useMemo, useState } from 'react';
import {
  Bike,
  Share2,
  Sun,
  Moon,
  ShieldAlert,
  Maximize2,
  Crosshair,
  Wifi,
  WifiOff,
  Loader2,
  Map as MapIcon,
  Users,
  BarChart3,
  Settings,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  X,
  SlidersHorizontal,
} from 'lucide-react';
import { backend } from '../services/backend';
import { useTripSession } from '../hooks/useTripSession';
import { useWakeLock } from '../hooks/useWakeLock';
import { LiveMap } from './LiveMap';
import { GoogleLiveMap } from './GoogleLiveMap';
import { RiderInfoCard } from './RiderInfoCard';
import { TripDashboardPanel, type PanelTab } from './TripDashboardPanel';
import { ShareInviteModal, SosConfirmModal } from './TripModals';
import { HostSettingsModal } from './HostSettingsModal';
import { hasGoogleMapsApiKey } from '../lib/googleMaps';
import { formatDistance, formatDuration, formatTravelTime } from '../lib/geo';
import type {
  BatteryMode,
  MapTheme,
  RiderViewModel,
  SessionTrailPoint,
} from '../types';

interface TripWorkspaceProps {
  tripId: string;
  myParticipantId: string | null;
  initialSharingEnabled: boolean;
  mapTheme: MapTheme;
  onToggleMapTheme: () => void;
  onExitTrip: (notice?: string) => void;
}

export function TripWorkspace({
  tripId,
  myParticipantId,
  initialSharingEnabled,
  mapTheme,
  onToggleMapTheme,
  onExitTrip,
}: TripWorkspaceProps) {
  const dark = mapTheme === 'dark';

  const [sharingEnabled, setSharingEnabled] = useState(initialSharingEnabled);
  const [batteryMode, setBatteryMode] = useState<BatteryMode>('accurate');
  const [wakeLockEnabled, setWakeLockEnabled] = useState(true);
  const [selectedRiderId, setSelectedRiderId] = useState<string | null>(null);
  const [comparePair, setComparePair] = useState<[string, string] | null>(null);
  const [focusTrigger, setFocusTrigger] = useState<{ lat: number; lng: number; zoom?: number; seq: number } | null>(null);
  const [fitPackSeq, setFitPackSeq] = useState(0);

  // Mobile sheet / bottom nav state
  const [panelTab, setPanelTab] = useState<PanelTab>('riders');
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);

  // Modals & active-session temporary trail
  const [shareOpen, setShareOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sosOpen, setSosOpen] = useState(false);
  const [sessionTrail, setSessionTrail] = useState<SessionTrailPoint[]>([]);
  const [showingTrail, setShowingTrail] = useState(false);
  const useGoogleMaps = hasGoogleMapsApiKey();

  const handleRemovedOrLeft = useCallback(
    (notice?: string) => {
      setSharingEnabled(false);
      onExitTrip(notice);
    },
    [onExitTrip]
  );

  const session = useTripSession({
    tripId,
    myParticipantId,
    sharingEnabled,
    batteryMode,
    onRemovedOrLeft: handleRemovedOrLeft,
  });

  const wakeLock = useWakeLock(
    Boolean(wakeLockEnabled && sharingEnabled && session.trip?.status !== 'ended')
  );

  const selectedRider = useMemo(
    () => session.riders.find((r) => r.participant.id === selectedRiderId) || null,
    [session.riders, selectedRiderId]
  );

  const handleSelectAndFocus = useCallback((r: RiderViewModel) => {
    setSelectedRiderId(r.participant.id);
    if (r.location) {
      setFocusTrigger({
        lat: r.location.latitude,
        lng: r.location.longitude,
        zoom: 16,
        seq: Date.now(),
      });
    }
    setMobileSheetOpen(false);
  }, []);

  const handleCenterOnMe = async () => {
    const mine = myParticipantId ? session.locationsMap[myParticipantId] : null;
    if (mine) {
      setFocusTrigger({ lat: mine.latitude, lng: mine.longitude, zoom: 16, seq: Date.now() });
      return;
    }
    try {
      const fix = await session.gps.requestSingleFix();
      setSharingEnabled(true);
      setFocusTrigger({ lat: fix.latitude, lng: fix.longitude, zoom: 16, seq: Date.now() });
    } catch {
      // error is displayed in gps banner
    }
  };

  const handleToggleTrail = async () => {
    if (showingTrail) {
      setShowingTrail(false);
      setSessionTrail([]);
      return;
    }
    try {
      const data = await backend.getSessionHistory(tripId);
      setSessionTrail(data.trail);
      setShowingTrail(true);
    } catch {
      setSessionTrail([]);
      setShowingTrail(false);
    }
  };

  const handleLeave = async () => {
    if (session.trip?.status !== 'ended') {
      try {
        await session.leaveTrip();
      } catch {
        onExitTrip();
      }
      return;
    }
    onExitTrip();
  };

  const hudGlass = dark
    ? 'bg-slate-900/85 border-slate-700/75 text-slate-100'
    : 'bg-white/90 border-slate-200/90 text-slate-900';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';

  if (session.loading) {
    return (
      <div className={`flex h-dvh w-full flex-col items-center justify-center gap-3 ${dark ? 'bg-slate-950 text-slate-100' : 'bg-slate-50 text-slate-900'}`}>
        <Loader2 className="h-8 w-8 animate-spin text-orange-500" />
        <p className="text-sm font-semibold">Connecting to live trip map...</p>
      </div>
    );
  }

  if (session.error || !session.trip) {
    return (
      <div className={`flex h-dvh w-full flex-col items-center justify-center gap-4 p-6 text-center ${dark ? 'bg-slate-950 text-slate-100' : 'bg-slate-50 text-slate-900'}`}>
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/15 text-red-500">
          <AlertTriangle className="h-7 w-7" />
        </div>
        <div>
          <h2 className="text-lg font-extrabold">Unable to load trip</h2>
          <p className={`mt-1 text-sm ${muted}`}>{session.error || 'Trip not found or you are not authorized.'}</p>
        </div>
        <button
          type="button"
          onClick={() => onExitTrip()}
          className="rounded-xl bg-orange-500 px-5 py-2.5 text-sm font-bold text-white hover:bg-orange-600"
        >
          Back to Home
        </button>
      </div>
    );
  }

  const trip = session.trip;
  const connIcon =
    session.connectionState === 'connected' ? (
      <Wifi className="h-3.5 w-3.5 text-emerald-500" />
    ) : session.connectionState === 'offline' ? (
      <WifiOff className="h-3.5 w-3.5 text-red-500" />
    ) : (
      <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />
    );

  return (
    <div className={`relative h-dvh w-full overflow-hidden ${dark ? 'bg-slate-950 text-slate-100' : 'bg-slate-100 text-slate-900'}`}>
      {/* ================= FULL-SCREEN LIVE MAP ================= */}
      <div className="absolute inset-0 z-0 isolate">
        {useGoogleMaps ? (
          <GoogleLiveMap
            trip={trip}
            riders={session.riders}
            myParticipantId={myParticipantId}
            selectedRiderId={selectedRiderId}
            onSelectRider={(pid) => setSelectedRiderId(pid)}
            mapTheme={mapTheme}
            comparePair={comparePair}
            focusTrigger={focusTrigger}
            fitPackSeq={fitPackSeq}
          />
        ) : (
          <LiveMap
            trip={trip}
            riders={session.riders}
            myParticipantId={myParticipantId}
            selectedRiderId={selectedRiderId}
            onSelectRider={(pid) => setSelectedRiderId(pid)}
            mapTheme={mapTheme}
            comparePair={comparePair}
            sessionTrail={showingTrail ? sessionTrail : undefined}
            focusTrigger={focusTrigger}
            fitPackSeq={fitPackSeq}
          />
        )}
      </div>

      {/* ================= TOP FLOATING HUD BAR ================= */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-20 px-3 pt-3 safe-top flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          {/* Trip Pill */}
          <div className={`pointer-events-auto flex items-center gap-2.5 rounded-2xl border px-3 py-2 shadow-xl backdrop-blur-xl max-w-[68%] sm:max-w-md ${hudGlass}`}>
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-500 text-white shadow">
              <Bike className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="truncate text-sm font-extrabold leading-tight">{trip.trip_name}</h1>
                <span
                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-extrabold uppercase ${
                    trip.status === 'active'
                      ? 'bg-emerald-500/20 text-emerald-500'
                      : trip.status === 'paused'
                        ? 'bg-amber-500/20 text-amber-500'
                        : trip.status === 'ended'
                          ? 'bg-slate-500/25 text-slate-400'
                          : 'bg-sky-500/20 text-sky-400'
                  }`}
                >
                  {trip.status}
                </span>
              </div>
              <div className={`flex items-center gap-2 text-[11px] ${muted}`}>
                <span className="inline-flex items-center gap-1 font-semibold">
                  {connIcon}
                  <span className="hidden sm:inline capitalize">{session.connectionState}</span>
                </span>
                <span className="font-mono-num">
                  {session.stats.liveCount}/{session.stats.totalBikes} live
                </span>
                <span className="hidden sm:inline font-mono-num">
                  · {formatDuration(session.stats.durationSec)}
                </span>
                <span className="hidden md:inline font-mono-num">
                  · {formatDistance(session.stats.totalDistanceM)}
                </span>
              </div>
            </div>
          </div>

          {/* Right Action Controls */}
          <div className="pointer-events-auto flex items-center gap-1.5">
            {session.isHost && trip.status !== 'ended' && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className={`flex h-10 w-10 items-center justify-center rounded-2xl border shadow-xl backdrop-blur-xl transition hover:border-orange-500/60 ${hudGlass}`}
                aria-label="Edit trip settings"
                title="Host trip settings & route"
              >
                <SlidersHorizontal className="h-4 w-4 text-orange-500" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShareOpen(true)}
              className={`flex h-10 items-center gap-1.5 rounded-2xl border px-3 text-xs font-bold shadow-xl backdrop-blur-xl transition hover:border-orange-500/60 ${hudGlass}`}
              title="Share Trip ID & Invite Link"
            >
              <Share2 className="h-4 w-4 text-orange-500" />
              <span className="hidden sm:inline font-mono-num">{trip.trip_code}</span>
            </button>
            <button
              type="button"
              onClick={onToggleMapTheme}
              className={`flex h-10 w-10 items-center justify-center rounded-2xl border shadow-xl backdrop-blur-xl transition ${hudGlass}`}
              aria-label="Toggle light/dark map theme"
              title={dark ? 'Switch to light map' : 'Switch to dark map'}
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setSosOpen(true)}
              className="flex h-10 items-center gap-1 rounded-2xl bg-red-600 px-3 text-xs font-extrabold text-white shadow-xl shadow-red-600/35 transition hover:bg-red-700 active:scale-95"
              title="Emergency SOS"
            >
              <ShieldAlert className="h-4 w-4" />
              <span>SOS</span>
            </button>
          </div>
        </div>

        {/* Active Live Sharing Privacy Indicator Pill + GPS Error Banner */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (trip.status !== 'ended') setSharingEnabled((v) => !v);
            }}
            className={`pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider shadow-lg backdrop-blur-md transition ${
              trip.status === 'ended'
                ? 'border-slate-600 bg-slate-800/90 text-slate-300'
                : sharingEnabled && session.gps.isWatching
                  ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-400'
                  : 'border-amber-500/40 bg-amber-500/20 text-amber-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                trip.status === 'ended'
                  ? 'bg-slate-400'
                  : sharingEnabled && session.gps.isWatching
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-amber-400'
              }`}
            />
            {trip.status === 'ended'
              ? 'Tracking stopped'
              : sharingEnabled
                ? session.gps.lastFix
                  ? 'Live GPS sharing ON'
                  : 'Acquiring GPS...'
                : 'GPS sharing paused'}
          </button>

          {session.hostReconnecting && (
            <div className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-950/90 px-3 py-1 text-[11px] font-medium text-amber-200 shadow-lg backdrop-blur-md">
              <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-400" />
              <span>Host reconnecting — session stays active</span>
            </div>
          )}

          {session.gps.error && sharingEnabled && trip.status !== 'ended' && (
            <div className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-950/90 px-3 py-1 text-[11px] font-medium text-amber-200 shadow-lg backdrop-blur-md">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="max-w-[70vw] truncate">{session.gps.error}</span>
            </div>
          )}

          {/* Compact Google Maps-style Navigation Progress Strip */}
          {(session.navigation.totalDistanceM !== null || session.navigation.remainingDistanceM !== null) && (
            <button
              type="button"
              onClick={() => {
                setPanelTab('stats');
                setMobileSheetOpen(true);
              }}
              className={`pointer-events-auto flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] shadow-lg backdrop-blur-xl transition hover:border-orange-500/50 ${hudGlass}`}
              title="Open route progress & ETA details"
            >
              <span className="font-mono-num font-extrabold text-orange-500">
                {formatTravelTime(session.navigation.remainingDurationS ?? session.navigation.totalDurationS)}
              </span>
              <span className={`font-mono-num font-semibold ${muted}`}>
                {formatDistance(session.navigation.remainingDistanceM)} left
              </span>
              <span className={`hidden sm:inline ${muted}`}>·</span>
              <span className="hidden sm:inline font-mono-num font-bold text-emerald-500">
                ETA {session.navigation.etaClock}
              </span>
            </button>
          )}
        </div>

        {/* Active SOS Banner */}
        {session.activeSosAlerts.length > 0 && (
          <div className="pointer-events-auto mx-auto w-full max-w-lg animate-slide-up rounded-2xl border border-red-400 bg-red-600 px-3.5 py-2.5 text-white shadow-2xl">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldAlert className="h-5 w-5 shrink-0 animate-pulse" />
                <div className="min-w-0">
                  <div className="text-[10px] font-extrabold uppercase tracking-wider text-red-100">
                    Emergency Alert
                  </div>
                  <div className="truncate text-xs font-bold">{session.activeSosAlerts[0].message}</div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {session.activeSosAlerts[0].latitude && session.activeSosAlerts[0].longitude && (
                  <button
                    type="button"
                    onClick={() =>
                      setFocusTrigger({
                        lat: session.activeSosAlerts[0].latitude!,
                        lng: session.activeSosAlerts[0].longitude!,
                        zoom: 17,
                        seq: Date.now(),
                      })
                    }
                    className="rounded-lg bg-white/20 px-2.5 py-1 text-[10px] font-bold hover:bg-white/30"
                  >
                    Locate
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => session.acknowledgeAlert(session.activeSosAlerts[0].id)}
                  className="rounded-lg bg-white px-2.5 py-1 text-[10px] font-extrabold text-red-600"
                >
                  Ack
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Transient Toasts */}
        {session.toasts.length > 0 && (
          <div className="pointer-events-none flex flex-col items-center gap-1.5">
            {session.toasts.map((t) => (
              <div
                key={t.id}
                className={`pointer-events-auto animate-slide-up flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold shadow-xl backdrop-blur-xl ${
                  t.type === 'sos'
                    ? 'border-red-500 bg-red-600 text-white'
                    : t.type === 'lagging' || t.type === 'gps_lost'
                      ? 'border-amber-500/50 bg-amber-950/90 text-amber-200'
                      : hudGlass
                }`}
              >
                <span className="truncate max-w-[75vw]">{t.message}</span>
                <button
                  type="button"
                  onClick={() => session.dismissToast(t.id)}
                  className="opacity-70 hover:opacity-100"
                  aria-label="Dismiss notification"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ================= DESKTOP FLOATING LEFT SIDE PANEL ================= */}
      <aside
        className={`hidden lg:flex fixed left-3 top-[108px] bottom-3 z-10 w-[340px] flex-col rounded-3xl border p-3.5 shadow-2xl backdrop-blur-xl ${hudGlass}`}
      >
        <TripDashboardPanel
          tab={panelTab}
          onTabChange={setPanelTab}
          trip={trip}
          riders={session.riders}
          leftParticipants={session.leftParticipants}
          alerts={session.alerts}
          myParticipantId={myParticipantId}
          selectedRiderId={selectedRiderId}
          isHost={session.isHost}
          dark={dark}
          sharingEnabled={sharingEnabled}
          batteryMode={batteryMode}
          wakeLockEnabled={wakeLock.locked}
          wakeLockSupported={wakeLock.supported}
          stats={session.stats}
          navigation={session.navigation}
          comparePair={comparePair}
          onComparePairChange={setComparePair}
          onSelectAndFocusRider={handleSelectAndFocus}
          onSetTripStatus={session.setTripStatus}
          onRemoveParticipant={session.removeParticipant}
          onLeaveTrip={handleLeave}
          onToggleSharing={() => setSharingEnabled((v) => !v)}
          onBatteryModeChange={setBatteryMode}
          onToggleWakeLock={() => setWakeLockEnabled((v) => !v)}
          onOpenShare={() => setShareOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          showingTrail={showingTrail}
          onToggleTrail={handleToggleTrail}
          onAckAlert={session.acknowledgeAlert}
        />
      </aside>

      {/* ================= MAP RIGHT-SIDE QUICK FABS ================= */}
      <div className="fixed right-3 bottom-24 lg:bottom-6 z-10 flex flex-col gap-2">
        <button
          type="button"
          onClick={() => setFitPackSeq((s) => s + 1)}
          className={`flex h-11 w-11 items-center justify-center rounded-2xl border shadow-xl backdrop-blur-xl transition hover:border-orange-500/60 active:scale-95 ${hudGlass}`}
          title="Fit all bikes on screen"
          aria-label="Fit all bikes"
        >
          <Maximize2 className="h-4.5 w-4.5" />
        </button>
        <button
          type="button"
          onClick={handleCenterOnMe}
          className={`flex h-11 w-11 items-center justify-center rounded-2xl border shadow-xl backdrop-blur-xl transition hover:border-orange-500/60 active:scale-95 ${hudGlass}`}
          title="Center on my bike"
          aria-label="Center on my location"
        >
          <Crosshair className="h-5 w-5 text-orange-500" />
        </button>
      </div>

      {/* ================= SELECTED RIDER INFO CARD ================= */}
      {selectedRider && !mobileSheetOpen && (
        <div className="fixed inset-x-3 bottom-[82px] lg:bottom-5 lg:left-[368px] lg:right-auto z-20 flex justify-center lg:justify-start pointer-events-none">
          <div className="pointer-events-auto w-full max-w-sm">
            <RiderInfoCard
              rider={selectedRider}
              isMe={selectedRider.participant.id === myParticipantId}
              isHost={session.isHost}
              dark={dark}
              onClose={() => setSelectedRiderId(null)}
              onFocus={() => {
                if (selectedRider.location) {
                  setFocusTrigger({
                    lat: selectedRider.location.latitude,
                    lng: selectedRider.location.longitude,
                    zoom: 17,
                    seq: Date.now(),
                  });
                }
              }}
              onRemove={session.removeParticipant}
            />
          </div>
        </div>
      )}

      {/* ================= MOBILE COLLAPSIBLE PARTICIPANT SHEET ================= */}
      {mobileSheetOpen && (
        <div
          className={`lg:hidden fixed inset-x-2 bottom-[74px] z-20 flex h-[56dvh] flex-col rounded-3xl border p-3.5 shadow-2xl backdrop-blur-xl animate-slide-up ${hudGlass}`}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wider text-orange-500">
              {panelTab === 'riders' ? 'Pack Riders' : panelTab === 'stats' ? 'Trip Dashboard' : 'Trip Controls'}
            </span>
            <button
              type="button"
              onClick={() => setMobileSheetOpen(false)}
              className={`rounded-full p-1 hover:bg-slate-500/20 ${muted}`}
              aria-label="Collapse sheet"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <TripDashboardPanel
              tab={panelTab}
              onTabChange={setPanelTab}
              trip={trip}
              riders={session.riders}
              leftParticipants={session.leftParticipants}
              alerts={session.alerts}
              myParticipantId={myParticipantId}
              selectedRiderId={selectedRiderId}
              isHost={session.isHost}
              dark={dark}
              sharingEnabled={sharingEnabled}
              batteryMode={batteryMode}
              wakeLockEnabled={wakeLock.locked}
              wakeLockSupported={wakeLock.supported}
              stats={session.stats}
              navigation={session.navigation}
              comparePair={comparePair}
              onComparePairChange={setComparePair}
              onSelectAndFocusRider={handleSelectAndFocus}
              onSetTripStatus={session.setTripStatus}
              onRemoveParticipant={session.removeParticipant}
              onLeaveTrip={handleLeave}
              onToggleSharing={() => setSharingEnabled((v) => !v)}
              onBatteryModeChange={setBatteryMode}
              onToggleWakeLock={() => setWakeLockEnabled((v) => !v)}
              onOpenShare={() => setShareOpen(true)}
              onOpenSettings={() => setSettingsOpen(true)}
              showingTrail={showingTrail}
              onToggleTrail={handleToggleTrail}
              onAckAlert={session.acknowledgeAlert}
            />
          </div>
        </div>
      )}

      {/* ================= MOBILE BOTTOM NAVIGATION ================= */}
      <nav
        className={`lg:hidden fixed inset-x-0 bottom-0 z-30 border-t px-2 pt-1.5 safe-bottom backdrop-blur-xl ${
          dark ? 'bg-slate-950/92 border-slate-800' : 'bg-white/95 border-slate-200'
        }`}
      >
        <div className="mx-auto grid max-w-md grid-cols-4 gap-1">
          {(
            [
              { id: 'map', icon: MapIcon, label: 'Map' },
              { id: 'riders', icon: Users, label: `Riders (${session.stats.totalBikes})` },
              { id: 'stats', icon: BarChart3, label: 'Stats' },
              { id: 'trip', icon: Settings, label: 'Trip' },
            ] as const
          ).map(({ id, icon: Icon, label }) => {
            const active = id === 'map' ? !mobileSheetOpen : mobileSheetOpen && panelTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  if (id === 'map') {
                    setMobileSheetOpen(false);
                  } else {
                    if (mobileSheetOpen && panelTab === id) {
                      setMobileSheetOpen(false);
                    } else {
                      setPanelTab(id);
                      setMobileSheetOpen(true);
                    }
                  }
                }}
                className={`flex flex-col items-center justify-center rounded-xl py-1.5 text-[10px] font-bold transition ${
                  active
                    ? 'text-orange-500 bg-orange-500/10'
                    : muted
                }`}
              >
                <div className="relative">
                  <Icon className="h-5 w-5" />
                  {id === 'riders' && !mobileSheetOpen && (
                    <ChevronUp className="absolute -right-2 -top-1 h-2.5 w-2.5 opacity-60" />
                  )}
                </div>
                <span className="mt-0.5 truncate max-w-full">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* ================= MODALS ================= */}
      {shareOpen && (
        <ShareInviteModal trip={trip} dark={dark} onClose={() => setShareOpen(false)} />
      )}
      {settingsOpen && session.isHost && (
        <HostSettingsModal
          trip={trip}
          hostLat={session.riders.find((r) => r.participant.role === 'host')?.location?.latitude ?? null}
          hostLng={session.riders.find((r) => r.participant.role === 'host')?.location?.longitude ?? null}
          dark={dark}
          onSave={async (input) => {
            await session.updateTripSettings(input);
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {sosOpen && (
        <SosConfirmModal
          dark={dark}
          onConfirm={(note) => session.sendSos(note)}
          onClose={() => setSosOpen(false)}
        />
      )}
    </div>
  );
}
