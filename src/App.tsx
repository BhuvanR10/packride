import { useCallback, useEffect, useState } from 'react';
import { LandingView } from './components/LandingView';
import { TripWorkspace } from './components/TripWorkspace';
import type { MapTheme, Participant, SavedSession, Trip } from './types';

const ACTIVE_TRIP_KEY = 'packride_active_trip';
const THEME_KEY = 'packride_map_theme';

function getInitialJoinCode(): string | null {
  const params = new URLSearchParams(window.location.search);
  const joinParam = params.get('join') || params.get('trip');
  if (joinParam) return joinParam.trim().toUpperCase();
  const match = window.location.pathname.match(/^\/join\/([A-Za-z0-9-]+)$/);
  return match ? match[1].toUpperCase() : null;
}

export default function App() {
  const [mapTheme, setMapTheme] = useState<MapTheme>(() => {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'dark';
  });

  const [initialJoinCode, setInitialJoinCode] = useState<string | null>(() => getInitialJoinCode());
  const [notice, setNotice] = useState<string | null>(null);

  const [activeSession, setActiveSession] = useState<{
    tripId: string;
    participantId: string | null;
    startGps: boolean;
  } | null>(() => {
    if (getInitialJoinCode()) return null;
    try {
      const raw = localStorage.getItem(ACTIVE_TRIP_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as SavedSession;
      if (parsed?.tripId) {
        return { tripId: parsed.tripId, participantId: parsed.participantId || null, startGps: true };
      }
    } catch {
      // ignore
    }
    return null;
  });

  useEffect(() => {
    localStorage.setItem(THEME_KEY, mapTheme);
    document.querySelector('meta[name="theme-color"]')?.setAttribute(
      'content',
      mapTheme === 'dark' ? '#0f172a' : '#f8fafc'
    );
  }, [mapTheme]);

  const handleToggleTheme = useCallback(() => {
    setMapTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const handleEnteredTrip = useCallback(
    (trip: Trip, participant: Participant, startGpsImmediately: boolean) => {
      const saved: SavedSession = {
        tripId: trip.id,
        tripCode: trip.trip_code,
        participantId: participant.id,
      };
      localStorage.setItem(ACTIVE_TRIP_KEY, JSON.stringify(saved));
      if (window.location.search || window.location.pathname !== '/') {
        window.history.replaceState({}, '', '/');
      }
      setInitialJoinCode(null);
      setNotice(null);
      setActiveSession({
        tripId: trip.id,
        participantId: participant.id,
        startGps: startGpsImmediately,
      });
    },
    []
  );

  const handleExitTrip = useCallback((exitNotice?: string) => {
    localStorage.removeItem(ACTIVE_TRIP_KEY);
    setActiveSession(null);
    if (exitNotice) setNotice(exitNotice);
  }, []);

  if (activeSession) {
    return (
      <TripWorkspace
        tripId={activeSession.tripId}
        myParticipantId={activeSession.participantId}
        initialSharingEnabled={activeSession.startGps}
        mapTheme={mapTheme}
        onToggleMapTheme={handleToggleTheme}
        onExitTrip={handleExitTrip}
      />
    );
  }

  return (
    <LandingView
      initialJoinCode={initialJoinCode}
      notice={notice}
      onDismissNotice={() => setNotice(null)}
      theme={mapTheme}
      onToggleTheme={handleToggleTheme}
      onEnteredTrip={handleEnteredTrip}
    />
  );
}
