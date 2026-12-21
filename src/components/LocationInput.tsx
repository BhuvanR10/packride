import { useEffect, useState } from 'react';
import { MapPin, Link2, Loader2, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { backend } from '../services/backend';
import {
  isLikelyGoogleMapsOrCoords,
  parseGoogleMapsUrl,
  reverseGeocodeLabel,
  searchPlaces,
} from '../lib/geo';
import type { PlaceSuggestion } from '../types';

export interface LocationValue {
  name: string;
  lat: number | null;
  lng: number | null;
}

interface LocationInputProps {
  label: string;
  placeholder?: string;
  value: LocationValue;
  onChange: (next: LocationValue) => void;
  dark: boolean;
  required?: boolean;
  accent?: 'orange' | 'emerald';
  helperText?: string;
}

export function LocationInput({
  label,
  placeholder = 'Search place or paste Google Maps link...',
  value,
  onChange,
  dark,
  required,
  accent = 'orange',
  helperText,
}: LocationInputProps) {
  const [text, setText] = useState(value.name);
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [isPinnedFromLink, setIsPinnedFromLink] = useState(false);

  // Sync external resets
  useEffect(() => {
    setText(value.name);
  }, [value.name, value.lat, value.lng]);

  // Debounced OpenStreetMap search only when NOT a URL/coords and NOT already pinned
  useEffect(() => {
    if (value.lat !== null && value.lng !== null) return;
    const q = text.trim();
    if (q.length < 3 || isLikelyGoogleMapsOrCoords(q)) {
      setSuggestions([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchPlaces(q, ctrl.signal)
        .then((res) => setSuggestions(res))
        .catch(() => setSuggestions([]))
        .finally(() => setSearching(false));
    }, 380);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [text, value.lat, value.lng]);

  const resolveInputAsLink = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    setLinkError(null);
    setSuggestions([]);

    // Instant client-side extraction for full URLs / coordinates
    const parsed = parseGoogleMapsUrl(trimmed);
    if (parsed) {
      setResolving(true);
      const labelName = parsed.name || (await reverseGeocodeLabel(parsed.lat, parsed.lng)) || `${parsed.lat.toFixed(5)}, ${parsed.lng.toFixed(5)}`;
      setText(labelName);
      setIsPinnedFromLink(true);
      onChange({ name: labelName, lat: parsed.lat, lng: parsed.lng });
      setResolving(false);
      return;
    }

    // Shortened Google Maps link (maps.app.goo.gl / goo.gl/maps) -> resolve via backend
    setResolving(true);
    try {
      const resolved = await backend.resolveGoogleMapsUrl(trimmed);
      const labelName =
        resolved.name ||
        (await reverseGeocodeLabel(resolved.lat, resolved.lng)) ||
        `${resolved.lat.toFixed(5)}, ${resolved.lng.toFixed(5)}`;
      setText(labelName);
      setIsPinnedFromLink(true);
      onChange({ name: labelName, lat: resolved.lat, lng: resolved.lng });
    } catch (err) {
      setLinkError(
        err instanceof Error
          ? err.message
          : 'Could not extract coordinates from that Google Maps link.'
      );
    } finally {
      setResolving(false);
    }
  };

  const handleChange = (next: string) => {
    setText(next);
    setLinkError(null);
    setIsPinnedFromLink(false);
    onChange({ name: next, lat: null, lng: null });

    if (isLikelyGoogleMapsOrCoords(next)) {
      resolveInputAsLink(next);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    if (pasted && isLikelyGoogleMapsOrCoords(pasted)) {
      e.preventDefault();
      setText(pasted.trim());
      resolveInputAsLink(pasted);
    }
  };

  const clearPin = () => {
    setText('');
    setSuggestions([]);
    setLinkError(null);
    setIsPinnedFromLink(false);
    onChange({ name: '', lat: null, lng: null });
  };

  const inputCls = dark
    ? 'w-full rounded-xl border border-slate-700 bg-slate-950/70 pl-9 pr-9 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20'
    : 'w-full rounded-xl border border-slate-300 bg-white pl-9 pr-9 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-500/20';
  const muted = dark ? 'text-slate-400' : 'text-slate-500';
  const pinColor = accent === 'emerald' ? 'text-emerald-500' : 'text-orange-500';

  return (
    <div className="relative">
      <div className="mb-1 flex items-center justify-between gap-2">
        <label className="text-xs font-semibold">{label}</label>
        <span className={`inline-flex items-center gap-1 text-[10px] font-medium ${muted}`}>
          <Link2 className="h-3 w-3" /> Search or Google Maps link
        </span>
      </div>

      <div className="relative">
        <MapPin className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 ${pinColor}`} />
        <input
          className={inputCls}
          placeholder={placeholder}
          value={text}
          onChange={(e) => handleChange(e.target.value)}
          onPaste={handlePaste}
          required={required}
        />
        {(searching || resolving) ? (
          <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-slate-400" />
        ) : text ? (
          <button
            type="button"
            onClick={clearPin}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 hover:bg-slate-500/20 hover:text-slate-200"
            aria-label={`Clear ${label}`}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {resolving && (
        <div className="mt-1 text-[11px] font-medium text-sky-400">
          Extracting location from Google Maps link...
        </div>
      )}

      {linkError && (
        <div className="mt-1 flex items-start gap-1 text-[11px] font-medium text-red-500">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{linkError}</span>
        </div>
      )}

      {value.lat !== null && value.lng !== null && !resolving && (
        <div className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500">
          <CheckCircle2 className="h-3 w-3" />
          {isPinnedFromLink ? 'Extracted from Google Maps link' : 'Pinned'} ({value.lat.toFixed(4)}, {value.lng.toFixed(4)})
        </div>
      )}

      {helperText && value.lat === null && !linkError && !resolving && (
        <div className={`mt-1 text-[10px] ${muted}`}>{helperText}</div>
      )}

      {suggestions.length > 0 && value.lat === null && (
        <div
          className={`mt-1.5 max-h-44 overflow-y-auto rounded-xl border p-1 shadow-xl ${
            dark ? 'border-slate-700 bg-slate-900' : 'border-slate-200 bg-white'
          }`}
        >
          {suggestions.map((s) => (
            <button
              key={`${s.lat}-${s.lng}`}
              type="button"
              onClick={() => {
                setText(s.short_name);
                setSuggestions([]);
                setIsPinnedFromLink(false);
                onChange({ name: s.short_name, lat: s.lat, lng: s.lng });
              }}
              className={`flex w-full flex-col rounded-lg px-3 py-2 text-left text-xs transition ${
                dark ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
              }`}
            >
              <span className="font-semibold">{s.short_name}</span>
              <span className={`truncate text-[10px] ${muted}`}>{s.display_name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
