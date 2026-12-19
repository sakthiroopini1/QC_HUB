import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

// Browser client strictly uses VITE_SUPABASE_ANON_KEY + sessionStorage
// so session tokens clear automatically when the browser window closes.
export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        storage: window.sessionStorage,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
  : null;

/**
 * Generates a short-lived signed URL for a private qc-screenshots object path.
 * Only called on-demand when the user opens a screenshot modal or inspection drawer.
 */
export async function getSignedScreenshotUrl(objectPath, expiresInSeconds = 120) {
  if (!supabase || !objectPath) return null;
  const { data, error } = await supabase.storage
    .from('qc-screenshots')
    .createSignedUrl(objectPath, expiresInSeconds);
  if (error) return null;
  return data?.signedUrl || null;
}
