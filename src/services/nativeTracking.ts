import type { BatteryMode } from '../types';

export interface NativeStartTrackingOptions {
  tripId: string;
  tripName: string;
  tripCode: string;
  participantId: string;
  apiBaseUrl: string;
  authToken: string;
  mode: BatteryMode;
}

export interface NativeTrackingStatus {
  running: boolean;
  permissionGranted: boolean;
  backgroundPermissionGranted: boolean;
  batteryOptimizationIgnored: boolean;
  lastTimestamp?: number;
}

interface PackRideLocationPlugin {
  startTracking(options: NativeStartTrackingOptions): Promise<{ started: boolean }>;
  stopTracking(): Promise<{ stopped: boolean }>;
  updateMode(options: { mode: BatteryMode }): Promise<{ ok: boolean }>;
  getStatus(): Promise<NativeTrackingStatus>;
  requestBatteryExemption(): Promise<{ requested: boolean }>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    PackRideLocation?: PackRideLocationPlugin;
  };
}

function getCapacitor(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor;
  return cap || null;
}

export function isNativeAndroidTrackingAvailable(): boolean {
  const cap = getCapacitor();
  return Boolean(
    cap?.isNativePlatform?.() &&
      cap?.getPlatform?.() === 'android' &&
      cap?.Plugins?.PackRideLocation
  );
}

export function isNativePlatform(): boolean {
  return Boolean(getCapacitor()?.isNativePlatform?.());
}

export async function startNativeForegroundTracking(
  options: NativeStartTrackingOptions
): Promise<boolean> {
  const plugin = getCapacitor()?.Plugins?.PackRideLocation;
  if (!plugin) return false;
  try {
    const res = await plugin.startTracking(options);
    return Boolean(res?.started);
  } catch {
    return false;
  }
}

export async function stopNativeForegroundTracking(): Promise<void> {
  const plugin = getCapacitor()?.Plugins?.PackRideLocation;
  if (!plugin) return;
  try {
    await plugin.stopTracking();
  } catch {
    // ignore stop errors when shutting down
  }
}

export async function updateNativeTrackingMode(mode: BatteryMode): Promise<void> {
  const plugin = getCapacitor()?.Plugins?.PackRideLocation;
  if (!plugin) return;
  try {
    await plugin.updateMode({ mode });
  } catch {
    // ignore
  }
}

export async function getNativeTrackingStatus(): Promise<NativeTrackingStatus | null> {
  const plugin = getCapacitor()?.Plugins?.PackRideLocation;
  if (!plugin) return null;
  try {
    return await plugin.getStatus();
  } catch {
    return null;
  }
}

export async function requestNativeBatteryExemption(): Promise<boolean> {
  const plugin = getCapacitor()?.Plugins?.PackRideLocation;
  if (!plugin) return false;
  try {
    const res = await plugin.requestBatteryExemption();
    return Boolean(res?.requested);
  } catch {
    return false;
  }
}
