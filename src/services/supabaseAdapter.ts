import { createClient, type RealtimeChannel, type SupabaseClient } from '@supabase/supabase-js';
import { colorForBikeNumber } from '../lib/colors';
import { parseGoogleMapsUrl } from '../lib/geo';
import type {
  AuthUser,
  LiveLocation,
  Participant,
  SessionHistoryData,
  SessionTrailPoint,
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

function makeTripCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = new Uint8Array(4);
  crypto.getRandomValues(arr);
  return `RIDE-${Array.from(arr, (b) => alphabet[b % alphabet.length]).join('')}`;
}

export class SupabaseBackendAdapter implements BackendAdapter {
  readonly mode = 'supabase' as const;
  readonly label = 'Supabase PostgreSQL + Realtime';
  private client: SupabaseClient;

  constructor(url: string, anonKey: string) {
    this.client = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
      realtime: {
        params: {
          eventsPerSecond: 20,
        },
      },
    });
  }

  async ensureSession(displayName?: string): Promise<AuthUser> {
    const { data: current } = await this.client.auth.getUser();
    if (current.user) {
      return {
        id: current.user.id,
        email: current.user.email,
        display_name: (current.user.user_metadata?.display_name as string | undefined) || displayName || null,
      };
    }

    const { data, error } = await this.client.auth.signInAnonymously({
      options: displayName ? { data: { display_name: displayName } } : undefined,
    });
    if (error || !data.user) {
      throw new Error(
        error?.message || 'Unable to sign in. Enable Anonymous Sign-Ins in Supabase Auth settings.'
      );
    }
    return {
      id: data.user.id,
      email: data.user.email,
      display_name: displayName || null,
    };
  }

  async getCurrentUser(): Promise<AuthUser | null> {
    const { data } = await this.client.auth.getUser();
    if (!data.user) return null;
    return {
      id: data.user.id,
      email: data.user.email,
      display_name: (data.user.user_metadata?.display_name as string | undefined) || null,
    };
  }

  async signInWithEmail(email: string): Promise<{ message: string }> {
    const { error } = await this.client.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin },
    });
    if (error) throw new Error(error.message);
    return { message: 'Magic sign-in link sent to your email.' };
  }

  async lookupTripByCode(code: string): Promise<TripLookupPreview> {
    const { data, error } = await this.client.rpc('lookup_trip_by_code', {
      p_code: code.trim().toUpperCase(),
    });
    if (error) throw new Error(error.message);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) throw new Error('No trip found with that Trip ID.');
    return row as TripLookupPreview;
  }

  async resolveGoogleMapsUrl(url: string): Promise<ResolvedMapsLocation> {
    const parsed = parseGoogleMapsUrl(url);
    if (parsed) {
      return { lat: parsed.lat, lng: parsed.lng, name: parsed.name, resolved_url: url };
    }
    throw new Error(
      'Shortened Google Maps links require the local server or a Supabase Edge Function. Paste the full Google Maps URL (containing @lat,lng) or coordinates directly.'
    );
  }

  async createTrip(input: CreateTripInput): Promise<{ trip: Trip; participant: Participant }> {
    const user = await this.ensureSession(input.host_name);
    const tripCode = makeTripCode();

    const { data: trip, error: tripErr } = await this.client
      .from('trips')
      .insert({
        trip_code: tripCode,
        trip_name: input.trip_name.trim(),
        host_id: user.id,
        host_name: input.host_name.trim(),
        start_name: input.start_name ?? null,
        start_lat: input.start_lat ?? null,
        start_lng: input.start_lng ?? null,
        destination_name: input.destination_name.trim(),
        destination_lat: input.destination_lat,
        destination_lng: input.destination_lng,
        route_geojson: input.route_geojson || null,
        route_distance_m: input.route_distance_m ?? null,
        estimated_duration_s: input.estimated_duration_s ?? null,
        lag_threshold_m: input.lag_threshold_m ?? 2000,
        status: 'waiting',
      })
      .select('*')
      .single();

    if (tripErr || !trip) throw new Error(tripErr?.message || 'Failed to create trip.');

    const { data: participant, error: partErr } = await this.client
      .from('participants')
      .insert({
        trip_id: trip.id,
        user_id: user.id,
        participant_name: input.host_name.trim(),
        bike_name: input.bike_name.trim() || 'Lead Bike',
        bike_number: 1,
        marker_color: colorForBikeNumber(1),
        role: 'host',
        tracking_status: 'unavailable',
      })
      .select('*')
      .single();

    if (partErr || !participant) throw new Error(partErr?.message || 'Failed to add host participant.');

    await this.client.from('trip_alerts').insert({
      trip_id: trip.id,
      participant_id: participant.id,
      type: 'status',
      message: `${input.host_name.trim()} created trip "${input.trip_name.trim()}"`,
    });

    return { trip: trip as Trip, participant: participant as Participant };
  }

  async joinTrip(input: JoinTripInput): Promise<{ trip: Trip; participant: Participant }> {
    const user = await this.ensureSession(input.participant_name);
    const preview = await this.lookupTripByCode(input.trip_code);

    // Check existing membership
    const { data: existing } = await this.client
      .from('participants')
      .select('*')
      .eq('trip_id', preview.id)
      .eq('user_id', user.id)
      .maybeSingle();

    if (existing) {
      if (existing.tracking_status === 'removed') {
        throw new Error('You were removed from this trip by the host.');
      }
      const { data: updated, error: updErr } = await this.client
        .from('participants')
        .update({
          participant_name: input.participant_name.trim(),
          bike_name: input.bike_name.trim(),
          tracking_status: existing.tracking_status === 'left' ? 'unavailable' : existing.tracking_status,
          last_seen_at: new Date().toISOString(),
        })
        .eq('id', existing.id)
        .select('*')
        .single();
      if (updErr || !updated) throw new Error(updErr?.message || 'Failed to rejoin trip.');

      const { data: trip } = await this.client.from('trips').select('*').eq('id', preview.id).single();
      return { trip: trip as Trip, participant: updated as Participant };
    }

    if (preview.status === 'ended') {
      throw new Error('This trip has already ended.');
    }

    const { data: nextNumData } = await this.client.rpc('next_bike_number', {
      p_trip_id: preview.id,
    });
    const bikeNumber = Number(nextNumData) || preview.participant_count + 1;

    const { data: participant, error: insErr } = await this.client
      .from('participants')
      .insert({
        trip_id: preview.id,
        user_id: user.id,
        participant_name: input.participant_name.trim(),
        bike_name: input.bike_name.trim(),
        bike_number: bikeNumber,
        marker_color: colorForBikeNumber(bikeNumber),
        role: 'participant',
        tracking_status: 'unavailable',
      })
      .select('*')
      .single();

    if (insErr || !participant) throw new Error(insErr?.message || 'Failed to join trip.');

    const { data: trip, error: tripErr } = await this.client
      .from('trips')
      .select('*')
      .eq('id', preview.id)
      .single();
    if (tripErr || !trip) throw new Error(tripErr?.message || 'Unable to load joined trip.');

    await this.client.from('trip_alerts').insert({
      trip_id: preview.id,
      participant_id: participant.id,
      type: 'joined',
      message: `${input.participant_name.trim()} (${input.bike_name.trim()}) joined the trip`,
    });

    return { trip: trip as Trip, participant: participant as Participant };
  }

  async getTripState(tripId: string): Promise<TripFullState> {
    await this.ensureSession();
    const [tripRes, partsRes, locsRes, alertsRes] = await Promise.all([
      this.client.from('trips').select('*').eq('id', tripId).single(),
      this.client.from('participants').select('*').eq('trip_id', tripId).order('bike_number', { ascending: true }),
      this.client.from('live_locations').select('*').eq('trip_id', tripId),
      this.client
        .from('trip_alerts')
        .select('*')
        .eq('trip_id', tripId)
        .order('created_at', { ascending: false })
        .limit(60),
    ]);

    if (tripRes.error || !tripRes.data) throw new Error(tripRes.error?.message || 'Trip not found or access denied.');
    return {
      trip: tripRes.data as Trip,
      participants: (partsRes.data || []) as Participant[],
      locations: (locsRes.data || []) as LiveLocation[],
      alerts: (alertsRes.data || []) as TripAlert[],
    };
  }

  async updateTrip(tripId: string, input: UpdateTripInput): Promise<Trip> {
    const { notify: _notify, ...rest } = input;
    const patch: Record<string, unknown> = { ...rest };
    const now = new Date().toISOString();
    if (input.status === 'active') {
      patch.paused_at = null;
      const { data: current } = await this.client.from('trips').select('started_at').eq('id', tripId).single();
      if (!current?.started_at) patch.started_at = now;
    } else if (input.status === 'paused') {
      patch.paused_at = now;
    } else if (input.status === 'ended') {
      await this.endAndPurgeTrip(tripId);
      return { id: tripId, status: 'ended' } as Trip;
    }

    const { data, error } = await this.client.from('trips').update(patch).eq('id', tripId).select('*').single();
    if (error || !data) throw new Error(error?.message || 'Failed to update trip.');
    return data as Trip;
  }

  async endAndPurgeTrip(tripId: string): Promise<void> {
    // Notify all connected receivers immediately before deleting the trip row
    const ch = this.client.channel(`trip:${tripId}`);
    await new Promise<void>((resolve) => {
      ch.subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          ch.send({
            type: 'broadcast',
            event: 'trip_ended',
            payload: { message: 'Trip ended by host. All session data has been cleared.' },
          }).finally(() => {
            this.client.removeChannel(ch);
            resolve();
          });
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          resolve();
        }
      });
      setTimeout(resolve, 1200);
    });

    const { error } = await this.client.rpc('end_and_purge_trip', { p_trip_id: tripId });
    if (error) throw new Error(error.message);
  }

  async sendHostHeartbeat(tripId: string): Promise<void> {
    await this.client.rpc('host_heartbeat', { p_trip_id: tripId });
  }

  async getSessionHistory(tripId: string): Promise<SessionHistoryData> {
    const [alertsRes, trailRes, leftRes] = await Promise.all([
      this.client
        .from('trip_alerts')
        .select('*')
        .eq('trip_id', tripId)
        .order('created_at', { ascending: false })
        .limit(100),
      this.client
        .from('session_history')
        .select('participant_id, latitude, longitude, speed, recorded_at')
        .eq('trip_id', tripId)
        .order('recorded_at', { ascending: true })
        .limit(4000),
      this.client
        .from('participants')
        .select('*')
        .eq('trip_id', tripId)
        .eq('tracking_status', 'left')
        .order('last_seen_at', { ascending: false }),
    ]);
    return {
      events: (alertsRes.data || []) as TripAlert[],
      trail: (trailRes.data || []) as SessionTrailPoint[],
      leftParticipants: (leftRes.data || []) as Participant[],
    };
  }

  async updateParticipantStatus(
    tripId: string,
    participantId: string,
    status: TrackingStatus
  ): Promise<Participant> {
    const { data, error } = await this.client
      .from('participants')
      .update({ tracking_status: status, last_seen_at: new Date().toISOString() })
      .eq('id', participantId)
      .eq('trip_id', tripId)
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to update participant.');
    return data as Participant;
  }

  async upsertLocation(tripId: string, input: LocationUpdateInput): Promise<LiveLocation | null> {
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from('live_locations')
      .upsert(
        {
          participant_id: input.participant_id,
          trip_id: tripId,
          latitude: input.latitude,
          longitude: input.longitude,
          accuracy: input.accuracy,
          speed: input.speed,
          heading: input.heading,
          distance_traveled_m: input.distance_traveled_m ?? 0,
          max_speed: input.max_speed ?? 0,
          updated_at: now,
        },
        { onConflict: 'participant_id' }
      )
      .select('*')
      .single();

    if (error) return null;

    await this.client
      .from('participants')
      .update({ tracking_status: 'live', last_seen_at: now })
      .eq('id', input.participant_id);

    if (input.record_history !== false) {
      await this.client.from('session_history').insert({
        trip_id: tripId,
        participant_id: input.participant_id,
        latitude: input.latitude,
        longitude: input.longitude,
        speed: input.speed,
        recorded_at: now,
      });
    }

    return data as LiveLocation;
  }

  async createAlert(tripId: string, input: CreateAlertInput): Promise<TripAlert> {
    const { data, error } = await this.client
      .from('trip_alerts')
      .insert({
        trip_id: tripId,
        participant_id: input.participant_id ?? null,
        type: input.type,
        message: input.message,
        latitude: input.latitude ?? null,
        longitude: input.longitude ?? null,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to send alert.');
    return data as TripAlert;
  }

  async acknowledgeAlert(tripId: string, alertId: string): Promise<TripAlert> {
    const user = await this.ensureSession();
    const { data: current } = await this.client
      .from('trip_alerts')
      .select('acknowledged_by')
      .eq('id', alertId)
      .single();
    const existing = Array.isArray(current?.acknowledged_by) ? (current.acknowledged_by as string[]) : [];
    const next = existing.includes(user.id) ? existing : [...existing, user.id];

    const { data, error } = await this.client
      .from('trip_alerts')
      .update({ acknowledged_by: next })
      .eq('id', alertId)
      .eq('trip_id', tripId)
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Failed to acknowledge alert.');
    return data as TripAlert;
  }

  subscribeToTrip(tripId: string, handlers: TripRealtimeHandlers): TripSubscription {
    handlers.onConnectionChange('connecting');

    const channel: RealtimeChannel = this.client
      .channel(`trip:${tripId}`, { config: { broadcast: { self: false } } })
      // High-frequency GPS updates over ephemeral Broadcast (scales cleanly to 50-100 riders)
      .on('broadcast', { event: 'location' }, ({ payload }) => {
        if (payload && payload.participant_id) {
          handlers.onLocationUpdate(payload as LiveLocation);
        }
      })
      .on('broadcast', { event: 'trip_ended' }, ({ payload }) => {
        handlers.onTripEnded(
          (payload as { message?: string })?.message ||
            'Trip ended by host. All session data has been cleared.'
        );
      })
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'trips', filter: `id=eq.${tripId}` },
        () => {
          handlers.onTripEnded('Trip ended by host. All session data has been cleared.');
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trips', filter: `id=eq.${tripId}` },
        (payload) => {
          if (payload.new && Object.keys(payload.new).length) {
            handlers.onTripUpdate(payload.new as Trip);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participants', filter: `trip_id=eq.${tripId}` },
        (payload) => {
          if (payload.new && Object.keys(payload.new).length) {
            handlers.onParticipantUpsert(payload.new as Participant);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'live_locations', filter: `trip_id=eq.${tripId}` },
        (payload) => {
          if (payload.new && Object.keys(payload.new).length) {
            handlers.onLocationUpdate(payload.new as LiveLocation);
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'trip_alerts', filter: `trip_id=eq.${tripId}` },
        (payload) => {
          if (payload.new) handlers.onAlertNew(payload.new as TripAlert);
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'trip_alerts', filter: `trip_id=eq.${tripId}` },
        (payload) => {
          if (payload.new) handlers.onAlertUpdate(payload.new as TripAlert);
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') handlers.onConnectionChange('connected');
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') handlers.onConnectionChange('reconnecting');
        else if (status === 'CLOSED') handlers.onConnectionChange('offline');
      });

    return {
      unsubscribe: () => {
        this.client.removeChannel(channel);
      },
      broadcastLocation: (loc) => {
        channel.send({
          type: 'broadcast',
          event: 'location',
          payload: {
            id: loc.participant_id,
            trip_id: tripId,
            ...loc,
          },
        });
      },
    };
  }
}
