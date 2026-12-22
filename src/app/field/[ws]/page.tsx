import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { FieldApp, type FieldWell } from "@/components/field-app";
import { addDays } from "@/lib/format";
import { has } from "@/lib/industry";
import { loadWorkspace } from "@/lib/workspace";

export async function generateMetadata({ params }: { params: Promise<{ ws: string }> }): Promise<Metadata> {
  const { ws } = await params;
  return { title: "Gauge", manifest: `/field/${ws}/manifest`, appleWebApp: { capable: true, title: "Gauge", statusBarStyle: "default" } };
}

export const viewport: Viewport = { themeColor: "#1c2633", width: "device-width", initialScale: 1 };

/**
 * The pumper's route on a phone: each well, last time's numbers, and a box for today's. It keeps
 * working without signal; what's entered waits on the phone and goes when there's signal again.
 */
export default async function Field({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, today, user } = ctx;
  if (!has(ws.industry, "production")) redirect(base);
  const day = addDays(today, -1);

  const { data: me } = await supabase.from("staff").select("id").eq("workspace_id", ws.id).eq("user_id", user.id).maybeSingle();
  const [{ data: wells }, { data: done }, { data: before }] = await Promise.all([
    supabase
      .from("wells")
      .select("id, name, kind, status, pumper_id, lease:leases(name)")
      .eq("workspace_id", ws.id)
      .in("status", ["producing", "shut_in"])
      .in("kind", ["oil", "gas"])
      .order("name"),
    supabase.from("well_readings").select("well_id, oil_bbl, gas_mcf, water_bbl, tubing_psi, casing_psi, hours_on, down_reason").eq("workspace_id", ws.id).eq("day", day),
    supabase.from("well_readings").select("well_id, day, oil_bbl, gas_mcf, water_bbl").eq("workspace_id", ws.id).lt("day", day).gte("day", addDays(day, -10)).order("day", { ascending: false }),
  ]);
  const mine = (wells ?? []).filter((w) => me && w.pumper_id === me.id);
  const route = mine.length ? mine : (wells ?? []);
  const got = new Map((done ?? []).map((r) => [r.well_id, r]));
  const last = new Map<string, { day: string; oil: number; gas: number; water: number }>();
  for (const r of before ?? []) if (!last.has(r.well_id)) last.set(r.well_id, { day: r.day, oil: Number(r.oil_bbl), gas: Number(r.gas_mcf), water: Number(r.water_bbl) });
  const list: FieldWell[] = route
    .map((w) => {
      const g = got.get(w.id);
      return {
        id: w.id,
        name: w.name,
        lease: w.lease?.name ?? "",
        kind: w.kind,
        shutIn: w.status === "shut_in",
        last: last.get(w.id) ?? null,
        today: g ? { oil: Number(g.oil_bbl), gas: Number(g.gas_mcf), water: Number(g.water_bbl), tubing: g.tubing_psi, casing: g.casing_psi, hours: Number(g.hours_on), reason: g.down_reason } : null,
      };
    })
    .sort((a, b) => a.lease.localeCompare(b.lease) || a.name.localeCompare(b.name));

  return <FieldApp slug={slug} business={ws.name} day={day} wells={list} mineOnly={mine.length > 0} back={`${base}/production`} />;
}
