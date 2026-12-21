import type {
  AuthUser,
  ConnectionState,
  LiveLocation,
  Participant,
  RouteGeoJson,
  SessionHistoryData,
  TrackingStatus,
  Trip,
  TripAlert,
  TripLookupPreview,
  TripStatus,
  AlertType,
} from '../types';

export interface CreateTripInput {
  trip_name: string;
  host_name: string;
  bike_name: string;
  start_name?: string | null;
  start_lat?: number | null;
  start_lng?: number | null;
  destination_name: string;
  destination_lat: number | null;
  destination_lng: number | null;
  lag_threshold_m?: number;
  route_geojson?: RouteGeoJson | null;
  route_distance_m?: number | null;
  estimated_duration_s?: number | null;
}

export interface JoinTripInput {
  trip_code: string;
  participant_name: string;
  bike_name: string;
}

export interface UpdateTripInput {
  trip_name?: string;
  status?: TripStatus;
  start_name?: string | null;
  start_lat?: number | null;
  start_lng?: number | null;
  destination_name?: string;
  destination_lat?: number | null;
  destination_lng?: number | null;
  route_geojson?: RouteGeoJson | null;
  route_distance_m?: number | null;
  estimated_duration_s?: number | null;
  lag_threshold_m?: number;
  notify?: boolean;
}

export interface ResolvedMapsLocation {
  lat: number;
  lng: number;
  name: string | null;
  resolved_url?: string;
}

export interface LocationUpdateInput {
  participant_id: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  distance_traveled_m?: number;
  max_speed?: number;
  record_history?: boolean;
}

export interface CreateAlertInput {
  participant_id?: string | null;
  type: AlertType;
  message: string;
  latitude?: number | null;
  longitude?: number | null;
}

export interface TripFullState {
  trip: Trip;
  participants: Participant[];
  locations: LiveLocation[];
  alerts: TripAlert[];
}

export interface TripRealtimeHandlers {
  onConnectionChange: (state: ConnectionState) => void;
  onTripUpdate: (trip: Trip) => void;
  onTripEnded: (message: string, reason?: string) => void;
  onHostHeartbeat?: (timestamp: string) => void;
  onParticipantUpsert: (participant: Participant) => void;
  onLocationUpdate: (location: LiveLocation) => void;
  onAlertNew: (alert: TripAlert) => void;
  onAlertUpdate: (alert: TripAlert) => void;
}

export interface TripSubscription {
  unsubscribe: () => void;
  broadcastLocation: (loc: LocationUpdateInput & { updated_at: string }) => void;
}

export interface BackendAdapter {
  readonly mode: 'supabase' | 'local';
  readonly label: string;

  ensureSession(displayName?: string): Promise<AuthUser>;
  getCurrentUser(): Promise<AuthUser | null>;
  signInWithEmail?(email: string): Promise<{ message: string }>;

  lookupTripByCode(code: string): Promise<TripLookupPreview>;
  resolveGoogleMapsUrl(url: string): Promise<ResolvedMapsLocation>;
  createTrip(input: CreateTripInput): Promise<{ trip: Trip; participant: Participant }>;
  joinTrip(input: JoinTripInput): Promise<{ trip: Trip; participant: Participant }>;
  getTripState(tripId: string): Promise<TripFullState>;
  updateTrip(tripId: string, input: UpdateTripInput): Promise<Trip>;
  endAndPurgeTrip(tripId: string): Promise<void>;
  sendHostHeartbeat(tripId: string): Promise<void>;
  getSessionHistory(tripId: string): Promise<SessionHistoryData>;

  updateParticipantStatus(
    tripId: string,
    participantId: string,
    status: TrackingStatus
  ): Promise<Participant>;

  upsertLocation(tripId: string, input: LocationUpdateInput): Promise<LiveLocation | null>;
  createAlert(tripId: string, input: CreateAlertInput): Promise<TripAlert>;
  acknowledgeAlert(tripId: string, alertId: string): Promise<TripAlert>;

  subscribeToTrip(tripId: string, handlers: TripRealtimeHandlers): TripSubscription;
}
