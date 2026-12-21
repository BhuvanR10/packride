import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';
import {
  db,
  BIKE_COLORS,
  generateTripCode,
  createSessionUser,
  getUserByToken,
  serializeTrip,
  serializeAlert,
  isTripMember,
  isTripHost,
  purgeTrip,
  haversineMeters,
} from './db.mjs';

const PORT = Number(process.env.PORT || 3001);
const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Track WebSocket clients per trip for O(k) targeted broadcasts (scales to 100+ riders/trip)
/** @type {Map<string, Set<{ ws: WebSocket, userId: string, participantId: string | null }>>} */
const tripRooms = new Map();

function broadcastToTrip(tripId, payload, excludeWs = null) {
  const room = tripRooms.get(tripId);
  if (!room || room.size === 0) return;
  const data = JSON.stringify(payload);
  for (const client of room) {
    if (client.ws !== excludeWs && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(data);
    }
  }
}

function nowIso() {
  return new Date().toISOString();
}

function extractBearer(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return null;
}

function requireAuth(req, res, next) {
  const token = extractBearer(req);
  const user = getUserByToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = user;
  next();
}

// ----------------------------------------------------------------------------
// Health Check
// ----------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    backend: process.env.VERCEL ? 'vercel-ephemeral-ws' : 'local-ephemeral-ws',
    environment: process.env.VERCEL_ENV || (process.env.VERCEL ? 'production' : 'local'),
    timestamp: nowIso(),
  });
});

// ----------------------------------------------------------------------------
// Safe Google Maps URL Resolver (strictly allowlisted Google hosts only)
// ----------------------------------------------------------------------------
function isAllowedGoogleMapsHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'maps.app.goo.gl' || h === 'goo.gl' || h === 'g.co') return true;
  if (/(^|\.)google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(h)) return true;
  return false;
}

function extractCoordsFromMapsUrl(rawUrl) {
  const decoded = (() => {
    try {
      return decodeURIComponent(rawUrl);
    } catch {
      return rawUrl;
    }
  })();

  const valid = (lat, lng) =>
    Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

  let name = null;
  const placeMatch = decoded.match(/\/maps\/place\/([^/@?]+)/i);
  if (placeMatch?.[1]) {
    name = placeMatch[1].replace(/\+/g, ' ').trim();
  } else {
    const searchMatch = decoded.match(/\/maps\/search\/([^/@?]+)/i);
    if (searchMatch?.[1] && !/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(searchMatch[1].trim())) {
      name = searchMatch[1].replace(/\+/g, ' ').trim();
    }
  }

  // 1) Most accurate pinned marker coordinates: !3d<lat>!4d<lng>
  const pinMatch = decoded.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (pinMatch) {
    const lat = Number(pinMatch[1]);
    const lng = Number(pinMatch[2]);
    if (valid(lat, lng)) return { lat, lng, name };
  }

  // 2) Viewport / place coordinates: /@lat,lng
  const atMatch = decoded.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
  if (atMatch) {
    const lat = Number(atMatch[1]);
    const lng = Number(atMatch[2]);
    if (valid(lat, lng)) return { lat, lng, name };
  }

  // 3) Query params: ?q=lat,lng  ?query=lat,lng  ?ll=lat,lng  ?destination=lat,lng  ?center=lat,lng
  try {
    const u = new URL(rawUrl);
    for (const key of ['q', 'query', 'll', 'destination', 'daddr', 'saddr', 'center']) {
      const val = u.searchParams.get(key);
      if (!val) continue;
      const m = val.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (m) {
        const lat = Number(m[1]);
        const lng = Number(m[2]);
        if (valid(lat, lng)) return { lat, lng, name };
      }
      if (!name && key === 'q' && !/^loc:/i.test(val)) {
        name = val.trim();
      }
    }
  } catch {
    // ignore URL parse error
  }

  // 4) /maps/search/lat,lng or /maps/dir/.../lat,lng
  const pathCoordMatch = decoded.match(/\/maps\/(?:search|dir)\/.*?(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/i);
  if (pathCoordMatch) {
    const lat = Number(pathCoordMatch[1]);
    const lng = Number(pathCoordMatch[2]);
    if (valid(lat, lng)) return { lat, lng, name };
  }

  return null;
}

app.post('/api/maps/resolve', requireAuth, async (req, res) => {
  const inputUrl = String(req.body?.url || '').trim();
  if (!inputUrl) return res.status(400).json({ error: 'URL is required.' });

  // Fast check for direct coordinates inside the pasted string
  const direct = extractCoordsFromMapsUrl(inputUrl);
  if (direct) {
    return res.json({ ...direct, resolved_url: inputUrl });
  }

  let currentUrl;
  try {
    const parsed = new URL(inputUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return res.status(400).json({ error: 'Only http/https Google Maps links are supported.' });
    }
    if (!isAllowedGoogleMapsHost(parsed.hostname)) {
      return res.status(400).json({ error: 'Please paste a valid Google Maps link (google.com/maps or maps.app.goo.gl).' });
    }
    currentUrl = parsed.toString();
  } catch {
    return res.status(400).json({ error: 'Invalid Google Maps URL.' });
  }

  try {
    for (let hop = 0; hop < 6; hop++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const resp = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; PackRideBot/1.0)',
          Accept: 'text/html',
        },
      });
      clearTimeout(timeout);

      const location = resp.headers.get('location');
      if (location) {
        const nextUrl = new URL(location, currentUrl).toString();
        const found = extractCoordsFromMapsUrl(nextUrl);
        if (found) {
          return res.json({ ...found, resolved_url: nextUrl });
        }
        const nextHost = new URL(nextUrl).hostname;
        if (!isAllowedGoogleMapsHost(nextHost)) {
          break;
        }
        currentUrl = nextUrl;
        continue;
      }

      // Some Google links embed coordinates inside meta refresh / canonical / og:url / JS redirect
      const html = (await resp.text()).slice(0, 60000);
      const foundInBody = extractCoordsFromMapsUrl(html);
      if (foundInBody) {
        return res.json({ ...foundInBody, resolved_url: currentUrl });
      }
      const centerMatch = html.match(/center=(-?\d+\.\d+)%2C(-?\d+\.\d+)/i);
      if (centerMatch) {
        const lat = Number(centerMatch[1]);
        const lng = Number(centerMatch[2]);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          return res.json({ lat, lng, name: null, resolved_url: currentUrl });
        }
      }
      break;
    }

    return res.status(422).json({
      error: 'Could not extract coordinates from that Google Maps link. Try copying the full URL from Google Maps with coordinates.',
    });
  } catch {
    return res.status(502).json({
      error: 'Could not resolve shortened Google Maps link. Try pasting the full browser URL from Google Maps.',
    });
  }
});

// ----------------------------------------------------------------------------
// Session / Auth (frictionless device identity for invite-link joining)
// ----------------------------------------------------------------------------
app.post('/api/auth/session', (req, res) => {
  const existingToken = extractBearer(req) || req.body?.token;
  if (existingToken) {
    const existing = getUserByToken(existingToken);
    if (existing) {
      return res.json({ user: existing, token: existingToken });
    }
  }
  const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim().slice(0, 80) : null;
  const created = createSessionUser(displayName || null);
  res.status(201).json({
    user: { id: created.id, display_name: created.displayName },
    token: created.token,
  });
});

// ----------------------------------------------------------------------------
// Trip Safe Lookup by Code (never exposes participant GPS locations!)
// ----------------------------------------------------------------------------
app.get('/api/trips/lookup/:code', (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'Trip code required' });

  const row = db
    .prepare(
      `SELECT t.id, t.trip_code, t.trip_name, t.host_name, t.destination_name, t.status, t.created_at,
        (SELECT COUNT(*) FROM participants p WHERE p.trip_id = t.id AND p.tracking_status NOT IN ('left', 'removed')) AS participant_count
       FROM trips t WHERE UPPER(t.trip_code) = ? LIMIT 1`
    )
    .get(code);

  if (!row) return res.status(404).json({ error: 'No trip found with that Trip ID.' });
  res.json(row);
});

// Default 10 minutes grace period so temporary Host network drops never kill an active trip.
const HOST_SESSION_TIMEOUT_MS = Number(process.env.HOST_SESSION_TIMEOUT_MS || 10 * 60 * 1000);

function touchHostHeartbeat(tripId, broadcast = false) {
  const now = nowIso();
  db.prepare('UPDATE trips SET host_last_heartbeat = ? WHERE id = ?').run(now, tripId);
  if (broadcast) {
    broadcastToTrip(tripId, { type: 'host:heartbeat', host_last_heartbeat: now });
  }
  return now;
}

function closeAndPurgeTrip(
  tripId,
  reason = 'ended',
  message = 'Trip ended by host. All temporary trip data and history have been cleared.'
) {
  broadcastToTrip(tripId, {
    type: 'trip:ended',
    tripId,
    reason,
    message,
  });

  const room = tripRooms.get(tripId);
  if (room) {
    for (const client of room) {
      try {
        client.ws.close(4000, reason === 'host_left' ? 'Host left trip' : 'Trip ended');
      } catch {
        // ignore close errors
      }
    }
    tripRooms.delete(tripId);
  }

  purgeTrip(tripId);
}

// ----------------------------------------------------------------------------
// Create Trip (Host)
// ----------------------------------------------------------------------------
app.post('/api/trips', requireAuth, (req, res) => {
  const tripName = String(req.body?.trip_name || '').trim().slice(0, 120);
  const hostName = String(req.body?.host_name || '').trim().slice(0, 80);
  const bikeName = String(req.body?.bike_name || 'Lead Bike').trim().slice(0, 80);
  const startName = typeof req.body?.start_name === 'string' && req.body.start_name.trim()
    ? req.body.start_name.trim().slice(0, 160)
    : null;
  const startLat = req.body?.start_lat !== null && req.body?.start_lat !== undefined && Number.isFinite(Number(req.body?.start_lat))
    ? Number(req.body.start_lat)
    : null;
  const startLng = req.body?.start_lng !== null && req.body?.start_lng !== undefined && Number.isFinite(Number(req.body?.start_lng))
    ? Number(req.body.start_lng)
    : null;
  const destinationName = String(req.body?.destination_name || '').trim().slice(0, 160);
  const destinationLat = req.body?.destination_lat !== null && req.body?.destination_lat !== undefined && Number.isFinite(Number(req.body?.destination_lat))
    ? Number(req.body.destination_lat)
    : null;
  const destinationLng = req.body?.destination_lng !== null && req.body?.destination_lng !== undefined && Number.isFinite(Number(req.body?.destination_lng))
    ? Number(req.body.destination_lng)
    : null;
  const lagThresholdM = Math.max(250, Math.min(50000, Number(req.body?.lag_threshold_m || 2000)));
  const routeGeoJson = req.body?.route_geojson ? JSON.stringify(req.body.route_geojson) : null;
  const routeDistanceM = req.body?.route_distance_m !== null && req.body?.route_distance_m !== undefined && Number.isFinite(Number(req.body?.route_distance_m))
    ? Math.max(0, Number(req.body.route_distance_m))
    : null;
  const estimatedDurationS = req.body?.estimated_duration_s !== null && req.body?.estimated_duration_s !== undefined && Number.isFinite(Number(req.body?.estimated_duration_s))
    ? Math.max(0, Number(req.body.estimated_duration_s))
    : null;

  if (tripName.length < 2) return res.status(400).json({ error: 'Trip name must be at least 2 characters.' });
  if (!hostName) return res.status(400).json({ error: 'Host name is required.' });
  if (!destinationName) return res.status(400).json({ error: 'Destination is required.' });

  const tripId = crypto.randomUUID();
  let tripCode = generateTripCode();
  for (let i = 0; i < 8; i++) {
    const exists = db.prepare('SELECT 1 FROM trips WHERE UPPER(trip_code) = ?').get(tripCode);
    if (!exists) break;
    tripCode = generateTripCode();
  }

  const now = nowIso();
  db.prepare(
    `INSERT INTO trips (
      id, trip_code, trip_name, host_id, host_name,
      start_name, start_lat, start_lng,
      destination_name, destination_lat, destination_lng,
      status, route_geojson, route_distance_m, estimated_duration_s,
      lag_threshold_m, total_distance_m, host_last_heartbeat, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, 0, ?, ?, ?)`
  ).run(
    tripId,
    tripCode,
    tripName,
    req.user.id,
    hostName,
    startName,
    startLat,
    startLng,
    destinationName,
    destinationLat,
    destinationLng,
    routeGeoJson,
    routeDistanceM,
    estimatedDurationS,
    lagThresholdM,
    now,
    now,
    now
  );

  const participantId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO participants (
      id, trip_id, user_id, participant_name, bike_name, bike_number,
      marker_color, role, tracking_status, joined_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?, 'host', 'unavailable', ?, ?)`
  ).run(participantId, tripId, req.user.id, hostName, bikeName, BIKE_COLORS[0], now, now);

  const alertId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO trip_alerts (id, trip_id, participant_id, type, message, acknowledged_by, created_at)
     VALUES (?, ?, ?, 'status', ?, '[]', ?)`
  ).run(alertId, tripId, participantId, `${hostName} created trip "${tripName}"`, now);

  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(hostName, req.user.id);

  const trip = serializeTrip(db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId));
  const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId);

  res.status(201).json({ trip, participant });
});

// ----------------------------------------------------------------------------
// Join Trip by Code
// ----------------------------------------------------------------------------
app.post('/api/trips/join', requireAuth, (req, res) => {
  const tripCode = String(req.body?.trip_code || '').trim().toUpperCase();
  const participantName = String(req.body?.participant_name || '').trim().slice(0, 80);
  const bikeName = String(req.body?.bike_name || '').trim().slice(0, 80);

  if (!tripCode) return res.status(400).json({ error: 'Trip ID is required.' });
  if (!participantName) return res.status(400).json({ error: 'Your name is required.' });
  if (!bikeName) return res.status(400).json({ error: 'Bike name or number is required.' });

  const tripRow = db.prepare('SELECT * FROM trips WHERE UPPER(trip_code) = ?').get(tripCode);
  if (!tripRow) return res.status(404).json({ error: 'No trip found with that Trip ID.' });

  // Check if user already joined this trip
  const existing = db
    .prepare('SELECT * FROM participants WHERE trip_id = ? AND user_id = ?')
    .get(tripRow.id, req.user.id);

  if (existing) {
    if (existing.tracking_status === 'removed') {
      return res.status(403).json({ error: 'You were removed from this trip by the host.' });
    }
    const now = nowIso();
    db.prepare(
      `UPDATE participants
       SET participant_name = ?, bike_name = ?,
           tracking_status = CASE WHEN tracking_status = 'left' THEN 'unavailable' ELSE tracking_status END,
           last_seen_at = ?
       WHERE id = ?`
    ).run(participantName, bikeName, now, existing.id);

    const updated = db.prepare('SELECT * FROM participants WHERE id = ?').get(existing.id);
    broadcastToTrip(tripRow.id, { type: 'participant:upsert', participant: updated });
    return res.json({ trip: serializeTrip(tripRow), participant: updated });
  }

  if (tripRow.status === 'ended') {
    return res.status(400).json({ error: 'This trip has already ended.' });
  }

  const maxRow = db.prepare('SELECT COALESCE(MAX(bike_number), 0) AS m FROM participants WHERE trip_id = ?').get(tripRow.id);
  const bikeNumber = Number(maxRow.m) + 1;
  const color = BIKE_COLORS[(bikeNumber - 1) % BIKE_COLORS.length];
  const participantId = crypto.randomUUID();
  const now = nowIso();

  db.prepare(
    `INSERT INTO participants (
      id, trip_id, user_id, participant_name, bike_name, bike_number,
      marker_color, role, tracking_status, joined_at, last_seen_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'participant', 'unavailable', ?, ?)`
  ).run(participantId, tripRow.id, req.user.id, participantName, bikeName, bikeNumber, color, now, now);

  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(participantName, req.user.id);

  const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId);
  const alertId = crypto.randomUUID();
  db.prepare(
    `INSERT INTO trip_alerts (id, trip_id, participant_id, type, message, acknowledged_by, created_at)
     VALUES (?, ?, ?, 'joined', ?, '[]', ?)`
  ).run(alertId, tripRow.id, participantId, `${participantName} (${bikeName}) joined the trip`, now);
  const alert = serializeAlert(db.prepare('SELECT * FROM trip_alerts WHERE id = ?').get(alertId));

  broadcastToTrip(tripRow.id, { type: 'participant:upsert', participant });
  broadcastToTrip(tripRow.id, { type: 'alert:new', alert });

  res.status(201).json({ trip: serializeTrip(tripRow), participant });
});

// ----------------------------------------------------------------------------
// Get full trip state (authorized members only)
// ----------------------------------------------------------------------------
app.get('/api/trips/:tripId', requireAuth, (req, res) => {
  const { tripId } = req.params;
  if (!isTripMember(tripId, req.user.id)) {
    return res.status(403).json({ error: 'Not authorized to view this trip.' });
  }
  const tripRow = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
  if (!tripRow) return res.status(404).json({ error: 'Trip not found.' });

  const participants = db
    .prepare('SELECT * FROM participants WHERE trip_id = ? ORDER BY bike_number ASC')
    .all(tripId);
  const locations = db.prepare('SELECT * FROM live_locations WHERE trip_id = ?').all(tripId);
  const alerts = db
    .prepare('SELECT * FROM trip_alerts WHERE trip_id = ? ORDER BY created_at DESC LIMIT 60')
    .all(tripId)
    .map(serializeAlert);

  res.json({
    trip: serializeTrip(tripRow),
    participants,
    locations,
    alerts,
  });
});

// ----------------------------------------------------------------------------
// Update trip (host only: ALL trip settings, start, destination, route, ETA)
// ----------------------------------------------------------------------------
app.patch('/api/trips/:tripId', requireAuth, (req, res) => {
  const { tripId } = req.params;
  if (!isTripHost(tripId, req.user.id)) {
    return res.status(403).json({ error: 'Only the host can modify trip settings or route configuration.' });
  }
  const tripRow = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
  if (!tripRow) return res.status(404).json({ error: 'Trip not found.' });

  const parseOptNum = (val, fallback) => {
    if (val === undefined) return fallback;
    if (val === null || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  };

  const now = nowIso();
  const nextTripName =
    typeof req.body?.trip_name === 'string' && req.body.trip_name.trim().length >= 2
      ? req.body.trip_name.trim().slice(0, 120)
      : tripRow.trip_name;

  const nextStatus = req.body?.status && ['waiting', 'active', 'paused', 'ended'].includes(req.body.status)
    ? req.body.status
    : tripRow.status;

  // Ending a trip completely terminates and purges all trip, participant, location, and alert data
  if (nextStatus === 'ended') {
    closeAndPurgeTrip(tripId);
    return res.json({ ended: true, purged: true, id: tripId });
  }

  let startedAt = tripRow.started_at;
  let pausedAt = tripRow.paused_at;

  if (nextStatus === 'active' && !startedAt) startedAt = now;
  if (nextStatus === 'active') pausedAt = null;
  if (nextStatus === 'paused') pausedAt = now;

  const startName =
    req.body?.start_name !== undefined
      ? (typeof req.body.start_name === 'string' && req.body.start_name.trim()
          ? req.body.start_name.trim().slice(0, 160)
          : null)
      : tripRow.start_name;
  const startLat = parseOptNum(req.body?.start_lat, tripRow.start_lat);
  const startLng = parseOptNum(req.body?.start_lng, tripRow.start_lng);

  const destName = typeof req.body?.destination_name === 'string' && req.body.destination_name.trim()
    ? req.body.destination_name.trim().slice(0, 160)
    : tripRow.destination_name;
  const destLat = parseOptNum(req.body?.destination_lat, tripRow.destination_lat);
  const destLng = parseOptNum(req.body?.destination_lng, tripRow.destination_lng);

  const routeGeoJson = req.body?.route_geojson !== undefined
    ? (req.body.route_geojson ? JSON.stringify(req.body.route_geojson) : null)
    : tripRow.route_geojson;
  const routeDistanceM = parseOptNum(req.body?.route_distance_m, tripRow.route_distance_m);
  const estimatedDurationS = parseOptNum(req.body?.estimated_duration_s, tripRow.estimated_duration_s);
  const totalDistanceM = req.body?.total_distance_m !== undefined && Number.isFinite(Number(req.body.total_distance_m))
    ? Math.max(0, Number(req.body.total_distance_m))
    : tripRow.total_distance_m;
  const lagThresholdM = req.body?.lag_threshold_m !== undefined
    ? Math.max(250, Math.min(50000, Number(req.body.lag_threshold_m)))
    : tripRow.lag_threshold_m;

  db.prepare(
    `UPDATE trips SET
      trip_name = ?, status = ?,
      start_name = ?, start_lat = ?, start_lng = ?,
      destination_name = ?, destination_lat = ?, destination_lng = ?,
      route_geojson = ?, route_distance_m = ?, estimated_duration_s = ?,
      total_distance_m = ?, lag_threshold_m = ?,
      started_at = ?, paused_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    nextTripName,
    nextStatus,
    startName,
    startLat,
    startLng,
    destName,
    destLat,
    destLng,
    routeGeoJson,
    routeDistanceM !== null ? Math.max(0, routeDistanceM) : null,
    estimatedDurationS !== null ? Math.max(0, estimatedDurationS) : null,
    totalDistanceM,
    lagThresholdM,
    startedAt,
    pausedAt,
    now,
    tripId
  );

  const configChanged =
    nextTripName !== tripRow.trip_name ||
    startName !== tripRow.start_name ||
    startLat !== tripRow.start_lat ||
    startLng !== tripRow.start_lng ||
    destName !== tripRow.destination_name ||
    destLat !== tripRow.destination_lat ||
    destLng !== tripRow.destination_lng ||
    routeDistanceM !== tripRow.route_distance_m ||
    estimatedDurationS !== tripRow.estimated_duration_s;

  if (nextStatus !== tripRow.status) {
    const labelMap = {
      active: 'Trip started — live tracking is ON',
      paused: 'Trip paused by host',
      ended: 'Trip ended by host — location sharing stopped',
      waiting: 'Trip moved to waiting lobby',
    };
    const alertId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO trip_alerts (id, trip_id, participant_id, type, message, acknowledged_by, created_at)
       VALUES (?, ?, NULL, 'status', ?, '[]', ?)`
    ).run(alertId, tripId, labelMap[nextStatus] || `Trip status: ${nextStatus}`, now);
    const alert = serializeAlert(db.prepare('SELECT * FROM trip_alerts WHERE id = ?').get(alertId));
    broadcastToTrip(tripId, { type: 'alert:new', alert });
  } else if (configChanged && req.body?.notify !== false) {
    const alertId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO trip_alerts (id, trip_id, participant_id, type, message, acknowledged_by, created_at)
       VALUES (?, ?, NULL, 'status', ?, '[]', ?)`
    ).run(alertId, tripId, `Host updated trip route/details: ${nextTripName} → ${destName}`, now);
    const alert = serializeAlert(db.prepare('SELECT * FROM trip_alerts WHERE id = ?').get(alertId));
    broadcastToTrip(tripId, { type: 'alert:new', alert });
  }

  const updated = serializeTrip(db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId));
  broadcastToTrip(tripId, { type: 'trip:update', trip: updated });

  res.json(updated);
});

// Explicit host-only DELETE endpoint to immediately end & purge an active trip
app.delete('/api/trips/:tripId', requireAuth, (req, res) => {
  const { tripId } = req.params;
  if (!isTripHost(tripId, req.user.id)) {
    return res.status(403).json({ error: 'Only the host can end this trip.' });
  }
  const tripRow = db.prepare('SELECT id FROM trips WHERE id = ?').get(tripId);
  if (!tripRow) return res.status(404).json({ error: 'Trip not found.' });
  closeAndPurgeTrip(tripId);
  res.json({ ended: true, purged: true, id: tripId });
});

  // Host-only heartbeat endpoint to keep the active session alive across temporary drops
  app.post('/api/trips/:tripId/heartbeat', requireAuth, (req, res) => {
    const { tripId } = req.params;
    const tripRow = db.prepare('SELECT id, host_id FROM trips WHERE id = ?').get(tripId);
    if (!tripRow) {
      return res.status(410).json({ error: 'Trip session has ended.', stop: true });
    }
    if (tripRow.host_id !== req.user.id) {
      return res.status(403).json({ error: 'Only the host can send session heartbeats.' });
    }
    const ts = touchHostHeartbeat(tripId, true);
    res.json({ ok: true, host_last_heartbeat: ts });
  });

  // Temporary active-session-only history (events + sampled route trail while Host session exists)
  app.get('/api/trips/:tripId/session-history', requireAuth, (req, res) => {
    const { tripId } = req.params;
    const tripRow = db.prepare('SELECT id FROM trips WHERE id = ?').get(tripId);
    if (!tripRow) {
      return res.status(404).json({ error: 'Trip session has ended and its temporary history was cleared.' });
    }
    if (!isTripMember(tripId, req.user.id)) {
      return res.status(403).json({ error: 'Not authorized to view this trip.' });
    }
    const events = db
      .prepare('SELECT * FROM trip_alerts WHERE trip_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(tripId)
      .map(serializeAlert);
    const trail = db
      .prepare(
        'SELECT participant_id, latitude, longitude, speed, recorded_at FROM session_history WHERE trip_id = ? ORDER BY recorded_at ASC LIMIT 4000'
      )
      .all(tripId);
    const leftParticipants = db
      .prepare("SELECT * FROM participants WHERE trip_id = ? AND tracking_status = 'left' ORDER BY last_seen_at DESC")
      .all(tripId);
    res.json({ events, trail, leftParticipants });
  });

// ----------------------------------------------------------------------------
// Update participant status (self or host)
// ----------------------------------------------------------------------------
app.patch('/api/trips/:tripId/participants/:participantId', requireAuth, (req, res) => {
  const { tripId, participantId } = req.params;
  const part = db
    .prepare('SELECT * FROM participants WHERE id = ? AND trip_id = ?')
    .get(participantId, tripId);
  if (!part) return res.status(404).json({ error: 'Participant not found.' });

  const isSelf = part.user_id === req.user.id;
  const host = isTripHost(tripId, req.user.id);
  if (!isSelf && !host) {
    return res.status(403).json({ error: 'Not authorized to update this participant.' });
  }

  const allowedStatuses = ['live', 'paused', 'unavailable', 'offline', 'left', 'removed'];
  const nextStatus = allowedStatuses.includes(req.body?.tracking_status)
    ? req.body.tracking_status
    : part.tracking_status;

  if (nextStatus === 'removed' && !host) {
    return res.status(403).json({ error: 'Only the host can remove participants.' });
  }

  // CRITICAL: If the Host leaves the trip, immediately close & purge the entire trip for everyone!
  if (nextStatus === 'left' && part.role === 'host') {
    closeAndPurgeTrip(
      tripId,
      'host_left',
      `Host (${part.participant_name}) left the trip. The session has been closed and all temporary trip history cleared.`
    );
    return res.json({ ...part, tracking_status: 'left', trip_closed: true });
  }

  const now = nowIso();
  if (host) touchHostHeartbeat(tripId, false);
  db.prepare('UPDATE participants SET tracking_status = ?, last_seen_at = ? WHERE id = ?').run(
    nextStatus,
    now,
    participantId
  );

  const updated = db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId);
  broadcastToTrip(tripId, { type: 'participant:upsert', participant: updated });

  if ((nextStatus === 'left' || nextStatus === 'removed') && part.tracking_status !== nextStatus) {
    const msg =
      nextStatus === 'removed'
        ? `${part.participant_name} (${part.bike_name}) was removed by the host`
        : `${part.participant_name} (${part.bike_name}) left the trip`;
    const alertId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO trip_alerts (id, trip_id, participant_id, type, message, acknowledged_by, created_at)
       VALUES (?, ?, ?, 'left', ?, '[]', ?)`
    ).run(alertId, tripId, participantId, msg, now);
    const alert = serializeAlert(db.prepare('SELECT * FROM trip_alerts WHERE id = ?').get(alertId));
    broadcastToTrip(tripId, { type: 'alert:new', alert });
  }

  res.json(updated);
});

// ----------------------------------------------------------------------------
// Upsert GPS location (participant self only, persisted & broadcast)
// ----------------------------------------------------------------------------
function handleLocationUpdate(userId, tripId, payload, excludeWs = null) {
  const { participant_id, latitude, longitude, accuracy, speed, heading, record_history } = payload || {};
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return { error: 'Invalid latitude' };
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) return { error: 'Invalid longitude' };

  const part = db
    .prepare(
      `SELECT p.*, t.status AS trip_status, t.total_distance_m AS trip_distance
       FROM participants p
       JOIN trips t ON t.id = p.trip_id
       WHERE p.id = ? AND p.trip_id = ? AND p.user_id = ?`
    )
    .get(participant_id, tripId, userId);

  if (!part) return { error: 'Unauthorized location update', status: 403 };
  if (part.trip_status === 'ended' || part.tracking_status === 'left' || part.tracking_status === 'removed') {
    return { error: 'Location sharing stopped for this trip', status: 400 };
  }

  const now = nowIso();
  const prev = db.prepare('SELECT * FROM live_locations WHERE participant_id = ?').get(participant_id);
  let distTraveled = prev ? Number(prev.distance_traveled_m || 0) : 0;
  let maxSpeed = prev ? Number(prev.max_speed || 0) : 0;
  const cleanSpeed = Number.isFinite(Number(speed)) && Number(speed) >= 0 ? Number(speed) : null;
  const cleanHeading =
    Number.isFinite(Number(heading)) && Number(heading) >= 0 && Number(heading) <= 360 ? Number(heading) : null;
  const cleanAccuracy = Number.isFinite(Number(accuracy)) ? Number(accuracy) : null;

  if (prev && part.trip_status !== 'paused') {
    const step = haversineMeters(prev.latitude, prev.longitude, lat, lng);
    const dtSec = Math.max(0.5, (Date.now() - new Date(prev.updated_at).getTime()) / 1000);
    // Reject GPS noise (< 4m) and impossible teleports (> 75 m/s ~ 270 km/h)
    if (step >= 4 && step / dtSec <= 75) {
      distTraveled += step;
    }
  }
  if (cleanSpeed !== null && cleanSpeed > maxSpeed && cleanSpeed <= 75) {
    maxSpeed = cleanSpeed;
  }

  const locId = prev ? prev.id : crypto.randomUUID();
  db.prepare(
    `INSERT INTO live_locations (
      id, participant_id, trip_id, latitude, longitude, accuracy, speed, heading,
      distance_traveled_m, max_speed, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(participant_id) DO UPDATE SET
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      accuracy = excluded.accuracy,
      speed = excluded.speed,
      heading = excluded.heading,
      distance_traveled_m = excluded.distance_traveled_m,
      max_speed = excluded.max_speed,
      updated_at = excluded.updated_at`
  ).run(locId, participant_id, tripId, lat, lng, cleanAccuracy, cleanSpeed, cleanHeading, distTraveled, maxSpeed, now);

  // Update participant live status & last_seen_at
  const statusChanged = part.tracking_status !== 'live';
  db.prepare("UPDATE participants SET tracking_status = 'live', last_seen_at = ? WHERE id = ?").run(now, participant_id);

  // Keep trip's total_distance_m aligned with max rider distance (or host distance)
  if (part.role === 'host') {
    touchHostHeartbeat(tripId, false);
  }
  if (part.role === 'host' || distTraveled > Number(part.trip_distance || 0)) {
    const newTotal = Math.max(Number(part.trip_distance || 0), distTraveled);
    db.prepare('UPDATE trips SET total_distance_m = ?, updated_at = ? WHERE id = ?').run(newTotal, now, tripId);
  }

  // Record sampled temporary breadcrumb in memory (purged automatically when Host ends/leaves)
  const lastHist = db
    .prepare('SELECT latitude, longitude, recorded_at FROM session_history WHERE participant_id = ? ORDER BY id DESC LIMIT 1')
    .get(participant_id);
  const shouldInsert =
    !lastHist ||
    haversineMeters(lastHist.latitude, lastHist.longitude, lat, lng) >= 30 ||
    Date.now() - new Date(lastHist.recorded_at).getTime() >= 25000;
  if (shouldInsert) {
    db.prepare(
      'INSERT INTO session_history (trip_id, participant_id, latitude, longitude, speed, recorded_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tripId, participant_id, lat, lng, cleanSpeed, now);
  }

  const savedLoc = db.prepare('SELECT * FROM live_locations WHERE participant_id = ?').get(participant_id);
  broadcastToTrip(tripId, { type: 'location:update', location: savedLoc }, excludeWs);

  if (statusChanged) {
    const updatedPart = db.prepare('SELECT * FROM participants WHERE id = ?').get(participant_id);
    broadcastToTrip(tripId, { type: 'participant:upsert', participant: updatedPart });
  }

  return { location: savedLoc };
}

app.post('/api/trips/:tripId/location', requireAuth, (req, res) => {
  const tripExists = db.prepare('SELECT id FROM trips WHERE id = ?').get(req.params.tripId);
  if (!tripExists) {
    // Signal native Android Foreground Location Service to stop cleanly and remove its notification
    return res.status(410).json({ error: 'Trip has ended and was cleared.', stop: true });
  }
  const result = handleLocationUpdate(req.user.id, req.params.tripId, req.body);
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json(result.location);
});

// ----------------------------------------------------------------------------
// Alerts (SOS, lagging, GPS lost)
// ----------------------------------------------------------------------------
app.post('/api/trips/:tripId/alerts', requireAuth, (req, res) => {
  const { tripId } = req.params;
  if (!isTripMember(tripId, req.user.id)) {
    return res.status(403).json({ error: 'Not authorized.' });
  }
  const type = ['sos', 'lagging', 'gps_lost', 'joined', 'left', 'status'].includes(req.body?.type)
    ? req.body.type
    : 'status';
  const message = String(req.body?.message || '').trim().slice(0, 280);
  if (!message) return res.status(400).json({ error: 'Alert message required.' });

  const participantId = req.body?.participant_id || null;
  const lat = Number.isFinite(Number(req.body?.latitude)) ? Number(req.body.latitude) : null;
  const lng = Number.isFinite(Number(req.body?.longitude)) ? Number(req.body.longitude) : null;
  const alertId = crypto.randomUUID();
  const now = nowIso();

  db.prepare(
    `INSERT INTO trip_alerts (id, trip_id, participant_id, type, message, latitude, longitude, acknowledged_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?)`
  ).run(alertId, tripId, participantId, type, message, lat, lng, now);

  const alert = serializeAlert(db.prepare('SELECT * FROM trip_alerts WHERE id = ?').get(alertId));
  broadcastToTrip(tripId, { type: 'alert:new', alert });
  res.status(201).json(alert);
});

app.post('/api/trips/:tripId/alerts/:alertId/ack', requireAuth, (req, res) => {
  const { tripId, alertId } = req.params;
  if (!isTripMember(tripId, req.user.id)) {
    return res.status(403).json({ error: 'Not authorized.' });
  }
  const row = db.prepare('SELECT * FROM trip_alerts WHERE id = ? AND trip_id = ?').get(alertId, tripId);
  if (!row) return res.status(404).json({ error: 'Alert not found.' });

  let acks = [];
  try {
    acks = JSON.parse(row.acknowledged_by || '[]');
  } catch {
    acks = [];
  }
  if (!acks.includes(req.user.id)) {
    acks.push(req.user.id);
    db.prepare('UPDATE trip_alerts SET acknowledged_by = ? WHERE id = ?').run(JSON.stringify(acks), alertId);
  }
  const updated = serializeAlert(db.prepare('SELECT * FROM trip_alerts WHERE id = ?').get(alertId));
  broadcastToTrip(tripId, { type: 'alert:update', alert: updated });
  res.json(updated);
});

// ----------------------------------------------------------------------------
// Production JSON Error Handler (avoids leaking stack traces)
// ----------------------------------------------------------------------------
app.use((err, req, res, _next) => {
  console.error('[PackRide API Error]', req.method, req.path, err?.message || err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Internal server error' });
});

// ----------------------------------------------------------------------------
// Serve static production build when running standalone (Vercel CDN serves dist/)
// ----------------------------------------------------------------------------
const distDir = path.resolve(process.cwd(), 'dist');
if (!process.env.VERCEL && fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'API route not found' });
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// ----------------------------------------------------------------------------
// HTTP + WebSocket Server
// ----------------------------------------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
  const tripId = url.searchParams.get('tripId');
  const token = url.searchParams.get('token');
  const user = getUserByToken(token);

  if (!user || !tripId || !isTripMember(tripId, user.id)) {
    ws.close(4001, 'Unauthorized');
    return;
  }

  const part = db
    .prepare('SELECT id FROM participants WHERE trip_id = ? AND user_id = ?')
    .get(tripId, user.id);

  const client = { ws, userId: user.id, participantId: part?.id || null };
  if (!tripRooms.has(tripId)) tripRooms.set(tripId, new Set());
  tripRooms.get(tripId).add(client);

  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  const isHostSocket = isTripHost(tripId, user.id);
  if (isHostSocket) {
    touchHostHeartbeat(tripId, true);
  }

  ws.send(JSON.stringify({ type: 'connected', tripId, timestamp: nowIso() }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'ping') {
        if (isHostSocket) touchHostHeartbeat(tripId, false);
        ws.send(JSON.stringify({ type: 'pong', ts: msg.ts }));
        return;
      }
      if (msg.type === 'location:send' && msg.payload) {
        const res = handleLocationUpdate(user.id, tripId, msg.payload, ws);
        if (res.location) {
          ws.send(JSON.stringify({ type: 'location:ack', location: res.location }));
        }
      }
    } catch {
      // Ignore malformed client frame
    }
  });

  ws.on('close', () => {
    const room = tripRooms.get(tripId);
    if (room) {
      room.delete(client);
      if (room.size === 0) tripRooms.delete(tripId);
    }
  });
});

// Keepalive heartbeat detects dead mobile connections promptly
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      return ws.terminate();
    }
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);

// Automatic cleanup: purge trips only after Host heartbeat has definitively timed out
// (10 min grace period prevents temporary network drops from closing an active ride).
const ttlSweep = setInterval(() => {
  const cutoff = new Date(Date.now() - HOST_SESSION_TIMEOUT_MS).toISOString();
  const stale = db.prepare('SELECT id, host_name FROM trips WHERE host_last_heartbeat < ?').all(cutoff);
  for (const row of stale) {
    closeAndPurgeTrip(
      row.id,
      'host_timeout',
      `Host (${row.host_name}) session timed out. Temporary trip data and history have been cleared.`
    );
  }
}, 30 * 1000);

wss.on('close', () => {
  clearInterval(heartbeat);
  clearInterval(ttlSweep);
});

if (!process.env.VERCEL) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[PackRide Server] HTTP + WebSocket listening on http://0.0.0.0:${PORT}`);
  });
}

export { app, server };
export default server;
