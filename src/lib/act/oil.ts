"use server";

import { done, maybe, must, text, type Result } from "@/lib/actions";
import type { Json } from "@/lib/database.types";
import { LEADS, run } from "@/lib/act/run";
import { customFields } from "@/lib/custom";
import { readCustom, type CustomField } from "@/lib/oil";
import type { Ctx } from "@/lib/workspace";

const num = (fd: FormData, k: string, fallback: number | null = null): number | null => {
  const s = text(fd, k).replace(/[$,\s]/g, "");
  if (!s) return fallback;
  const v = Number(s);
  if (!Number.isFinite(v) || v < 0) throw new Error(`Enter a number for ${k.replace(/_/g, " ")}.`);
  return v;
};

const fieldsFor = (ctx: Ctx, entity: string): Promise<CustomField[]> => customFields(ctx, entity);

/* ─────────── the gauge sheet ─────────── */

export async function saveReadings(slug: string, fd: FormData): Promise<Result> {
  return run(slug, async (ctx) => {
    const day = text(fd, "day");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Pick the production day.");
    const fields = (await fieldsFor(ctx, "well_readings")).filter((f) => f.kind === "number");
    const rows: Json[] = [];
    for (const id of fd.getAll("well").map(String)) {
      const g = (k: string) => text(fd, `${k}_${id}`).replace(/,/g, "");
      const any = ["oil", "gas", "water", "tubing", "casing"].some((k) => g(k) !== "") || g("reason") !== "";
      if (!any) continue;
      // Untouched since the page opened: nothing to save for this well.
      const now = [g("oil"), g("gas"), g("water"), g("tubing"), g("casing"), g("hours"), g("reason"), ...fields.map((f) => g(`c_${f.key}`))].join("|");
      if (fd.has(`was_${id}`) && now === text(fd, `was_${id}`)) continue;
      const custom: Record<string, number> = {};
      for (const f of fields) {
        const v = g(`c_${f.key}`);
        if (v === "") continue;
        if (!Number.isFinite(Number(v))) throw new Error(`${f.label} has to be a number.`);
        custom[f.key] = Number(v);
      }
      for (const k of ["oil", "gas", "water", "tubing", "casing", "hours"]) {
        if (g(k) !== "" && !(Number(g(k)) >= 0)) throw new Error("Readings are numbers, zero or more.");
      }
      if (g("hours") !== "" && Number(g("hours")) > 24) throw new Error("A day has 24 hours.");
      rows.push({ well_id: id, oil: g("oil"), gas: g("gas"), water: g("water"), tubing: g("tubing"), casing: g("casing"), hours: g("hours"), reason: g("reason"), note: g("note"), custom });
    }
    if (!rows.length) throw new Error("Nothing changed on the sheet.");
    const n = must(await ctx.supabase.rpc("log_readings", { p_ws: ctx.ws.id, p_day: day, p_rows: rows }));
    return `Saved readings for ${n} well${n === 1 ? "" : "s"}.`;
  });
}

/* ─────────── fields, leases, wells ─────────── */

export async function addOilField(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.from("oil_fields").insert({ workspace_id: ws.id, name: text(fd, "name"), formation: text(fd, "formation"), county: text(fd, "county") }));
      return `Added the ${text(fd, "name")} field.`;
    },
    LEADS,
  );
}

const leaseRow = (fd: FormData) => {
  const frac = (k: string, d: number) => {
    const v = num(fd, k, d * 100)! / 100;
    if (v > 1) throw new Error("Interests are percents, 100 or less.");
    return Math.round(v * 1_000_000) / 1_000_000;
  };
  return {
    name: text(fd, "name"),
    field_id: maybe(fd, "field_id"),
    rrc_number: text(fd, "rrc_number"),
    district: text(fd, "district"),
    county: text(fd, "county"),
    royalty: frac("royalty", 0.25),
    working_interest: frac("working_interest", 1),
    net_revenue_interest: frac("net_revenue_interest", 0.75),
    oil_purchaser: text(fd, "oil_purchaser"),
    gas_purchaser: text(fd, "gas_purchaser"),
  };
};

export async function addLease(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      must(await ctx.supabase.from("leases").insert({ workspace_id: ctx.ws.id, ...leaseRow(fd), custom: readCustom(fd, await fieldsFor(ctx, "leases")) }));
      return `Added the ${text(fd, "name")} lease.`;
    },
    LEADS,
  );
}

export async function saveLease(slug: string, id: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      must(await ctx.supabase.from("leases").update({ ...leaseRow(fd), custom: readCustom(fd, await fieldsFor(ctx, "leases")) }).eq("id", id));
      return "Saved.";
    },
    LEADS,
  );
}

const API = /^\d{2}-\d{3}-\d{5}(-\d{2})?$/;

function wellRow(fd: FormData) {
  const raw = text(fd, "api").replace(/\s/g, "");
  const digits = raw.replace(/\D/g, "");
  const api = !raw ? null : API.test(raw) ? raw : digits.length === 10 || digits.length === 12 ? `${digits.slice(0, 2)}-${digits.slice(2, 5)}-${digits.slice(5, 10)}${digits.length === 12 ? `-${digits.slice(10)}` : ""}` : "bad";
  if (api === "bad") throw new Error("An API number looks like 42-255-31842: state, county, well.");
  const lat = num(fd, "latitude");
  const lng = text(fd, "longitude") ? Number(text(fd, "longitude")) : null;
  if (lng !== null && !Number.isFinite(lng)) throw new Error("Longitude is a number, like -97.93.");
  return {
    name: text(fd, "name"),
    lease_id: text(fd, "lease_id"),
    api,
    kind: text(fd, "kind") || "oil",
    status: text(fd, "status") || "producing",
    lift: text(fd, "lift") || "rod_pump",
    spud_on: maybe(fd, "spud_on"),
    first_production_on: maybe(fd, "first_production_on"),
    total_depth: num(fd, "total_depth"),
    lateral_ft: num(fd, "lateral_ft"),
    latitude: lat,
    longitude: lng,
    pumper_id: maybe(fd, "pumper_id"),
    notes: text(fd, "notes"),
  };
}

export async function addWell(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      const row = must(await ctx.supabase.from("wells").insert({ workspace_id: ctx.ws.id, ...wellRow(fd), custom: readCustom(fd, await fieldsFor(ctx, "wells")) }).select("id").single());
      return done(`Added ${text(fd, "name")}.`, `${ctx.base}/wells/${row.id}`);
    },
    LEADS,
  );
}

export async function saveWell(slug: string, id: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async (ctx) => {
      must(await ctx.supabase.from("wells").update({ ...wellRow(fd), custom: readCustom(fd, await fieldsFor(ctx, "wells")) }).eq("id", id));
      return "Saved.";
    },
    LEADS,
  );
}

export async function savePrices(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.from("oil_settings").upsert({ workspace_id: ws.id, oil_price: num(fd, "oil_price", 0)!, gas_price: num(fd, "gas_price", 0)! }));
      return "Prices saved. Values below use them.";
    },
    LEADS,
  );
}

/* ─────────── field tickets ─────────── */

export async function newTicket(slug: string, fd: FormData): Promise<Result> {
  return run(slug, async (ctx) => {
    const row = must(
      await ctx.supabase
        .from("field_tickets")
        .insert({
          workspace_id: ctx.ws.id,
          contact_id: maybe(fd, "contact_id"),
          lease_name: text(fd, "lease_name"),
          well_name: text(fd, "well_name"),
          work_on: text(fd, "work_on") || ctx.today,
          description: text(fd, "description"),
          po_number: text(fd, "po_number"),
          afe: text(fd, "afe"),
          custom: readCustom(fd, await fieldsFor(ctx, "field_tickets")),
        })
        .select("id")
        .single(),
    );
    return done("Ticket started. Add the crew, equipment and materials.", `${ctx.base}/tickets/${row.id}`);
  });
}

export async function saveTicket(slug: string, id: string, fd: FormData): Promise<Result> {
  return run(slug, async (ctx) => {
    must(
      await ctx.supabase
        .from("field_tickets")
        .update({
          contact_id: maybe(fd, "contact_id"),
          lease_name: text(fd, "lease_name"),
          well_name: text(fd, "well_name"),
          work_on: text(fd, "work_on") || ctx.today,
          description: text(fd, "description"),
          po_number: text(fd, "po_number"),
          afe: text(fd, "afe"),
          custom: readCustom(fd, await fieldsFor(ctx, "field_tickets")),
        })
        .eq("id", id),
    );
    return "Saved.";
  });
}

export async function addLine(slug: string, ticketId: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase, ws }) => {
    const kind = text(fd, "kind") as "labor" | "equipment" | "material" | "other";
    const qty = num(fd, "qty");
    if (!qty) throw new Error("Enter how many hours, days or units.");
    let unit = text(fd, "unit") || "hr";
    let rate = num(fd, "rate");
    let description = text(fd, "description");
    const row: { staff_id?: string | null; equipment_id?: string | null; item_id?: string | null } = {};
    if (kind === "labor") {
      const { data: s } = await supabase.from("staff").select("id, name, title").eq("id", text(fd, "staff_id")).single();
      if (!s) throw new Error("Pick who worked.");
      row.staff_id = s.id;
      description ||= `${s.title || "Crew"}, ${s.name}`;
      unit = "hr";
      if (rate == null) throw new Error("Enter the hourly rate billed for them.");
    } else if (kind === "equipment") {
      const { data: e } = await supabase.from("equipment").select("id, name, rate_hour, rate_day").eq("id", text(fd, "equipment_id")).single();
      if (!e) throw new Error("Pick the unit.");
      row.equipment_id = e.id;
      description ||= e.name;
      if (unit !== "day") unit = "hr";
      rate ??= Number(unit === "day" ? e.rate_day : e.rate_hour);
    } else if (kind === "material") {
      const { data: it } = await supabase.from("items").select("id, name, price, unit").eq("id", text(fd, "item_id")).single();
      if (!it) throw new Error("Pick the material.");
      row.item_id = it.id;
      description ||= it.name;
      unit = ["bbl", "gal", "ft"].includes(it.unit) ? it.unit : "ea";
      rate ??= Number(it.price ?? 0);
    } else if (!description) throw new Error("Say what the charge is for.");
    must(await supabase.from("field_ticket_lines").insert({ workspace_id: ws.id, ticket_id: ticketId, kind, description, qty, unit, rate: rate ?? 0, ...row }));
    return "Added.";
  });
}

export async function removeLine(slug: string, id: string): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("field_ticket_lines").delete().eq("id", id));
    return "Taken off.";
  });
}

export async function ticketAction(slug: string, id: string, kind: "sign" | "invoice" | "void", fd?: FormData): Promise<Result> {
  return run(slug, async ({ supabase, base }) => {
    const r = must(await supabase.rpc("ticket_action", { p_ticket: id, p_kind: kind, p_data: { name: fd ? text(fd, "name") : "" } }));
    if (kind === "invoice") return done("Invoiced. It's with the other invoices, due in 30 days.", `${base}/billing/${r}`);
    return kind === "sign" ? "Signed. Equipment hours and materials are on the books." : "Voided.";
  });
}

/* ─────────── equipment ─────────── */

export async function addEquipment(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(
        await supabase.from("equipment").insert({
          workspace_id: ws.id,
          name: text(fd, "name"),
          kind: text(fd, "kind"),
          unit_number: text(fd, "unit_number"),
          rate_hour: num(fd, "rate_hour", 0)!,
          rate_day: num(fd, "rate_day", 0)!,
          meter_hours: num(fd, "meter_hours", 0)!,
          service_every: num(fd, "service_every", 0)!,
          last_service_hours: num(fd, "meter_hours", 0)!,
        }),
      );
      return `Added ${text(fd, "name")}.`;
    },
    LEADS,
  );
}

export async function setEquipment(slug: string, id: string, fd: FormData): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    const status = text(fd, "status");
    if (!["ready", "in_use", "down", "retired"].includes(status)) throw new Error("Pick a status.");
    must(await supabase.from("equipment").update({ status, notes: text(fd, "notes") }).eq("id", id));
    return "Saved.";
  });
}

export async function serviced(slug: string, id: string): Promise<Result> {
  return run(slug, async ({ supabase }) => {
    const { data: e } = await supabase.from("equipment").select("meter_hours").eq("id", id).single();
    must(await supabase.from("equipment").update({ last_service_hours: e?.meter_hours ?? 0 }).eq("id", id));
    return "Service logged at today's meter hours.";
  });
}

/* ─────────── fields of your own ─────────── */

export async function addCustomField(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const label = text(fd, "label");
      if (!label) throw new Error("Name the field.");
      const key =
        label
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .replace(/^(\d)/, "f_$1")
          .slice(0, 40) || "field";
      const kind = text(fd, "kind");
      const { count } = await supabase.from("custom_fields").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("entity", text(fd, "entity"));
      must(
        await supabase.from("custom_fields").insert({
          workspace_id: ws.id,
          entity: text(fd, "entity"),
          key,
          label,
          kind: ["text", "number", "date", "choice", "yes_no"].includes(kind) ? kind : "text",
          unit: text(fd, "unit").slice(0, 16),
          options: text(fd, "options")
            .split(",")
            .map((o) => o.trim())
            .filter(Boolean)
            .slice(0, 30),
          position: (count ?? 0) + 1,
        }),
      );
      return `Added “${label}”. It shows on those forms now.`;
    },
    LEADS,
  );
}

export async function toggleCustomField(slug: string, id: string, active: boolean): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.from("custom_fields").update({ active }).eq("id", id));
      return active ? "Back on the forms." : "Hidden. What was entered is kept.";
    },
    LEADS,
  );
}

/* ─────────── the RRC's monthly production report ─────────── */

const PR_ROLES = ["owner", "manager", "billing"] as const;

/** Works out a month's report for every lease from the gauge sheet, keeping what's been checked by hand. */
export async function preparePr(slug: string, cycle: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      if (!/^\d{4}-\d{2}$/.test(cycle)) throw new Error("Pick a month.");
      const n = must(await supabase.rpc("pr_prepare", { p_ws: ws.id, p_cycle: `${cycle}-01` }));
      return n ? `Worked out ${n} ${n === 1 ? "lease" : "leases"} from the gauge sheet.` : "No leases with RRC numbers made anything that month.";
    },
    [...PR_ROLES],
  );
}

/** One lease's report, checked against the tank gauges and run tickets. */
export async function savePr(slug: string, reportId: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase }) => {
      const pick = (prefix: string) => {
        const out: Record<string, number> = {};
        for (const [k, v] of fd.entries()) {
          if (!k.startsWith(prefix) || typeof v !== "string" || v.trim() === "") continue;
          const x = Number(v.replace(/[,\s]/g, ""));
          if (!Number.isInteger(x) || x < 0) throw new Error("Volumes are whole numbers, zero or more.");
          if (x > 0) out[k.slice(prefix.length)] = x;
        }
        return out;
      };
      const ending = Number(text(fd, "ending").replace(/[,\s]/g, ""));
      if (!Number.isInteger(ending) || ending < 0) throw new Error("Enter the barrels in the tanks at the end of the month, as a whole number.");
      const remarks: Record<string, string> = {};
      for (const k of ["gas10", "gas11", "liq75"]) if (text(fd, `r_${k}`)) remarks[k] = text(fd, `r_${k}`).toUpperCase().slice(0, k === "liq75" ? 50 : 20);
      if (remarks.liq75) remarks.liq75 = text(fd, "r_liq75").slice(0, 50);
      must(await supabase.rpc("pr_save", { p_report: reportId, p_gas: pick("g_"), p_liq: pick("l_"), p_remarks: remarks, p_ending: ending }));
      return "Checked and balanced.";
    },
    [...PR_ROLES],
  );
}

export async function savePrSettings(slug: string, fd: FormData): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const op = text(fd, "operator");
      if (op && !/^\d{6}$/.test(op)) throw new Error("The RRC operator number is six digits.");
      const phone = text(fd, "phone").replace(/\D/g, "");
      if (phone && phone.length !== 10) throw new Error("The phone number is ten digits.");
      must(await supabase.rpc("pr_settings", { p_ws: ws.id, p_operator: op, p_agent_id: text(fd, "agent_id"), p_agent_name: text(fd, "agent_name"), p_agent_email: text(fd, "agent_email"), p_agent_phone: phone }));
      return "Saved.";
    },
    ["owner", "manager"],
  );
}

export async function markPrFiled(slug: string, cycle: string): Promise<Result> {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const n = must(await supabase.rpc("pr_filed", { p_ws: ws.id, p_cycle: `${cycle}-01` }));
      return `Marked ${n} ${n === 1 ? "report" : "reports"} filed. They're locked now; corrections go to the RRC.`;
    },
    [...PR_ROLES],
  );
}
