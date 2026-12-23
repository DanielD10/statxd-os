import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

// A copy deployed before its database is connected says so, instead of failing on every page.
const NOT_CONNECTED = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>StatXD OS</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f8fb;color:#1c2633;font:17px/1.5 "Helvetica Neue",Arial,sans-serif}main{max-width:30rem;padding:2rem}h1{font-size:1.7rem;margin:0 0 .4rem;letter-spacing:-.01em}p{margin:0;color:#485466}</style></head><body><main><h1>StatXD OS</h1><p>This copy isn&rsquo;t connected to its database yet. It opens as soon as it is.</p></main></body></html>`;

/**
 * Keeps the sign-in fresh: reading the claims refreshes an expiring session
 * and writes the new cookies onto the response. Pages still check who's
 * signed in themselves; this only keeps the cookies current.
 */
export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return new NextResponse(NOT_CONNECTED, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "retry-after": "3600", "cache-control": "no-store" } });
  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list, headers) => {
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of list) response.cookies.set(name, value, options);
        for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
      },
    },
  });
  await supabase.auth.getClaims();
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|.*\\.(?:svg|png|jpg|jpeg|webp|woff2)$).*)"],
};
