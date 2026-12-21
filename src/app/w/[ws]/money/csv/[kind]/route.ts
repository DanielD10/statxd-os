import { csv, period } from "@/lib/period";
import { loadWorkspace } from "@/lib/workspace";
import { addDays } from "@/lib/format";
import type { Report } from "@/lib/report";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const round = (n: number) => Math.round(n * 100) / 100;

/** Spreadsheet downloads for the accountant and payroll, for the period on the Money page. */
export async function GET(req: Request, { params }: { params: Promise<{ ws: string; kind: string }> }) {
  const { ws: slug, kind } = await params;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, role, today } = ctx;
  if (!["owner", "manager", "billing"].includes(role)) return new Response("Not allowed", { status: 403 });
  const url = new URL(req.url);
  const def = period("month", today);
  const from = DATE.test(url.searchParams.get("from") ?? "") ? url.searchParams.get("from")! : def.from;
  const to = DATE.test(url.searchParams.get("to") ?? "") ? url.searchParams.get("to")! : def.to;
  // Rows are fetched from a day early and kept by their date in the business's own time zone.
  const since = `${addDays(from, -1)}T00:00:00Z`;
  const local = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: ws.timezone });
  const inside = (iso: string) => local(iso) >= from && local(iso) <= to;
  const { data: rep } = await supabase.rpc("money_report", { p_ws: ws.id, p_from: from, p_to: to });
  const report = rep as unknown as Report;
  let rows: unknown[][] = [];

  const payments = async () => {
    const { data } = await supabase
      .from("payments")
      .select("amount, method, received_at, invoice:invoices(number, total, tax, contact:contacts(first_name, last_name))")
      .eq("workspace_id", ws.id)
      .gte("received_at", since)
      .order("received_at")
      .limit(10000);
    return ((data ?? []) as unknown as { amount: number; method: string; received_at: string; invoice: { number: number; total: number; tax: number; contact: { first_name: string; last_name: string } | null } | null }[]).filter(
      (p) => inside(p.received_at),
    );
  };

  switch (kind) {
    case "payments": {
      rows = [["Date", "Invoice", "Customer", "Method", "Amount"]];
      for (const p of await payments()) rows.push([local(p.received_at), p.invoice?.number ?? "", p.invoice?.contact ? `${p.invoice.contact.first_name} ${p.invoice.contact.last_name}`.trim() : "", p.method, Number(p.amount).toFixed(2)]);
      break;
    }
    case "invoices": {
      const { data } = await supabase
        .from("invoices")
        .select("number, kind, status, issued_on, due_on, subtotal, tax, total, paid, contact:contacts(first_name, last_name)")
        .eq("workspace_id", ws.id)
        .neq("kind", "estimate")
        .gte("issued_on", from)
        .lte("issued_on", to)
        .order("number")
        .limit(10000);
      rows = [["Number", "Kind", "Status", "Customer", "Issued", "Due", "Subtotal", "Tax", "Total", "Paid"]];
      for (const i of (data ?? []) as unknown as { number: number; kind: string; status: string; issued_on: string; due_on: string | null; subtotal: number; tax: number; total: number; paid: number; contact: { first_name: string; last_name: string } | null }[]) {
        rows.push([i.number, i.kind, i.status, i.contact ? `${i.contact.first_name} ${i.contact.last_name}`.trim() : "", i.issued_on, i.due_on ?? "", i.subtotal, i.tax, i.total, i.paid]);
      }
      break;
    }
    case "sales-tax": {
      rows = [["Month", "Total sales", "Taxable sales", "Tax collected"]];
      for (const m of report.sales_tax.months) rows.push([m.month.slice(0, 7), Number(m.sales).toFixed(2), Number(m.taxable).toFixed(2), Number(m.tax).toFixed(2)]);
      break;
    }
    case "payroll": {
      if (!report.labor) return new Response("Pay is for owners and managers", { status: 403 });
      rows = [["Name", "Title", "Pay type", "Rate", "Hours", "Gross pay", "From", "To"]];
      for (const x of report.labor.people) rows.push([x.name, x.title, x.pay_type, x.rate, x.pay_type === "hourly" ? x.hours : "", Number(x.gross).toFixed(2), from, to]);
      break;
    }
    case "claims": {
      if (ws.industry !== "clinic") return new Response("Not found", { status: 404 });
      const { data } = await supabase
        .from("claims")
        .select("number, status, service_date, charge, allowed, paid, patient_resp, adjustment, denial, contact:contacts(first_name, last_name), payer:payers(name)")
        .eq("workspace_id", ws.id)
        .gte("service_date", from)
        .lte("service_date", to)
        .order("number")
        .limit(10000);
      rows = [["Claim", "Patient", "Insurer", "Date of service", "Status", "Charge", "Allowed", "Paid", "Patient share", "Written off", "Denial"]];
      for (const c of (data ?? []) as unknown as {
        number: number;
        status: string;
        service_date: string;
        charge: number;
        allowed: number;
        paid: number;
        patient_resp: number;
        adjustment: number;
        denial: string;
        contact: { first_name: string; last_name: string } | null;
        payer: { name: string } | null;
      }[]) {
        rows.push([c.number, c.contact ? `${c.contact.first_name} ${c.contact.last_name}` : "", c.payer?.name ?? "", c.service_date, c.status, c.charge, c.allowed, c.paid, c.patient_resp, c.adjustment, c.denial]);
      }
      break;
    }
    case "journal": {
      // Cash-basis entries: what came in, split between income and the sales tax owed on it.
      rows = [["Date", "Entry", "Account", "Debit", "Credit", "Memo"]];
      let n = 0;
      const INCOME: Record<string, string> = {
        clinic: "Patient payments",
        restaurant: "Food and drink sales",
        contractor: "Job income",
        home_services: "Service income",
        oil_gas: "Field service income",
        auto: "Repair income",
        wellness: "Membership and service income",
        salon: "Service and product sales",
        retail: "Product sales",
      };
      const income = INCOME[ws.industry] ?? "Sales income";
      for (const p of await payments()) {
        n += 1;
        const amt = Number(p.amount);
        const taxShare = p.invoice && Number(p.invoice.total) > 0 ? round((amt * Number(p.invoice.tax)) / Number(p.invoice.total)) : 0;
        const memo = `${p.method} payment${p.invoice ? `, invoice ${p.invoice.number}` : ""}`;
        rows.push([local(p.received_at), n, "Undeposited Funds", amt.toFixed(2), "", memo]);
        rows.push([local(p.received_at), n, income, "", (amt - taxShare).toFixed(2), memo]);
        if (taxShare > 0) rows.push([local(p.received_at), n, "Sales Tax Payable", "", taxShare.toFixed(2), memo]);
      }
      if (ws.industry === "restaurant") {
        const { data } = await supabase.from("orders").select("number, placed_at, subtotal, tax, total").eq("workspace_id", ws.id).eq("status", "completed").gte("placed_at", since).order("placed_at").limit(20000);
        for (const o of (data ?? []).filter((o) => inside(o.placed_at))) {
          n += 1;
          rows.push([local(o.placed_at), n, "Undeposited Funds", Number(o.total).toFixed(2), "", `Order ${o.number}`]);
          rows.push([local(o.placed_at), n, income, "", Number(o.subtotal).toFixed(2), `Order ${o.number}`]);
          if (Number(o.tax) > 0) rows.push([local(o.placed_at), n, "Sales Tax Payable", "", Number(o.tax).toFixed(2), `Order ${o.number}`]);
        }
      }
      if (ws.industry === "clinic") {
        const { data } = await supabase.from("claims").select("number, adjudicated_at, paid, payer:payers(name)").eq("workspace_id", ws.id).gt("paid", 0).gte("adjudicated_at", since).order("adjudicated_at").limit(20000);
        for (const c of ((data ?? []) as unknown as { number: number; adjudicated_at: string; paid: number; payer: { name: string } | null }[]).filter((c) => inside(c.adjudicated_at))) {
          n += 1;
          const memo = `${c.payer?.name ?? "Insurer"}, claim ${c.number}`;
          rows.push([local(c.adjudicated_at), n, "Undeposited Funds", Number(c.paid).toFixed(2), "", memo]);
          rows.push([local(c.adjudicated_at), n, "Insurance payments", "", Number(c.paid).toFixed(2), memo]);
        }
      }
      break;
    }
    default:
      return new Response("Not found", { status: 404 });
  }

  await supabase.rpc("note_export", { p_ws: ws.id, p_kind: kind });
  const name = `${ws.slug}-${kind}-${from}-to-${to}.csv`;
  return new Response(csv(rows), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
  });
}
