// Supabase client configuration for Swar Type.
// Uses public anon/publishable key only; access control is enforced by Postgres RLS policies.
// Values are injected at build time via SUPABASE_URL and SUPABASE_ANON_KEY (Vercel env vars or scripts/inject-supabase-config.mjs).

export const SUPABASE_CONFIG = globalThis.__SWAR_SUPABASE_CONFIG__ || {
  url: "https://hywfoppiagnttycppadw.supabase.co",
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imh5d2ZvcHBpYWdudHR5Y3BwYWR3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg4ODgxNTAsImV4cCI6MjExNDQ2NDE1MH0.dpoDA0vy8t17QMs86SWoXPuyJrXb7C7z6N8zgNSKpyE",
};

export const LEGAL_VERSION = "2027-01-02";

export function isSupabaseConfigured() {
  return Boolean(
    SUPABASE_CONFIG &&
      typeof SUPABASE_CONFIG.url === "string" &&
      /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(SUPABASE_CONFIG.url.trim()) &&
      typeof SUPABASE_CONFIG.anonKey === "string" &&
      SUPABASE_CONFIG.anonKey.trim().length > 20
  );
}
