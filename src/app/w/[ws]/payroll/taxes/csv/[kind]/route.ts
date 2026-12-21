import { csv } from "@/lib/period";
import { unseal } from "@/lib/payroll/crypto";
import type { PayrollReport } from "@/lib/payroll/types";
import { loadWorkspace } from "@/lib/workspace";

const ssnText = (s: string) => (s.length === 9 ? `${s.slice(0, 3)}-${s.slice(3, 5)}-${s.slice(5)}` : s);

/** W-2 data and the TWC wage list, with full SSNs, for filing. Every download is logged. */
export async function GET(req: Request, { params }: { params: Promise<{ ws: string; kind: string }> }) {
  const { ws: slug, kind } = await params;
  const { supabase, ws, role, today } = await loadWorkspace(slug);
  if (role !== "owner" && role !== "manager") return new Response("Not allowed", { status: 403 });
  if (kind !== "w2" && kind !== "twc") return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const year = /^\d{4}$/.test(url.searchParams.get("y") ?? "") ? Number(url.searchParams.get("y")) : Number(today.slice(0, 4));
  const q = url.searchParams.get("q");
  const quarter = kind === "twc" && /^[1-4]$/.test(q ?? "") ? Number(q) : null;
  const [{ data }, { data: people }] = await Promise.all([
    supabase.rpc("payroll_report", { p_ws: ws.id, p_year: year, p_quarter: quarter as number }),
    supabase.from("employees").select("staff_id, legal_name, ssn_enc, address, city, state, zip").eq("workspace_id", ws.id),
  ]);
  const r = data as unknown as PayrollReport;
  const who = new Map((people ?? []).map((p) => [p.staff_id, p]));
  const ssn = (id: string) => {
    const enc = who.get(id)?.ssn_enc;
    if (!enc) return "";
    try {
      return ssnText(unseal(enc));
    } catch {
      return "can't read: check PAYROLL_ENCRYPTION_KEY";
    }
  };
  let rows: unknown[][];
  if (kind === "w2") {
    rows = [["Employee", "SSN", "Address", "City", "State", "ZIP", "1 Wages", "2 Federal tax", "3 SS wages", "4 SS tax", "5 Medicare wages", "6 Medicare tax", "7 SS tips", "12 D", "12 W", "12 TP", "12 TT"]];
    for (const w of r.w2) {
      const p = who.get(w.staff_id);
      rows.push([p?.legal_name || w.name, ssn(w.staff_id), p?.address ?? "", p?.city ?? "", p?.state ?? "", p?.zip ?? "", w.box1, w.box2, w.box3, w.box4, w.box5, w.box6, w.box7, w.d, w.w, w.tp, w.tt]);
    }
  } else {
    rows = [["Employee", "SSN", "Gross wages", "Taxable wages"]];
    for (const p of r.twc.people) rows.push([who.get(p.staff_id)?.legal_name || p.name, ssn(p.staff_id), p.wages, p.taxable]);
  }
  await supabase.rpc("note_export", { p_ws: ws.id, p_kind: `payroll ${kind} ${year}${quarter ? ` q${quarter}` : ""}` });
  return new Response(csv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${ws.slug}-${kind}-${year}${quarter ? `-q${quarter}` : ""}.csv"`,
      "cache-control": "no-store",
    },
  });
}
