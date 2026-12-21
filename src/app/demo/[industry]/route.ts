import { NextResponse, type NextRequest } from "next/server";
import type { Enum } from "@/lib/database.types";
import { supabaseServer } from "@/lib/supabase/server";

const OPEN: Enum<"industry">[] = ["clinic", "restaurant", "contractor", "wellness", "oil_gas"];

/**
 * A demo door. The server holds the demo password; the database resets the
 * demo login to it, then this signs the visitor in and opens the business.
 * POST only, so link prefetching can never sign anyone in.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ industry: string }> }) {
  const { industry } = await params;
  const back = (why: string) => NextResponse.redirect(new URL(`/?demo=${why}`, request.url), 303);
  if (!OPEN.includes(industry as Enum<"industry">)) return back("missing");
  const password = process.env.DEMO_PASSWORD;
  if (!password) return back("off");

  const supabase = await supabaseServer();
  await supabase.auth.signOut({ scope: "local" });
  const { data: email, error } = await supabase.rpc("demo_prepare", { p_industry: industry as Enum<"industry">, p_password: password });
  if (error || !email) return back("off");
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
  if (signInError) return back("busy");

  const { data } = await supabase.rpc("my_workspaces");
  const slug = (data as { slug: string }[] | null)?.[0]?.slug;
  return NextResponse.redirect(new URL(slug ? `/w/${slug}` : "/", request.url), 303);
}
