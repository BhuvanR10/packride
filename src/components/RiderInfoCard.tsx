import { X, Navigation, Gauge, Clock, MapPin, ShieldAlert, UserMinus, Radio } from 'lucide-react';
import type { RiderViewModel } from '../types';
import { formatCoords, formatDistance, formatRelativeTime, formatSpeedKmh } from '../lib/geo';

interface RiderInfoCardProps {
  rider: RiderViewModel;
  isMe: boolean;
  isHost: boolean;
  dark: boolean;
  onClose: () => void;
  onFocus: () => void;
  onRemove?: (participantId: string) => void;
}

const HEALTH_STYLE: Record<RiderViewModel['health'], { label: string; dot: string; text: string }> = {
  live: { label: 'Live GPS', dot: 'bg-emerald-500', text: 'text-emerald-500' },
  delayed: { label: 'Last known · Active', dot: 'bg-emerald-400', text: 'text-emerald-400' },
  paused: { label: 'Paused by rider', dot: 'bg-sky-400', text: 'text-sky-400' },
  offline: { label: 'Last known (no signal)', dot: 'bg-slate-400', text: 'text-slate-400' },
  unavailable: { label: 'Waiting for first GPS', dot: 'bg-slate-500', text: 'text-slate-400' },
};

export function RiderInfoCard({
  rider,
  isMe,
  isHost,
  dark,
  onClose,
  onFocus,
  onRemove,
}: RiderInfoCardProps) {
  const { participant, location, health, distanceFromHostM, distanceFromMeM, isLagging, hasActiveSos } = rider;
  const h = HEALTH_STYLE[health];

  const surface = dark
    ? 'bg-slate-900/95 border-slate-700/80 text-slate-100'
    : 'bg-white/95 border-slate-200 text-slate-900';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';
  const tile = dark ? 'bg-slate-800/80' : 'bg-slate-100/90';

  return (
    <div
      className={`animate-slide-up w-full max-w-sm rounded-2xl border p-4 shadow-2xl backdrop-blur-xl ${surface}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-extrabold text-white shadow-lg ring-2 ring-white/80"
            style={{ backgroundColor: hasActiveSos ? '#EF4444' : participant.marker_color }}
          >
            B{participant.bike_number}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <h3 className="truncate text-base font-bold leading-tight">
                {participant.participant_name}
                {isMe ? ' (You)' : ''}
              </h3>
              {participant.role === 'host' && (
                <span className="rounded-md bg-orange-500/20 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-orange-500">
                  Host
                </span>
              )}
              {hasActiveSos && (
                <span className="inline-flex items-center gap-1 rounded-md bg-red-500 px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-white">
                  <ShieldAlert className="h-3 w-3" /> SOS
                </span>
              )}
            </div>
            <p className={`truncate text-xs font-medium ${muted}`}>
              Bike {participant.bike_number} · {participant.bike_name}
            </p>
            <div className="mt-1 flex items-center gap-1.5 text-xs font-semibold">
              <span className={`h-2 w-2 rounded-full ${h.dot} ${health === 'live' ? 'animate-pulse' : ''}`} />
              <span className={h.text}>{h.label}</span>
              {isLagging && (
                <span className="ml-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-500">
                  Behind pack
                </span>
              )}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className={`rounded-full p-1.5 transition hover:bg-slate-500/20 ${muted}`}
          aria-label="Close rider details"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="mt-3.5 grid grid-cols-2 gap-2">
        <div className={`rounded-xl p-2.5 ${tile}`}>
          <div className={`flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide ${muted}`}>
            <Gauge className="h-3 w-3" /> Speed
          </div>
          <div className="font-mono-num mt-0.5 text-sm font-bold">
            {location ? formatSpeedKmh(location.speed) : '—'}
          </div>
        </div>

        <div className={`rounded-xl p-2.5 ${tile}`}>
          <div className={`flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide ${muted}`}>
            <Navigation className="h-3 w-3" /> From Host
          </div>
          <div className="font-mono-num mt-0.5 text-sm font-bold">
            {participant.role === 'host' ? 'Lead' : formatDistance(distanceFromHostM)}
          </div>
        </div>

        <div className={`rounded-xl p-2.5 ${tile}`}>
          <div className={`flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide ${muted}`}>
            <Radio className="h-3 w-3" /> From You
          </div>
          <div className="font-mono-num mt-0.5 text-sm font-bold">
            {isMe ? '0 m' : formatDistance(distanceFromMeM)}
          </div>
        </div>

        <div className={`rounded-xl p-2.5 ${tile}`}>
          <div className={`flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide ${muted}`}>
            <Clock className="h-3 w-3" /> Updated
          </div>
          <div className="mt-0.5 text-sm font-bold">
            {location ? formatRelativeTime(location.updated_at) : 'Waiting'}
          </div>
        </div>
      </div>

      {location && (
        <div className={`mt-2.5 flex items-center justify-between rounded-xl px-2.5 py-2 text-[11px] ${tile}`}>
          <span className={`flex items-center gap-1.5 font-mono-num ${muted}`}>
            <MapPin className="h-3.5 w-3.5 text-orange-500" />
            {formatCoords(location.latitude, location.longitude)}
          </span>
          {location.accuracy && (
            <span className={muted}>±{Math.round(location.accuracy)}m</span>
          )}
        </div>
      )}

      <div className="mt-3 flex items-center gap-2">
        {location && (
          <button
            type="button"
            onClick={onFocus}
            className="flex-1 rounded-xl bg-orange-500 px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-orange-600 active:scale-[0.98]"
          >
            Center on Bike
          </button>
        )}
        {isHost && participant.role !== 'host' && onRemove && (
          <button
            type="button"
            onClick={() => onRemove(participant.id)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-bold text-red-500 transition hover:bg-red-500/20"
          >
            <UserMinus className="h-3.5 w-3.5" /> Remove
          </button>
        )}
      </div>
    </div>
  );
}
