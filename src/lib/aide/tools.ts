import "server-only";
import { addDays, dayBounds, time, todayIn } from "@/lib/format";
import { has } from "@/lib/industry";
import { period } from "@/lib/period";
import type { Ctx } from "@/lib/workspace";
import type { Tool } from "./claude";
import type { ToolRunner } from "./converse";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown, fallback: string) => (typeof v === "string" && DATE.test(v) ? v : fallback);
const name = (c: { first_name: string; last_name: string | null } | null | undefined) => (c ? `${c.first_name} ${c.last_name ?? ""}`.trim() : null);
const str = (v: unknown, max = 400) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required });

/** The look-ups AIDE can make and the changes it can propose, all with the signed-in person's own permissions. */
export function aideTools(ctx: Ctx): ToolRunner {
  const { supabase, ws, role, today } = ctx;
  const lead = role === "owner" || role === "manager";
  const money = ["owner", "manager", "billing", "front_desk"].includes(role);
  const i = ws.industry;

  const tools: Tool[] = [
    { name: "today", description: "What's going on today: bookings, money in, messages waiting, stock running low, and this kind of business's own work (orders, jobs, claims, production, tickets).", input_schema: obj({}) },
    { name: "find_people", description: `Find ${ctx.words.people.toLowerCase()} by name, phone or email. Returns ids to use with other tools.`, input_schema: obj({ query: { type: "string" } }, ["query"]) },
    { name: "person", description: "One person's record: contact details, past and upcoming bookings, unpaid bills, recent messages, jobs and memberships.", input_schema: obj({ contact_id: { type: "string" } }, ["contact_id"]) },
    { name: "team", description: "Who works here, their titles, who's on the clock now, and time off coming up.", input_schema: obj({}) },
    { name: "stock", description: "Stock at or below its reorder point.", input_schema: obj({}) },
    { name: "propose_message", description: "Propose a text or email to a customer. The person sees it as a card and sends it if they agree.", input_schema: obj({ contact_id: { type: "string" }, body: { type: "string" }, channel: { type: "string", enum: ["sms", "email"] } }, ["contact_id", "body"]) },
    { name: "propose_note", description: "Propose adding a note to someone's record.", input_schema: obj({ contact_id: { type: "string" }, note: { type: "string" } }, ["contact_id", "note"]) },
    { name: "propose_team_post", description: "Propose a post on the team board, for the whole team to see.", input_schema: obj({ body: { type: "string" } }, ["body"]) },
  ];
  if (has(i, "schedule")) {
    tools.push(
      { name: "schedule", description: "Bookings on a day (YYYY-MM-DD), with who, what and with whom.", input_schema: obj({ date: { type: "string" } }, ["date"]) },
      { name: "services", description: "What can be booked: services with ids, length, price and who does them.", input_schema: obj({}) },
      { name: "open_times", description: "Open times for a service on a day (YYYY-MM-DD), with who's free.", input_schema: obj({ service_id: { type: "string" }, date: { type: "string" } }, ["service_id", "date"]) },
      {
        name: "propose_booking",
        description: "Propose booking someone. Check open_times first. The person confirms before it's booked.",
        input_schema: obj({ contact_id: { type: "string" }, service_id: { type: "string" }, staff_id: { type: "string" }, date: { type: "string" }, time: { type: "string", description: "24-hour HH:MM, local time" }, notes: { type: "string" } }, [
          "contact_id",
          "service_id",
          "staff_id",
          "date",
          "time",
        ]),
      },
    );
  }
  if (money) tools.push({ name: "unpaid", description: "Open invoices and bills with what's still owed and how late they are.", input_schema: obj({}) });
  if (["owner", "manager", "billing"].includes(role))
    tools.push({ name: "money", description: "Money in, cost of goods, pay and what's left, for a period: month, last, quarter or year.", input_schema: obj({ period: { type: "string", enum: ["month", "last", "quarter", "year"] } }) });
  if (has(i, "jobs")) tools.push({ name: "jobs", description: "Jobs by stage, with customer, value and dates.", input_schema: obj({ stage: { type: "string" } }) });
  if (has(i, "production"))
    tools.push({ name: "production", description: "Oil, gas and water by well and lease for the last N days, with what needs a look (drops, downtime, water cut, missing gauges).", input_schema: obj({ days: { type: "number" } }) });
  if (has(i, "field")) tools.push({ name: "tickets", description: "Field tickets: drafts, signed but not billed, invoiced. Plus equipment that's down or due for service.", input_schema: obj({}) });
  if (lead) tools.push({ name: "payroll", description: "The next pay period and payday, and the last few pay runs.", input_schema: obj({}) });

  const run = async (tool: string, input: Record<string, unknown>): Promise<unknown> => {
    switch (tool) {
      case "today": {
        const b = dayBounds(today, ws.timezone);
        const [start, end] = [b.start.toISOString(), b.end.toISOString()];
        const [appts, pays, waiting, extra] = await Promise.all([
          has(i, "schedule")
            ? supabase.from("appointments").select("starts_at, status, contact:contacts(first_name, last_name), service:services(name), staff:staff(name)").eq("workspace_id", ws.id).gte("starts_at", start).lt("starts_at", end).order("starts_at")
            : Promise.resolve({ data: [] }),
          money ? supabase.from("payments").select("amount").eq("workspace_id", ws.id).not("method", "in", "(write_off,gift_card)").gte("received_at", start) : Promise.resolve({ data: [] }),
          supabase.rpc("inbox_waiting", { p_ws: ws.id }),
          i === "restaurant"
            ? supabase.from("orders").select("status").eq("workspace_id", ws.id).in("status", ["new", "preparing", "ready"])
            : has(i, "jobs")
              ? supabase.from("jobs").select("title, stage").eq("workspace_id", ws.id).in("stage", ["scheduled", "in_progress", "punch_list"])
              : Promise.resolve({ data: [] }),
        ]);
        const a = (appts.data ?? []) as unknown as { starts_at: string; status: string; contact: { first_name: string; last_name: string } | null; service: { name: string } | null; staff: { name: string } | null }[];
        const out: Record<string, unknown> = {
          date: today,
          bookings: a.length ? { total: a.filter((x) => x.status !== "cancelled").length, list: a.slice(0, 40).map((x) => ({ at: time(x.starts_at, ws.timezone), who: name(x.contact), what: x.service?.name, with: x.staff?.name, status: x.status })) } : undefined,
          money_in_today: money ? (pays.data ?? []).reduce((t: number, p: { amount: number }) => t + Number(p.amount), 0) : undefined,
          conversations_waiting: waiting.data ?? 0,
          open_orders: i === "restaurant" ? (extra.data ?? []).length : undefined,
          active_jobs: has(i, "jobs") ? extra.data : undefined,
          low_stock: await run("stock", {}),
        };
        if (i === "clinic") {
          const [{ data: c }, { data: b }] = await Promise.all([supabase.rpc("clinic_counts", { p_ws: ws.id }), supabase.rpc("billing_counts", { p_ws: ws.id })]);
          out.clinic = c;
          out.claims = b;
        }
        if (has(i, "production")) {
          const { data } = await supabase.rpc("production_report", { p_ws: ws.id, p_from: addDays(today, -1), p_to: addDays(today, -1) });
          const r = data as { totals: unknown; flags: unknown } | null;
          out.production_yesterday = r ? { totals: r.totals, needs_a_look: r.flags } : null;
        }
        if (has(i, "field")) out.tickets = await run("tickets", {});
        if (lead) out.payroll = (await supabase.rpc("pay_next", { p_ws: ws.id })).data;
        // What's out of the ordinary against the weeks before, for whoever runs the place.
        if (["owner", "manager", "billing"].includes(role)) {
          const { data: odd } = await supabase.rpc("anomalies", { p_ws: ws.id });
          if (Array.isArray(odd) && odd.length) out.out_of_the_ordinary = odd;
        }
        return out;
      }
      case "find_people": {
        const q = str(input.query, 60).replace(/[%,()]/g, " ").trim();
        if (!q) return [];
        const digits = q.replace(/\D/g, "");
        const parts = q.split(/\s+/);
        let query = supabase.from("contacts").select("id, first_name, last_name, phone, email").eq("workspace_id", ws.id).eq("archived", false).limit(8);
        query = digits.length >= 4 ? query.ilike("phone", `%${digits}%`) : q.includes("@") ? query.ilike("email", `%${q}%`) : parts.length > 1 ? query.ilike("first_name", `${parts[0]}%`).ilike("last_name", `${parts.slice(1).join(" ")}%`) : query.or(`first_name.ilike.${q}%,last_name.ilike.${q}%`);
        return (await query).data ?? [];
      }
      case "person": {
        const id = str(input.contact_id, 40);
        const { data: c } = await supabase.from("contacts").select("id, first_name, last_name, phone, email, lang, notes, tags, created_at").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
        if (!c) return { error: "No one with that id here." };
        const [ap, inv, msg, jobs] = await Promise.all([
          has(i, "schedule") ? supabase.from("appointments").select("starts_at, status, service:services(name), staff:staff(name)").eq("contact_id", id).order("starts_at", { ascending: false }).limit(8) : Promise.resolve({ data: [] }),
          money ? supabase.from("invoices").select("number, total, paid, status, issued_on, due_on").eq("contact_id", id).in("status", ["open"]).limit(10) : Promise.resolve({ data: [] }),
          supabase.from("messages").select("direction, body, created_at, channel").eq("contact_id", id).order("created_at", { ascending: false }).limit(6),
          has(i, "jobs") ? supabase.from("jobs").select("title, stage, value, starts_on").eq("contact_id", id).limit(6) : Promise.resolve({ data: [] }),
        ]);
        return {
          ...c,
          bookings: ((ap.data ?? []) as unknown as { starts_at: string; status: string; service: { name: string } | null; staff: { name: string } | null }[]).map((x) => ({
            at: `${new Date(x.starts_at).toLocaleDateString("en-US", { timeZone: ws.timezone, weekday: "short", month: "short", day: "numeric" })} ${time(x.starts_at, ws.timezone)}`,
            what: x.service?.name,
            with: x.staff?.name,
            status: x.status,
          })),
          unpaid: ((inv.data ?? []) as { number: number | null; total: number; paid: number; due_on: string | null }[]).map((v) => ({ invoice: v.number, owed: Number(v.total) - Number(v.paid), due: v.due_on })),
          messages: msg.data,
          jobs: jobs.data,
        };
      }
      case "team": {
        const [{ data: staff }, { data: on }, { data: off }] = await Promise.all([
          supabase.from("staff").select("id, name, title, bookable").eq("workspace_id", ws.id).eq("active", true).order("name"),
          supabase.from("time_entries").select("staff_id").eq("workspace_id", ws.id).is("clock_out", null),
          supabase.from("time_off").select("staff_id, kind, starts_on, ends_on, status").eq("workspace_id", ws.id).gte("ends_on", today).limit(20),
        ]);
        const clocked = new Set((on ?? []).map((x) => x.staff_id));
        return (staff ?? []).map((s) => ({ ...s, on_the_clock: clocked.has(s.id), time_off: (off ?? []).filter((o) => o.staff_id === s.id) }));
      }
      case "stock": {
        const { data } = await supabase.from("items").select("name, unit, on_hand, reorder_point").eq("workspace_id", ws.id).eq("active", true);
        return (data ?? []).filter((x) => Number(x.reorder_point) > 0 && Number(x.on_hand) <= Number(x.reorder_point)).slice(0, 15);
      }
      case "schedule": {
        const d = day(input.date, today);
        const b = dayBounds(d, ws.timezone);
        const [start, end] = [b.start.toISOString(), b.end.toISOString()];
        const { data } = await supabase
          .from("appointments")
          .select("id, starts_at, ends_at, status, contact:contacts(id, first_name, last_name), service:services(name), staff:staff(name)")
          .eq("workspace_id", ws.id)
          .gte("starts_at", start)
          .lt("starts_at", end)
          .order("starts_at");
        return ((data ?? []) as unknown as { starts_at: string; ends_at: string; status: string; contact: { id: string; first_name: string; last_name: string } | null; service: { name: string } | null; staff: { name: string } | null }[]).map((x) => ({
          at: time(x.starts_at, ws.timezone),
          until: time(x.ends_at, ws.timezone),
          who: name(x.contact),
          contact_id: x.contact?.id,
          what: x.service?.name,
          with: x.staff?.name,
          status: x.status,
        }));
      }
      case "services": {
        const [{ data: s }, { data: staff }] = await Promise.all([
          supabase.from("services").select("id, name, minutes, price, staff_ids, active").eq("workspace_id", ws.id).eq("active", true),
          supabase.from("staff").select("id, name").eq("workspace_id", ws.id).eq("active", true),
        ]);
        const who = new Map((staff ?? []).map((x) => [x.id, x.name]));
        return (s ?? []).map((x) => ({ id: x.id, name: x.name, minutes: x.minutes, price: x.price, staff: (x.staff_ids ?? []).map((id: string) => ({ id, name: who.get(id) })) }));
      }
      case "open_times": {
        const { data, error } = await supabase.rpc("free_times", { p_ws: ws.id, p_service: str(input.service_id, 40), p_day: day(input.date, today) });
        if (error) throw new Error(error.message);
        return ((data ?? []) as { at: string; staff: { id: string; name: string }[] }[]).slice(0, 24).map((x) => ({ time: time(x.at, ws.timezone), time_24h: new Date(x.at).toLocaleTimeString("en-GB", { timeZone: ws.timezone, hour: "2-digit", minute: "2-digit" }), staff: x.staff }));
      }
      case "unpaid": {
        const { data } = await supabase
          .from("invoices")
          .select("number, total, paid, issued_on, due_on, contact:contacts(first_name, last_name)")
          .eq("workspace_id", ws.id)
          .eq("status", "open")
          .neq("kind", "estimate")
          .order("issued_on")
          .limit(40);
        return ((data ?? []) as unknown as { number: number; total: number; paid: number; issued_on: string; due_on: string | null; contact: { first_name: string; last_name: string } | null }[]).map((v) => ({
          invoice: v.number,
          who: name(v.contact),
          owed: Number(v.total) - Number(v.paid),
          issued: v.issued_on,
          due: v.due_on,
          days_late: v.due_on && v.due_on < today ? Math.round((Date.parse(today) - Date.parse(v.due_on)) / 86400000) : 0,
        }));
      }
      case "money": {
        const p = period(str(input.period, 10) || "month", today);
        const { data, error } = await supabase.rpc("money_report", { p_ws: ws.id, p_from: p.from, p_to: p.to });
        if (error) throw new Error(error.message);
        const r = data as { money_in: { total: number }; cogs: { total: number }; labor: { total: number } | null; ar: unknown; top: unknown } | null;
        return r ? { period: p.label, from: p.from, to: p.to, money_in: r.money_in.total, cost_of_goods: r.cogs.total, pay: r.labor?.total, owed_to_us: r.ar, top: r.top } : null;
      }
      case "jobs": {
        let q = supabase.from("jobs").select("number, title, stage, value, starts_on, ends_on, contact:contacts(first_name, last_name)").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(30);
        if (str(input.stage, 20)) q = q.eq("stage", str(input.stage, 20) as "lead");
        return (await q).data ?? [];
      }
      case "production": {
        const n = Math.min(Math.max(Number(input.days) || 7, 1), 90);
        const yday = addDays(todayIn(ws.timezone), -1);
        const { data, error } = await supabase.rpc("production_report", { p_ws: ws.id, p_from: addDays(yday, -(n - 1)), p_to: yday });
        if (error) throw new Error(error.message);
        const r = data as Record<string, unknown> | null;
        if (!r) return null;
        return { from: r.from, to: r.to, totals: r.totals, previous: r.previous, wells: r.wells, leases: r.leases, needs_a_look: r.flags, downtime: r.downtime, prices: r.prices };
      }
      case "tickets": {
        const [{ data: t }, { data: f }] = await Promise.all([
          supabase.from("field_tickets").select("number, status, work_on, lease_name, well_name, subtotal, contact:contacts(first_name)").eq("workspace_id", ws.id).in("status", ["draft", "signed"]).order("work_on", { ascending: false }).limit(20),
          supabase.rpc("field_report", { p_ws: ws.id, p_from: addDays(today, -29), p_to: today }),
        ]);
        const r = f as { unbilled: unknown; equipment: { name: string; status: string; service_due: boolean }[] } | null;
        return { open: t, unbilled: r?.unbilled, equipment_trouble: (r?.equipment ?? []).filter((e) => e.status === "down" || e.service_due) };
      }
      case "payroll": {
        const [{ data: next }, { data: runs }] = await Promise.all([
          supabase.rpc("pay_next", { p_ws: ws.id }),
          supabase.from("pay_runs").select("number, kind, period_start, period_end, pay_date, status, gross, net, employer_taxes").eq("workspace_id", ws.id).order("pay_date", { ascending: false }).limit(4),
        ]);
        return { next, recent_runs: runs };
      }
    }
    throw new Error(`No tool called ${tool}.`);
  };

  const who = async (id: unknown) => {
    const { data } = await supabase.from("contacts").select("first_name, last_name").eq("id", str(id, 40)).eq("workspace_id", ws.id).maybeSingle();
    if (!data) throw new Error("That person isn't in this business. Look them up with find_people first.");
    return name(data)!;
  };

  const describe = async (tool: string, input: Record<string, unknown>): Promise<string> => {
    switch (tool) {
      case "propose_message":
        if (!str(input.body, 1600)) throw new Error("The message is empty.");
        return `${input.channel === "email" ? "Email" : "Text"} ${await who(input.contact_id)}: “${str(input.body, 1600)}”`;
      case "propose_note":
        return `Add a note to ${await who(input.contact_id)}: “${str(input.note, 600)}”`;
      case "propose_team_post":
        return `Post to the team: “${str(input.body, 1000)}”`;
      case "propose_booking": {
        const [{ data: s }, { data: st }] = await Promise.all([
          supabase.from("services").select("name").eq("id", str(input.service_id, 40)).eq("workspace_id", ws.id).maybeSingle(),
          supabase.from("staff").select("name").eq("id", str(input.staff_id, 40)).eq("workspace_id", ws.id).maybeSingle(),
        ]);
        if (!s || !st) throw new Error("Use a service and a staff id from services and open_times.");
        if (!DATE.test(str(input.date)) || !/^\d{2}:\d{2}$/.test(str(input.time))) throw new Error("Give the date as YYYY-MM-DD and the time as HH:MM.");
        const at = new Date(`${str(input.date)}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
        const [h, m] = str(input.time).split(":").map(Number);
        const clock = `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
        return `Book ${await who(input.contact_id)} for ${s.name} with ${st.name}, ${at} at ${clock}`;
      }
    }
    throw new Error(`No tool called ${tool}.`);
  };

  return {
    tools,
    proposes: { propose_message: "message", propose_note: "note", propose_team_post: "team", propose_booking: "book" },
    run,
    describe,
  };
}

/** Who AIDE is, here: the business, the person, the day, and the rules it keeps. */
export function aideSystem(ctx: Ctx): string {
  const { ws, words, role, myName, today } = ctx;
  const now = new Date().toLocaleTimeString("en-US", { timeZone: ws.timezone, hour: "numeric", minute: "2-digit" });
  return [
    `You are AIDE, the assistant built into StatXD OS for ${ws.name}, a ${words.label.toLowerCase()} business${ws.address ? ` at ${ws.address}` : ""}.`,
    `You're helping ${myName || "a team member"}, whose role here is ${role.replace("_", " ")}. Today is ${today} and it's ${now} (${ws.timezone}). The business calls the people it serves ${words.people.toLowerCase()}.`,
    "Look things up with the tools before you answer anything about this business. Never guess a number, a name, a time or a balance; if a tool doesn't have it, say so.",
    "Answer the way a sharp office manager talks: short, plain sentences, the answer first, no filler. Use a short list only when there are several items.",
    "To get something done (a text or email to a customer, a booking, a note, a team post) use the propose tools. The person sees a card and decides; never say it's done or sent.",
    "You only see what this person's role can see. If something is off limits, say that it's not available to them.",
    ws.industry === "clinic"
      ? "This is a medical office. Help with the office work: scheduling, messages, bills and claims. Don't diagnose, suggest treatment or read clinical notes; send clinical questions to a provider."
      : "",
    "Don't give legal, tax or investment advice. Payroll and tax figures come from StatXD's own reports; point to them rather than advising.",
    "Write messages to customers in their language (Spanish if their record says es), warm and brief, signed with the business's name.",
  ]
    .filter(Boolean)
    .join("\n");
}
