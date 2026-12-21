import { LocalBackendAdapter } from './localAdapter';
import { SupabaseBackendAdapter } from './supabaseAdapter';
import type { BackendAdapter } from './types';

function createBackend(): BackendAdapter {
  const forceLocal = import.meta.env.VITE_BACKEND_MODE === 'local';
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
  const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

  if (!forceLocal && supabaseUrl && supabaseAnonKey) {
    return new SupabaseBackendAdapter(supabaseUrl, supabaseAnonKey);
  }

  return new LocalBackendAdapter(import.meta.env.VITE_API_BASE_URL || '');
}

export const backend: BackendAdapter = createBackend();
