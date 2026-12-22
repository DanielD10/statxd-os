import { strToU8, zipSync } from "fflate";
import { csv } from "@/lib/period";
import { loadWorkspace } from "@/lib/workspace";

export const maxDuration = 60;

/**
 * Everything this business has in StatXD, one spreadsheet per table, zipped.
 * Read as the owner, through the same row-level rules as every page, so it
 * holds exactly what the owner can see. Sealed numbers and keys stay out.
 */
const TABLES = [
  "contacts", "appointments", "services", "staff", "staff_pay", "employees", "time_entries", "time_off",
  "invoices", "invoice_lines", "payments", "payment_plans", "collection_accounts", "collection_events", "collection_settings",
  "items", "stock_lots", "stock_moves", "suppliers", "purchase_orders", "purchase_order_lines",
  "orders", "order_lines", "menu_items", "recipe_lines", "jobs", "equipment", "memberships", "membership_plans", "check_ins",
  "encounters", "clinical_notes", "allergies", "medications", "problems", "vitals", "immunizations", "refill_requests", "insurance_policies",
  "claims", "claim_lines", "claim_events", "claim_batches", "remittances", "payers", "payer_rates", "fee_schedule", "billing_profiles",
  "oil_fields", "leases", "wells", "well_readings", "field_tickets", "field_ticket_lines", "oil_settings",
  "pay_runs", "pay_stubs", "pay_run_items", "payroll_settings", "payroll_deductions",
  "ledger_accounts", "journal_entries", "journal_lines", "expenses", "bills", "bill_lines", "bill_payments", "bank_lines", "bank_rules", "reconciliations", "books_settings",
  "messages", "calls", "outbox", "waitlist", "team_posts", "snippets", "dictionary_words", "custom_fields", "auto_texts", "voice_settings",
  "form_templates", "form_requests", "form_events",
  "members", "import_batches", "audit_log",
] as const;

const SECRET = /sealed|secret|token|hash|password|_enc$|key$|routing/i;

export async function GET(_req: Request, { params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const { supabase, ws, role } = await loadWorkspace(slug);
  if (role !== "owner") return new Response("Only the owner can export everything.", { status: 403 });
  const { error: logged } = await supabase.rpc("log_export", { p_ws: ws.id });
  if (logged) return new Response(logged.message, { status: 403 });

  const files: Record<string, Uint8Array> = {};
  const counts: string[] = [];
  for (const t of TABLES) {
    const rows: Record<string, unknown>[] = [];
    // Signed forms' answers are read through a function that checks for the owner, not straight off the table.
    if (t === "form_requests") {
      const { data } = await supabase.rpc("forms_export", { p_ws: ws.id });
      rows.push(...((data ?? []) as Record<string, unknown>[]));
    }
    for (let from = 0; t !== "form_requests"; from += 1000) {
      const { data, error } = await supabase
        .from(t as never)
        .select("*")
        .eq("workspace_id" as never, ws.id as never)
        .range(from, from + 999);
      if (error || !data) break;
      rows.push(...(data as Record<string, unknown>[]));
      if (data.length < 1000) break;
    }
    if (!rows.length) continue;
    const cols = Object.keys(rows[0]).filter((c) => !SECRET.test(c));
    files[`${t}.csv`] = strToU8(csv([cols, ...rows.map((r) => cols.map((c) => (r[c] !== null && typeof r[c] === "object" ? JSON.stringify(r[c]) : r[c])))]));
    counts.push(`${t}.csv: ${rows.length.toLocaleString()} rows`);
  }
  const { id: _id, ...business } = ws;
  void _id;
  files["business.csv"] = strToU8(csv([Object.keys(business), Object.values(business).map((v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : v))]));
  files["README.txt"] = strToU8(
    [
      `${ws.name}: everything in StatXD OS, exported ${new Date().toISOString()}.`,
      "",
      "One spreadsheet per kind of record. Rows refer to each other by id columns (contact_id, invoice_id and so on).",
      "Social Security and bank account numbers are left out: they're sealed with a key only StatXD's server has.",
      "",
      ...counts,
    ].join("\r\n"),
  );
  const zip = zipSync(files, { level: 6 });
  const day = new Date().toISOString().slice(0, 10);
  return new Response(Buffer.from(zip), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${ws.slug}-statxd-export-${day}.zip"`,
      "cache-control": "no-store",
    },
  });
}
