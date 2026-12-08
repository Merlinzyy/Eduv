import { createClient } from '@supabase/supabase-js';
import { getEnvConfig } from './env.js';

export function createSupabaseClient(overrides = {}) {
  const env = { ...getEnvConfig(), ...overrides };
  if (!env.supabaseUrl || !env.supabaseServiceKey) {
    return null;
  }
  return createClient(env.supabaseUrl, env.supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
