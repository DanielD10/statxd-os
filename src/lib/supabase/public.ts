import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { SUPABASE_KEY, SUPABASE_URL } from "@/lib/supabase/server";

/**
 * The public's client: no session, no cookies. It can only call the
 * storefront functions, which hand back what a customer should see.
 */
export function supabasePublic() {
  return createClient<Database>(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}
