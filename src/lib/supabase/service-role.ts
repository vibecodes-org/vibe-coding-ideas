import { createClient as createServerClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

/**
 * Create a service-role Supabase client for background tasks.
 * Unlike the cookie-based server client, this survives after the response is sent.
 */
export function createServiceRoleClient() {
  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}
