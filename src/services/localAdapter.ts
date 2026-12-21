import type {
  AuthUser,
  LiveLocation,
  Participant,
  SessionHistoryData,
  TrackingStatus,
  Trip,
  TripAlert,
  TripLookupPreview,
} from '../types';
import type {
  BackendAdapter,
  CreateAlertInput,
  CreateTripInput,
  JoinTripInput,
  LocationUpdateInput,
  ResolvedMapsLocation,
  TripFullState,
  TripRealtimeHandlers,
  TripSubscription,
  UpdateTripInput,
} from './types';

const TOKEN_STORAGE_KEY = 'packride_session_token';
const USER_STORAGE_KEY = 'packride_session_user';

export class LocalBackendAdapter implements BackendAdapter {
  readonly mode = 'local' as const;
  readonly label = 'Local SQLite + WebSocket';
  private baseUrl: string;
  private token: string | null = null;
  private user: AuthUser | null = null;

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = localStorage.getItem(TOKEN_STORAGE_KEY);
    const savedUser = localStorage.getItem(USER_STORAGE_KEY);
    if (savedUser) {
      try {
        this.user = JSON.parse(savedUser);
      } catch {
        this.user = null;
      }
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    if (!res.ok) {
      const msg =
        json && typeof json === 'object' && 'error' in json
          ? String((json as { error: unknown }).error)
          : `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return json as T;
  }

  async ensureSession(displayName?: string): Promise<AuthUser> {
    const data = await this.request<{ user: AuthUser; token: string }>('/api/auth/session', {
      method: 'POST',
      body: JSON.stringify({ token: this.token, displayName }),
    });
    this.token = data.token;
    this.user = data.user;
    localStorage.setItem(TOKEN_STORAGE_KEY, data.token);
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(data.user));
    return data.user;
  }

  async getCurrentUser(): Promise<AuthUser | null> {
    if (!this.token) return null;
    if (this.user) return this.user;
    return this.ensureSession();
  }

  async lookupTripByCode(code: string): Promise<TripLookupPreview> {
    return this.request<TripLookupPreview>(`/api/trips/lookup/${encodeURIComponent(code.trim().toUpperCase())}`);
  }

  async resolveGoogleMapsUrl(url: string): Promise<ResolvedMapsLocation> {
    await this.ensureSession();
    return this.request<ResolvedMapsLocation>('/api/maps/resolve', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
  }

  async createTrip(input: CreateTripInput): Promise<{ trip: Trip; participant: Participant }> {
    await this.ensureSession(input.host_name);
    return this.request<{ trip: Trip; participant: Participant }>('/api/trips', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async joinTrip(input: JoinTripInput): Promise<{ trip: Trip; participant: Participant }> {
    await this.ensureSession(input.participant_name);
    return this.request<{ trip: Trip; participant: Participant }>('/api/trips/join', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async getTripState(tripId: string): Promise<TripFullState> {
    await this.ensureSession();
    return this.request<TripFullState>(`/api/trips/${encodeURIComponent(tripId)}`);
  }

  async updateTrip(tripId: string, input: UpdateTripInput): Promise<Trip> {
    return this.request<Trip>(`/api/trips/${encodeURIComponent(tripId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  }

  async endAndPurgeTrip(tripId: string): Promise<void> {
    await this.request<{ ended: boolean; purged: boolean }>(
      `/api/trips/${encodeURIComponent(tripId)}`,
      { method: 'DELETE' }
    );
  }

  async sendHostHeartbeat(tripId: string): Promise<void> {
    await this.request<{ ok: boolean }>(`/api/trips/${encodeURIComponent(tripId)}/heartbeat`, {
      method: 'POST',
    });
  }

  async getSessionHistory(tripId: string): Promise<SessionHistoryData> {
    await this.ensureSession();
    return this.request<SessionHistoryData>(
      `/api/trips/${encodeURIComponent(tripId)}/session-history`
    );
  }

  async updateParticipantStatus(
    tripId: string,
    participantId: string,
    status: TrackingStatus
  ): Promise<Participant> {
    return this.request<Participant>(
      `/api/trips/${encodeURIComponent(tripId)}/participants/${encodeURIComponent(participantId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ tracking_status: status }),
      }
    );
  }

  async upsertLocation(tripId: string, input: LocationUpdateInput): Promise<LiveLocation | null> {
    return this.request<LiveLocation>(`/api/trips/${encodeURIComponent(tripId)}/location`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async createAlert(tripId: string, input: CreateAlertInput): Promise<TripAlert> {
    return this.request<TripAlert>(`/api/trips/${encodeURIComponent(tripId)}/alerts`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async acknowledgeAlert(tripId: string, alertId: string): Promise<TripAlert> {
    return this.request<TripAlert>(
      `/api/trips/${encodeURIComponent(tripId)}/alerts/${encodeURIComponent(alertId)}/ack`,
      { method: 'POST' }
    );
  }

  subscribeToTrip(tripId: string, handlers: TripRealtimeHandlers): TripSubscription {
    let ws: WebSocket | null = null;
    let closedByUser = false;
    let reconnectTimer: number | null = null;
    let resyncTimer: number | null = null;
    let retryCount = 0;

    const startResyncFallback = () => {
      if (resyncTimer !== null || closedByUser) return;
      resyncTimer = window.setInterval(() => {
        if (closedByUser || !navigator.onLine) return;
        this.getTripState(tripId)
          .then((state) => {
            if (closedByUser) return;
            handlers.onTripUpdate(state.trip);
            state.participants.forEach((p) => handlers.onParticipantUpsert(p));
            state.locations.forEach((l) => handlers.onLocationUpdate(l));
            state.alerts.forEach((a) => handlers.onAlertNew(a));
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : '';
            if (/not found|not authorized|403|404/i.test(msg)) {
              closedByUser = true;
              stopResyncFallback();
              handlers.onTripEnded('Trip ended by host. All session data has been cleared.');
            }
          });
      }, 4500);
    };

    const stopResyncFallback = () => {
      if (resyncTimer !== null) {
        window.clearInterval(resyncTimer);
        resyncTimer = null;
      }
    };

    const getWsUrl = () => {
      if (this.baseUrl) {
        const u = new URL(this.baseUrl);
        u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
        u.pathname = '/ws';
        u.searchParams.set('tripId', tripId);
        u.searchParams.set('token', this.token || '');
        return u.toString();
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}/ws?tripId=${encodeURIComponent(tripId)}&token=${encodeURIComponent(this.token || '')}`;
    };

    const connect = () => {
      if (closedByUser) return;
      if (!navigator.onLine) {
        handlers.onConnectionChange('offline');
        return;
      }
      if (!this.token) {
        handlers.onConnectionChange('reconnecting');
        reconnectTimer = window.setTimeout(connect, 1000);
        return;
      }

      handlers.onConnectionChange(retryCount > 0 ? 'reconnecting' : 'connecting');

      try {
        ws = new WebSocket(getWsUrl());
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        retryCount = 0;
        stopResyncFallback();
        handlers.onConnectionChange('connected');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === 'trip:ended') {
            closedByUser = true;
            stopResyncFallback();
            handlers.onTripEnded(
              msg.message || 'Trip ended by host. All temporary trip data and history have been cleared.',
              msg.reason
            );
            return;
          }
          if (msg.type === 'host:heartbeat' && msg.host_last_heartbeat) {
            handlers.onHostHeartbeat?.(msg.host_last_heartbeat);
            return;
          }
          if (msg.type === 'trip:update' && msg.trip) {
            handlers.onTripUpdate(msg.trip);
          } else if (msg.type === 'participant:upsert' && msg.participant) {
            handlers.onParticipantUpsert(msg.participant);
          } else if ((msg.type === 'location:update' || msg.type === 'location:ack') && msg.location) {
            handlers.onLocationUpdate(msg.location);
          } else if (msg.type === 'alert:new' && msg.alert) {
            handlers.onAlertNew(msg.alert);
          } else if (msg.type === 'alert:update' && msg.alert) {
            handlers.onAlertUpdate(msg.alert);
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        scheduleReconnect();
      };

      ws.onerror = () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      };
    };

    const scheduleReconnect = () => {
      if (closedByUser) return;
      if (!navigator.onLine) {
        handlers.onConnectionChange('offline');
        return;
      }
      retryCount += 1;
      handlers.onConnectionChange('reconnecting');
      startResyncFallback();
      const delay = Math.min(12000, 800 * Math.pow(1.6, Math.min(retryCount, 6)));
      reconnectTimer = window.setTimeout(connect, delay);
    };

    const handleOnline = () => {
      if (!closedByUser) {
        retryCount = 0;
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        connect();
      }
    };

    const handleOffline = () => {
      handlers.onConnectionChange('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    connect();

    return {
      unsubscribe: () => {
        closedByUser = true;
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
        stopResyncFallback();
        if (reconnectTimer) window.clearTimeout(reconnectTimer);
        if (ws) {
          ws.close();
          ws = null;
        }
      },
      broadcastLocation: (loc) => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'location:send', payload: loc }));
        } else {
          // HTTP fallback so intermittent sockets still persist location
          this.upsertLocation(tripId, loc).catch(() => {});
        }
      },
    };
  }
}
