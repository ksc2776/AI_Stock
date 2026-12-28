import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const rawSupabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const rawSupabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const rawSupabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

const supabaseUrl = typeof rawSupabaseUrl === 'string' ? rawSupabaseUrl.trim() : '';
const supabaseKey =
  (typeof rawSupabasePublishableKey === 'string' && rawSupabasePublishableKey.trim().length > 0
    ? rawSupabasePublishableKey.trim()
    : typeof rawSupabaseAnonKey === 'string'
      ? rawSupabaseAnonKey.trim()
      : '');

function isValidHttpUrl(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const isSupabaseConfigured: boolean =
  isValidHttpUrl(supabaseUrl) && supabaseKey.length > 0;

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

export interface SupabaseConfigStatus {
  configured: boolean;
  mode: 'authenticated-ready' | 'guest-prototype';
}

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  return {
    configured: isSupabaseConfigured,
    mode: isSupabaseConfigured ? 'authenticated-ready' : 'guest-prototype',
  };
}
