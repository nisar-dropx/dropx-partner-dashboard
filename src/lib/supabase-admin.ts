import { createClient } from "@supabase/supabase-js";
import { noStoreFetch, timeoutFetch } from "./timeout-fetch";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

export const isSupabaseAdminConfigured = Boolean(supabaseUrl && serviceRoleKey);

function createAdminClient(timeoutMs?: number) {
  return createClient(supabaseUrl!, serviceRoleKey!, {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    },
    global: {
      // Next.js can cache server-side fetches outside POST route handlers.
      // Supabase service-role calls include lease/claim RPCs and must always
      // reach PostgREST instead of replaying an earlier empty response.
      fetch: timeoutFetch(noStoreFetch(), timeoutMs)
    }
  });
}

export const supabaseAdmin = isSupabaseAdminConfigured ? createAdminClient() : null;

// Draft promotion and payment-detail saves run attendance/payout triggers that
// can exceed the default 20s fetch budget once the database timeout is raised.
export const supabaseAdminLong = isSupabaseAdminConfigured ? createAdminClient(55_000) : null;
