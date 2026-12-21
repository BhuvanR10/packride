export type TripStatus = 'waiting' | 'active' | 'paused' | 'ended';
export type ParticipantRole = 'host' | 'participant';
export type TrackingStatus = 'live' | 'paused' | 'unavailable' | 'offline' | 'left' | 'removed';
export type AlertType = 'sos' | 'lagging' | 'gps_lost' | 'joined' | 'left' | 'status';
export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';
export type MapTheme = 'dark' | 'light';
export type BatteryMode = 'accurate' | 'saver';

export interface RouteGeoJson {
  type: 'LineString';
  coordinates: [number, number][]; // [lng, lat]
  distance_m?: number;
  duration_s?: number;
}

export interface Trip {
  id: string;
  trip_code: string;
  trip_name: string;
  host_id: string;
  host_name: string;
  start_name: string | null;
  start_lat: number | null;
  start_lng: number | null;
  destination_name: string;
  destination_lat: number | null;
  destination_lng: number | null;
  status: TripStatus;
  route_geojson: RouteGeoJson | null;
  route_distance_m: number | null;
  estimated_duration_s: number | null;
  lag_threshold_m: number;
  total_distance_m: number;
  host_last_heartbeat?: string;
  started_at: string | null;
  paused_at: string | null;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TripLookupPreview {
  id: string;
  trip_code: string;
  trip_name: string;
  host_name: string;
  destination_name: string;
  status: TripStatus;
  participant_count: number;
  created_at: string;
}

export interface TripHistoryItem extends Trip {
  participant_count: number;
  my_role: ParticipantRole;
  my_status: TrackingStatus;
}

export interface Participant {
  id: string;
  trip_id: string;
  user_id: string;
  participant_name: string;
  bike_name: string;
  bike_number: number;
  marker_color: string;
  role: ParticipantRole;
  tracking_status: TrackingStatus;
  joined_at: string;
  last_seen_at: string;
}

export interface LiveLocation {
  id: string;
  participant_id: string;
  trip_id: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null; // m/s
  heading: number | null; // degrees 0-360
  distance_traveled_m: number;
  max_speed: number;
  updated_at: string;
}

export interface LocationHistoryPoint {
  participant_id: string;
  latitude: number;
  longitude: number;
  speed: number | null;
  heading: number | null;
  recorded_at: string;
}

export interface TripAlert {
  id: string;
  trip_id: string;
  participant_id: string | null;
  type: AlertType;
  message: string;
  latitude: number | null;
  longitude: number | null;
  acknowledged_by: string[];
  created_at: string;
}

export interface RiderSummary {
  participant_id: string;
  participant_name: string;
  bike_name: string;
  bike_number: number;
  marker_color: string;
  role: ParticipantRole;
  distance_traveled_m: number;
  max_speed_ms: number;
  avg_speed_ms: number;
  track_points: number;
}

export interface TripSummary {
  trip: Trip;
  duration_sec: number;
  total_distance_m: number;
  max_speed_ms: number;
  participant_count: number;
  sos_count: number;
  riders: RiderSummary[];
  tracks: LocationHistoryPoint[];
}

export type ComputedHealth = 'live' | 'delayed' | 'paused' | 'offline' | 'unavailable';

export interface RiderViewModel {
  participant: Participant;
  location: LiveLocation | null;
  health: ComputedHealth;
  distanceFromHostM: number | null;
  distanceFromMeM: number | null;
  secondsSinceUpdate: number | null;
  isLagging: boolean;
  hasActiveSos: boolean;
}

export interface AuthUser {
  id: string;
  display_name?: string | null;
  email?: string | null;
}

export interface PlaceSuggestion {
  display_name: string;
  short_name: string;
  lat: number;
  lng: number;
}

export interface SessionTrailPoint {
  participant_id: string;
  latitude: number;
  longitude: number;
  speed: number | null;
  recorded_at: string;
}

export interface SessionHistoryData {
  events: TripAlert[];
  trail: SessionTrailPoint[];
  leftParticipants: Participant[];
}

export interface SavedSession {
  tripId: string;
  tripCode: string;
  participantId: string;
}
