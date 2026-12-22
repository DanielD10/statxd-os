import { NextResponse, type NextRequest } from "next/server";
import { supabaseServer } from "@/lib/supabase/server";

// Local scope: signing out here never signs out the same login elsewhere
// (the demo logins are shared by everyone trying them).
export async function POST(request: NextRequest) {
  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: "local" });
  const idle = request.nextUrl.searchParams.get("idle") === "1";
  return NextResponse.redirect(new URL(idle ? "/login?idle=1" : "/", request.url), 303);
}
