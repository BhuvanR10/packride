import { useState } from 'react';
import {
  X,
  Copy,
  Check,
  Share2,
  MessageCircle,
  ShieldAlert,
} from 'lucide-react';
import type { Trip } from '../types';
import { buildInviteUrl, buildWhatsAppShareUrl } from '../lib/geo';

interface ShareInviteModalProps {
  trip: Trip;
  dark: boolean;
  onClose: () => void;
}

export function ShareInviteModal({ trip, dark, onClose }: ShareInviteModalProps) {
  const [copiedId, setCopiedId] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const inviteUrl = buildInviteUrl(trip.trip_code);
  const whatsappUrl = buildWhatsAppShareUrl(trip.trip_name, trip.destination_name, trip.trip_code);

  const copyText = async (text: string, which: 'id' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    if (which === 'id') {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    } else {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const nativeShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `Join ${trip.trip_name} on PackRide`,
          text: `Ride together! Trip ID: ${trip.trip_code} · Destination: ${trip.destination_name}`,
          url: inviteUrl,
        });
      } catch {
        // cancelled
      }
    } else {
      copyText(inviteUrl, 'link');
    }
  };

  const card = dark ? 'bg-slate-900 border-slate-700 text-slate-100' : 'bg-white border-slate-200 text-slate-900';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';
  const box = dark ? 'bg-slate-950/70 border-slate-800' : 'bg-slate-50 border-slate-200';

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className={`animate-slide-up w-full max-w-md rounded-3xl border p-5 shadow-2xl ${card}`}>
        <div className="flex items-start justify-between">
          <div>
            <h3 className="text-lg font-extrabold">Invite Riders</h3>
            <p className={`text-xs ${muted}`}>{trip.trip_name} · To {trip.destination_name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-full p-1.5 hover:bg-slate-500/20 ${muted}`}
            aria-label="Close invite modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className={`mt-4 rounded-2xl border p-4 text-center ${box}`}>
          <div className={`text-[10px] font-bold uppercase tracking-widest ${muted}`}>Unique Trip ID</div>
          <div className="font-mono-num mt-1 text-3xl font-extrabold tracking-widest text-orange-500">
            {trip.trip_code}
          </div>
          <button
            type="button"
            onClick={() => copyText(trip.trip_code, 'id')}
            className={`mt-2 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold transition ${
              dark ? 'bg-slate-800 hover:bg-slate-700' : 'bg-white border border-slate-200 hover:bg-slate-100'
            }`}
          >
            {copiedId ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedId ? 'Copied ID!' : 'Copy Trip ID'}
          </button>
        </div>

        <div className="mt-3">
          <label className={`mb-1 block text-[11px] font-semibold ${muted}`}>Joining Link</label>
          <div className={`flex items-center gap-2 rounded-xl border p-2 ${box}`}>
            <span className="min-w-0 flex-1 truncate pl-1 font-mono-num text-xs">{inviteUrl}</span>
            <button
              type="button"
              onClick={() => copyText(inviteUrl, 'link')}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-orange-500 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-600"
            >
              {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedLink ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700"
          >
            <MessageCircle className="h-4 w-4" /> WhatsApp
          </a>
          <button
            type="button"
            onClick={nativeShare}
            className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-sm font-bold transition ${
              dark ? 'border-slate-700 bg-slate-800 hover:bg-slate-700' : 'border-slate-300 bg-white hover:bg-slate-100'
            }`}
          >
            <Share2 className="h-4 w-4" /> Share Link
          </button>
        </div>
      </div>
    </div>
  );
}

interface SosConfirmModalProps {
  dark: boolean;
  onConfirm: (note: string) => Promise<void>;
  onClose: () => void;
}

export function SosConfirmModal({ dark, onConfirm, onClose }: SosConfirmModalProps) {
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);

  const presets = ['Breakdown / Flat tyre', 'Fuel empty', 'Minor crash / need help', 'Medical emergency'];

  const submit = async () => {
    setSending(true);
    try {
      await onConfirm(note);
      onClose();
    } finally {
      setSending(false);
    }
  };

  const card = dark ? 'bg-slate-900 border-red-500/40 text-slate-100' : 'bg-white border-red-200 text-slate-900';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className={`animate-slide-up w-full max-w-md rounded-3xl border p-5 shadow-2xl ${card}`}>
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-red-500/15 text-red-500">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-lg font-extrabold text-red-500">Send Emergency SOS</h3>
              <p className={`text-xs ${muted}`}>Alerts everyone with your live GPS pin</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`rounded-full p-1.5 hover:bg-slate-500/20 ${muted}`}
            aria-label="Cancel SOS"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setNote(p)}
              className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                note === p
                  ? 'border-red-500 bg-red-500/15 text-red-500'
                  : dark
                    ? 'border-slate-700 bg-slate-800 hover:border-red-500/40'
                    : 'border-slate-200 bg-slate-50 hover:border-red-300'
              }`}
            >
              {p}
            </button>
          ))}
        </div>

        <textarea
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional details (e.g. landmark or what happened)..."
          className={`mt-3 w-full rounded-xl border px-3 py-2 text-sm focus:border-red-500 focus:outline-none ${
            dark ? 'border-slate-700 bg-slate-950 text-white' : 'border-slate-300 bg-white text-slate-900'
          }`}
        />

        <div className="mt-4 flex gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className={`flex-1 rounded-xl border px-4 py-3 text-sm font-bold ${
              dark ? 'border-slate-700 hover:bg-slate-800' : 'border-slate-200 hover:bg-slate-100'
            }`}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={submit}
            className="flex-1 rounded-xl bg-red-600 px-4 py-3 text-sm font-extrabold text-white shadow-lg shadow-red-600/30 transition hover:bg-red-700 disabled:opacity-60"
          >
            {sending ? 'Sending...' : 'Broadcast SOS'}
          </button>
        </div>
      </div>
    </div>
  );
}
