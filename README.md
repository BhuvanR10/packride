# PackRide — Real-Time Group Bike Trip Tracker

A modern, mobile-first web application built for groups of friends travelling together on multiple motorcycles to track each other's live GPS locations on one shared interactive map.

## Highlights

- **Shared Live Map (Leaflet + OpenStreetMap / CARTO)**: Full-screen map with Dark & Light map themes, distinct coloured bike markers, directional heading arrows, pulsing live rings, participant name pills, zoom-aware clustering for 50–100+ bikes, and smooth `requestAnimationFrame` marker gliding.
- **Role-Based Trip Flow**: Host creates a trip, gets a unique `RIDE-XXXX` Trip ID and shareable WhatsApp/invite link, starts/pauses/ends the trip, and manages participants. Friends join in seconds via link — no complicated registration.
- **Dual Real Backends (Zero Dummy Data)**:
  1. **Supabase (Recommended for Production)** — PostgreSQL, Row Level Security (RLS), Anonymous Auth, Realtime Broadcast (low-latency GPS fan-out for 50–100+ riders), and Postgres Changes. Activated automatically when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are set.
  2. **Bundled Node.js + WebSocket + SQLite Server (Zero-Config Out-of-the-Box)** — Real SQLite persistence (`node:sqlite`), bearer-token session auth, strict per-trip authorization, and real WebSocket sync across tabs/devices. Activated automatically when Supabase env vars are not set.
- **Battery & Data Optimization**: Adaptive GPS emission (distance/heading/time throttling), Eco Saver mode, spike filtering, Screen Wake Lock toggle, and sampled route breadcrumb recording.
- **Safety & Pack Intelligence**: Nearest & farthest rider from host, interactive distance-between-any-two-bikes line on the map, fall-behind alerts, GPS connectivity loss detection, Emergency SOS alert with live GPS pin & audio chime, post-trip summary with track replay, and trip history.

## Quick Start (Zero-Config Local Server + Vite)

```bash
npm install
npm run dev
```

- Frontend runs on `http://localhost:5173` (proxying `/api` and `/ws` to port `3001`).
- Backend runs on `http://localhost:3001` with real SQLite storage at `./data/packride.sqlite`.

To run the production build from a single server:

```bash
npm run build
npm start
```

> **Mobile GPS Note:** Browsers require **HTTPS** (or `localhost`) to access the Geolocation API. For real on-road phone testing across multiple bikes, deploy with HTTPS (or use Supabase + Vercel/Netlify/Render/ngrok).

## Supabase Setup (Production)

1. Create a project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** and execute [`supabase/migrations/001_initial_schema.sql`](./supabase/migrations/001_initial_schema.sql).
   - Creates `trips`, `participants`, `live_locations`, `location_history`, and `trip_alerts` with indexes and strict RLS policies.
   - Enables the `lookup_trip_by_code` RPC so invite previews never leak private GPS coordinates.
   - Enables Realtime publication on trip tables.
3. In **Authentication → Providers**, enable **Anonymous Sign-Ins** (for frictionless invite-link joining).
4. Copy `.env.example` to `.env` and set:
   ```env
   VITE_SUPABASE_URL=https://your-project.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-key
   ```
5. Run `npm run dev:client` (or deploy `dist/` to any static host).

## Database & Security

- **Explicit GPS permission** is required before location sharing starts.
- **Clear sharing status** pill is always visible (`LIVE GPS SHARING ON` / `GPS SHARING PAUSED` / `TRACKING STOPPED`).
- **Authorized-only reads**: Both Supabase RLS and the local server enforce membership checks on every read/write/WebSocket connection.
- **Automatic stop**: Location tracking halts immediately when a rider pauses sharing, leaves the trip, is removed by the host, or when the host ends the trip.

## Architecture

```
src/
  types/            Shared TypeScript domain models
  lib/              Haversine/bearing math, OSRM routing, Nominatim geocoding, colors, chimes
  services/         Unified BackendAdapter + SupabaseAdapter + LocalAdapter
  hooks/            useGpsTracker, useWakeLock, useTripSession
  components/       LiveMap, RiderInfoCard, TripDashboardPanel, TripModals, LandingView, TripWorkspace
server/
  db.mjs            SQLite schema, helpers, auth hashing (Node 24 built-in node:sqlite)
  index.mjs         Express REST API + authenticated WebSocket hub + static SPA serving
  dev.mjs           Starts API/WS server + Vite dev server together
supabase/
  migrations/       PostgreSQL schema, indexes, RPCs, Realtime, and strict RLS
```
