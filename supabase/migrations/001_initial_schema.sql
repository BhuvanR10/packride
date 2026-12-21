-- ============================================================================
-- PackRide: Ephemeral Real-Time Group Bike Trip Schema (PostgreSQL / Supabase)
-- ============================================================================
-- Features:
--   * Active-trip-only tables: trips, participants, live_locations, trip_alerts
--   * NO trip history table and NO location_history breadcrumbs
--   * Host-only end_and_purge_trip() RPC deletes all trip data immediately on End Trip
--   * Strict Row Level Security (RLS) preventing unauthorized location access
--
-- Prerequisites in Supabase Dashboard:
--   1. Authentication -> Providers -> Anonymous Sign-Ins: ENABLED
--   2. (Optional) Email/Magic Link enabled for persistent host trip history
-- ============================================================================

create extension if not exists "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. Tables
-- ----------------------------------------------------------------------------

create table if not exists public.trips (
  id                uuid primary key default gen_random_uuid(),
  trip_code         text not null unique,
  trip_name         text not null check (char_length(trip_name) between 2 and 120),
  host_id              uuid not null references auth.users(id) on delete cascade,
  host_name            text not null,
  start_name           text,
  start_lat            double precision,
  start_lng            double precision,
  destination_name     text not null,
  destination_lat      double precision,
  destination_lng      double precision,
  status               text not null default 'waiting'
                       check (status in ('waiting', 'active', 'paused', 'ended')),
  route_geojson        jsonb,
  route_distance_m     double precision,
  estimated_duration_s double precision,
  lag_threshold_m      integer not null default 2000 check (lag_threshold_m between 250 and 50000),
  total_distance_m     double precision not null default 0,
  started_at        timestamptz,
  paused_at         timestamptz,
  ended_at          timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.participants (
  id                uuid primary key default gen_random_uuid(),
  trip_id           uuid not null references public.trips(id) on delete cascade,
  user_id           uuid not null references auth.users(id) on delete cascade,
  participant_name  text not null check (char_length(participant_name) between 1 and 80),
  bike_name         text not null check (char_length(bike_name) between 1 and 80),
  bike_number       integer not null default 1,
  marker_color      text not null default '#F97316',
  role              text not null default 'participant'
                    check (role in ('host', 'participant')),
  tracking_status   text not null default 'unavailable'
                    check (tracking_status in ('live', 'paused', 'unavailable', 'offline', 'left', 'removed')),
  joined_at         timestamptz not null default now(),
  last_seen_at      timestamptz not null default now(),
  unique (trip_id, user_id)
);

create table if not exists public.live_locations (
  id                  uuid primary key default gen_random_uuid(),
  participant_id      uuid not null unique references public.participants(id) on delete cascade,
  trip_id             uuid not null references public.trips(id) on delete cascade,
  latitude            double precision not null check (latitude between -90 and 90),
  longitude           double precision not null check (longitude between -180 and 180),
  accuracy            real,
  speed               real check (speed is null or speed >= 0),
  heading             real check (heading is null or (heading >= 0 and heading <= 360)),
  distance_traveled_m double precision not null default 0,
  max_speed           real not null default 0,
  updated_at          timestamptz not null default now()
);

create table if not exists public.trip_alerts (
  id              uuid primary key default gen_random_uuid(),
  trip_id         uuid not null references public.trips(id) on delete cascade,
  participant_id  uuid references public.participants(id) on delete set null,
  type            text not null check (type in ('sos', 'lagging', 'gps_lost', 'joined', 'left', 'status')),
  message         text not null,
  latitude        double precision,
  longitude       double precision,
  acknowledged_by uuid[] not null default '{}',
  created_at      timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 2. Indexes (Optimized for 50-100+ participants per trip)
-- ----------------------------------------------------------------------------

create index if not exists idx_trips_code on public.trips (upper(trip_code));
create index if not exists idx_trips_host_created on public.trips (host_id, created_at desc);

create index if not exists idx_participants_trip on public.participants (trip_id);
create index if not exists idx_participants_user on public.participants (user_id);
create index if not exists idx_participants_trip_status on public.participants (trip_id, tracking_status);

create index if not exists idx_live_locations_trip on public.live_locations (trip_id, updated_at desc);
create index if not exists idx_live_locations_participant on public.live_locations (participant_id);

create index if not exists idx_trip_alerts_trip_time on public.trip_alerts (trip_id, created_at desc);

-- Safe idempotent migrations for existing databases
alter table public.trips add column if not exists start_name text;
alter table public.trips add column if not exists start_lat double precision;
alter table public.trips add column if not exists start_lng double precision;
alter table public.trips add column if not exists route_distance_m double precision;
alter table public.trips add column if not exists estimated_duration_s double precision;

-- ----------------------------------------------------------------------------
-- 3. Automatic updated_at & Permission Guard triggers
-- ----------------------------------------------------------------------------

create or replace function public.enforce_participant_permissions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Only the trip host may change role, bike_number, marker_color, or remove a participant
  if not public.is_trip_host(old.trip_id) then
    if new.trip_id <> old.trip_id
       or new.user_id <> old.user_id
       or new.role <> old.role
       or new.bike_number <> old.bike_number
       or new.marker_color <> old.marker_color
       or new.participant_name <> old.participant_name
       or new.bike_name <> old.bike_name
       or new.tracking_status = 'removed' then
      raise exception 'Receivers can only update their own tracking status.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_participant_permissions on public.participants;
create trigger trg_enforce_participant_permissions
  before update on public.participants
  for each row execute function public.enforce_participant_permissions();

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_trips_updated_at on public.trips;
create trigger trg_trips_updated_at
  before update on public.trips
  for each row execute function public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Security Helper Functions (SECURITY DEFINER for clean RLS checks)
-- ----------------------------------------------------------------------------

create or replace function public.is_trip_member(p_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.trips t
    where t.id = p_trip_id and t.host_id = auth.uid()
  ) or exists (
    select 1
    from public.participants p
    where p.trip_id = p_trip_id
      and p.user_id = auth.uid()
      and p.tracking_status not in ('removed')
  );
$$;

create or replace function public.is_trip_host(p_trip_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.trips t
    where t.id = p_trip_id and t.host_id = auth.uid()
  );
$$;

-- Safe RPC: lets a prospective rider preview ONLY non-sensitive trip metadata by invite code.
-- Never returns participant GPS coordinates or private info.
create or replace function public.lookup_trip_by_code(p_code text)
returns table (
  id uuid,
  trip_code text,
  trip_name text,
  host_name text,
  destination_name text,
  status text,
  participant_count bigint,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    t.id,
    t.trip_code,
    t.trip_name,
    t.host_name,
    t.destination_name,
    t.status,
    (
      select count(*)
      from public.participants p
      where p.trip_id = t.id and p.tracking_status not in ('left', 'removed')
    ) as participant_count,
    t.created_at
  from public.trips t
  where upper(t.trip_code) = upper(trim(p_code))
  limit 1;
$$;

grant execute on function public.lookup_trip_by_code(text) to anon, authenticated;

-- Helper RPC to assign next sequential bike number atomically when joining
create or replace function public.next_bike_number(p_trip_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(max(bike_number), 0) + 1
  from public.participants
  where trip_id = p_trip_id;
$$;

grant execute on function public.next_bike_number(uuid) to authenticated;

-- Temporary session-only route history (exists only while Host session is active)
create table if not exists public.session_history (
  id              bigserial primary key,
  trip_id         uuid not null references public.trips(id) on delete cascade,
  participant_id  uuid not null references public.participants(id) on delete cascade,
  latitude        double precision not null check (latitude between -90 and 90),
  longitude       double precision not null check (longitude between -180 and 180),
  speed           real,
  recorded_at     timestamptz not null default now()
);

create index if not exists idx_session_history_trip_time on public.session_history (trip_id, recorded_at asc);

alter table public.trips add column if not exists host_last_heartbeat timestamptz not null default now();

-- Safe RPC: Host ends/leaves trip and completely purges all trip, participant, location, alert, and session_history data
create or replace function public.end_and_purge_trip(p_trip_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_trip_host(p_trip_id) then
    raise exception 'Only the host can end and delete this trip.';
  end if;
  delete from public.session_history where trip_id = p_trip_id;
  delete from public.trip_alerts where trip_id = p_trip_id;
  delete from public.live_locations where trip_id = p_trip_id;
  delete from public.participants where trip_id = p_trip_id;
  delete from public.trips where id = p_trip_id;
end;
$$;

grant execute on function public.end_and_purge_trip(uuid) to authenticated;

-- Host heartbeat RPC (distinguishes temporary network blip from definitive Host departure)
create or replace function public.host_heartbeat(p_trip_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
begin
  if not public.is_trip_host(p_trip_id) then
    raise exception 'Only the host can send trip heartbeats.';
  end if;
  update public.trips set host_last_heartbeat = v_now, updated_at = v_now where id = p_trip_id;
  return v_now;
end;
$$;

grant execute on function public.host_heartbeat(uuid) to authenticated;

alter table public.session_history enable row level security;

drop policy if exists "Trip members can read active session history" on public.session_history;
create policy "Trip members can read active session history"
  on public.session_history for select
  to authenticated
  using (public.is_trip_member(trip_id));

drop policy if exists "Participants can record active session points" on public.session_history;
create policy "Participants can record active session points"
  on public.session_history for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.participants p
      where p.id = participant_id
        and p.trip_id = session_history.trip_id
        and p.user_id = auth.uid()
        and p.tracking_status not in ('left', 'removed')
    )
  );

-- Drop legacy location_history if present (no permanent GPS breadcrumb retention)
drop table if exists public.location_history;

-- ----------------------------------------------------------------------------
-- 5. Enable Row Level Security (RLS)
-- ----------------------------------------------------------------------------

alter table public.trips enable row level security;
alter table public.participants enable row level security;
alter table public.live_locations enable row level security;
alter table public.trip_alerts enable row level security;

-- TRIPS policies
drop policy if exists "Members can view their trips" on public.trips;
create policy "Members can view their trips"
  on public.trips for select
  to authenticated
  using (public.is_trip_member(id));

drop policy if exists "Authenticated users can create trips" on public.trips;
create policy "Authenticated users can create trips"
  on public.trips for insert
  to authenticated
  with check (host_id = auth.uid());

drop policy if exists "Host can update trip" on public.trips;
create policy "Host can update trip"
  on public.trips for update
  to authenticated
  using (host_id = auth.uid())
  with check (host_id = auth.uid());

drop policy if exists "Host can delete trip" on public.trips;
create policy "Host can delete trip"
  on public.trips for delete
  to authenticated
  using (host_id = auth.uid());

-- PARTICIPANTS policies
drop policy if exists "Trip members can view participants" on public.participants;
create policy "Trip members can view participants"
  on public.participants for select
  to authenticated
  using (public.is_trip_member(trip_id));

drop policy if exists "Users can join as themselves" on public.participants;
create policy "Users can join as themselves"
  on public.participants for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and (
      role = 'participant'
      or (role = 'host' and public.is_trip_host(trip_id))
    )
    and exists (
      select 1 from public.trips t
      where t.id = trip_id and t.status <> 'ended'
    )
  );

drop policy if exists "Users update self or host manages participants" on public.participants;
create policy "Users update self or host manages participants"
  on public.participants for update
  to authenticated
  using (
    user_id = auth.uid()
    or public.is_trip_host(trip_id)
  )
  with check (
    user_id = auth.uid()
    or public.is_trip_host(trip_id)
  );

drop policy if exists "Host can delete participants" on public.participants;
create policy "Host can delete participants"
  on public.participants for delete
  to authenticated
  using (public.is_trip_host(trip_id));

-- LIVE_LOCATIONS policies
drop policy if exists "Trip members can view live locations" on public.live_locations;
create policy "Trip members can view live locations"
  on public.live_locations for select
  to authenticated
  using (public.is_trip_member(trip_id));

drop policy if exists "Participants upsert their own location" on public.live_locations;
create policy "Participants upsert their own location"
  on public.live_locations for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.participants p
      join public.trips t on t.id = p.trip_id
      where p.id = participant_id
        and p.trip_id = live_locations.trip_id
        and p.user_id = auth.uid()
        and p.tracking_status not in ('left', 'removed')
        and t.status <> 'ended'
    )
  );

drop policy if exists "Participants update their own location" on public.live_locations;
create policy "Participants update their own location"
  on public.live_locations for update
  to authenticated
  using (
    exists (
      select 1
      from public.participants p
      join public.trips t on t.id = p.trip_id
      where p.id = participant_id
        and p.trip_id = live_locations.trip_id
        and p.user_id = auth.uid()
        and p.tracking_status not in ('left', 'removed')
        and t.status <> 'ended'
    )
  );

-- TRIP_ALERTS policies
drop policy if exists "Trip members can read alerts" on public.trip_alerts;
create policy "Trip members can read alerts"
  on public.trip_alerts for select
  to authenticated
  using (public.is_trip_member(trip_id));

drop policy if exists "Trip members can create alerts" on public.trip_alerts;
create policy "Trip members can create alerts"
  on public.trip_alerts for insert
  to authenticated
  with check (public.is_trip_member(trip_id));

drop policy if exists "Trip members can acknowledge alerts" on public.trip_alerts;
create policy "Trip members can acknowledge alerts"
  on public.trip_alerts for update
  to authenticated
  using (public.is_trip_member(trip_id));

-- ----------------------------------------------------------------------------
-- 6. Supabase Realtime Publication
-- ----------------------------------------------------------------------------
-- Note: For high-frequency GPS updates (50-100+ riders), the client uses
-- Supabase Realtime Broadcast on channel "trip:<trip_id>" and performs
-- throttled DB upserts to live_locations. Postgres Changes handle
-- authoritative state updates for trips, participants, and alerts.

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'trips'
  ) then
    alter publication supabase_realtime add table public.trips;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'participants'
  ) then
    alter publication supabase_realtime add table public.participants;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'live_locations'
  ) then
    alter publication supabase_realtime add table public.live_locations;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'trip_alerts'
  ) then
    alter publication supabase_realtime add table public.trip_alerts;
  end if;
end $$;
