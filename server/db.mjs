import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

/**
 * Ephemeral in-memory SQLite database.
 * PackRide only manages currently active temporary group trips:
 * - No trip history or previous trip records
 * - No persistent location_history breadcrumbs
 * - Everything related to a trip is purged immediately when the Host ends it
 */
export const db = new DatabaseSync(':memory:');

db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE users (
    id           TEXT PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    display_name TEXT,
    email        TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE trips (
    id                   TEXT PRIMARY KEY,
    trip_code            TEXT NOT NULL UNIQUE,
    trip_name            TEXT NOT NULL,
    host_id              TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    host_name            TEXT NOT NULL,
    start_name           TEXT,
    start_lat            REAL,
    start_lng            REAL,
    destination_name     TEXT NOT NULL,
    destination_lat      REAL,
    destination_lng      REAL,
    status               TEXT NOT NULL DEFAULT 'waiting'
                         CHECK (status IN ('waiting', 'active', 'paused')),
    route_geojson        TEXT,
    route_distance_m     REAL,
    estimated_duration_s REAL,
    lag_threshold_m      INTEGER NOT NULL DEFAULT 2000,
    total_distance_m     REAL NOT NULL DEFAULT 0,
    host_last_heartbeat  TEXT NOT NULL,
    started_at           TEXT,
    paused_at            TEXT,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
  );

  CREATE TABLE participants (
    id                TEXT PRIMARY KEY,
    trip_id           TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    participant_name  TEXT NOT NULL,
    bike_name         TEXT NOT NULL,
    bike_number       INTEGER NOT NULL DEFAULT 1,
    marker_color      TEXT NOT NULL DEFAULT '#F97316',
    role              TEXT NOT NULL DEFAULT 'participant'
                      CHECK (role IN ('host', 'participant')),
    tracking_status   TEXT NOT NULL DEFAULT 'unavailable'
                      CHECK (tracking_status IN ('live', 'paused', 'unavailable', 'offline', 'left', 'removed')),
    joined_at         TEXT NOT NULL,
    last_seen_at      TEXT NOT NULL,
    UNIQUE (trip_id, user_id)
  );

  CREATE TABLE live_locations (
    id                  TEXT PRIMARY KEY,
    participant_id      TEXT NOT NULL UNIQUE REFERENCES participants(id) ON DELETE CASCADE,
    trip_id             TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    latitude            REAL NOT NULL,
    longitude           REAL NOT NULL,
    accuracy            REAL,
    speed               REAL,
    heading             REAL,
    distance_traveled_m REAL NOT NULL DEFAULT 0,
    max_speed           REAL NOT NULL DEFAULT 0,
    updated_at          TEXT NOT NULL
  );

  CREATE TABLE trip_alerts (
    id              TEXT PRIMARY KEY,
    trip_id         TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    participant_id  TEXT REFERENCES participants(id) ON DELETE SET NULL,
    type            TEXT NOT NULL CHECK (type IN ('sos', 'lagging', 'gps_lost', 'joined', 'left', 'status')),
    message         TEXT NOT NULL,
    latitude        REAL,
    longitude       REAL,
    acknowledged_by TEXT NOT NULL DEFAULT '[]',
    created_at      TEXT NOT NULL
  );

  -- Temporary active-trip-only route history.
  -- Exists solely in memory while the Host's session is active; purged on End / Host Leave / Host Timeout.
  CREATE TABLE session_history (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id         TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    participant_id  TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    latitude        REAL NOT NULL,
    longitude       REAL NOT NULL,
    speed           REAL,
    recorded_at     TEXT NOT NULL
  );

  CREATE INDEX idx_trips_code ON trips (UPPER(trip_code));
  CREATE INDEX idx_participants_trip ON participants (trip_id);
  CREATE INDEX idx_participants_user ON participants (user_id);
  CREATE INDEX idx_live_locations_trip ON live_locations (trip_id, updated_at DESC);
  CREATE INDEX idx_trip_alerts_trip_time ON trip_alerts (trip_id, created_at DESC);
  CREATE INDEX idx_session_history_trip_time ON session_history (trip_id, recorded_at ASC);
`);

export const BIKE_COLORS = [
  '#F97316', // Signal Orange (Host)
  '#06B6D4', // Cyan
  '#10B981', // Emerald
  '#8B5CF6', // Violet
  '#EC4899', // Pink
  '#EAB308', // Amber Gold
  '#3B82F6', // Royal Blue
  '#14B8A6', // Teal
  '#F43F5E', // Rose
  '#84CC16', // Lime
  '#A855F7', // Purple
  '#0EA5E9', // Sky
];

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateTripCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  const bytes = crypto.randomBytes(4);
  for (let i = 0; i < 4; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `RIDE-${suffix}`;
}

export function createSessionUser(displayName = null) {
  const id = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  db.prepare(
    'INSERT INTO users (id, token_hash, display_name) VALUES (?, ?, ?)'
  ).run(id, tokenHash, displayName);
  return { id, token, displayName };
}

export function getUserByToken(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  return db.prepare('SELECT id, display_name, email, created_at FROM users WHERE token_hash = ?').get(tokenHash) || null;
}

export function serializeTrip(row) {
  if (!row) return null;
  let routeGeoJson = null;
  if (row.route_geojson) {
    try {
      routeGeoJson = JSON.parse(row.route_geojson);
    } catch {
      routeGeoJson = null;
    }
  }
  return {
    id: row.id,
    trip_code: row.trip_code,
    trip_name: row.trip_name,
    host_id: row.host_id,
    host_name: row.host_name,
    start_name: row.start_name ?? null,
    start_lat: row.start_lat ?? null,
    start_lng: row.start_lng ?? null,
    destination_name: row.destination_name,
    destination_lat: row.destination_lat,
    destination_lng: row.destination_lng,
    status: row.status,
    route_geojson: routeGeoJson,
    route_distance_m: row.route_distance_m ?? null,
    estimated_duration_s: row.estimated_duration_s ?? null,
    lag_threshold_m: row.lag_threshold_m,
    total_distance_m: row.total_distance_m,
    host_last_heartbeat: row.host_last_heartbeat,
    started_at: row.started_at,
    paused_at: row.paused_at,
    ended_at: null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeAlert(row) {
  if (!row) return null;
  let acknowledgedBy = [];
  try {
    acknowledgedBy = JSON.parse(row.acknowledged_by || '[]');
  } catch {
    acknowledgedBy = [];
  }
  return {
    id: row.id,
    trip_id: row.trip_id,
    participant_id: row.participant_id,
    type: row.type,
    message: row.message,
    latitude: row.latitude,
    longitude: row.longitude,
    acknowledged_by: acknowledgedBy,
    created_at: row.created_at,
  };
}

export function isTripMember(tripId, userId) {
  const host = db.prepare('SELECT 1 FROM trips WHERE id = ? AND host_id = ?').get(tripId, userId);
  if (host) return true;
  const part = db
    .prepare("SELECT 1 FROM participants WHERE trip_id = ? AND user_id = ? AND tracking_status != 'removed'")
    .get(tripId, userId);
  return Boolean(part);
}

export function isTripHost(tripId, userId) {
  return Boolean(db.prepare('SELECT 1 FROM trips WHERE id = ? AND host_id = ?').get(tripId, userId));
}

/**
 * Completely purge a trip and all associated participants, live GPS rows, and alerts.
 */
export function purgeTrip(tripId) {
  db.prepare('DELETE FROM session_history WHERE trip_id = ?').run(tripId);
  db.prepare('DELETE FROM trip_alerts WHERE trip_id = ?').run(tripId);
  db.prepare('DELETE FROM live_locations WHERE trip_id = ?').run(tripId);
  db.prepare('DELETE FROM participants WHERE trip_id = ?').run(tripId);
  db.prepare('DELETE FROM trips WHERE id = ?').run(tripId);
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
