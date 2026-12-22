import { createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * The database's promises, checked against the real migrations on an
 * in-memory Postgres: tenants can't see each other, roles see only what
 * they should, charts can only be read through the logged function,
 * stock follows its moves, and the demo builds itself.
 */

const db = new PGlite({ extensions: { pgcrypto, btree_gist } });

/* Just enough of Supabase for the migrations to run as they do there. */
const SUPABASE = `
create role anon nologin; create role authenticated nologin;
create schema auth;
create table auth.users (instance_id uuid, id uuid primary key, aud text, role text, email text unique, encrypted_password text,
  email_confirmed_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
  confirmation_token text, recovery_token text, email_change_token_new text, email_change text);
create table auth.identities (id uuid primary key, user_id uuid references auth.users (id) on delete cascade, provider_id text,
  identity_data jsonb, provider text, last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz);
create table auth.mfa_factors (id uuid primary key, user_id uuid not null references auth.users (id) on delete cascade, friendly_name text, factor_type text not null,
  status text not null, secret text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated; grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
`;

type Row = Record<string, unknown>;
const q = async (sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];

/** Runs as a signed-in user, the way PostgREST would. */
async function as<T>(user: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${user ? "authenticated" : "anon"}`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user ?? ""]);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
  }
}

/** As a signed-in user whose session has (or hasn't) done the second step of signing in. */
async function asAal<T>(user: string, aal: "aal1" | "aal2", fn: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: user, role: "authenticated", aal })]);
  try {
    return await as(user, fn);
  } finally {
    await db.query("select set_config('request.jwt.claims', '', false)");
  }
}

const demo: Record<string, { user: string; ws: string }> = {};

beforeAll(async () => {
  await db.exec(SUPABASE);
  const dir = join(__dirname, "..", "supabase", "migrations");
  for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
  for (const r of await q("select industry, user_id, workspace_id from public.demo_accounts"))
    demo[r.industry as string] = { user: r.user_id as string, ws: r.workspace_id as string };
}, 120_000);

describe("the demos", () => {
  it("builds five working businesses", async () => {
    expect(Object.keys(demo).sort()).toEqual(["clinic", "contractor", "oil_gas", "restaurant", "wellness"]);
    const counts = await q(`
      select w.industry,
        (select count(*) from public.contacts c where c.workspace_id = w.id)::int as contacts,
        (select count(*) from public.appointments a where a.workspace_id = w.id)::int as appts,
        (select count(*) from public.items i where i.workspace_id = w.id)::int as items,
        (select count(*) from public.invoices v where v.workspace_id = w.id)::int as invoices
      from public.workspaces w order by w.industry`);
    const people: Record<string, number> = { clinic: 236, restaurant: 36, contractor: 36, wellness: 94, oil_gas: 4 };
    for (const c of counts) {
      expect(c.contacts as number).toBeGreaterThanOrEqual(people[c.industry as string]);
      expect(c.items as number).toBeGreaterThan(4);
    }
    const clinic = counts.find((c) => c.industry === "clinic")!;
    expect(clinic.appts as number).toBeGreaterThan(60);
    // Notes fit the visit: no strep throat at a blood pressure follow-up, two left to sign.
    expect(await one("select count(*)::int n from public.encounters where status = 'open'")).toEqual({ n: 2 });
    const mismatch = await one(`select count(*)::int n from public.encounters e join public.clinical_notes n on n.encounter_id = e.id
                                 join public.problems p on p.contact_id = e.contact_id
                                where e.visit_type = 'Follow-up visit' and n.codes -> 0 ->> 'code' <> p.icd10`);
    expect(mismatch.n).toBe(0);
    const repeatNew = await one(`select count(*)::int n from (select e.contact_id from public.encounters e where e.visit_type = 'New patient visit' group by 1 having count(*) > 1) x`);
    expect(repeatNew.n).toBe(0);
    const orders = await one(`select count(*)::int n, count(*) filter (where stock_applied)::int applied from public.orders`);
    expect(orders.n as number).toBeGreaterThan(50);
    expect(orders.applied as number).toBeGreaterThan(40);
    // Ingredients came off the shelf as the orders were finished.
    const milk = await one(`select on_hand::float from public.items where name = 'Whole milk'`);
    expect(milk.on_hand as number).toBeLessThan(75);
    // And some of it ran low, which is what the reorder list is for.
    const low = await one(`select count(*)::int n from public.items i join public.workspaces w on w.id = i.workspace_id where w.industry = 'restaurant' and i.on_hand <= i.reorder_point`);
    expect(low.n as number).toBeGreaterThan(1);
    // The audit log isn't flooded by the seed.
    expect(await one("select count(*)::int n from public.audit_log")).toEqual({ n: 0 });
  });
});

describe("walls between businesses", () => {
  it("shows a member their workspace and nothing else", async () => {
    const mine = await as(demo.clinic.user, () => q("select distinct workspace_id from public.contacts"));
    expect(mine).toEqual([{ workspace_id: demo.clinic.ws }]);
    const theirs = await as(demo.clinic.user, () => q("select count(*)::int n from public.items where workspace_id = $1", [demo.restaurant.ws]));
    expect(theirs[0].n).toBe(0);
    await expect(
      as(demo.clinic.user, () => q("insert into public.contacts (workspace_id, first_name) values ($1, 'Intruder')", [demo.restaurant.ws])),
    ).rejects.toThrow(/row-level security/);
    expect(await as(null, () => q("select count(*)::int n from public.contacts"))).toEqual([{ n: 0 }]);
  });
});

describe("the chart", () => {
  let patient = "";
  beforeAll(async () => {
    patient = (await one("select contact_id from public.medications where workspace_id = $1 limit 1", [demo.clinic.ws])).contact_id as string;
  });

  it("can't be read around the logged function", async () => {
    await expect(as(demo.clinic.user, () => q("select * from public.clinical_notes limit 1"))).rejects.toThrow(/permission denied/);
    await expect(as(demo.clinic.user, () => q("select * from public.medications limit 1"))).rejects.toThrow(/permission denied/);
  });

  it("opens through get_chart, and every opening is logged", async () => {
    const chart = (await as(demo.clinic.user, () => one("select public.get_chart($1) c", [patient]))).c as Row;
    expect(chart.role).toBe("owner");
    expect((chart.medications as unknown[]).length).toBeGreaterThan(0);
    const log = await one("select action, table_name, row_id, changed from public.audit_log where action = 'view' order by id desc limit 1");
    expect(log).toMatchObject({ action: "view", table_name: "chart", row_id: patient });
  });

  it("shows the front desk the front office and not the medicine", async () => {
    const desk = (await one("select app.create_auth_user('desk@example.com', 'front-desk-pass', 'Desk') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'front_desk')", [demo.clinic.ws, desk]);
    const chart = (await as(desk, () => one("select public.get_chart($1) c", [patient]))).c as Row;
    expect(chart.insurance).toBeDefined();
    expect(chart.medications).toBeUndefined();
    expect(((chart.encounters as Row[])[0] ?? {}).note ?? null).toBeNull();
    await expect(as(desk, () => q("select public.chart_action($1, 'allergy', '{\"substance\":\"Latex\"}')", [patient]))).rejects.toThrow(/Only providers/);
    await as(desk, () => q("select public.chart_action($1, 'refill_request', '{\"medication\":\"Lisinopril 10 mg\",\"pharmacy\":\"Walgreens\"}')", [patient]));
  });

  it("lists the refills and unsigned notes waiting, by role, and logs the look", async () => {
    const full = (await as(demo.clinic.user, () => one("select public.clinic_queue($1) q", [demo.clinic.ws]))).q as Row;
    expect((full.refills as unknown[]).length).toBeGreaterThan(2);
    const desk = (await one("select id from auth.users where email = 'desk@example.com'")).id as string;
    const front = (await as(desk, () => one("select public.clinic_queue($1) q", [demo.clinic.ws]))).q as Row;
    expect(front.unsigned).toEqual([]);
    expect(await one("select changed from public.audit_log where table_name = 'clinic_queue' order by id desc limit 1")).toEqual({ changed: ["refills"] });
    await expect(as(demo.restaurant.user, () => q("select public.clinic_queue($1)", [demo.clinic.ws]))).rejects.toThrow(/can't open charts/);
  });

  it("keeps the engine room shut", async () => {
    await expect(as(demo.clinic.user, () => q("select app.estimate_to_invoice(gen_random_uuid())"))).rejects.toThrow(/permission denied/);
    await expect(as(demo.clinic.user, () => q("select app.seed_demo($1)", [demo.restaurant.ws]))).rejects.toThrow(/permission denied/);
  });

  it("locks a signed note; corrections are addenda", async () => {
    const enc = (await as(demo.clinic.user, () => one("select public.chart_action($1, 'encounter', '{\"visit_type\":\"Sick visit\"}') r", [patient]))).r as Row;
    const encounter = (await one("select id from public.encounters where contact_id = $1 order by started_at desc limit 1", [patient])).id;
    expect(enc.id).toBeTruthy();
    await expect(as(demo.clinic.user, () => q("select public.chart_action($1, 'note_sign', $2)", [patient, JSON.stringify({ encounter_id: encounter })]))).rejects.toThrow(
      /assessment and a plan/,
    );
    await as(demo.clinic.user, () =>
      q("select public.chart_action($1, 'note_sign', $2)", [patient, JSON.stringify({ encounter_id: encounter, assessment: "Viral URI.", plan: "Fluids, rest." })]),
    );
    await expect(as(demo.clinic.user, () => q("select public.chart_action($1, 'note_save', $2)", [patient, JSON.stringify({ encounter_id: encounter, plan: "Changed" })]))).rejects.toThrow(
      /signed/,
    );
    await as(demo.clinic.user, () => q("select public.chart_action($1, 'addendum', $2)", [patient, JSON.stringify({ encounter_id: encounter, text: "Called back, improving." })]));
    const n = await one("select status, jsonb_array_length(addenda) a from public.clinical_notes where encounter_id = $1", [encounter]);
    expect(n).toEqual({ status: "signed", a: 1 });
  });

  it("gives a vaccine from the soonest-expiring good lot, never an expired one", async () => {
    const flu = (await one("select id, on_hand::float from public.items where workspace_id = $1 and sku = 'VAC-FLU'", [demo.clinic.ws])) as Row;
    const before = (await q("select id from public.immunizations where contact_id = $1", [patient])).map((r) => r.id);
    await as(demo.clinic.user, () => q("select public.chart_action($1, 'immunization', $2)", [patient, JSON.stringify({ item_id: flu.id, site: "Left deltoid" })]));
    // The shot just given (the demo's own shots can be dated later today).
    const shot = await one("select lot from public.immunizations where contact_id = $1 and not (id = any ($2::uuid[]))", [patient, before]);
    expect(shot.lot).toBe("FLU-A231");
    expect((await one("select on_hand::float from public.items where id = $1", [flu.id])).on_hand).toBe((flu.on_hand as number) - 1);
    // The strep tests: five are in an expired lot and can't be used.
    const strep = (await one("select id from public.items where workspace_id = $1 and sku = 'LAB-STREP'", [demo.clinic.ws])).id;
    await expect(as(demo.clinic.user, () => q("select public.change_stock($1, 'use', 15)", [strep]))).rejects.toThrow(/Not enough unexpired/);
  });
});

describe("operations", () => {
  it("refuses a double booking", async () => {
    const a = await one("select * from public.appointments where workspace_id = $1 and status = 'booked' limit 1", [demo.clinic.ws]);
    await expect(
      as(demo.clinic.user, () =>
        q("insert into public.appointments (workspace_id, staff_id, starts_at, ends_at) values ($1, $2, $3, $4)", [demo.clinic.ws, a.staff_id, a.starts_at, a.ends_at]),
      ),
    ).rejects.toThrow(/conflicting key value|exclusion/);
  });

  it("bills a finished appointment and marks the invoice paid when it's paid", async () => {
    const a = await one("select id from public.appointments where workspace_id = $1 and status = 'booked' and price > 0 limit 1", [demo.wellness.ws]);
    const inv = (await as(demo.wellness.user, () => one("select public.complete_appointment($1) id", [a.id]))).id as string;
    const before = await one("select status, total::float from public.invoices where id = $1", [inv]);
    expect(before.status).toBe("open");
    await as(demo.wellness.user, () => q("insert into public.payments (workspace_id, invoice_id, amount) values ($1, $2, $3)", [demo.wellness.ws, inv, before.total]));
    expect((await one("select status from public.invoices where id = $1", [inv])).status).toBe("paid");
  });

  it("drafts reorders for low stock and receives them", async () => {
    const n = (await as(demo.restaurant.user, () => one("select public.draft_reorders($1) n", [demo.restaurant.ws]))).n as number;
    expect(n).toBeGreaterThan(0);
    const po = await one("select id from public.purchase_orders where workspace_id = $1 and status = 'draft' limit 1", [demo.restaurant.ws]);
    await as(demo.restaurant.user, () => q("select public.receive_po($1)", [po.id]));
    expect((await one("select status from public.purchase_orders where id = $1", [po.id])).status).toBe("received");
  });

  it("checks members in, and turns away the lapsed", async () => {
    const ok = await one(
      `select m.contact_id from public.memberships m join public.membership_plans p on p.id = m.plan_id
        where m.workspace_id = $1 and m.status = 'active' and p.period = 'month' and m.renews_on >= current_date
          and not exists (select 1 from public.check_ins c where c.contact_id = m.contact_id and c.at > now() - interval '2 hours') limit 1`,
      [demo.wellness.ws],
    );
    const res = (await as(demo.wellness.user, () => one("select public.check_in($1) r", [ok.contact_id]))).r as Row;
    expect(res.ok).toBe(true);
    const again = (await as(demo.wellness.user, () => one("select public.check_in($1) r", [ok.contact_id]))).r as Row;
    expect(again).toMatchObject({ ok: false, reason: expect.stringMatching(/Already checked in/) });
  });

  it("logs writes with who made them", async () => {
    await as(demo.contractor.user, () => q("update public.jobs set stage = 'estimating' where workspace_id = $1 and stage = 'lead'", [demo.contractor.ws]));
    const log = await one("select user_id, action, table_name, changed from public.audit_log where table_name = 'jobs' order by id desc limit 1");
    expect(log).toMatchObject({ user_id: demo.contractor.user, action: "update", changed: ["stage"] });
  });

  it("can't be talked out of logging by a signed-in user", async () => {
    const before = (await one("select count(*)::int n from public.audit_log")).n as number;
    await as(demo.contractor.user, async () => {
      await q("select set_config('app.seeding', 'on', false)");
      await q("update public.jobs set notes = 'quiet change' where workspace_id = $1 and stage = 'estimating'", [demo.contractor.ws]);
      await q("select set_config('app.seeding', 'off', false)");
    });
    expect((await one("select count(*)::int n from public.audit_log")).n as number).toBeGreaterThan(before);
  });
});

describe("billing and coding", () => {
  let billing = "";
  let enc: Row = {};
  let claim = "";
  let batch = "";
  beforeAll(async () => {
    billing = (await one("select app.create_auth_user('biller@example.com', 'biller-pass-123', 'Biller') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'billing')", [demo.clinic.ws, billing]);
    // A signed visit from yesterday waiting to be coded, for an insured patient not seen in the last few days.
    const pat = await one(
      `select c.id as contact_id, p.id as policy_id from public.contacts c join public.insurance_policies p on p.contact_id = c.id and p.active
        where c.workspace_id = $1 and not exists (select 1 from public.claims x where x.contact_id = c.id and x.service_date >= current_date - 3)
          and not exists (select 1 from public.encounters x where x.contact_id = c.id and x.started_at > now() - interval '3 days') limit 1`,
      [demo.clinic.ws],
    );
    const prov = await one("select id from public.staff where workspace_id = $1 and npi is not null limit 1", [demo.clinic.ws]);
    const e = await one(
      `insert into public.encounters (workspace_id, contact_id, provider_id, visit_type, reason, status, started_at, signed_at)
       values ($1, $2, $3, 'Sick visit', 'Cough', 'signed', now() - interval '1 day', now() - interval '23 hours') returning id`,
      [demo.clinic.ws, pat.contact_id, prov.id],
    );
    await q(
      `insert into public.clinical_notes (workspace_id, encounter_id, subjective, objective, assessment, plan, codes, status)
       values ($1, $2, 'Cough for 5 days.', 'Lungs clear.', 'Acute upper respiratory infection, viral.', 'Fluids and rest.', '[{"code": "J06.9", "label": "Acute URI"}]', 'signed')`,
      [demo.clinic.ws, e.id],
    );
    enc = { id: e.id, contact_id: pat.contact_id, policy_id: pat.policy_id };
    await q("update public.contacts set sex = 'F', address = '12 Elm St', city = 'San Antonio', state = 'TX', zip = '78229' where id = $1", [enc.contact_id]);
    await q(
      "update public.insurance_policies set eligibility = 'active', checked_at = now(), member_id = case payer when 'Medicare' then '1EG4TE5MK73' else 'XJH123456789' end where id = $1",
      [enc.policy_id],
    );
  });

  it("checks NPIs the way the registry does", async () => {
    expect(await one("select app.npi_valid('1234567893') good, app.npi_valid('1234567890') bad, app.npi_make('123456789') made")).toEqual({ good: true, bad: false, made: "1234567893" });
  });

  it("shows the coding queue to billing and providers only, and logs the look", async () => {
    const list = (await as(billing, () => one("select public.coding_queue($1) q", [demo.clinic.ws]))).q as Row[];
    expect(list.some((r) => r.encounter_id === enc.id)).toBe(true);
    expect((await one("select table_name from public.audit_log order by id desc limit 1")).table_name).toBe("coding_queue");
    const desk = (await one("select id from auth.users where email = 'desk@example.com'")).id as string;
    await expect(as(desk, () => q("select public.coding_queue($1)", [demo.clinic.ws]))).rejects.toThrow(/can't see coding/);
    const ctx = (await as(billing, () => one("select public.coding_context($1) c", [enc.id]))).c as Row;
    expect((ctx.note as Row).codes).toBeTruthy();
    expect(Object.keys(ctx.fees as Row)).toContain("99213");
  });

  it("codes a visit into a claim, checks it, and holds it until the errors are fixed", async () => {
    claim = (
      await as(billing, () =>
        one("select public.claim_save(null, $1) id", [
          JSON.stringify({ encounter_id: enc.id, diagnoses: ["j06.9", "Z23"], lines: [{ code: "99213", pointers: [1] }, { code: "90656", pointers: [2] }] }),
        ]),
      )
    ).id as string;
    const draft = await one("select status, charge::float, diagnoses, issues from public.claims where id = $1", [claim]);
    expect(draft).toMatchObject({ status: "draft", charge: 190, diagnoses: ["J06.9", "Z23"] });
    expect((draft.issues as Row[]).map((i) => i.message)).toContain("A vaccine is billed without its administration code.");
    await expect(as(billing, () => q("select public.claim_action($1, 'ready')", [claim]))).rejects.toThrow(/Fix this first: A vaccine/);
    await as(billing, () =>
      q("select public.claim_save($1, $2)", [
        claim,
        JSON.stringify({ lines: [{ code: "99213", modifiers: ["25"], pointers: [1] }, { code: "90656", pointers: [2] }, { code: "90471", pointers: [2] }] }),
      ]),
    );
    await as(billing, () => q("select public.claim_action($1, 'ready')", [claim]));
    expect(await one("select status, charge::float from public.claims where id = $1", [claim])).toEqual({ status: "ready", charge: 225 });
    expect((await one("select billing from public.encounters where id = $1", [enc.id])).billing).toBe("claim");
    await expect(as(billing, () => q("select public.claim_save(null, $1)", [JSON.stringify({ encounter_id: enc.id, diagnoses: ["J06.9"] })]))).rejects.toThrow(
      /duplicate key|unique/,
    );
  });

  it("sends ready claims in a batch, with everything the 837 needs, and logs the export", async () => {
    const sent = (await as(billing, () => one("select public.claims_submit($1, $2) r", [demo.clinic.ws, [claim]]))).r as Row;
    expect(sent.count).toBe(1);
    batch = sent.id as string;
    expect((await one("select status from public.claims where id = $1", [claim])).status).toBe("submitted");
    const file = (await as(billing, () => one("select public.claim_export($1) f", [batch]))).f as Row;
    expect((file.practice as Row).npi).toBe("1234567893");
    const c = (file.claims as Row[])[0];
    expect((c.lines as Row[]).map((l) => l.code)).toEqual(["99213", "90656", "90471"]);
    expect(["XJH123456789", "1EG4TE5MK73"]).toContain((c.policy as Row).member_id);
    expect((await one("select table_name from public.audit_log order by id desc limit 1")).table_name).toBe("claim_export");
  });

  it("posts an insurer's payment: contracted write-offs, and the patient's share less what they paid at the desk", async () => {
    const c = await one("select number, contact_id, service_date from public.claims where id = $1", [claim]);
    const collected = Number(
      (
        await one(
          `select coalesce(sum(p.amount), 0)::float s from public.invoices i join public.invoice_lines il on il.invoice_id = i.id join public.payments p on p.invoice_id = i.id
            where i.contact_id = $1 and i.issued_on = $2 and il.description like 'Copay%'`,
          [c.contact_id, c.service_date],
        )
      ).s,
    );
    const remit = {
      payer_name: "Whoever",
      trace: "EFT000123",
      paid_on: "2026-12-01",
      amount: 135,
      claims: [
        {
          claim_number: String(c.number),
          status_code: "1",
          payer_claim_number: "26335000123",
          lines: [
            { line_no: 1, paid: 80, allowed: 120, adjustments: [{ group: "CO", reason: "45", amount: 25 }, { group: "PR", reason: "1", amount: 40 }] },
            { line_no: 2, paid: 30, allowed: 30, adjustments: [{ group: "CO", reason: "45", amount: 15 }] },
            { line_no: 3, paid: 25, allowed: 25, adjustments: [{ group: "CO", reason: "45", amount: 10 }] },
          ],
        },
        { claim_number: "999999", paid: 10, lines: [] },
      ],
    };
    const r = (await as(billing, () => one("select public.remit_post($1, $2) r", [demo.clinic.ws, JSON.stringify(remit)]))).r as Row;
    expect(r.posted).toBe(1);
    expect(r.unmatched).toEqual([{ claim_number: "999999", paid: "10" }]);
    const after = await one("select status, paid::float, patient_resp::float, adjustment::float, allowed::float, payer_claim_number, patient_invoice_id from public.claims where id = $1", [claim]);
    expect(after).toMatchObject({ status: "paid", paid: 135, patient_resp: 40, adjustment: 50, allowed: 175, payer_claim_number: "26335000123" });
    expect((await one("select detail from public.claim_events where claim_id = $1 and kind = 'remit'", [claim])).detail).toMatch(/payment EFT000123/);
    if (collected >= 40) expect(after.patient_invoice_id).toBeNull();
    else expect(Number((await one("select total from public.invoices where id = $1", [after.patient_invoice_id])).total)).toBe(40 - collected);
  });

  it("records a denial in plain words, and lets billing appeal it", async () => {
    const c = await one("select id, number from public.claims where workspace_id = $1 and status in ('submitted', 'accepted') limit 1", [demo.clinic.ws]);
    const lines = (await q("select line_no, charge::float from public.claim_lines where claim_id = $1", [c.id])).map((l) => ({
      line_no: l.line_no,
      paid: 0,
      adjustments: [{ group: "CO", reason: "50", amount: l.charge }],
    }));
    await as(billing, () => q("select public.remit_post($1, $2)", [demo.clinic.ws, JSON.stringify({ payer_name: "Whoever", claims: [{ claim_number: String(c.number), status_code: "4", lines }] })]));
    expect(await one("select status, denial, adjustment::float from public.claims where id = $1", [c.id])).toEqual({ status: "denied", denial: "CO-50", adjustment: 0 });
    expect((await one("select detail from public.claim_events where claim_id = $1 and kind = 'denied'", [c.id])).detail).toMatch(/Not medically necessary/);
    await as(billing, () => q("select public.claim_action($1, 'appeal', '{\"note\":\"Sent the note and the strep result\"}')", [c.id]));
    expect((await one("select status from public.claims where id = $1", [c.id])).status).toBe("appealed");
  });

  it("sends a corrected claim with the insurer's claim number, instead of editing one they have", async () => {
    await expect(as(billing, () => q("select public.claim_save($1, '{}')", [claim]))).rejects.toThrow(/with the insurer/);
    const r = (await as(billing, () => one("select public.claim_action($1, 'replace') r", [claim]))).r as Row;
    const fixed = await one("select frequency, payer_claim_number, status, issues from public.claims where id = $1", [r.id]);
    expect(fixed).toMatchObject({ frequency: "7", payer_claim_number: "26335000123", status: "draft" });
    expect((fixed.issues as Row[]).some((i) => /already a claim/.test(i.message as string))).toBe(false);
    expect((await one("select status from public.claims where id = $1", [claim])).status).toBe("closed");
  });

  it("bills an uninsured visit at the self-pay price, once", async () => {
    const e = (await one("select id from public.encounters where workspace_id = $1 and billing = 'self_pay' limit 1", [demo.clinic.ws])).id;
    await q("update public.encounters set billing = 'pending' where id = $1", [e]);
    const inv = (await as(billing, () => one("select public.bill_self_pay($1, '{99213}') id", [e]))).id;
    expect(Number((await one("select unit_price from public.invoice_lines where invoice_id = $1", [inv])).unit_price)).toBe(101.5);
    await expect(as(billing, () => q("select public.bill_self_pay($1, '{99213}')", [e]))).rejects.toThrow(/already billed/);
  });

  it("keeps claims from the front desk and from other businesses, and changes them only through the functions", async () => {
    const desk = (await one("select id from auth.users where email = 'desk@example.com'")).id as string;
    expect((await as(desk, () => one("select count(*)::int n from public.claims"))).n).toBe(0);
    await expect(as(desk, () => q("select public.claim_action($1, 'note', '{}')", [claim]))).rejects.toThrow(/Only billing/);
    await expect(as(demo.restaurant.user, () => q("select public.claim_view($1)", [claim]))).rejects.toThrow(/Not found/);
    await expect(as(billing, () => q("update public.claims set paid = 1000 where id = $1", [claim]))).rejects.toThrow(/permission denied/);
    expect((await as(billing, () => one("select public.billing_counts($1) b", [demo.clinic.ws]))).b).toMatchObject({ to_code: expect.any(Number), ready: expect.any(Number) });
  });
});

describe("the money report", () => {
  it("adds up money in, cost of goods, pay and sales tax for each business", async () => {
    const got: Record<string, Row> = {};
    for (const ind of ["clinic", "restaurant", "contractor", "wellness"]) {
      got[ind] = (await as(demo[ind].user, () => one("select public.money_report($1, current_date - 30, current_date) r", [demo[ind].ws]))).r as Row;
      expect(Number((got[ind].money_in as Row).total)).toBeGreaterThan(0);
      expect(((got[ind].labor as Row).people as Row[]).length).toBeGreaterThan(0);
    }
    expect(Number(((got.clinic.money_in as Row).insurance as Row).amount)).toBeGreaterThan(0);
    const tax = await one(
      "select coalesce(sum(tax), 0)::float t from public.orders where workspace_id = $1 and status = 'completed' and placed_at >= (current_date - 30)::timestamp at time zone 'America/Chicago'",
      [demo.restaurant.ws],
    );
    expect(Number((got.restaurant.sales_tax as Row).tax)).toBeCloseTo(Number(tax.t), 2);
    expect(Number((got.restaurant.cogs as Row).total)).toBeGreaterThan(0);
    const people = (got.clinic.labor as Row).people as Row[];
    const doc = people.find((p) => p.pay_type === "salary")!;
    expect(Number(doc.gross)).toBeCloseTo((Number(doc.rate) * 31) / 365, 1);
    expect(people.some((p) => p.pay_type === "hourly" && Number(p.hours) > 40 && Number(p.gross) > 0)).toBe(true);
    expect((await one("select table_name from public.audit_log order by id desc limit 1")).table_name).toBe("money_report");
  });

  it("shows billing the money but not the pay, and the front desk neither", async () => {
    const billing = (await one("select id from auth.users where email = 'biller@example.com'")).id as string;
    const r = (await as(billing, () => one("select public.money_report($1, current_date - 7, current_date) r", [demo.clinic.ws]))).r as Row;
    expect(r.labor).toBeNull();
    const desk = (await one("select id from auth.users where email = 'desk@example.com'")).id as string;
    await expect(as(desk, () => q("select public.money_report($1, current_date - 7, current_date)", [demo.clinic.ws]))).rejects.toThrow(/can't see the money report/);
  });
});

describe("payroll", () => {
  it("withholds federal income tax the way Publication 15-T does", async () => {
    const fit = async (...a: unknown[]) => Number((await one("select app.fit_withholding($1, $2, $3, $4, $5, $6, $7, $8, $9) f", a)).f);
    // 2026, single, every two weeks, $2,000: ($52,000 − $8,600 − $19,900) × 12% + $1,240, over 26 periods.
    expect(await fit(2026, "single", false, 2000, 26, 0, 0, 0, 0)).toBe(156.15);
    // 2027, married, monthly, $8,000, $4,400 in credits.
    expect(await fit(2027, "married", false, 8000, 12, 0, 0, 4400, 0)).toBe(218.67);
    // Step 2 checked uses the higher-rate table; extra withholding is added on top.
    expect(await fit(2026, "single", true, 2000, 26, 0, 0, 0, 20)).toBeGreaterThan(await fit(2026, "single", false, 2000, 26, 0, 0, 0, 20));
    // Under the standard deduction: nothing but the extra.
    expect(await fit(2026, "married", false, 500, 26, 0, 0, 0, 15)).toBe(15);
  });

  it("splits hours into overtime by workweek, and stops Social Security and FUTA at their wage bases", async () => {
    const owner = (await one("select app.create_auth_user('payroll@shop.example.com', 'payroll-pass-123', 'Owner') id")).id as string;
    const ws = (await one("insert into public.workspaces (name, slug, industry) values ('Lone Star Pipe', 'lone-star-pipe', 'retail') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'owner', 'Owner')", [ws, owner]);
    await q("insert into public.payroll_settings (workspace_id, legal_name, ein, frequency, period_anchor) values ($1, 'Lone Star Pipe, LLC', '74-1111111', 'weekly', date '2026-12-12')", [ws]);
    const add = async (name: string, kind: string, rate: number) => {
      const id = (await one("insert into public.staff (workspace_id, name, title) values ($1, $2, 'Hand') returning id", [ws, name])).id as string;
      await q("insert into public.staff_pay (staff_id, workspace_id, pay_type, rate) values ($1, $2, $3, $4)", [id, ws, kind, rate]);
      await q("insert into public.employees (staff_id, workspace_id, w4_on_file, filing_status) values ($1, $2, true, 'single')", [id, ws]);
      return id;
    };
    const hand = await add("Rio Garza", "hourly", 20);
    const boss = await add("Big Earner", "hourly", 20);
    // Mon Dec 7 to Fri Dec 11, 2026: nine hours a day is 45 in the week.
    for (let d = 7; d <= 11; d++) {
      await q("insert into public.time_entries (workspace_id, staff_id, clock_in, clock_out) values ($1, $2, $3, $4)", [ws, hand, `2026-12-${d}T14:00:00Z`, `2026-12-${d}T23:00:00Z`]);
    }
    // Earlier this year, the big earner was paid almost up to the wage bases.
    const past = (await one("insert into public.pay_runs (workspace_id, period_start, period_end, pay_date, status) values ($1, '2026-06-01', '2026-06-07', '2026-06-10', 'paid') returning id", [ws])).id;
    await q("insert into public.pay_stubs (workspace_id, run_id, staff_id, gross, ss_wages, medicare_wages, futa_wages, suta_wages) values ($1, $2, $3, 199500, 184000, 199500, 6500, 8800)", [ws, past, boss]);
    const run = (await one("insert into public.pay_runs (workspace_id, period_start, period_end, pay_date) values ($1, '2026-12-06', '2026-12-12', '2026-12-16') returning id", [ws])).id as string;
    await as(owner, () => q("select public.pay_run_change($1, 'add', $2)", [run, JSON.stringify({ staff_id: boss, kind: "bonus", amount: 1000, note: "Year end" })]));
    const stub = async (id: string) => one("select * from public.pay_stubs where run_id = $1 and staff_id = $2", [run, id]);
    const h = await stub(hand);
    expect(h).toMatchObject({ regular_hours: "40.00", overtime_hours: "5.00", gross: "950.00", overtime_premium: "50.00", ss: "58.90", medicare: "13.78" });
    expect(Number(h.net)).toBeCloseTo(950 - Number(h.fit) - 58.9 - 13.78, 2);
    const b = await stub(boss);
    expect(b).toMatchObject({ gross: "1000.00", ss_wages: "500.00", ss: "31.00", addl_medicare: "4.50", futa_wages: "500.00", futa: "3.00", suta_wages: "200.00", suta: "5.40" });
  });

  it("runs the period that just ended, locks it on approval, and shows people their own stubs", async () => {
    const paid = await q("select status, gross::float from public.pay_runs where workspace_id = $1 order by period_end", [demo.clinic.ws]);
    expect(paid.map((r) => r.status)).toEqual(["paid", "paid"]);
    expect(paid.every((r) => (r.gross as number) > 1000)).toBe(true);
    const run = (await as(demo.clinic.user, () => one("select public.pay_run_start($1) id", [demo.clinic.ws]))).id as string;
    await expect(as(demo.clinic.user, () => q("select public.pay_run_start($1)", [demo.clinic.ws]))).rejects.toThrow(/already has a run/);
    const draft = await one("select status, warnings from public.pay_runs where id = $1", [run]);
    expect(draft.status).toBe("draft");
    expect((draft.warnings as string[]).join(" ")).toMatch(/no W-4 on file/);
    // Nobody but owners and managers sees payroll.
    const billing = (await one("select id from auth.users where email = 'biller@example.com'")).id as string;
    expect(await as(billing, () => q("select * from public.pay_runs"))).toEqual([]);
    await expect(as(billing, () => q("select public.pay_run_start($1)", [demo.clinic.ws]))).rejects.toThrow(/Only owners and managers/);
    await expect(as(demo.clinic.user, () => q("update public.pay_stubs set net = 99999 where run_id = $1", [run]))).rejects.toThrow(/permission denied/);
    // A nurse with a login sees her own stub once it's approved, and no one else's.
    const nurse = (await one("select s.id from public.staff s join public.pay_stubs p on p.staff_id = s.id where p.run_id = $1 and s.title = 'Triage nurse'", [run])).id as string;
    const login = (await one("select app.create_auth_user('rosa@larkspur.example.com', 'rosa-pass-123', 'Rosa') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'staff')", [demo.clinic.ws, login]);
    await q("update public.staff set user_id = $1 where id = $2", [login, nurse]);
    expect(await as(login, () => q("select id from public.pay_stubs where run_id = $1", [run]))).toEqual([]);
    await as(demo.clinic.user, () => q("select public.pay_run_change($1, 'approve')", [run]));
    const mine = await as(login, () => q("select staff_id from public.pay_stubs"));
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((m) => m.staff_id === nurse)).toBe(true);
    expect((await one("select count(*)::int n from public.pay_stubs where run_id = $1 and pay_method = 'check' and net > 0 and check_number is null", [run])).n).toBe(0);
    await expect(as(demo.clinic.user, () => q("select public.pay_run_change($1, 'add', $2)", [run, JSON.stringify({ staff_id: nurse, kind: "bonus", amount: 50 })]))).rejects.toThrow(/approved/);
  });

  it("pays a bonus on its own check at the flat supplemental rate, and pays salaried non-exempt overtime", async () => {
    const ws = demo.contractor.ws;
    const off = (await as(demo.contractor.user, () => one("select public.pay_run_start($1, 'off_cycle', current_date + 3) id", [ws]))).id as string;
    const lead = (await one("select s.id from public.staff s join public.employees e on e.staff_id = s.id where s.workspace_id = $1 and s.title = 'Crew lead' order by s.name limit 1", [ws])).id as string;
    await as(demo.contractor.user, () => q("select public.pay_run_change($1, 'add', $2)", [off, JSON.stringify({ staff_id: lead, kind: "bonus", amount: 1500, note: "Year end" })]));
    const b = await one("select gross, fit, fit_wages, regular_hours from public.pay_stubs where run_id = $1 and staff_id = $2", [off, lead]);
    expect(b.gross).toBe("1500.00");
    expect(b.regular_hours).toBe("0.00");
    expect(Number(b.fit)).toBeCloseTo(Number(b.fit_wages) * 0.22, 2);
    expect((await one("select count(*)::int n from public.pay_stubs where run_id = $1", [off])).n).toBe(1);
    // A salaried estimator who isn't exempt gets time and a half past 40, at the salary's hourly rate.
    const est = (await one("select s.id from public.staff s where s.workspace_id = $1 and s.title = 'Estimator'", [ws])).id as string;
    await q("update public.employees set exempt = false where staff_id = $1", [est]);
    await q("insert into public.time_entries (workspace_id, staff_id, clock_in, clock_out) values ($1, $2, now() - interval '30 days', now() - interval '30 days' + interval '1 minute')", [ws, est]);
    const run = (await as(demo.contractor.user, () => one("select public.pay_run_start($1) id", [ws]))).id as string;
    const st = await one("select overtime_hours::float ot, overtime_premium::float prem, earnings from public.pay_stubs where run_id = $1 and staff_id = $2", [run, est]);
    if ((st.ot as number) > 0) {
      const ot = (st.earnings as Row[]).find((x) => x.kind === "overtime")!;
      expect(Number(ot.rate)).toBeCloseTo((68000 / 2080) * 1.5, 2);
      expect(st.prem as number).toBeCloseTo((st.ot as number) * (68000 / 2080) * 0.5, 1);
    }
    expect((st.earnings as Row[]).some((x) => x.kind === "salary")).toBe(true);
  });

  it("shows a stub with the year to date, and lists a person's own pay", async () => {
    const stub = (await one("select st.id from public.pay_stubs st join public.pay_runs r on r.id = st.run_id where r.workspace_id = $1 and r.status = 'paid' order by r.pay_date desc limit 1", [demo.restaurant.ws])).id as string;
    const v = (await as(demo.restaurant.user, () => one("select public.pay_stub_view($1) v", [stub]))).v as Row;
    expect(Number((v.ytd as Row).gross)).toBeGreaterThanOrEqual(Number((v.stub as Row).gross));
    expect((v.business as Row).ein).toMatch(/^74-/);
    const stranger = (await one("select app.create_auth_user('nosy@example.com', 'nosy-pass-123', 'Nosy') id")).id as string;
    expect((await as(stranger, () => one("select public.pay_stub_view($1) v", [stub]))).v).toBeNull();
    expect((await as(stranger, () => one("select public.my_pay($1) v", [demo.restaurant.ws]))).v).toEqual([]);
  });

  it("adds up the quarter for Form 941 and the TWC report, and the year for W-2s", async () => {
    const r = (await as(demo.clinic.user, () => one("select public.payroll_report($1, extract(year from current_date)::int, extract(quarter from current_date)::int) r", [demo.clinic.ws]))).r as Row;
    const f = r.f941 as Row;
    expect(Number(f.wages)).toBeGreaterThan(0);
    expect(Number(f.fit)).toBeGreaterThan(0);
    // Line 7: the computed taxes and what was actually withheld differ by cents at most.
    const computed = Number(f.fit) + Number(f.ss_tax) + Number(f.medicare_tax) + Number(f.addl_medicare_tax);
    expect(Math.abs(computed - Number(f.actual))).toBeLessThan(1);
    expect(Number((r.twc as Row).tax)).toBeCloseTo(Number((r.twc as Row).taxable) * 0.027, 1);
    const y = (await as(demo.clinic.user, () => one("select public.payroll_report($1, extract(year from current_date)::int) r", [demo.clinic.ws]))).r as Row;
    expect((y.w2 as Row[]).length).toBeGreaterThan(3);
  });
});

describe("oil and gas", () => {
  const ws = () => demo.oil_gas.ws;
  const owner = () => demo.oil_gas.user;
  let pumper = "";

  beforeAll(async () => {
    pumper = (await one("select app.create_auth_user('benny@escondido.example.com', 'benny-pass-123', 'Benny') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'staff', 'Benny Ochoa')", [ws(), pumper]);
  });

  it("rolls the gauge sheet up into production, value and what needs a look", async () => {
    const r = (await as(owner(), () => one("select public.production_report($1, (current_date - 14)::date, (current_date - 1)::date) r", [ws()]))).r as Row;
    const t = r.totals as Row;
    expect(Number(t.oil)).toBeGreaterThan(1000);
    expect(Number(t.boe)).toBeCloseTo(Number(t.oil) + Number(t.gas) / 6, 1);
    const flags = (r.flags as Row[]).map((f) => `${f.name}: ${f.kind}`);
    expect(flags).toEqual(expect.arrayContaining(["Dos Rios 1: missing", "Kittredge 1H: down", "Garza Unit 2H: drop", "Pena Ranch 4: water"]));
    expect((r.flags as Row[]).find((f) => f.kind === "down")!.text).toBe("Down 9 hours (power)");
    // Each lease's value: barrels and mcf at the owner's prices, less Texas production tax, times the lease's NRI.
    const garza = (r.leases as Row[]).find((l) => l.name === "Garza Unit")!;
    expect(Number(garza.gross)).toBeCloseTo(Number(garza.oil) * 65 + Number(garza.gas) * 3, 2);
    expect(Number(garza.tax)).toBeCloseTo(Number(garza.oil) * (65 * 0.046 + 0.00625) + Number(garza.gas) * (3 * 0.075 + 0.000667), 2);
    expect(Number(garza.net)).toBeCloseTo((Number(garza.gross) - Number(garza.tax)) * 0.75, 2);
    expect((r.custom as Row[]).map((c) => c.key)).toEqual(["chemical_gal", "tank_ft"]);
  });

  it("lets a pumper log and correct a day's readings, but not for another business or tomorrow", async () => {
    const well = (await one("select id from public.wells where workspace_id = $1 and name = 'Dos Rios 1'", [ws()])).id as string;
    const rows = (v: number) => JSON.stringify([{ well_id: well, oil: v, gas: 540, water: 5, tubing: 620, casing: 890, hours: 24, custom: { tank_ft: 7.5 } }]);
    expect((await as(pumper, () => one("select public.log_readings($1, current_date - 1, $2) n", [ws(), rows(5.5)]))).n).toBe(1);
    await as(pumper, () => q("select public.log_readings($1, current_date - 1, $2)", [ws(), rows(6.25)]));
    const r = await one("select oil_bbl, custom from public.well_readings where well_id = $1 and day = current_date - 1", [well]);
    expect(r.oil_bbl).toBe("6.25");
    expect(r.custom).toEqual({ tank_ft: 7.5 });
    await expect(as(pumper, () => q("select public.log_readings($1, current_date + 2, $2)", [ws(), rows(1)]))).rejects.toThrow(/hasn't happened/);
    await expect(as(demo.clinic.user, () => q("select public.log_readings($1, current_date - 1, $2)", [demo.clinic.ws, rows(1)]))).rejects.toThrow(/isn't in this business/);
    await expect(as(pumper, () => q("insert into public.wells (workspace_id, lease_id, name) select $1, id, 'Wildcat 1' from public.leases where workspace_id = $1 limit 1", [ws()]))).rejects.toThrow();
  });

  it("takes a field ticket from draft to signed to invoiced, and holds it to what was signed", async () => {
    const cust = (await one("select id from public.contacts where workspace_id = $1 and first_name = 'Cuervo Resources'", [ws()])).id as string;
    const pu = await one("select id, meter_hours::float h from public.equipment where workspace_id = $1 and unit_number = 'PU-3'", [ws()]);
    const guides = await one("select id, on_hand::float n from public.items where workspace_id = $1 and name = 'Rod guides, molded'", [ws()]);
    const t = (await as(pumper, () => one("insert into public.field_tickets (workspace_id, contact_id, lease_name, well_name, description, po_number) values ($1, $2, 'Cuervo State', 'Cuervo State 9', 'Pulled rods', '45301') returning id", [ws(), cust]))).id as string;
    await as(pumper, () =>
      q(
        "insert into public.field_ticket_lines (workspace_id, ticket_id, kind, equipment_id, item_id, description, qty, unit, rate) values ($1, $2, 'equipment', $3, null, 'Pulling unit 3', 6, 'hr', 285), ($1, $2, 'material', null, $4, 'Rod guides', 10, 'ea', 14)",
        [ws(), t, pu.id, guides.id],
      ),
    );
    expect((await one("select subtotal from public.field_tickets where id = $1", [t])).subtotal).toBe("1850.00");
    await expect(as(pumper, () => q("update public.field_tickets set status = 'invoiced' where id = $1", [t]))).rejects.toThrow(/permission denied/);
    await expect(as(pumper, () => q("select public.ticket_action($1, 'sign', '{}')", [t]))).rejects.toThrow(/name of the person signing/);
    await as(pumper, () => q("select public.ticket_action($1, 'sign', $2)", [t, JSON.stringify({ name: "J. Whitaker" })]));
    expect((await one("select meter_hours::float h from public.equipment where id = $1", [pu.id])).h).toBe((pu.h as number) + 6);
    expect((await one("select on_hand::float n from public.items where id = $1", [guides.id])).n).toBe((guides.n as number) - 10);
    await expect(as(pumper, () => q("update public.field_ticket_lines set qty = 2 where ticket_id = $1", [t]))).rejects.toThrow(/signed/);
    await expect(as(pumper, () => q("update public.field_tickets set description = 'Something else' where id = $1", [t]))).rejects.toThrow(/signed/);
    await expect(as(pumper, () => q("select public.ticket_action($1, 'invoice')", [t]))).rejects.toThrow(/Billing makes invoices/);
    const inv = (await as(owner(), () => one("select public.ticket_action($1, 'invoice') id", [t]))).id as string;
    const i = await one("select subtotal, total, notes, due_on - issued_on as net from public.invoices where id = $1", [inv]);
    expect(i.subtotal).toBe("1850.00");
    expect(i.notes).toMatch(/Field ticket \d+, Cuervo State, Cuervo State 9, PO 45301/);
    expect(i.net).toBe(30);
    expect((await q("select description from public.invoice_lines where invoice_id = $1 order by description", [inv])).map((l) => l.description)).toEqual(["Pulling unit 3 (6 hr)", "Rod guides (10 ea)"]);
    await expect(as(owner(), () => q("select public.ticket_action($1, 'void')", [t]))).rejects.toThrow(/Void the invoice first/);
    const f = (await as(owner(), () => one("select public.field_report($1, current_date - 30, current_date) r", [ws()]))).r as Row;
    expect(Number((f.unbilled as Row).count)).toBeGreaterThan(0);
    expect((f.equipment as Row[]).find((e) => e.name === "Hot oiler 2")!.status).toBe("down");
  });
});

describe("AIDE and the inbox", () => {
  it("keeps each person's AIDE conversation to themselves", async () => {
    const other = (await one("select app.create_auth_user('desk@larkspur.example.com', 'desk-pass-123', 'Desk') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'front_desk')", [demo.clinic.ws, other]);
    await as(demo.clinic.user, () => q("insert into public.aide_messages (workspace_id, role, body) values ($1, 'user', 'Who owes us money?')", [demo.clinic.ws]));
    expect(await as(other, () => q("select * from public.aide_messages"))).toEqual([]);
    await expect(as(other, () => q("insert into public.aide_messages (workspace_id, user_id, role, body) values ($1, $2, 'user', 'x')", [demo.clinic.ws, demo.clinic.user]))).rejects.toThrow();
    expect((await as(demo.clinic.user, () => q("select body from public.aide_messages"))).map((m) => m.body)).toEqual(["Who owes us money?"]);
  });

  it("caps a demo's AI use for the day", async () => {
    const take = async () => (await as(demo.restaurant.user, () => one("select public.aide_take($1, 20) ok", [demo.restaurant.ws]))).ok;
    expect([await take(), await take(), await take(), await take()]).toEqual([true, true, true, false]);
    expect((await as(demo.clinic.user, () => one("select public.aide_take($1) ok", [demo.restaurant.ws]))).ok).toBe(false);
  });

  it("files texts that come in under the customer, and counts what's waiting", async () => {
    const ws = demo.contractor.ws;
    const key = (await as(demo.contractor.user, () => one("select public.inbound_setup($1) k", [ws]))).k as string;
    await expect(as(null, () => q("select public.inbound_message('caliche-roofing', 'wrong', 'sms', '+12105550199', 'hi')"))).rejects.toThrow(/Not allowed/);
    const known = await one("select id, phone from public.contacts where workspace_id = $1 and phone is not null order by created_at limit 1", [ws]);
    await as(null, () => q("select public.inbound_message('caliche-roofing', $1, 'sms', $2, 'Is the crew still coming Thursday?')", [key, `+1${known.phone}`]));
    const m = await one("select contact_id, status, direction from public.messages where body = 'Is the crew still coming Thursday?'");
    expect(m).toMatchObject({ contact_id: known.id, status: "received", direction: "in" });
    await as(null, () => q("select public.inbound_message('caliche-roofing', $1, 'sms', '+1 (830) 555-0142', 'Do you do metal roofs?')", [key]));
    expect((await one("select first_name, last_name from public.contacts where workspace_id = $1 and phone = '8305550142'", [ws]))).toEqual({ first_name: "Text from", last_name: "(830) 555-0142" });
    const waiting = async () => (await as(demo.contractor.user, () => one("select public.inbox_waiting($1) n", [ws]))).n as number;
    const before = await waiting();
    expect(before).toBeGreaterThanOrEqual(2);
    await as(demo.contractor.user, () => q("select public.inbox_done($1, $2)", [ws, known.id]));
    expect(await waiting()).toBe(before - 1);
    expect((await as(demo.clinic.user, () => one("select public.inbox_waiting($1) n", [ws]))).n).toBe(0);
  });

  it("lets anyone post to the team board as themselves only", async () => {
    await as(demo.wellness.user, () => q("insert into public.team_posts (workspace_id, user_id, name, body) values ($1, $2, 'Kim', 'Towel delivery moved to Friday')", [demo.wellness.ws, demo.wellness.user]));
    await expect(as(demo.wellness.user, () => q("insert into public.team_posts (workspace_id, user_id, body) values ($1, $2, 'Not me')", [demo.wellness.ws, demo.clinic.user]))).rejects.toThrow();
    expect((await as(demo.clinic.user, () => q("select * from public.team_posts where workspace_id = $1", [demo.wellness.ws])))).toEqual([]);
  });
});

describe("the front door", () => {
  const anon = <T,>(fn: () => Promise<T>) => as(null, fn);
  const slug: Record<string, string> = {};
  beforeAll(async () => {
    for (const r of await q("select industry, slug from public.workspaces where is_demo")) slug[r.industry as string] = r.slug as string;
    await q("insert into public.workspaces (name, slug, industry) values ('Closed Shop', 'closed-shop', 'restaurant')");
  });

  it("shows the public what each business offers, and nothing of a business that hasn't opened its page", async () => {
    const clinic = (await anon(() => one("select public.storefront($1) s", [slug.clinic]))).s as Row;
    expect(clinic).toMatchObject({ name: "Larkspur Family Medicine", books: true });
    expect((clinic.services as Row[]).map((x) => x.name)).toContain("New patient visit");
    const coffee = (await anon(() => one("select public.storefront($1) s", [slug.restaurant]))).s as Row;
    expect((coffee.menu as Row[]).length).toBeGreaterThan(5);
    expect(coffee.services).toEqual([]);
    expect((await anon(() => one("select public.storefront('closed-shop') s"))).s).toBeNull();
    expect(await anon(() => q("select * from public.appointments limit 1"))).toEqual([]);
    expect(await anon(() => q("select * from public.contacts limit 1"))).toEqual([]);
  });

  it("books an open time, once, and finds the patient already on file", async () => {
    const day = (
      await one(
        `select d::date::text d from generate_series(current_date + 2, current_date + 9, interval '1 day') d, public.workspaces w
          where w.id = $1 and jsonb_typeof(w.hours -> extract(dow from d)::int) = 'array' order by d limit 1`,
        [demo.clinic.ws],
      )
    ).d as string;
    const svc = (await one("select id from public.services where workspace_id = $1 and name = 'Sick visit'", [demo.clinic.ws])).id as string;
    const times = (await anon(() => one("select public.open_times($1, $2, $3) t", [slug.clinic, svc, day]))).t as Row[];
    expect(times.length).toBeGreaterThan(3);
    const known = await one("select first_name, last_name, phone, dob::text from public.contacts where workspace_id = $1 and phone is not null and dob is not null limit 1", [demo.clinic.ws]);
    const booking = { service_id: svc, starts_at: times[0].at, first_name: known.first_name, last_name: known.last_name, phone: `(${String(known.phone).slice(0, 3)}) ${String(known.phone).slice(3)}`, dob: known.dob };
    await expect(anon(() => q("select public.book_online($1, $2)", [slug.clinic, JSON.stringify({ ...booking, dob: "" })]))).rejects.toThrow(/date of birth/);
    await expect(anon(() => q("select public.book_online($1, $2)", [slug.clinic, JSON.stringify({ ...booking, website: "http://spam" })]))).rejects.toThrow(/didn't go through/);
    const before = Number((await one("select count(*) n from public.contacts where workspace_id = $1", [demo.clinic.ws])).n);
    const r = (await anon(() => one("select public.book_online($1, $2) r", [slug.clinic, JSON.stringify(booking)]))).r as Row;
    expect(r).toMatchObject({ service: "Sick visit", minutes: 20 });
    const a = await one("select source, status, contact_id from public.appointments where workspace_id = $1 and starts_at = $2 and source = 'web'", [demo.clinic.ws, times[0].at]);
    expect(a).toMatchObject({ source: "web", status: "booked" });
    expect(Number((await one("select count(*) n from public.contacts where workspace_id = $1", [demo.clinic.ws])).n)).toBe(before);
    const again = (await anon(() => one("select public.open_times($1, $2, $3) t", [slug.clinic, svc, day]))).t as Row[];
    const left = again.find((t) => t.at === times[0].at);
    expect(((left?.staff as Row[]) ?? []).length).toBeLessThan((times[0].staff as Row[]).length);
  });

  it("takes an order at the menu's prices, whatever the page says", async () => {
    // Open all day, somewhere it's daytime now, so the test doesn't depend on the clock.
    await q(
      `update public.workspaces set hours = '[[0,1439],[0,1439],[0,1439],[0,1439],[0,1439],[0,1439],[0,1439]]',
              timezone = (select tz from unnest(array['America/Chicago', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney', 'Asia/Kolkata', 'America/Los_Angeles']) tz
                           where extract(hour from now() at time zone tz) between 8 and 20 limit 1)
        where id = $1`,
      [demo.restaurant.ws],
    );
    const item = await one("select id, price::float from public.menu_items where workspace_id = $1 and active order by price desc limit 1", [demo.restaurant.ws]);
    const r = (
      await anon(() =>
        one("select public.order_ahead($1, $2) r", [slug.restaurant, JSON.stringify({ first_name: "Pat", phone: "210-555-0199", items: [{ id: item.id, qty: 2, price: 0.01 }] })]),
      )
    ).r as Row;
    expect(Number(r.subtotal)).toBe(Number(item.price) * 2);
    const o = await one("select channel, status, phone, customer_name from public.orders where workspace_id = $1 and number = $2", [demo.restaurant.ws, r.number]);
    expect(o).toEqual({ channel: "online", status: "new", phone: "2105550199", customer_name: "Pat" });
    await expect(anon(() => q("select public.order_ahead($1, $2)", [slug.restaurant, JSON.stringify({ first_name: "Pat", phone: "2105550199", items: [] })]))).rejects.toThrow(
      /Add something/,
    );
    await expect(anon(() => q("select public.order_ahead('closed-shop', '{}')"))).rejects.toThrow(/doesn't take orders/);
  });

  it("turns an estimate request into a lead with a message", async () => {
    const r = (
      await anon(() =>
        one("select public.request_estimate($1, $2) r", [
          slug.contractor,
          JSON.stringify({ first_name: "Dana", last_name: "Ruiz", phone: "2105550142", address: "118 Mesquite Ln, San Antonio", kind: "Roof repair", details: "Shingles blew off after the storm." }),
        ]),
      )
    ).r as Row;
    const j = await one("select stage, source, title from public.jobs where workspace_id = $1 and number = $2", [demo.contractor.ws, r.number]);
    expect(j).toEqual({ stage: "lead", source: "web", title: "Roof repair, 118 Mesquite Ln" });
    expect((await one("select body from public.messages where workspace_id = $1 order by created_at desc limit 1", [demo.contractor.ws])).body).toMatch(/Shingles blew off/);
  });

  it("slows down a flood from one number", async () => {
    const svc = (await one("select id from public.services where workspace_id = $1 and name = 'Personal training'", [demo.wellness.ws])).id as string;
    const tries: string[] = [];
    for (let i = 0; i < 6 && tries.length < 4; i++) {
      const day = (await one("select (current_date + $1::int)::text d", [3 + i])).d as string;
      const t = ((await anon(() => one("select public.open_times($1, $2, $3) t", [slug.wellness, svc, day]))).t as Row[])[0];
      if (!t) continue;
      tries.push(t.at as string);
    }
    const base = { service_id: svc, first_name: "Flo", last_name: "Odd", phone: "2105550177" };
    for (const at of tries.slice(0, 3)) await anon(() => q("select public.book_online($1, $2)", [slug.wellness, JSON.stringify({ ...base, starts_at: at })]));
    await expect(anon(() => q("select public.book_online($1, $2)", [slug.wellness, JSON.stringify({ ...base, starts_at: tries[3] })]))).rejects.toThrow(/a lot from one number/);
  });
});

describe("more kinds of business on the same core", () => {
  it("opens a salon's book, an HVAC company's service requests, and a shop's money", async () => {
    const owner = (await one("select app.create_auth_user('owner@shops.example.com', 'owner-pass-123', 'Shop Owner') id")).id as string;
    const make = async (name: string, slug: string, industry: string) => {
      const w = (await one("insert into public.workspaces (name, slug, industry, public_page) values ($1, $2, $3, true) returning id", [name, slug, industry])).id as string;
      await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'owner', 'Owner')", [w, owner]);
      return w;
    };
    const salon = await make("Fade Room", "fade-room", "salon");
    const stylist = (await one("insert into public.staff (workspace_id, name, title) values ($1, 'Rey', 'Barber') returning id", [salon])).id;
    await q("insert into public.services (workspace_id, name, minutes, price) values ($1, 'Haircut', 30, 35)", [salon]);
    const front = (await as(null, () => one("select public.storefront('fade-room') s"))).s as Row;
    expect(front).toMatchObject({ industry: "salon", books: true });
    expect((front.services as Row[])[0]).toMatchObject({ name: "Haircut", minutes: 30 });
    expect(stylist).toBeTruthy();

    const hvac = await make("Cool Breeze Air", "cool-breeze", "home_services");
    const r = (
      await as(null, () =>
        one("select public.request_estimate('cool-breeze', $1) r", [
          JSON.stringify({ first_name: "Ana", last_name: "Diaz", phone: "2105550110", address: "9 Oak St", kind: "Not cooling", details: "Upstairs is 85 degrees." }),
        ]),
      )
    ).r as Row;
    expect(await one("select stage, source from public.jobs where workspace_id = $1 and number = $2", [hvac, r.number])).toEqual({ stage: "lead", source: "web" });
    await as(owner, () => q("insert into public.jobs (workspace_id, title, asset) values ($1, 'Tune-up', 'Carrier 3-ton, 2014')", [hvac]));

    const shop = await make("Pearl Street Goods", "pearl-goods", "retail");
    const report = (await as(owner, () => one("select public.money_report($1, current_date - 30, current_date) r", [shop]))).r as Row;
    expect(report).toMatchObject({ industry: "retail" });
    expect((await as(null, () => one("select public.storefront('pearl-goods') s"))).s).toMatchObject({ books: false, services: [], menu: [] });
  });
});

describe("getting people in", () => {
  it("sets up the first admin once, with the code", async () => {
    await q("insert into app.settings values ('setup_code_hash', extensions.crypt('open-sesame-42', extensions.gen_salt('bf')))");
    await expect(as(null, () => q("select public.bootstrap_admin('wrong', 'a@example.com', 'long-password-1', 'A')"))).rejects.toThrow(/setup code/);
    const admin = (await as(null, () => one("select public.bootstrap_admin('open-sesame-42', 'admin@example.com', 'long-password-1', 'Admin') id"))).id as string;
    await expect(as(null, () => q("select public.bootstrap_admin('open-sesame-42', 'b@example.com', 'long-password-1', 'B')"))).rejects.toThrow(/already done/);

    // The admin onboards a client and hands the owner a link.
    const made = (await as(admin, () => one("select public.create_workspace('Fellows Massage', 'wellness', 'fellows-massage', 'owner@example.com') r"))).r as Row;
    const info = (await as(null, () => one("select public.invite_info($1) i", [made.token]))).i as Row;
    expect(info).toMatchObject({ workspace: "Fellows Massage", role: "owner", valid: true, has_account: false });
    const joined = (await as(null, () => one("select public.accept_invite($1, 'a-good-password', 'Owner') r", [made.token]))).r as Row;
    expect(joined).toEqual({ email: "owner@example.com", slug: "fellows-massage" });
    await expect(as(null, () => q("select public.accept_invite($1, 'a-good-password', 'Owner')", [made.token]))).rejects.toThrow(/expired or been used/);
    // And the stored hash is all there is: the token itself is nowhere in the table.
    expect(await one("select count(*)::int n from public.invitations where token_hash = $1", [made.token])).toEqual({ n: 0 });
  });

  it("won't invite into a demo, and resets demo passwords on the way in", async () => {
    await expect(as(demo.clinic.user, () => q("select public.create_invite($1, 'x@example.com', 'staff')", [demo.clinic.ws]))).rejects.toThrow(/turned off in the demo/);
    await expect(as(null, () => q("select public.demo_prepare('clinic', 'demo-password-123')"))).rejects.toThrow(/isn't set up/);
    await q("insert into app.settings values ('demo_password_hash', extensions.crypt('demo-password-123', extensions.gen_salt('bf')))");
    await expect(as(null, () => q("select public.demo_prepare('clinic', 'guessing-at-it')"))).rejects.toThrow(/isn't set up/);
    // A visitor changed the demo's email; the next one still gets in.
    await q("update auth.users set email = 'vandal@example.com' where id = $1", [demo.clinic.user]);
    const email = (await as(null, () => one("select public.demo_prepare('clinic', 'demo-password-123') e"))).e;
    expect(email).toBe("demo.clinic@example.com");
    expect((await one("select email from auth.users where id = $1", [demo.clinic.user])).email).toBe("demo.clinic@example.com");
  });

  it("keeps a demo's name and privacy settings, and always leaves an owner", async () => {
    await expect(as(demo.clinic.user, () => q("update public.workspaces set name = 'Graffiti' where id = $1", [demo.clinic.ws]))).rejects.toThrow(/keeps its name/);
    await as(demo.clinic.user, () => q("update public.workspaces set phone = '2105550199' where id = $1", [demo.clinic.ws]));
    await expect(as(demo.clinic.user, () => q("update public.members set role = 'staff' where workspace_id = $1 and user_id = $2", [demo.clinic.ws, demo.clinic.user]))).rejects.toThrow(
      /someone else an owner/,
    );
  });

  it("won't take real patient data until the checklist is done, and only from the owner", async () => {
    const owner = (await one("select user_id from public.members m join public.workspaces w on w.id = m.workspace_id where w.slug = 'fellows-massage'")).user_id as string;
    const ws = (await one("select id from public.workspaces where slug = 'fellows-massage'")).id as string;
    await expect(as(owner, () => q("update public.workspaces set phi_enabled = true where id = $1", [ws]))).rejects.toThrow(/7 left/);
    // Two-step sign-in has to be required before its checklist item can be ticked.
    await expect(as(owner, () => q("select public.set_compliance($1, 'mfa', true)", [ws]))).rejects.toThrow(/Require two-step sign-in/);
    await q("update public.workspaces set require_mfa = true where id = $1", [ws]);
    for (const k of ["baa_database", "baa_hosting", "baa_vendors", "mfa", "risk_assessment", "policies", "backups"])
      await asAal(owner, "aal2", () => q("select public.set_compliance($1, $2, true)", [ws, k]));
    await expect(asAal(owner, "aal2", () => q("update public.workspaces set phi_enabled = true where id = $1", [ws]))).rejects.toThrow(/agreements/);
    await q("update public.vendor_agreements set status = 'signed', signed_on = current_date where vendor in ('supabase', 'vercel')");
    await asAal(owner, "aal2", () => q("update public.workspaces set phi_enabled = true where id = $1", [ws]));
    await asAal(owner, "aal2", () => q("select public.set_compliance($1, 'mfa', false)", [ws]));
    expect((await one("select phi_enabled from public.workspaces where id = $1", [ws])).phi_enabled).toBe(false);
    await expect(as(demo.clinic.user, () => q("select public.set_compliance($1, 'mfa', true)", [ws]))).rejects.toThrow(/Only the owner/);
  });

  it("catches the demos up to the clock without touching what visitors made", async () => {
    const before = await one(`select count(*)::int n from public.orders where workspace_id = $1`, [demo.restaurant.ws]);
    const mine = await as(demo.restaurant.user, () =>
      one("insert into public.orders (workspace_id, customer_name, channel, status, placed_at) values ($1, 'Visitor', 'counter', 'new', now() - interval '40 minutes') returning id", [demo.restaurant.ws]),
    );
    const mark = (await one("select coalesce(max(id), 0)::int n from public.audit_log")).n;
    await q("select app.top_up_demos()");
    await q("select app.top_up_demos()");
    expect((await one("select status from public.orders where id = $1", [mine.id])).status).toBe("new");
    const after = await one(`select count(*)::int n from public.orders where workspace_id = $1`, [demo.restaurant.ws]);
    expect(after.n as number).toBeGreaterThanOrEqual((before.n as number) + 1);
    // Clinic visits that have ended are finished, billed and charted; none are left booked.
    const stale = await one(`select count(*)::int n from public.appointments where workspace_id = $1 and status = 'booked' and ends_at < now() - interval '10 minutes'`, [demo.clinic.ws]);
    expect(stale.n).toBe(0);
    // ...and the catching-up doesn't flood the audit log.
    expect(await one("select count(*)::int n from public.audit_log where id > $1", [mark])).toEqual({ n: 0 });
  });

  it("rebuilds the demos overnight", async () => {
    await q("select app.reset_demos()");
    const c = await one("select count(*)::int n from public.contacts where workspace_id = $1", [demo.clinic.ws]);
    expect(c.n).toBeGreaterThan(200);
  }, 60_000);
});

describe("notes and writing", () => {
  it("gives each demo shortcuts in its own trade's words", async () => {
    const r = await q("select w.industry::text i, array_agg(s.trigger order by s.trigger) t from public.snippets s join public.workspaces w on w.id = s.workspace_id where w.is_demo group by 1 order by 1");
    expect(Object.fromEntries(r.map((x) => [x.i, x.t]))).toEqual({ clinic: ["htn", "pe", "ros", "uri"], contractor: ["punch", "walk"], oil_gas: ["pull", "swab"], restaurant: ["eod"], wellness: ["intake"] });
  });

  it("keeps each business's dictionary and shortcuts to itself", async () => {
    await as(demo.clinic.user, () => q("insert into public.dictionary_words (workspace_id, word) values ($1, 'Okonkwo')", [demo.clinic.ws]));
    await expect(as(demo.clinic.user, () => q("insert into public.dictionary_words (workspace_id, word) values ($1, 'Intruder')", [demo.restaurant.ws]))).rejects.toThrow(/row-level security/);
    expect(await as(demo.restaurant.user, () => q("select word from public.dictionary_words where workspace_id = $1", [demo.clinic.ws]))).toEqual([]);
    expect(await as(demo.restaurant.user, () => q("select trigger from public.snippets where workspace_id = $1", [demo.clinic.ws]))).toEqual([]);
    await expect(as(demo.clinic.user, () => q("insert into public.dictionary_words (workspace_id, word) values ($1, 'two words')", [demo.clinic.ws]))).rejects.toThrow(/check constraint/);
    await expect(as(demo.clinic.user, () => q("insert into public.snippets (workspace_id, trigger, body) values ($1, 'Not One', 'x')", [demo.clinic.ws]))).rejects.toThrow(/check constraint/);
  });

  it("lets anyone add a shortcut, and only its maker or an owner or manager change it", async () => {
    const desk = (await one("select app.create_auth_user('writer@example.com', 'writer-pass-123', 'Writer') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'front_desk')", [demo.clinic.ws, desk]);
    const mine = await as(desk, () => one("insert into public.snippets (workspace_id, trigger, title, body) values ($1, 'cb', 'Called back', 'Called back, left a message.') returning id, created_by", [demo.clinic.ws]));
    expect(mine.created_by).toBe(desk);
    const pe = (await one("select id from public.snippets where workspace_id = $1 and trigger = 'pe'", [demo.clinic.ws])).id;
    expect(await as(desk, () => q("update public.snippets set body = 'changed' where id = $1 returning id", [pe]))).toEqual([]);
    expect(await as(desk, () => q("delete from public.snippets where id = $1 returning id", [pe]))).toEqual([]);
    expect(await as(demo.clinic.user, () => q("delete from public.snippets where id = $1 returning trigger", [mine.id]))).toEqual([{ trigger: "cb" }]);
    // Anyone can teach the speller a word; only an owner or manager takes one back.
    expect(await as(desk, () => q("delete from public.dictionary_words where workspace_id = $1 and word = 'Okonkwo' returning word", [demo.clinic.ws]))).toEqual([]);
    expect(await as(demo.clinic.user, () => q("delete from public.dictionary_words where workspace_id = $1 and word = 'Okonkwo' returning word", [demo.clinic.ws]))).toEqual([{ word: "Okonkwo" }]);
  });
});

describe("collections", () => {
  const sign = (body: string, secret: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

  it("lists who owes what, most urgent first, and only for the people who handle money", async () => {
    const c = (await as(demo.clinic.user, () => one("select public.collections($1) c", [demo.clinic.ws]))).c as Row;
    const rows = c.rows as Row[];
    expect(Number(c.total)).toBeGreaterThan(0);
    expect(rows.length).toBe(c.accounts);
    expect((c.buckets as number[]).reduce((a, b) => a + Number(b), 0)).toBeCloseTo(Number(c.total), 2);
    // The demo's broken promise is at the top of the worklist.
    expect(rows[0].flag).toBe("broken_promise");
    expect(rows.map((r) => r.stage)).toEqual(expect.arrayContaining(["agency", "plan", "paused", "promised"]));
    const staff = (await one("select app.create_auth_user('mat@example.com', 'mat-pass-1234', 'Mat') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'staff')", [demo.clinic.ws, staff]);
    await expect(as(staff, () => q("select public.collections($1)", [demo.clinic.ws]))).rejects.toThrow(/can't see collections/);
    await expect(as(demo.restaurant.user, () => q("select public.collections($1)", [demo.clinic.ws]))).rejects.toThrow(/can't see collections/);
    expect(await as(staff, () => q("select * from public.collection_events where workspace_id = $1", [demo.clinic.ws]))).toEqual([]);
  });

  it("logs calls, promises, plans and pauses, and keeps the stage true to the money", async () => {
    const who = (await one("select b.contact_id id, b.balance from app.balances($1) b left join public.collection_accounts a on a.workspace_id = $1 and a.contact_id = b.contact_id where coalesce(a.stage, 'open') = 'open' and b.balance > 40 order by b.balance desc limit 1", [demo.clinic.ws])) as Row;
    const act = (kind: string, data: Row) => as(demo.clinic.user, () => one("select public.collection_action($1, $2, $3, $4) m", [demo.clinic.ws, who.id, kind, JSON.stringify(data)]));
    await act("call", { outcome: "talked", note: "Will pay half Friday", by: "Ana" });
    await expect(act("promise", { amount: Number(who.balance) + 1, on_date: new Date().toISOString().slice(0, 10) })).rejects.toThrow(/more than they owe/);
    await act("promise", { amount: 20, on_date: new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10) });
    expect((await one("select stage, promised_amount from public.collection_accounts where workspace_id = $1 and contact_id = $2", [demo.clinic.ws, who.id])).stage).toBe("promised");
    // Paying what was promised reopens the account on the regular reminders.
    const bill = (await one("select id from public.invoices where workspace_id = $1 and contact_id = $2 and status = 'open' order by issued_on limit 1", [demo.clinic.ws, who.id])).id;
    await as(demo.clinic.user, () => q("insert into public.payments (workspace_id, invoice_id, amount, method) values ($1, $2, 20, 'cash')", [demo.clinic.ws, bill]));
    expect((await one("select stage from public.collection_accounts where workspace_id = $1 and contact_id = $2", [demo.clinic.ws, who.id])).stage).toBe("open");
    const plan = (await act("plan", { installment: 10, every: "month", starts_on: new Date(Date.now() + 86400_000).toISOString().slice(0, 10) })).m as string;
    expect(plan).toMatch(/Plan set: \d+ payments/);
    await expect(act("plan", { installment: 0.5, every: "week", starts_on: new Date(Date.now() + 86400_000).toISOString().slice(0, 10) })).rejects.toThrow(/36 or fewer/);
    const state = (await as(demo.clinic.user, () => one("select public.collection_account($1, $2) a", [demo.clinic.ws, who.id]))).a as Row;
    expect(state.plan).toMatchObject({ paid: 0, installment: 10, done: false });
    expect((state.events as Row[]).map((e) => e.kind)).toEqual(expect.arrayContaining(["plan", "promise", "call", "payment"]));
    await act("pause", { until: new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10), reason: "Hardship" });
    await act("resume", {});
    // The history is written only through collection_action.
    await expect(as(demo.clinic.user, () => q("insert into public.collection_events (workspace_id, contact_id, kind) values ($1, $2, 'note')", [demo.clinic.ws, who.id]))).rejects.toThrow(/permission denied/);
  });

  it("writes off a balance only for an owner, manager or billing, and never counts it as money in", async () => {
    const who = (await one("select b.contact_id id, b.balance from app.balances($1) b order by b.balance limit 1", [demo.clinic.ws])) as Row;
    const desk = (await one("select app.create_auth_user('desk2@example.com', 'desk2-pass-123', 'Desk Two') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'front_desk')", [demo.clinic.ws, desk]);
    await expect(as(desk, () => q("select public.collection_action($1, $2, 'write_off', '{\"note\":\"small\"}')", [demo.clinic.ws, who.id]))).rejects.toThrow(/Only an owner, manager or billing/);
    const bill = (await one("select id from public.invoices where workspace_id = $1 and contact_id = $2 and status = 'open' limit 1", [demo.clinic.ws, who.id])).id;
    await expect(as(desk, () => q("insert into public.payments (workspace_id, invoice_id, amount, method) values ($1, $2, 1, 'write_off')", [demo.clinic.ws, bill]))).rejects.toThrow(/write off/);
    await expect(as(demo.clinic.user, () => q("select public.collection_action($1, $2, 'write_off', '{}')", [demo.clinic.ws, who.id]))).rejects.toThrow(/Say why/);
    const before = (await as(demo.clinic.user, () => one("select public.money_report($1, current_date - 1, current_date) r", [demo.clinic.ws]))).r as Row;
    expect((await as(demo.clinic.user, () => one("select public.collection_action($1, $2, 'write_off', '{\"note\":\"Under $10\"}') m", [demo.clinic.ws, who.id]))).m).toMatch(/written off/);
    expect(await q("select distinct status from public.invoices where workspace_id = $1 and contact_id = $2 and kind in ('invoice', 'sale') and status <> 'paid'", [demo.clinic.ws, who.id])).toEqual([{ status: "written_off" }]);
    const after = (await as(demo.clinic.user, () => one("select public.money_report($1, current_date - 1, current_date) r", [demo.clinic.ws]))).r as Row;
    expect(Number((after.money_in as Row).total)).toBeCloseTo(Number((before.money_in as Row).total), 2);
    expect(Number((after.written_off as Row).amount)).toBeCloseTo(Number((before.written_off as Row).amount) + Number(who.balance), 2);
    expect((await one("select stage from public.collection_accounts where workspace_id = $1 and contact_id = $2", [demo.clinic.ws, who.id])).stage).toBe("closed");
  });

  it("gives each person one pay link that shows a clinic's visits by date only", async () => {
    const who = (await one("select b.contact_id id, b.balance from app.balances($1) b order by b.balance desc limit 1", [demo.clinic.ws])) as Row;
    const token = (await as(demo.clinic.user, () => one("select public.pay_link($1, $2) t", [demo.clinic.ws, who.id]))).t as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect((await as(demo.clinic.user, () => one("select public.pay_link($1, $2) t", [demo.clinic.ws, who.id]))).t).toBe(token);
    const v = (await as(null, () => one("select public.pay_view($1) v", [token]))).v as Row;
    expect(Number(v.balance)).toBeCloseTo(Number(who.balance), 2);
    expect(new Set((v.bills as Row[]).map((b) => b.label))).toEqual(new Set(["Visit"]));
    expect(v.stripe_account).toBeNull();
    expect((await as(null, () => one("select public.pay_view('AAAAAAAAAAAAAAAAAAAAAAAA') v"))).v).toBeNull();
    await expect(as(null, () => q("select public.pay_link($1, $2)", [demo.clinic.ws, who.id]))).rejects.toThrow(/permission denied/);
    await expect(as(demo.restaurant.user, () => q("select public.pay_link($1, $2)", [demo.clinic.ws, who.id]))).rejects.toThrow(/can't make pay links/);
  });

  it("posts a Stripe payment oldest bill first, once, and only with Stripe's signature", async () => {
    const secret = "whsec_testsecret0123456789abcdef";
    await q("insert into app.stripe_secrets (webhook_secret) values ($1) on conflict (id) do update set webhook_secret = excluded.webhook_secret", [secret]);
    const ws = demo.contractor.ws;
    await q("insert into public.payment_settings (workspace_id, stripe_account, charges_enabled) values ($1, 'acct_1TestRoofing', true) on conflict (workspace_id) do update set stripe_account = excluded.stripe_account, charges_enabled = true", [ws]);
    const who = (await one("select b.contact_id id, b.balance, b.bills from app.balances($1) b order by b.bills desc, b.balance desc limit 1", [ws])) as Row;
    const token = (await as(demo.contractor.user, () => one("select public.pay_link($1, $2) t", [ws, who.id]))).t as string;
    expect(((await as(null, () => one("select public.pay_view($1) v", [token]))).v as Row).stripe_account).toBe("acct_1TestRoofing");
    const cents = Math.round(Number(who.balance) * 100);
    const event = (id: string, account = "acct_1TestRoofing", amount = cents) =>
      JSON.stringify({ id: `evt_${id}`, type: "checkout.session.completed", account, data: { object: { id: `cs_test_${id}`, payment_status: "paid", amount_total: amount, metadata: { workspace_id: ws, contact_id: who.id, token } } } });
    const post = (body: string, sig: string) => as(null, () => one("select public.stripe_event($1, $2) r", [body, sig]));
    const body = event("a1");
    await expect(post(body, sign(body, "whsec_wrongwrongwrongwrong"))).rejects.toThrow(/Bad signature/);
    await expect(post(body, sign(body, secret, Math.floor(Date.now() / 1000) - 3600))).rejects.toThrow(/Too old/);
    const other = event("a2", "acct_1SomeoneElse");
    await expect(post(other, sign(other, secret))).rejects.toThrow(/Wrong account/);
    // Someone can't hand-post an "online" payment.
    const bill = (await one("select id from public.invoices where workspace_id = $1 and contact_id = $2 and status = 'open' limit 1", [ws, who.id])).id;
    await expect(as(demo.contractor.user, () => q("insert into public.payments (workspace_id, invoice_id, amount, method, ref) values ($1, $2, 1, 'card', 'cs_fake:1')", [ws, bill]))).rejects.toThrow(/card processor/);
    expect((await post(body, sign(body, secret))).r).toBe("recorded");
    expect((await post(body, sign(body, secret))).r).toBe("duplicate");
    const posted = await q("select p.amount, p.ref, i.status from public.payments p join public.invoices i on i.id = p.invoice_id where p.workspace_id = $1 and p.ref like 'cs_test_a1:%' order by p.ref", [ws]);
    expect(posted.length).toBe(Number(who.bills));
    expect(posted.reduce((a, p) => a + Number(p.amount), 0)).toBeCloseTo(Number(who.balance), 2);
    expect(new Set(posted.map((p) => p.status))).toEqual(new Set(["paid"]));
    expect((await one("select stage from public.collection_accounts where workspace_id = $1 and contact_id = $2", [ws, who.id])).stage).toBe("closed");
    const ignored = JSON.stringify({ id: "evt_x", type: "payment_intent.created", data: { object: {} } });
    expect((await post(ignored, sign(ignored, secret))).r).toBe("ignored");
  });
});

describe("automatic texts", () => {
  const dayAt = (days: number, hour: number) => {
    const d = new Date(Date.now() + days * 86400_000);
    return `${d.toISOString().slice(0, 10)} ${String(hour).padStart(2, "0")}:00:00 America/Chicago`;
  };

  it("keeps texts out of quiet hours", async () => {
    const t = async (at: string) => (await one("select to_char(app.send_time($1::timestamptz, 'America/Chicago', 1200::smallint, 480::smallint) at time zone 'America/Chicago', 'YYYY-MM-DD HH24:MI') t", [at])).t;
    expect(await t("2027-03-02 12:30:00 America/Chicago")).toBe("2027-03-02 12:30");
    expect(await t("2027-03-02 21:15:00 America/Chicago")).toBe("2027-03-03 08:00");
    expect(await t("2027-03-02 06:40:00 America/Chicago")).toBe("2027-03-02 08:00");
  });

  it("confirms a booking, reminds the day before and the same day, in the person's language, never naming a clinic visit", async () => {
    const ws = demo.clinic.ws;
    const staff = (await one("insert into public.staff (workspace_id, name, bookable) values ($1, 'Dr. Test Booker', true) returning id", [ws])).id;
    const es = (await one("insert into public.contacts (workspace_id, first_name, last_name, phone, lang) values ($1, 'Rosa', 'Treviño', '2105550191', 'es') returning id", [ws])).id;
    const appt = (await as(demo.clinic.user, () => one("insert into public.appointments (workspace_id, contact_id, staff_id, title, starts_at, ends_at) values ($1, $2, $3, 'Sore throat', $4::timestamptz, $4::timestamptz + interval '20 minutes') returning id", [ws, es, staff, dayAt(3, 15)]))).id;
    const texts = await q("select kind, body, status from public.outbox where appointment_id = $1 order by kind", [appt]);
    expect(texts.map((x) => x.kind)).toEqual(["confirm", "reminder", "soon"]);
    expect(texts[0].body).toMatch(/^Larkspur.*: su cita quedó para el .* a las 3:00 PM\. Responda C/);
    expect(texts.map((x) => x.body).join(" ")).not.toMatch(/Sore throat/);
    // Moving it calls the old reminders off and tells them the new time.
    await as(demo.clinic.user, () => q("update public.appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id = $1", [appt]));
    const after = await q("select kind, status from public.outbox where appointment_id = $1 order by created_at, kind", [appt]);
    expect(after.filter((x) => x.status === "cancelled").map((x) => x.kind).sort()).toEqual(["confirm", "reminder", "soon"]);
    expect(after.filter((x) => x.status === "queued").map((x) => x.kind).sort()).toEqual(["moved", "reminder", "soon"]);
    // Nobody who texted STOP gets texts.
    await q("update public.contacts set sms_opt_out = true where id = $1", [es]);
    const appt2 = (await as(demo.clinic.user, () => one("insert into public.appointments (workspace_id, contact_id, staff_id, title, starts_at, ends_at) values ($1, $2, $3, 'Follow-up', $4::timestamptz, $4::timestamptz + interval '20 minutes') returning id", [ws, es, staff, dayAt(6, 10)]))).id;
    expect(await q("select id from public.outbox where appointment_id = $1", [appt2])).toEqual([]);
  });

  it("offers a cancelled spot to the waitlist and follows up a no-show", async () => {
    const ws = demo.wellness.ws;
    const staff = (await one("insert into public.staff (workspace_id, name, bookable) values ($1, 'Test Trainer', true) returning id", [ws])).id;
    const svc = (await one("select id from public.services where workspace_id = $1 and active order by name limit 1", [ws])).id;
    const [a, b] = (await q("select id from public.contacts where workspace_id = $1 and phone is not null and not sms_opt_out order by created_at limit 2", [ws])).map((r) => r.id);
    const at = dayAt(4, 23);
    const appt = (await as(demo.wellness.user, () => one("insert into public.appointments (workspace_id, contact_id, staff_id, service_id, starts_at, ends_at) values ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz + interval '1 hour') returning id", [ws, a, staff, svc, at]))).id;
    const confirm = (await one("select body from public.outbox where appointment_id = $1 and kind = 'confirm'", [appt])).body as string;
    expect(confirm).toMatch(/you're booked for .+ with .+ on .+ at 11:00 PM\. Reply C to confirm/);
    await as(demo.wellness.user, () => q("insert into public.waitlist (workspace_id, contact_id, service_id, from_on, to_on) values ($1, $2, $3, current_date, current_date + 7)", [ws, b, svc]));
    await as(demo.wellness.user, () => q("update public.appointments set status = 'cancelled' where id = $1", [appt]));
    expect((await one("select body from public.outbox where workspace_id = $1 and contact_id = $2 and kind = 'waitlist' order by created_at desc limit 1", [ws, b])).body).toMatch(/an opening came up .* Book it here: \{book\}/);
    expect((await one("select status from public.waitlist where workspace_id = $1 and contact_id = $2 order by created_at desc limit 1", [ws, b])).status).toBe("offered");
    const past = (await as(demo.wellness.user, () => one("insert into public.appointments (workspace_id, contact_id, staff_id, service_id, starts_at, ends_at, status) values ($1, $2, $3, $4, now() - interval '3 hours', now() - interval '2 hours', 'checked_in') returning id", [ws, a, staff, svc]))).id;
    await as(demo.wellness.user, () => q("update public.appointments set status = 'no_show' where id = $1", [past]));
    expect((await one("select body from public.outbox where appointment_id = $1 and kind = 'no_show'", [past])).body).toMatch(/we missed you today/);
  });

  it("reads replies: C confirms, a plain yes only answers our question, STOP stops everything", async () => {
    const ws = demo.wellness.ws;
    const c = (await one("insert into public.contacts (workspace_id, first_name, last_name, phone) values ($1, 'Rey', 'Salinas', '2105550192') returning id", [ws])).id;
    const staff = (await one("select id from public.staff where workspace_id = $1 and name = 'Test Trainer'", [ws])).id;
    const appt = (await as(demo.wellness.user, () => one("insert into public.appointments (workspace_id, contact_id, staff_id, title, starts_at, ends_at) values ($1, $2, $3, 'Session', $4::timestamptz, $4::timestamptz + interval '1 hour') returning id", [ws, c, staff, dayAt(2, 23)]))).id;
    const text = (body: string) => q("insert into public.messages (workspace_id, contact_id, direction, body, channel, status) values ($1, $2, 'in', $3, 'sms', 'received')", [ws, c, body]);
    await text("Yes");
    expect((await one("select confirmed_at from public.appointments where id = $1", [appt])).confirmed_at).toBeNull();
    await text(" c ");
    expect((await one("select confirmed_at from public.appointments where id = $1", [appt])).confirmed_at).not.toBeNull();
    expect((await one("select body from public.outbox where contact_id = $1 and kind = 'reply' order by created_at desc limit 1", [c])).body).toMatch(/thanks, you're confirmed for/);
    expect((await one("select count(*)::int n from public.messages where contact_id = $1 and direction = 'in' and done_at is null and body = ' c '", [c])).n).toBe(0);
    await text("STOP");
    expect((await one("select sms_opt_out from public.contacts where id = $1", [c])).sms_opt_out).toBe(true);
    expect((await one("select count(*)::int n from public.outbox where contact_id = $1 and status = 'queued'", [c])).n).toBe(0);
    await text("START");
    expect((await one("select sms_opt_out from public.contacts where id = $1", [c])).sms_opt_out).toBe(false);
  });

  it("hands what's due to the sender only with StatXD's key, and files what went out", async () => {
    const admin = (await one("select app.create_auth_user('ops2@statxd.example.com', 'ops2-pass-12345', 'Ops Two') id")).id as string;
    await q("insert into public.platform_admins (user_id) values ($1)", [admin]);
    await expect(as(demo.clinic.user, () => q("select public.cron_key_setup()"))).rejects.toThrow(/Only StatXD/);
    const key = (await as(admin, () => one("select public.cron_key_setup() k"))).k as string;
    await expect(as(null, () => q("select public.outbox_claim('nope', 10)"))).rejects.toThrow(/Not allowed/);
    // Something due now in a business with real texting.
    const ws = demo.contractor.ws;
    const c = (await one("select id from public.contacts where workspace_id = $1 and phone is not null limit 1", [ws])).id;
    await q("select app.enqueue($1, $2, null, 'dunning', 'Caliche Roofing: your balance is past due. Pay here: {link}', now() - interval '1 minute', 'test:due', 'AAAAAAAAAAAAAAAAAAAAAAAA')", [ws, c]);
    const claimed = (await as(null, () => one("select public.outbox_claim($1, 200) r", [key]))).r as Row[];
    const mine = claimed.find((x) => x.body === "Caliche Roofing: your balance is past due. Pay here: {link}")!;
    expect(mine).toMatchObject({ kind: "dunning", channel: "sms", link_token: "AAAAAAAAAAAAAAAAAAAAAAAA", workspace: { slug: "caliche-roofing", is_demo: true } });
    expect((await one("select status from public.outbox where id = $1", [mine.id])).status).toBe("sending");
    await as(null, () => q("select public.outbox_done($1, $2, 'logged', 'Caliche Roofing: your balance is past due. Pay here: https://x/pay/A', 'Demo')", [key, mine.id]));
    expect((await one("select status, sent_at is not null s from public.outbox where id = $1", [mine.id]))).toEqual({ status: "logged", s: true });
    expect((await one("select body from public.messages where contact_id = $1 order by created_at desc limit 1", [c])).body).toMatch(/https:\/\/x\/pay\/A$/);
    expect((await one("select kind, by_name from public.collection_events where contact_id = $1 order by created_at desc limit 1", [c]))).toEqual({ kind: "reminder", by_name: "StatXD" });
    // Everyone else's claimed texts go back to waiting.
    await q("update public.outbox set status = 'queued' where status = 'sending'");
  });

  it("sends a balance reminder on the day its step is reached, once, and not to someone with a promise", async () => {
    const ws = demo.wellness.ws;
    await q("update public.collection_settings set reminders_on = true, steps = '{0,7,30}', started_on = current_date - 60, min_balance = 1 where workspace_id = $1", [ws]);
    const who = (await one("select b.contact_id id from app.balances($1) b join public.contacts c on c.id = b.contact_id left join public.collection_accounts a on a.workspace_id = $1 and a.contact_id = b.contact_id where c.phone is not null and not c.sms_opt_out and c.lang = 'en' and coalesce(a.stage, 'open') = 'open' limit 1", [ws])).id;
    await q("update public.invoices set due_on = (now() at time zone 'America/Chicago')::date - 7 where workspace_id = $1 and contact_id = $2 and status = 'open'", [ws, who]);
    await q("delete from public.outbox where workspace_id = $1 and contact_id = $2 and kind = 'dunning'", [ws, who]);
    await q("select app.plan_collections($1)", [ws]);
    await q("select app.plan_collections($1)", [ws]);
    const due = await q("select body, dedupe from public.outbox where workspace_id = $1 and contact_id = $2 and kind = 'dunning'", [ws, who]);
    expect(due.length).toBe(1);
    expect(due[0].dedupe).toMatch(/:7$/);
    expect(due[0].body).toMatch(/your balance of \$[\d,.]+ is past due\. Pay here: \{link\}$/);
    // Ten days later than that step, nothing new: a missed step isn't sent late.
    await q("delete from public.outbox where workspace_id = $1 and contact_id = $2 and kind = 'dunning'", [ws, who]);
    await q("update public.invoices set due_on = due_on - 10 where workspace_id = $1 and contact_id = $2 and status = 'open'", [ws, who]);
    await q("select app.plan_collections($1)", [ws]);
    expect(await q("select id from public.outbox where workspace_id = $1 and contact_id = $2 and kind = 'dunning'", [ws, who])).toEqual([]);
  });
});

describe("bringing data in", () => {
  const chunk = (user: string, ws: string, entity: string, rows: object[], batch: string | null = null) =>
    as(user, () => one("select public.import_chunk($1, $2, $3::jsonb, $4, 'old-system.csv', 'Square', 0) r", [ws, entity, JSON.stringify(rows), batch])).then((x) => x.r as { batch: string; imported: number; skipped: number; errors: { row: number; message: string; skip?: boolean; warn?: boolean }[] });

  it("brings people in, leaves duplicates alone, and notes values it left off", async () => {
    const { user, ws } = demo.wellness;
    const before = (await one("select count(*)::int n from public.contacts where workspace_id = $1", [ws])).n as number;
    const taken = (await one("select phone from public.contacts where workspace_id = $1 and phone is not null limit 1", [ws])).phone;
    const r = await chunk(user, ws, "people", [
      { _row: "1", first_name: "Imani", last_name: "Okafor", phone: "2105550901", email: "imani@example.com", dob: "1990-07-04", address: "9 Oak St, San Antonio, TX 78209", lang: "es", tags: "vip, mornings" },
      { _row: "2", first_name: "Dup", last_name: "Person", phone: taken },
      { _row: "3", first_name: "Bad", last_name: "Phone", phone: "555", email: "nope" },
      { _row: "4", last_name: "Nameless" },
    ]);
    expect(r.imported).toBe(2);
    expect(r.skipped).toBe(2);
    expect(r.errors.map((e) => [e.row, !!e.skip, !!e.warn])).toEqual([
      [2, true, false],
      [3, false, true],
      [3, false, true],
      [4, false, false],
    ]);
    const imani = await one("select lang, tags, dob::text, address from public.contacts where workspace_id = $1 and phone = '2105550901'", [ws]);
    expect(imani).toEqual({ lang: "es", tags: ["vip", "mornings"], dob: "1990-07-04", address: "9 Oak St, San Antonio, TX 78209" });
    expect((await one("select count(*)::int n from public.contacts where workspace_id = $1", [ws])).n).toBe(before + 2);
    // Every row it made is in the audit log, under the person who imported.
    expect((await one("select count(*)::int n from public.audit_log where workspace_id = $1 and table_name = 'contacts' and action = 'insert' and user_id = $2", [ws, user])).n).toBeGreaterThanOrEqual(2);
  });

  it("turns balances into open bills that collections can work, finding or making the person", async () => {
    const { user, ws } = demo.contractor;
    const known = await one("select id, first_name, last_name from public.contacts where workspace_id = $1 order by created_at limit 1", [ws]);
    const r = await chunk(user, ws, "balances", [
      { _row: "5", first_name: known.first_name, last_name: known.last_name, amount: "185.5", issued_on: "2026-10-01", due_on: "2026-10-31", number_ref: "1042" },
      { _row: "6", first_name: "Brand", last_name: "New", phone: "2105550902", amount: "60" },
      { _row: "7", first_name: "No", last_name: "Money", amount: "0" },
    ]);
    expect(r.imported).toBe(2);
    expect(r.errors).toEqual([{ row: 7, message: "The amount owed needs to be more than zero" }]);
    const bill = await one("select status, total::float, due_on::text, notes from public.invoices where contact_id = $1 and notes like 'Brought over%'", [known.id]);
    expect(bill).toEqual({ status: "open", total: 185.5, due_on: "2026-10-31", notes: "Brought over from Square (their #1042)" });
    const late = await as(user, () => one("select public.collections($1) c", [ws]));
    const rows = (late.c as { rows: { id: string; balance: number }[] }).rows;
    expect(rows.find((x) => x.id === known.id)?.balance).toBeGreaterThanOrEqual(185.5);
    // The new person exists now, and undoing the import takes them and their bill away.
    expect(await one("select count(*)::int n from public.contacts where workspace_id = $1 and phone = '2105550902'", [ws])).toEqual({ n: 1 });
    const undo = await as(user, () => one("select public.import_undo($1) u", [r.batch]));
    expect(undo.u).toEqual({ removed: 3, kept: 0 });
    expect(await one("select count(*)::int n from public.contacts where workspace_id = $1 and phone = '2105550902'", [ws])).toEqual({ n: 0 });
    expect(await one("select count(*)::int n from public.invoices where contact_id = $1 and notes like 'Brought over%'", [known.id])).toEqual({ n: 0 });
    await expect(as(user, () => q("select public.import_undo($1)", [r.batch]))).rejects.toThrow(/already undone/);
  });

  it("brings bookings in quietly: no texts, past ones finished, overlaps refused", async () => {
    const { user, ws } = demo.wellness;
    const staff = await one("select name from public.staff where workspace_id = $1 and bookable and active order by created_at limit 1", [ws]);
    const r = await chunk(user, ws, "appointments", [
      { _row: "1", first_name: "Imani", last_name: "Okafor", phone: "2105550901", date: "2027-02-10", time: "10:00", minutes: "60", staff: staff.name, service: "Something new" },
      { _row: "2", first_name: "Imani", last_name: "Okafor", phone: "2105550901", date: "2027-02-10", time: "10:30", minutes: "30", staff: staff.name },
      { _row: "3", first_name: "Imani", last_name: "Okafor", phone: "2105550901", date: "2025-05-01", time: "09:00", status: "Checked out", staff: staff.name },
      { _row: "4", first_name: "Imani", last_name: "Okafor", phone: "2105550901", date: "2027-02-11", time: "09:00", status: "Cancelled", staff: staff.name },
    ]);
    expect(r.imported).toBe(3);
    expect(r.errors).toEqual([{ row: 2, message: "It overlaps another booking for the same person on your team" }]);
    const made = await q("select a.status, a.title from public.appointments a join public.import_rows x on x.row_id = a.id where x.batch_id = $1 order by a.starts_at", [r.batch]);
    expect(made.map((a) => a.status)).toEqual(["completed", "booked", "cancelled"]);
    expect(made[1].title).toBe("Something new");
    expect(await one("select count(*)::int n from public.outbox o join public.import_rows x on x.row_id = o.appointment_id where x.batch_id = $1", [r.batch])).toEqual({ n: 0 });
  });

  it("brings stock and team in once, and keeps it to owners and managers of that business", async () => {
    const { user, ws } = demo.contractor;
    const r = await chunk(user, ws, "items", [{ name: "Test flange 4in", sku: "TF-4", cost: "3.25", price: "7.5", on_hand: "12", reorder_point: "4" }]);
    expect(r.imported).toBe(1);
    expect(await one("select sellable, on_hand::float from public.items where workspace_id = $1 and sku = 'TF-4'", [ws])).toEqual({ sellable: true, on_hand: 12 });
    const again = await chunk(user, ws, "items", [{ name: "test flange 4in" }]);
    expect(again.imported).toBe(0);
    const t = await chunk(user, ws, "staff", [{ name: "Rey Import", title: "Apprentice", phone: "(210) 555-0903", bookable: "no" }]);
    expect(t.imported).toBe(1);
    expect(await one("select bookable, phone from public.staff where workspace_id = $1 and name = 'Rey Import'", [ws])).toEqual({ bookable: false, phone: "2105550903" });
    // Someone else's business, and a role that can't.
    await expect(chunk(demo.clinic.user, ws, "people", [{ first_name: "X" }])).rejects.toThrow(/owner or manager/);
    const crew = (await one("insert into auth.users (id, email) values (gen_random_uuid(), 'crew-import@example.com') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'staff', 'Crew')", [ws, crew]);
    await expect(chunk(crew, ws, "people", [{ first_name: "X" }])).rejects.toThrow(/owner or manager/);
    await expect(as(crew, () => q("select * from public.import_batches"))).resolves.toEqual([]);
    await expect(as(user, () => q("insert into public.import_rows (batch_id, table_name, row_id) values ($1, 'contacts', gen_random_uuid())", [t.batch]))).rejects.toThrow(/permission denied/);
    await expect(as(user, () => q("select app.import_person($1, '{}'::jsonb, true, $2)", [ws, t.batch]))).rejects.toThrow(/permission denied/);
  });

  it("keeps what's been used since when an import is undone", async () => {
    const { user, ws } = demo.contractor;
    const r = await chunk(user, ws, "people", [{ first_name: "Kept", last_name: "Around", phone: "2105550904" }, { first_name: "Gone", last_name: "Soon", phone: "2105550905" }]);
    const kept = (await one("select id from public.contacts where workspace_id = $1 and phone = '2105550904'", [ws])).id;
    await q("insert into public.messages (workspace_id, contact_id, direction, body) values ($1, $2, 'in', 'hi')", [ws, kept]);
    const undo = await as(user, () => one("select public.import_undo($1) u", [r.batch]));
    expect(undo.u).toEqual({ removed: 1, kept: 1 });
    expect(await one("select status from public.import_batches where id = $1", [r.batch])).toEqual({ status: "undone" });
  });
});

describe("the books", () => {
  let owner: string;
  let ws: string;
  const acct = async (key: string) => (await one("select id from public.ledger_accounts where workspace_id = $1 and system_key = $2", [ws, key])).id as string;
  const bal = async (key: string) =>
    Number((await one("select coalesce(sum(jl.debit - jl.credit), 0)::float b from public.journal_lines jl join public.ledger_accounts a on a.id = jl.account_id where a.workspace_id = $1 and a.system_key = $2", [ws, key])).b);
  const today = () => new Date().toISOString().slice(0, 10);
  const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    owner = (await one("select app.create_auth_user('books@shop.example.com', 'books-pass-123', 'Owner') id")).id as string;
    ws = (await one("insert into public.workspaces (name, slug, industry, timezone) values ('Rio Ledger Co', 'rio-ledger', 'retail', 'UTC') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'owner', 'Owner')", [ws, owner]);
    // An invoice from before the books start: it's owed on day one.
    const c = (await one("insert into public.contacts (workspace_id, first_name, last_name) values ($1, 'Ana', 'Early') returning id", [ws])).id;
    const inv = (await one("insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, issued_on) values ($1, 'invoice', $2, 'open', 0, $3) returning id", [ws, c, daysAgo(40)])).id;
    await q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values ($1, $2, 'service', 'Old work', 1, 300)", [ws, inv]);
  });

  it("keeps every demo's books in balance, with what each business's sources say", async () => {
    for (const r of await q("select w.industry, sum(jl.debit)::float d, sum(jl.credit)::float c from public.journal_lines jl join public.workspaces w on w.id = jl.workspace_id group by 1")) {
      expect(r.d).toBeCloseTo(r.c as number, 2);
    }
    // Every paid-for, billed invoice since the start is in the books once.
    const missing = await one(`select count(*)::int n from public.invoices i join public.books_settings s on s.workspace_id = i.workspace_id
                                where i.kind in ('invoice', 'sale') and i.status not in ('draft', 'void') and i.total <> 0 and i.issued_on >= s.start_date
                                  and (select count(*) from public.journal_entries je where je.source = 'invoice' and je.source_id = i.id and not je.adjusts) <> 1`);
    expect(missing.n).toBe(0);
    // Receivables in the books equal what's owed on invoices (the clinic's, which has the most).
    const clinic = demo.clinic.ws;
    const ar = await one(`select (select coalesce(sum(jl.debit - jl.credit), 0) from public.journal_lines jl join public.ledger_accounts a on a.id = jl.account_id where a.workspace_id = $1 and a.system_key = 'ar')::float books,
                                 (select coalesce(sum(i.total - i.paid), 0) from public.invoices i where i.workspace_id = $1 and i.kind in ('invoice', 'sale') and i.status in ('open', 'paid', 'written_off'))::float owed`, [clinic]);
    expect(ar.books).toBeCloseTo(ar.owed as number, 2);
    // Each demo has a feed to work and a reconciled checking account.
    expect((await one("select count(*)::int n from public.bank_lines where workspace_id = $1 and status = 'new'", [clinic])).n).toBeGreaterThan(3);
    expect((await one("select count(*)::int n from public.reconciliations where workspace_id = $1", [clinic])).n).toBe(1);
  });

  it("sets up once, from a start date, with what was owed and on hand that day", async () => {
    await expect(as(owner, () => q("select public.books_pnl($1, current_date - 30, current_date)", [ws]))).rejects.toThrow(/aren't set up/);
    await as(owner, () => q("select public.books_setup($1, $2::date, $3::jsonb)", [ws, daysAgo(10), JSON.stringify({ checking: 5000, credit_card: 400, loans: 2000 })]));
    await expect(as(owner, () => q("select public.books_setup($1, current_date, '{}')", [ws]))).rejects.toThrow(/already set up/);
    const open = await one("select je.entry_date::text d, (select sum(debit)::float from public.journal_lines where entry_id = je.id) total from public.journal_entries je where je.workspace_id = $1 and je.source = 'opening'", [ws]);
    expect(open.d).toBe(daysAgo(11));
    expect(await bal("checking")).toBe(5000);
    expect(await bal("ar")).toBe(300);
    expect(await bal("credit_card")).toBe(-400);
    expect(await bal("opening")).toBe(-2900);
    // The opening bank balance is what the statement said: already cleared.
    expect((await one("select count(*)::int n from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id where je.workspace_id = $1 and je.source = 'opening' and jl.cleared_on is not null", [ws])).n).toBe(2);
  });

  it("posts sales, payments, stock, expenses and vendor bills as they happen", async () => {
    const c = (await one("insert into public.contacts (workspace_id, first_name, last_name) values ($1, 'Bo', 'Buyer') returning id", [ws])).id;
    const item = (await one("insert into public.items (workspace_id, name, cost, price, on_hand) values ($1, 'Valve', 12, 30, 10) returning id", [ws])).id;
    const inv = (await as(owner, () => one("insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate) values ($1, 'sale', $2, 'open', 0.0825) returning id", [ws, c]))).id;
    await as(owner, () => q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price, taxable, item_id) values ($1, $2, 'item', 'Valve', 2, 30, true, $3), ($1, $2, 'labor', 'Install', 1, 80, false, null)", [ws, inv, item]));
    expect(await bal("ar")).toBeCloseTo(300 + 144.95, 2);
    expect(await bal("income_product")).toBe(-60);
    expect(await bal("income_service")).toBe(-80);
    expect(await bal("sales_tax")).toBeCloseTo(-4.95, 2);
    // Paying it by card: money waits in clearing, and the stock that sold leaves inventory at cost.
    await as(owner, () => q("insert into public.payments (workspace_id, invoice_id, amount, method) values ($1, $2, 144.95, 'card')", [ws, inv]));
    expect(await bal("card_clearing")).toBeCloseTo(144.95, 2);
    expect(await bal("ar")).toBe(300);
    expect(await bal("cogs")).toBe(24);
    expect(await bal("inventory")).toBe(-24);
    // An expense from checking, and a vendor bill paid later.
    const rent = (await one("select id from public.ledger_accounts where workspace_id = $1 and code = '6100'", [ws])).id;
    const chk = await acct("checking");
    await as(owner, () => q("insert into public.expenses (workspace_id, spent_on, payee, account_id, paid_from, amount) values ($1, current_date, 'Landlord', $2, $3, 1200)", [ws, rent, chk]));
    expect(await bal("checking")).toBe(3800);
    await expect(as(owner, () => q("insert into public.expenses (workspace_id, spent_on, account_id, paid_from, amount) values ($1, current_date, $2, $3, 5)", [ws, rent, rent]))).rejects.toThrow(/Pay from/);
    const bill = (await as(owner, () => one("insert into public.bills (workspace_id, vendor, bill_date, due_on) values ($1, 'Valve Co', current_date, current_date + 30) returning id", [ws]))).id;
    const unbilled = await acct("received_unbilled");
    await as(owner, () => q("insert into public.bill_lines (workspace_id, bill_id, account_id, description, amount) values ($1, $2, $3, 'Valves', 240)", [ws, bill, unbilled]));
    expect(await bal("ap")).toBe(-240);
    await as(owner, () => q("insert into public.bill_payments (workspace_id, bill_id, paid_on, amount, paid_from) values ($1, $2, current_date, 240, $3)", [ws, bill, chk]));
    expect(await bal("ap")).toBe(0);
    expect(await one("select status from public.bills where id = $1", [bill])).toEqual({ status: "paid" });
    // A voided invoice comes back out.
    const inv2 = (await as(owner, () => one("insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate) values ($1, 'invoice', $2, 'open', 0) returning id", [ws, c]))).id;
    await as(owner, () => q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values ($1, $2, 'service', 'Call', 1, 95)", [ws, inv2]));
    expect(await bal("ar")).toBe(395);
    await as(owner, () => q("update public.invoices set status = 'void' where id = $1", [inv2]));
    expect(await bal("ar")).toBe(300);
    expect(await one("select count(*)::int n from public.journal_entries where source = 'invoice' and source_id = $1", [inv2])).toEqual({ n: 0 });
  });

  it("matches the bank feed, files new lines, remembers them, and reconciles", async () => {
    const chk = await acct("checking");
    const r = await as(owner, () =>
      one("select public.bank_import($1, $2, $3::jsonb) r", [
        ws,
        chk,
        JSON.stringify([
          { date: today(), description: "LANDLORD LLC RENT", amount: -1200 },
          { date: today(), description: "HEB #432 SAN ANTONIO", amount: -42.1 },
          { date: today(), description: "HEB #432 SAN ANTONIO", amount: -42.1 },
          { date: daysAgo(400), description: "Too old", amount: 5 },
        ]),
      ]),
    );
    expect(r.r).toEqual({ added: 3, duplicates: 0, before_start: 1 });
    // The same file again adds nothing.
    const again = await as(owner, () => one("select public.bank_import($1, $2, $3::jsonb) r", [ws, chk, JSON.stringify([{ date: today(), description: "LANDLORD LLC RENT", amount: -1200 }])]));
    expect(again.r).toMatchObject({ added: 0, duplicates: 1 });
    const review = (await as(owner, () => one("select public.bank_review($1, $2, 'new') r", [ws, chk]))).r as { lines: { id: string; description: string; suggestion: { kind: string; lines?: string[]; account?: string; why?: string } | null }[] };
    const rent = review.lines.find((l) => l.description.startsWith("LANDLORD"))!;
    expect(rent.suggestion?.kind).toBe("match");
    const heb = review.lines.filter((l) => l.description.startsWith("HEB"));
    expect(heb[0].suggestion).toMatchObject({ kind: "add", why: "guess" });
    await as(owner, () => q("select public.bank_action($1, 'match', $2::jsonb)", [rent.id, JSON.stringify({ lines: rent.suggestion!.lines })]));
    await as(owner, () => q("select public.bank_action($1, 'add', $2::jsonb)", [heb[0].id, JSON.stringify({ account: heb[0].suggestion!.account, payee: "H-E-B" })]));
    expect(await bal("supplies")).toBeCloseTo(42.1, 2);
    // Next time the same store is filed the same way.
    const second = ((await as(owner, () => one("select public.bank_review($1, $2, 'new') r", [ws, chk]))).r as { lines: { id: string; suggestion: { why: string } }[] }).lines;
    expect(second[0].suggestion.why).toBe("rule");
    expect(await as(owner, () => one("select public.bank_accept($1, $2, true) n", [ws, chk]))).toEqual({ n: 1 });
    // Reconcile: opening balance, the rent and both store runs are on the statement.
    const view = (await as(owner, () => one("select public.reconcile_view($1, $2, current_date) r", [ws, chk]))).r as { lines: { id: string; amount: number; cleared: boolean }[] };
    const cleared = view.lines.filter((l) => l.cleared).map((l) => l.id);
    await expect(as(owner, () => q("select public.reconcile_finish($1, $2, current_date, 9999, $3::uuid[])", [ws, chk, cleared]))).rejects.toThrow(/Off by/);
    await as(owner, () => q("select public.reconcile_finish($1, $2, current_date, $3, $4::uuid[])", [ws, chk, 5000 - 1200 - 84.2, cleared]));
    expect((await one("select cleared_count from public.reconciliations where account_id = $1", [chk])).cleared_count).toBe(4);
    // A reconciled line can't be unmatched.
    await expect(as(owner, () => q("select public.bank_action($1, 'undo')", [rent.id]))).rejects.toThrow(/finished reconciliation/);
  });

  it("never moves a closed month: a late change posts on the first open day", async () => {
    const c = (await one("select id from public.contacts where workspace_id = $1 and first_name = 'Bo'", [ws])).id;
    const inv = (await as(owner, () => one("insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate, issued_on) values ($1, 'invoice', $2, 'open', 0, $3) returning id", [ws, c, daysAgo(5)]))).id;
    await as(owner, () => q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values ($1, $2, 'service', 'Repair', 1, 500)", [ws, inv]));
    await as(owner, () => q("select public.books_close($1, $2::date)", [ws, daysAgo(3)]));
    await as(owner, () => q("update public.invoice_lines set unit_price = 450 where invoice_id = $1", [inv]));
    const entries = await q("select entry_date::text d, adjusts, (select sum(debit - credit)::float from public.journal_lines jl join public.ledger_accounts a on a.id = jl.account_id where jl.entry_id = je.id and a.system_key = 'ar') ar from public.journal_entries je where source = 'invoice' and source_id = $1 order by adjusts", [inv]);
    expect(entries).toEqual([
      { d: daysAgo(5), adjusts: false, ar: 500 },
      { d: daysAgo(2), adjusts: true, ar: -50 },
    ]);
    // Entries by hand: balanced, and not in the closed month.
    const rent = (await one("select id from public.ledger_accounts where workspace_id = $1 and code = '6100'", [ws])).id;
    const chk = await acct("checking");
    await expect(as(owner, () => q("select public.journal_save($1, current_date, 'Oops', $2::jsonb)", [ws, JSON.stringify([{ account: rent, debit: 10 }, { account: chk, credit: 9 }])]))).rejects.toThrow(/equal/);
    await expect(as(owner, () => q("select public.journal_save($1, $2::date, 'Late', $3::jsonb)", [ws, daysAgo(4), JSON.stringify([{ account: rent, debit: 10 }, { account: chk, credit: 10 }])]))).rejects.toThrow(/closed through/);
    const id = (await as(owner, () => one("select public.journal_save($1, current_date, 'Depreciation', $2::jsonb) id", [ws, JSON.stringify([{ account: rent, debit: 10 }, { account: chk, credit: 10 }])]))).id;
    await as(owner, () => q("select public.journal_delete($1)", [id]));
    // Nobody writes the journal directly.
    await expect(as(owner, () => q("insert into public.journal_entries (workspace_id, entry_date, source) values ($1, current_date, 'manual')", [ws]))).rejects.toThrow(/permission denied/);
    await expect(as(owner, () => q("delete from public.journal_lines"))).rejects.toThrow(/permission denied/);
  });

  it("adds up to the same thing every way it's read, and only for the people who handle money", async () => {
    const tb = (await as(owner, () => one("select public.books_trial($1, current_date) r", [ws]))).r as { rows: { debit: number; credit: number }[]; retained: number };
    const d = tb.rows.reduce((s, r) => s + Number(r.debit), 0);
    const c = tb.rows.reduce((s, r) => s + Number(r.credit), 0) + Number(tb.retained);
    expect(d).toBeCloseTo(c, 2);
    const bs = (await as(owner, () => one("select public.books_balance($1, current_date) r", [ws]))).r as { rows: { type: string; amount: number }[]; net_income: number; retained: number };
    const sum = (t: string) => bs.rows.filter((r) => r.type === t).reduce((s, r) => s + Number(r.amount), 0);
    expect(sum("asset")).toBeCloseTo(sum("liability") + sum("equity") + Number(bs.net_income) + Number(bs.retained), 2);
    const pnl = (await as(owner, () => one("select public.books_pnl($1, current_date - 30, current_date) r", [ws]))).r as { rows: { detail: string; amount: number }[] };
    const net = pnl.rows.reduce((s, r) => s + (r.detail.includes("income") ? 1 : -1) * Number(r.amount), 0);
    expect(net).toBeCloseTo(Number(bs.net_income), 2);
    const desk = (await one("select app.create_auth_user('desk-books@shop.example.com', 'desk-pass-1234', 'Desk') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'front_desk', 'Desk')", [ws, desk]);
    await expect(as(desk, () => q("select public.books_home($1)", [ws]))).rejects.toThrow(/can't see the books/);
    await expect(as(desk, () => q("select * from public.journal_lines"))).resolves.toEqual([]);
    await expect(as(demo.clinic.user, () => q("select public.books_pnl($1, current_date - 30, current_date)", [ws]))).rejects.toThrow(/can't see the books/);
  });
});

describe("the phone receptionist", () => {
  const sid = () => `CA${[...Array(32)].map(() => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("")}`;
  let key: string;

  it("answers only with the phone line's key, or for an owner trying a practice call", async () => {
    const { user, ws } = demo.wellness;
    key = (await as(user, () => one("select public.inbound_setup($1) k", [ws]))).k as string;
    await as(user, () => q("insert into public.voice_settings (workspace_id, answering, number, transfer_to, facts) values ($1, true, '+12105550152', '2105550100', 'Free parking out back.')", [ws]));
    await expect(as(null, () => q("select public.voice_start('ironwood-fitness', 'wrong', $1, '+12105550111')", [sid()]))).rejects.toThrow(/Not allowed/);
    await expect(as(null, () => q("select public.voice_start('ironwood-fitness', null, $1, '')", [sid()]))).rejects.toThrow(/Not allowed/);
    const known = await one("select id, phone, first_name from public.contacts where workspace_id = $1 and phone is not null order by created_at limit 1", [ws]);
    const c = (await as(null, () => one("select public.voice_start('ironwood-fitness', $1, $2, $3) c", [key, sid(), `+1${known.phone}`]))).c as {
      call: string;
      answering: boolean;
      ai_ok: boolean;
      transfer_to: string;
      caller: { name: string } | null;
      business: { services: unknown[]; facts: string };
    };
    expect(c).toMatchObject({ answering: true, ai_ok: true, transfer_to: "2105550100" });
    expect(c.caller?.name).toMatch(new RegExp(`^${known.first_name}`));
    expect(c.business.facts).toBe("Free parking out back.");
    expect(c.business.services.length).toBeGreaterThan(0);
    const practice = (await as(user, () => one("select public.voice_start('ironwood-fitness', null, $1, '') c", [sid()]))).c as { call: string };
    expect(await one("select practice from public.calls where id = $1", [practice.call])).toEqual({ practice: true });
    // Nobody reads another business's calls, or writes them directly.
    await expect(as(demo.clinic.user, () => q("select * from public.calls where workspace_id = $1", [ws]))).resolves.toEqual([]);
    await expect(as(user, () => q("delete from public.calls"))).rejects.toThrow(/permission denied/);
  });

  it("books a new caller into an open time, texts them, and logs what happened", async () => {
    const { ws } = demo.wellness;
    const s = sid();
    const c = (await as(null, () => one("select public.voice_start('ironwood-fitness', $1, $2, '+12105550877') c", [key, s]))).c as { call: string; caller: unknown; business: { services: { id: string }[] } };
    expect(c.caller).toBeNull();
    await as(null, () => q("select public.voice_note('ironwood-fitness', $1, $2, 'caller', 'I want a massage tomorrow')", [key, c.call]));
    const svc = (await one("select id from public.services where workspace_id = $1 and active order by price desc limit 1", [ws])).id;
    let open: { at: string }[] = [];
    for (let d = 1; d < 8 && !open.length; d++) {
      const day = new Date(Date.now() + d * 86400_000).toISOString().slice(0, 10);
      open = (await as(null, () => one("select public.voice_openings('ironwood-fitness', $1, $2, $3, $4::date) o", [key, c.call, svc, day]))).o as { at: string }[];
    }
    expect(open.length).toBeGreaterThan(0);
    await expect(as(null, () => q("select public.voice_book('ironwood-fitness', $1, $2, $3::jsonb)", [key, c.call, JSON.stringify({ service_id: svc, starts_at: open[0].at })]))).rejects.toThrow(/name first/);
    const booked = (await as(null, () => one("select public.voice_book('ironwood-fitness', $1, $2, $3::jsonb) b", [key, c.call, JSON.stringify({ service_id: svc, starts_at: open[0].at, first_name: "Rosa", last_name: "Delgado" })]))).b as { starts: string };
    expect(booked.starts).toMatch(/at \d{1,2}:\d{2} (AM|PM)$/);
    const appt = await one("select a.source, a.status, c.first_name, c.phone from public.appointments a join public.contacts c on c.id = a.contact_id join public.calls k on k.appointment_id = a.id where k.id = $1", [c.call]);
    expect(appt).toEqual({ source: "aide", status: "booked", first_name: "Rosa", phone: "2105550877" });
    expect((await one("select count(*)::int n from public.outbox o join public.calls k on k.appointment_id = o.appointment_id where k.id = $1 and o.kind = 'confirm'", [c.call])).n).toBe(1);
    // The same slot again is gone.
    await expect(as(null, () => q("select public.voice_book('ironwood-fitness', $1, $2, $3::jsonb)", [key, c.call, JSON.stringify({ service_id: svc, starts_at: open[0].at, first_name: "Ann" })]))).rejects.toThrow(/isn't open anymore/);
    await as(null, () => q("select public.voice_end('ironwood-fitness', $1, $2, 95, 'Rosa booked a massage.')", [key, s]));
    expect(await one("select status, outcome, seconds, summary from public.calls where id = $1", [c.call])).toEqual({ status: "done", outcome: "booked", seconds: 95, summary: "Rosa booked a massage." });
  });

  it("cancels only the caller's own appointments, and takes messages for the inbox", async () => {
    const { ws } = demo.wellness;
    const mine = await one("select a.id, c.phone from public.appointments a join public.contacts c on c.id = a.contact_id where a.workspace_id = $1 and a.status = 'booked' and a.starts_at > now() and c.phone is not null order by a.starts_at limit 1", [ws]);
    const other = await one("select a.id from public.appointments a join public.contacts c on c.id = a.contact_id where a.workspace_id = $1 and a.status = 'booked' and a.starts_at > now() and c.phone <> $2 order by a.starts_at limit 1", [ws, mine.phone]);
    const ph = mine.phone as string;
    const c = (await as(null, () => one("select public.voice_start('ironwood-fitness', $1, $2, $3) c", [key, sid(), `(${ph.slice(0, 3)}) ${ph.slice(3, 6)}-${ph.slice(6)}`]))).c as { call: string };
    await expect(as(null, () => q("select public.voice_cancel('ironwood-fitness', $1, $2, $3)", [key, c.call, other.id]))).rejects.toThrow(/isn't one of the caller's/);
    await as(null, () => q("select public.voice_cancel('ironwood-fitness', $1, $2, $3)", [key, c.call, mine.id]));
    expect(await one("select status from public.appointments where id = $1", [mine.id])).toEqual({ status: "cancelled" });
    const m = (await as(null, () => one("select public.voice_message('ironwood-fitness', $1, $2, 'Please call me about my membership', '') m", [key, c.call]))).m;
    expect(await one("select channel, direction, body from public.messages where id = $1", [m])).toEqual({ channel: "phone", direction: "in", body: "Phone message: Please call me about my membership" });
    // An unknown caller's message makes them a contact by their number.
    const u = (await as(null, () => one("select public.voice_start('ironwood-fitness', $1, $2, '+12105550878') c", [key, sid()]))).c as { call: string };
    await as(null, () => q("select public.voice_message('ironwood-fitness', $1, $2, 'Do you have a pool?', 'Lee Park')", [key, u.call]));
    expect(await one("select c.first_name, c.last_name, c.phone from public.calls k join public.contacts c on c.id = k.contact_id where k.id = $1", [u.call])).toEqual({ first_name: "Lee", last_name: "Park", phone: "2105550878" });
  });

  it("keeps AI off a clinic's patient calls until both agreements are signed", async () => {
    const owner = (await one("select app.create_auth_user('voice@clinic.example.com', 'voice-pass-123', 'Owner') id")).id as string;
    const ws = (await one("insert into public.workspaces (name, slug, industry, phi_enabled) values ('Voice Clinic', 'voice-clinic', 'clinic', true) returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'owner', 'Owner')", [ws, owner]);
    const c = (await as(owner, () => one("select public.voice_start('voice-clinic', null, $1, '') c", [sid()]))).c as { ai_ok: boolean };
    expect(c.ai_ok).toBe(false);
  });
});

describe("sign-in security", () => {
  it("lets an owner require two-step sign-in only after using it, and then the database enforces it", async () => {
    const owner = (await one("select app.create_auth_user('mfa@shop.example.com', 'mfa-pass-12345', 'Owner') id")).id as string;
    const clerk = (await one("select app.create_auth_user('clerk@shop.example.com', 'clerk-pass-1234', 'Clerk') id")).id as string;
    const ws = (await one("insert into public.workspaces (name, slug, industry) values ('Locked Shop', 'locked-shop', 'retail') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'owner', 'Owner'), ($1, $3, 'staff', 'Clerk')", [ws, owner, clerk]);
    await q("insert into public.contacts (workspace_id, first_name) values ($1, 'Private')", [ws]);
    await expect(asAal(owner, "aal1", () => q("select public.set_require_mfa($1, true)", [ws]))).rejects.toThrow(/for yourself first/);
    await q("insert into auth.mfa_factors (id, user_id, factor_type, status) values (gen_random_uuid(), $1, 'totp', 'verified')", [owner]);
    await expect(asAal(owner, "aal1", () => q("select public.set_require_mfa($1, true)", [ws]))).rejects.toThrow(/for yourself first/);
    await expect(asAal(clerk, "aal2", () => q("select public.set_require_mfa($1, true)", [ws]))).rejects.toThrow(/Only the owner/);
    await asAal(owner, "aal2", () => q("select public.set_require_mfa($1, true)", [ws]));
    // With a password only, the business and everything in it is invisible, even to the owner.
    expect(await asAal(owner, "aal1", () => q("select id from public.workspaces where id = $1", [ws]))).toEqual([]);
    expect(await asAal(clerk, "aal1", () => q("select id from public.contacts where workspace_id = $1", [ws]))).toEqual([]);
    expect((await asAal(clerk, "aal1", () => one("select public.mfa_gate('locked-shop') g"))).g).toEqual({ member: true, required: true, aal2: false });
    // The second step done: back in.
    expect((await asAal(clerk, "aal2", () => q("select id from public.contacts where workspace_id = $1", [ws]))).length).toBe(1);
    // The owner sees who has it on.
    const team = (await asAal(owner, "aal2", () => one("select public.mfa_members($1) m", [ws]))).m as { name: string; mfa: boolean }[];
    expect(team.map((m) => [m.name, m.mfa])).toEqual([["Clerk", false], ["Owner", true]]);
    // Someone who isn't a member learns nothing.
    expect((await asAal(demo.clinic.user, "aal1", () => one("select public.mfa_gate('locked-shop') g"))).g).toMatchObject({ member: false });
  });

  it("keeps a clinic signing people out within 30 idle minutes, and logs a full export", async () => {
    const { user, ws } = demo.clinic;
    expect(await one("select idle_minutes from public.workspaces where id = $1", [ws])).toEqual({ idle_minutes: 15 });
    await expect(as(user, () => q("select public.set_idle_minutes($1, 60)", [ws]))).rejects.toThrow(/30 idle minutes or fewer/);
    await as(user, () => q("select public.set_idle_minutes($1, 10)", [ws]));
    await as(user, () => q("select public.log_export($1)", [ws]));
    expect((await one("select count(*)::int n from public.audit_log where workspace_id = $1 and table_name = 'export'", [ws])).n).toBe(1);
    await expect(as(demo.restaurant.user, () => q("select public.log_export($1)", [ws]))).rejects.toThrow(/Only the owner/);
    expect(Object.keys((await as(null, () => one("select public.status_ping() s"))).s as object).sort()).toEqual(["at", "outbox_waiting"]);
  });
});

describe("forms, signatures and the customer's page", () => {
  const later = (days: number, hour: number) => {
    const d = new Date(Date.now() + days * 86400_000);
    return `${d.toISOString().slice(0, 10)} ${String(hour).padStart(2, "0")}:30:00 America/Chicago`;
  };
  const pen = "M40 120 L60 90 L80 70 L100 90 L120 130 L140 100 L160 80 L200 110";

  it("starts each trade with its own forms, and texts the marked ones after someone's first booking", async () => {
    const names = async (ws: string) => (await q("select name from public.form_templates where workspace_id = $1 order by name", [ws])).map((r) => r.name);
    expect(await names(demo.clinic.ws)).toEqual(["Consent to treat and privacy notice", "Financial policy", "New patient intake"]);
    expect(await names(demo.contractor.ws)).toEqual(["Work authorization"]);
    const ws = demo.wellness.ws;
    const staff = (await one("insert into public.staff (workspace_id, name, bookable) values ($1, 'Forms Trainer', true) returning id", [ws])).id;
    const c = (await one("insert into public.contacts (workspace_id, first_name, last_name, phone, lang) values ($1, 'Lupe', 'Garza', '2105550177', 'es') returning id", [ws])).id;
    await as(demo.wellness.user, () => q("insert into public.appointments (workspace_id, contact_id, staff_id, title, starts_at, ends_at) values ($1, $2, $3, 'Session', $4::timestamptz, $4::timestamptz + interval '1 hour')", [ws, c, staff, later(5, 9)]));
    const sent = await q("select r.title, o.body, o.link_token, o.appointment_id from public.form_requests r join public.outbox o on o.dedupe = 'form:' || r.id where r.contact_id = $1 order by r.created_at, r.title", [c]);
    expect(sent.map((x) => x.title)).toEqual(["Health questionnaire", "Liability waiver"]);
    expect(sent[0].body).toMatch(/: antes de su cita, llene Health questionnaire: \{link\}$/);
    expect(sent[0].link_token).toMatch(/^sign:[A-Za-z0-9_-]{24}$/);
    expect(sent[0].appointment_id).toBeNull();
    // A second booking doesn't send them again.
    await as(demo.wellness.user, () => q("insert into public.appointments (workspace_id, contact_id, staff_id, title, starts_at, ends_at) values ($1, $2, $3, 'Session', $4::timestamptz, $4::timestamptz + interval '1 hour')", [ws, c, staff, later(9, 9)]));
    expect((await one("select count(*)::int n from public.form_requests where contact_id = $1", [c])).n).toBe(2);
  });

  it("sends a form, notes when it's opened, and seals the answers and signature", async () => {
    const { user, ws } = demo.clinic;
    const tpl = (await one("select id from public.form_templates where workspace_id = $1 and name = 'New patient intake'", [ws])).id;
    const c = (await one("insert into public.contacts (workspace_id, first_name, last_name, dob) values ($1, 'Nora', 'Villa', '1990-04-12') returning id", [ws])).id;
    const sent = (await as(user, () => one("select public.form_send($1, $2, $3) r", [ws, tpl, c]))).r as { id: string; token: string };
    // Sending it again sends the same one, not a second copy.
    expect(((await as(user, () => one("select public.form_send($1, $2, $3) r", [ws, tpl, c]))).r as { token: string }).token).toBe(sent.token);
    // Nobody reads requests around the functions, and a stranger can't send one.
    await expect(as(null, () => q("select id from public.form_requests"))).rejects.toThrow(/permission denied/);
    await expect(as(demo.restaurant.user, () => q("select public.form_send($1, $2, $3)", [ws, tpl, c]))).rejects.toThrow(/Not allowed/);
    // A change to the template afterward doesn't change what was sent.
    await as(user, () => q("update public.form_templates set intro = 'Changed later' where id = $1", [tpl]));
    const view = (await as(null, () => one("select public.sign_view($1) v", [sent.token]))).v as { status: string; snapshot: { intro: string; fields: { key: string }[] } };
    expect(view.status).toBe("viewed");
    expect(view.snapshot.intro).toMatch(/^Fill this out/);
    const submit = (answers: object, method: string | null, path: string | null, name = "Nora Villa", agree = true) =>
      as(null, () => one("select public.sign_submit($1, $2, $3, $4, $5, $6, '198.51.100.7', 'Test browser') s", [sent.token, JSON.stringify(answers), method, path, name, agree]));
    const good = { dob: "1990-04-12", phone: "2105550110", emergency: "Ana Villa 2105550111", allergies: "None", extra: "not on the form" };
    await expect(submit({ dob: "1990-04-12" }, "drawn", pen)).rejects.toThrow(/Still needed: Best phone number, Emergency contact, name and phone, Allergies/);
    await expect(submit({ ...good, dob: "April 12" }, "drawn", pen)).rejects.toThrow(/Date of birth needs a date/);
    await expect(submit(good, "drawn", "<svg onload=alert(1)>")).rejects.toThrow(/Sign in the box/);
    await expect(submit(good, "drawn", pen, "Nora Villa", false)).rejects.toThrow(/agree to sign electronically/);
    const sealed = (await submit(good, "drawn", pen)).s as { hash: string };
    expect(sealed.hash).toMatch(/^[0-9a-f]{64}$/);
    const row = await one("select status, answers, sign_method, sign_path, signer_ip, doc_hash from public.form_requests where id = $1", [sent.id]);
    expect(row).toMatchObject({ status: "completed", sign_method: "drawn", sign_path: pen, signer_ip: "198.51.100.7", doc_hash: sealed.hash });
    expect(Object.keys(row.answers as object)).not.toContain("extra");
    expect((await q("select event from public.form_events where request_id = $1 order by at, id", [sent.id])).map((e) => e.event)).toEqual(["created", "viewed", "signed"]);
    expect((await one("select body from public.messages where contact_id = $1 and channel = 'web' order by created_at desc limit 1", [c])).body).toBe("Filled out and signed New patient intake");
    await expect(submit(good, "drawn", pen)).rejects.toThrow(/already signed/);
    // Staff read the answers through form_open, which logs each look; a clinic's intake answers are for the owner and providers.
    await expect(as(user, () => q("select answers from public.form_requests where id = $1", [sent.id]))).rejects.toThrow(/permission denied/);
    expect(((await as(user, () => one("select public.form_open($1) o", [sent.id]))).o as { answers: { allergies: string } }).answers.allergies).toBe("None");
    expect((await one("select count(*)::int n from public.audit_log where table_name = 'form' and row_id = $1", [sent.id])).n).toBe(1);
    const desk = (await one("select app.create_auth_user('desk-forms@larkspur.example.com', 'desk-pass-12345', 'Desk') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'front_desk', 'Desk')", [ws, desk]);
    expect((await as(desk, () => one("select public.form_open($1) o", [sent.id]))).o).toEqual({ answers: null, hidden: true });
    // What the signer sees afterward is the signature and the seal, not the answers.
    const after = (await as(null, () => one("select public.sign_view($1) v", [sent.token]))).v as Record<string, unknown>;
    expect(after.status).toBe("completed");
    expect(JSON.stringify(after)).not.toMatch(/Ana Villa/);
    // A form that's called off can't be signed.
    const consent = (await one("select id from public.form_templates where workspace_id = $1 and name like 'Consent%'", [ws])).id;
    const other = (await as(user, () => one("select public.form_send($1, $2, $3) r", [ws, consent, c]))).r as { id: string; token: string };
    await as(user, () => q("select public.form_void($1)", [other.id]));
    await expect(as(null, () => q("select public.sign_submit($1, '{\"notice\":\"yes\"}', 'typed', null, 'Nora Villa', true)", [other.token]))).rejects.toThrow(/called off/);
  });

  it("turns a signed estimate into the invoice, and records a declined change order", async () => {
    const { user, ws } = demo.contractor;
    const job = await one("select id, contact_id from public.jobs where workspace_id = $1 and contact_id is not null order by created_at limit 1", [ws]);
    const estimate = async (changeOrder: boolean) => {
      const id = (await as(user, () => one("insert into public.invoices (workspace_id, kind, contact_id, job_id, status, change_order) values ($1, 'estimate', $2, $3, 'open', $4) returning id", [ws, job.contact_id, job.id, changeOrder]))).id as string;
      await as(user, () => q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values ($1, $2, 'labor', 'Frame the opening', 6, 85), ($1, $2, 'material', 'Header lumber', 2, 64.5)", [ws, id]));
      return id;
    };
    const est = await estimate(false);
    const sent = (await as(user, () => one("select public.estimate_send($1, $2) r", [ws, est]))).r as { token: string; title: string };
    expect(sent.title).toMatch(/^Estimate #\d+$/);
    const view = (await as(null, () => one("select public.sign_view($1) v", [sent.token]))).v as { snapshot: { total: number; lines: unknown[]; body: string } };
    expect(view.snapshot.lines).toHaveLength(2);
    expect(view.snapshot.body).toMatch(/accept this estimate from .+ for \$639\.00 and authorize/);
    await as(null, () => q("select public.sign_submit($1, '{}', 'typed', null, 'Pat Owner', true)", [sent.token]));
    expect((await one("select status from public.invoices where id = $1", [est])).status).toBe("accepted");
    const inv = await one("select total, status from public.invoices where workspace_id = $1 and notes = 'From estimate #' || (select number from public.invoices where id = $2)", [ws, est]);
    expect(inv).toMatchObject({ status: "open" });
    expect(Number(inv.total)).toBe(639);
    // A change order declined online is marked declined, with the reason in the inbox.
    const co = await estimate(true);
    const coSent = (await as(user, () => one("select public.estimate_send($1, $2) r", [ws, co]))).r as { token: string; title: string };
    expect(coSent.title).toMatch(/^Change order #\d+$/);
    await as(null, () => q("select public.sign_decline($1, 'Over budget this month')", [coSent.token]));
    expect((await one("select status from public.invoices where id = $1", [co])).status).toBe("declined");
    expect((await one("select body from public.messages where contact_id = $1 and channel = 'web' order by created_at desc limit 1", [job.contact_id])).body).toMatch(/^Declined Change order #\d+: Over budget this month$/);
    await expect(as(user, () => q("select public.estimate_send($1, $2)", [ws, co]))).rejects.toThrow(/already declined/);
  });

  it("opens a clinic patient's page only after their birth date, and locks out guessing", async () => {
    const { user, ws } = demo.clinic;
    const c = (await one("insert into public.contacts (workspace_id, first_name, last_name, dob) values ($1, 'Iris', 'Peña', '1979-11-30') returning id", [ws])).id;
    const token = (await as(user, () => one("select public.portal_link($1, $2) t", [ws, c]))).t as string;
    expect(((await as(null, () => one("select public.portal_view($1) v", [token]))).v as Record<string, unknown>).need_dob).toBe(true);
    const unlock = async (dob: string) => (await as(null, () => one("select public.portal_unlock($1, $2::date) u", [token, dob]))).u as Record<string, unknown>;
    for (let i = 0; i < 4; i++) expect(await unlock("1980-01-01")).toEqual({ wrong: true, locked: false });
    expect(await unlock("1980-01-01")).toEqual({ wrong: true, locked: true });
    expect(await unlock("1979-11-30")).toEqual({ locked: true });
    await q("delete from app.portal_tries where contact_id = $1", [c]);
    const session = (await unlock("1979-11-30")).session as string;
    expect(session).toMatch(/^[A-Za-z0-9_-]{48}$/);
    const page = (await as(null, () => one("select public.portal_view($1, $2) v", [token, session]))).v as Record<string, unknown>;
    expect(page.first_name).toBe("Iris");
    expect(((await as(null, () => one("select public.portal_view($1, $2) v", [token, "made-up-session"]))).v as Record<string, unknown>).need_dob).toBe(true);
    // A new link shuts the old one and its sessions.
    const fresh = (await as(user, () => one("select public.portal_reset($1, $2) t", [ws, c]))).t as string;
    expect(fresh).not.toBe(token);
    expect((await as(null, () => one("select public.portal_view($1, $2) v", [token, session]))).v).toBeNull();
    expect(((await as(null, () => one("select public.portal_view($1, $2) v", [fresh, session]))).v as Record<string, unknown>).need_dob).toBe(true);
    // No birth date on file, no page.
    const nodob = (await one("insert into public.contacts (workspace_id, first_name) values ($1, 'Unknown') returning id", [ws])).id;
    const t2 = (await as(user, () => one("select public.portal_link($1, $2) t", [ws, nodob]))).t as string;
    expect(((await as(null, () => one("select public.portal_view($1) v", [t2]))).v as Record<string, unknown>).no_dob).toBe(true);
  });

  it("lets a customer see what's coming, pay, cancel a day ahead and write in, within limits", async () => {
    const { user, ws } = demo.wellness;
    const staff = (await one("select id from public.staff where workspace_id = $1 and name = 'Forms Trainer'", [ws])).id;
    const c = (await one("insert into public.contacts (workspace_id, first_name, last_name, phone) values ($1, 'Omar', 'Reyes', '2105550178') returning id", [ws])).id;
    const far = (await as(user, () => one("insert into public.appointments (workspace_id, contact_id, staff_id, title, starts_at, ends_at) values ($1, $2, $3, 'Session', $4::timestamptz, $4::timestamptz + interval '1 hour') returning id", [ws, c, staff, later(6, 14)]))).id;
    const soon = (await as(user, () => one("insert into public.appointments (workspace_id, contact_id, staff_id, title, starts_at, ends_at) values ($1, $2, $3, 'Session', now() + interval '5 hours', now() + interval '6 hours') returning id", [ws, c, staff]))).id;
    await as(user, () => q("insert into public.invoices (workspace_id, kind, contact_id, status, total) values ($1, 'invoice', $2, 'open', 45)", [ws, c]));
    const token = (await as(user, () => one("select public.portal_link($1, $2) t", [ws, c]))).t as string;
    const page = (await as(null, () => one("select public.portal_view($1) v", [token]))).v as { upcoming: { id: string; can_cancel: boolean }[]; pay: string; forms: { title: string }[] };
    expect(page.upcoming.map((a) => [a.id, a.can_cancel])).toEqual([[soon, false], [far, true]]);
    expect(page.pay).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(page.forms.map((f) => f.title)).toEqual(["Health questionnaire", "Liability waiver"]);
    await expect(as(null, () => q("select public.portal_cancel($1, null, $2)", [token, soon]))).rejects.toThrow(/less than a day away/);
    await as(null, () => q("select public.portal_cancel($1, null, $2)", [token, far]));
    expect((await one("select status from public.appointments where id = $1", [far])).status).toBe("cancelled");
    // Someone else's appointment isn't theirs to cancel.
    const other = (await one("select id from public.appointments where workspace_id = $1 and status = 'booked' and contact_id <> $2 and starts_at > now() + interval '2 days' limit 1", [ws, c])).id;
    await expect(as(null, () => q("select public.portal_cancel($1, null, $2)", [token, other]))).rejects.toThrow(/can't be cancelled here/);
    for (let i = 0; i < 9; i++) await as(null, () => q("select public.portal_message($1, null, $2)", [token, `Question ${i}`]));
    await expect(as(null, () => q("select public.portal_message($1, null, 'One more')", [token]))).rejects.toThrow(/a lot of messages/);
  });
});

describe("cards on file, autopay and card readers", () => {
  const secret = "whsec_cardsecret0123456789abcdef";
  const sign = (body: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  const post = (ev: object) => {
    const body = JSON.stringify(ev);
    return as(null, async () => (await one("select public.stripe_event($1, $2) r", [body, sign(body)])).r as string);
  };
  const acct = "acct_1CardGym000";
  let ws = "", owner = "", desk = "", key = "", who = "", token = "";

  beforeAll(async () => {
    await q("insert into app.stripe_secrets (webhook_secret) values ($1) on conflict (id) do update set webhook_secret = excluded.webhook_secret", [secret]);
    owner = (await one("select app.create_auth_user('owner@cardgym.example.com', 'owner-pass-12345', 'Gym Owner') id")).id as string;
    desk = (await one("select app.create_auth_user('desk@cardgym.example.com', 'desk-pass-12345', 'Gym Desk') id")).id as string;
    ws = (await one("insert into public.workspaces (name, slug, industry, phone) values ('Card Gym', 'card-gym', 'wellness', '2105550100') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'owner', 'Gym Owner'), ($1, $3, 'staff', 'Gym Desk')", [ws, owner, desk]);
    await q("insert into public.payment_settings (workspace_id, stripe_account, charges_enabled) values ($1, $2, true)", [ws, acct]);
    who = (await one("insert into public.contacts (workspace_id, first_name, last_name, phone) values ($1, 'Tess', 'Card', '2105550161') returning id", [ws])).id as string;
    token = (await as(owner, () => one("select public.pay_link($1, $2) t", [ws, who]))).t as string;
    const admin = (await one("select app.create_auth_user('ops3@statxd.example.com', 'ops3-pass-12345', 'Ops Three') id")).id as string;
    await q("insert into public.platform_admins (user_id) values ($1)", [admin]);
    key = (await as(admin, () => one("select public.cron_key_setup() k"))).k as string;
  });

  const bill = async (contact: string, amount: number, dueDaysAgo: number) => {
    const id = (await as(owner, () => one("insert into public.invoices (workspace_id, kind, contact_id, status, due_on) values ($1, 'invoice', $2, 'open', current_date - $3::int) returning id", [ws, contact, dueDaysAgo]))).id as string;
    await as(owner, () => q("insert into public.invoice_lines (workspace_id, invoice_id, description, qty, unit_price) values ($1, $2, 'Training', 1, $3)", [ws, id, amount]));
    return id;
  };

  it("saves a card only from Stripe's signed word, for the person on the pay link, with the terms they agreed to", async () => {
    const view = (await as(null, () => one("select public.autopay_view($1) v", [token]))).v as { offered: boolean; terms: string; card: unknown };
    expect(view.offered).toBe(true);
    expect(view.terms).toMatch(/^I authorize Card Gym to charge the card I save today .* No single automatic charge will be over \$2,500\.00\. .* calling \(210\) 555-0100\.$/);
    expect(view.card).toBeNull();
    const consent = (await as(null, () => one("select public.autopay_consent($1, '198.51.100.9', 'Phone browser') c", [token]))).c as string;
    // The card's details can come before the card itself.
    expect(await post({ id: "evt_pm1", type: "payment_method.attached", account: acct, data: { object: { id: "pm_1TessVisa4242", customer: "cus_TessCard01", card: { brand: "visa", last4: "4242", exp_month: 8, exp_year: 2029 } } } })).toBe("kept");
    const saved = (meta: object, account = acct) => ({ id: "evt_si1", type: "setup_intent.succeeded", account, data: { object: { id: "seti_1Tess", status: "succeeded", customer: "cus_TessCard01", payment_method: "pm_1TessVisa4242", metadata: { purpose: "autopay", workspace_id: ws, contact_id: who, token, consent, ...meta } } } });
    await expect(post(saved({}, "acct_1SomeoneElse"))).rejects.toThrow(/Wrong account/);
    await expect(post(saved({ token: "x".repeat(24) }))).rejects.toThrow(/Not one of ours/);
    expect(await post(saved({}))).toBe("saved");
    expect(await post(saved({}))).toBe("duplicate");
    const card = await one("select brand, last4, autopay, status, consent_id from public.saved_cards where contact_id = $1", [who]);
    expect(card).toEqual({ brand: "visa", last4: "4242", autopay: true, status: "active", consent_id: consent });
    expect((await one("select ip from public.autopay_consents where id = $1", [consent])).ip).toBe("198.51.100.9");
    // Nobody writes cards around Stripe, and the desk without a money role can't see them.
    await expect(as(owner, () => q("insert into public.saved_cards (workspace_id, contact_id, stripe_customer, payment_method) values ($1, $2, 'cus_fake000', 'pm_fake000000')", [ws, who]))).rejects.toThrow(/permission denied/);
    expect(await as(desk, () => q("select id from public.saved_cards where workspace_id = $1", [ws]))).toEqual([]);
    expect(((await as(null, () => one("select public.autopay_view($1) v", [token]))).v as { card: { last4: string } }).card.last4).toBe("4242");
  });

  it("charges what's due each morning, once a day, under the limit, and posts it when Stripe says it went through", async () => {
    const due = await bill(who, 80, 1);
    await bill(who, 40, -10); // not due yet
    await expect(as(null, () => q("select public.autopay_due('nope')"))).rejects.toThrow(/Not allowed/);
    const lined = (await as(null, () => one("select public.autopay_due($1) d", [key]))).d as { id: string; amount: number; customer: string; payment_method: string; account: string }[];
    expect(lined.map((x) => [Number(x.amount), x.customer, x.payment_method, x.account])).toEqual([[80, "cus_TessCard01", "pm_1TessVisa4242", acct]]);
    expect((await as(null, () => one("select public.autopay_due($1) d", [key]))).d).toEqual([]);
    await as(null, () => q("select public.autopay_result($1, $2, 'processing', 'pi_1TessAuto01', null, null)", [key, lined[0].id]));
    const ok = { id: "evt_pi1", type: "payment_intent.succeeded", account: acct, data: { object: { id: "pi_1TessAuto01", amount: 8000, amount_received: 8000, metadata: { workspace_id: ws, charge: lined[0].id } } } };
    expect(await post(ok)).toBe("recorded");
    expect(await post(ok)).toBe("duplicate");
    expect((await one("select status from public.invoices where id = $1", [due])).status).toBe("paid");
    expect((await one("select status from public.card_charges where id = $1", [lined[0].id])).status).toBe("succeeded");
    // A big bill waits for a person's OK.
    const big = (await one("insert into public.contacts (workspace_id, first_name, phone) values ($1, 'Big', '2105550162') returning id", [ws])).id as string;
    await q("insert into public.saved_cards (workspace_id, contact_id, stripe_customer, payment_method) values ($1, $2, 'cus_BigCard0001', 'pm_1BigCard0001')", [ws, big]);
    await bill(big, 3000, 2);
    expect((await as(null, () => one("select public.autopay_due($1) d", [key]))).d).toEqual([]);
    expect((await one("select body from public.collection_events where contact_id = $1 and kind = 'autopay'", [big])).body).toMatch(/^Over the autopay limit/);
  });

  it("stops a card that keeps failing and texts the person their pay link, counting each decline once", async () => {
    const c = (await one("insert into public.contacts (workspace_id, first_name, phone) values ($1, 'Dee', '2105550163') returning id", [ws])).id as string;
    const k = (await one("insert into public.saved_cards (workspace_id, contact_id, stripe_customer, payment_method) values ($1, $2, 'cus_DeeCard0001', 'pm_1DeeCard0001') returning id", [ws, c])).id as string;
    await bill(c, 60, 1);
    const [ch] = (await as(null, () => one("select public.autopay_due($1) d", [key]))).d as { id: string }[];
    await as(null, () => q("select public.autopay_result($1, $2, 'failed', 'pi_1DeeAuto0001', 'Your card was declined.', 'card_declined')", [key, ch.id]));
    const failed = { id: "evt_pf1", type: "payment_intent.payment_failed", account: acct, data: { object: { id: "pi_1DeeAuto0001", last_payment_error: { message: "Your card was declined.", code: "card_declined" }, metadata: { workspace_id: ws, charge: ch.id } } } };
    expect(await post(failed)).toBe("failed");
    expect(await one("select failures, status from public.saved_cards where id = $1", [k])).toEqual({ failures: 1, status: "active" });
    const text = await one("select body, link_token from public.outbox where contact_id = $1 and kind = 'autopay'", [c]);
    expect(text.body).toBe("Card Gym: your card on file didn't go through for $60.00. Pay or update your card here: {link}");
    expect(text.link_token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    // Tried again three days later and declined again: autopay stops.
    await q("update public.card_charges set run_on = run_on - 3 where id = $1", [ch.id]);
    const [again] = (await as(null, () => one("select public.autopay_due($1) d", [key]))).d as { id: string }[];
    await as(null, () => q("select public.autopay_result($1, $2, 'failed', 'pi_1DeeAuto0002', 'Your card has insufficient funds.', 'insufficient_funds')", [key, again.id]));
    expect(await one("select failures, status from public.saved_cards where id = $1", [k])).toEqual({ failures: 2, status: "failing" });
    expect((await as(null, () => one("select public.autopay_due($1) d", [key]))).d).toEqual([]);
  });

  it("renews a membership that's paid automatically, and lines the renewal up to charge", async () => {
    const plan = (await one("insert into public.membership_plans (workspace_id, name, price, period) values ($1, 'Monthly unlimited', 59, 'month') returning id", [ws])).id as string;
    const c = (await one("insert into public.contacts (workspace_id, first_name, phone) values ($1, 'Remy', '2105550164') returning id", [ws])).id as string;
    await q("insert into public.saved_cards (workspace_id, contact_id, stripe_customer, payment_method) values ($1, $2, 'cus_RemyCard001', 'pm_1RemyCard001')", [ws, c]);
    const m = (await one("insert into public.memberships (workspace_id, contact_id, plan_id, started_on, renews_on) values ($1, $2, $3, current_date - 30, current_date) returning id", [ws, c, plan])).id as string;
    const lined = (await as(null, () => one("select public.autopay_due($1) d", [key]))).d as { contact_id: string; amount: number }[];
    expect(lined.filter((x) => x.contact_id === c).map((x) => Number(x.amount))).toEqual([59]);
    expect((await one("select renews_on - current_date as d from public.memberships where id = $1", [m])).d).toBeGreaterThanOrEqual(28);
  });

  it("charges at the desk on a card on file or a reader, and only Stripe's word or a demo marks it paid", async () => {
    await expect(as(desk, () => q("select public.card_charge_start($1, 'card_on_file', $2, 10)", [ws, who]))).rejects.toThrow(/can't take payments/);
    await bill(who, 25, 0);
    await expect(as(owner, () => q("select public.card_charge_start($1, 'card_on_file', $2, 500)", [ws, who]))).rejects.toThrow(/more than they owe/);
    const ch = (await as(owner, () => one("select public.card_charge_start($1, 'card_on_file', $2, 25) c", [ws, who]))).c as { id: string; customer: string };
    expect(ch.customer).toBe("cus_TessCard01");
    await expect(as(owner, () => q("select public.card_charge_update($1, 'succeeded')", [ch.id]))).rejects.toThrow(/Not allowed/);
    await expect(as(owner, () => q("select public.demo_card_charge($1)", [ch.id]))).rejects.toThrow(/Only a demo/);
    // A reader: one charge at a time.
    const reader = (await as(owner, () => one("select public.reader_add($1, 'tmr_SimCardGym01', 'Front desk', 'Stripe Reader S700', '', true) r", [ws]))).r as string;
    const inv = await bill(who, 30, 0);
    const r1 = (await as(owner, () => one("select public.card_charge_start($1, 'reader', null, 30, $2, $3) c", [ws, inv, reader]))).c as { id: string; reader: string; simulated: boolean; contact: string };
    expect([r1.reader, r1.simulated, r1.contact]).toEqual(["tmr_SimCardGym01", true, who]);
    await expect(as(owner, () => q("select public.card_charge_start($1, 'reader', null, 30, $2, $3)", [ws, inv, reader]))).rejects.toThrow(/busy with another charge/);
    await as(owner, () => q("select public.card_charge_update($1, 'processing', 'pi_1ReaderCharge1')", [r1.id]));
    const ok = (id: string) => ({ id: "evt_rd1", type: "payment_intent.succeeded", account: acct, data: { object: { id, amount_received: 3000, metadata: { workspace_id: ws, charge: r1.id } } } });
    await expect(post(ok("pi_1SomethingElse"))).rejects.toThrow(/Not one of ours/);
    expect(await post(ok("pi_1ReaderCharge1"))).toBe("recorded");
    expect((await one("select status from public.invoices where id = $1", [inv])).status).toBe("paid");
    // In a demo, the desk's charge is approved on the spot.
    const d = demo.wellness;
    const card = await one("select contact_id from public.saved_cards where workspace_id = $1 and status = 'active' limit 1", [d.ws]);
    const dinv = (await as(d.user, () => one("insert into public.invoices (workspace_id, kind, contact_id, status) values ($1, 'invoice', $2, 'open') returning id", [d.ws, card.contact_id]))).id;
    await as(d.user, () => q("insert into public.invoice_lines (workspace_id, invoice_id, description, qty, unit_price) values ($1, $2, 'Massage', 1, 90)", [d.ws, dinv]));
    const owed = async () => Number((await one("select app.owed($1) o", [card.contact_id])).o);
    const before = await owed();
    const dc = (await as(d.user, () => one("select public.card_charge_start($1, 'card_on_file', $2, 90) c", [d.ws, card.contact_id]))).c as { id: string; demo: boolean };
    expect(dc.demo).toBe(true);
    await as(d.user, () => q("select public.demo_card_charge($1)", [dc.id]));
    expect(await owed()).toBeCloseTo(before - 90, 2);
    expect(dinv).toBeTruthy();
  });
});

describe("payroll taxes filed through Check", () => {
  const key = "check_webhook_key_0123456789abcdefghij";
  const sign = (body: string) => createHmac("sha256", key).update(body).digest("hex");
  const post = (ev: object, id = "") => {
    const body = JSON.stringify(ev);
    return as(null, async () => (await one("select public.check_event($1, $2, $3) r", [body, sign(body), id])).r as string);
  };

  it("lets only the owner connect a real business, and takes Check's word only with its signature", async () => {
    const admin = (await one("select app.create_auth_user('ops4@statxd.example.com', 'ops4-pass-12345', 'Ops Four') id")).id as string;
    await q("insert into public.platform_admins (user_id) values ($1)", [admin]);
    await expect(as(demo.contractor.user, () => q("select public.set_check_webhook_key($1)", [key]))).rejects.toThrow(/Only StatXD/);
    await as(admin, () => q("select public.set_check_webhook_key($1)", [key]));
    await expect(as(demo.contractor.user, () => q("select public.check_connect($1, 'com_Demo000001', 'wrk_Demo000001')", [demo.contractor.ws]))).rejects.toThrow(/demo doesn't file/);
    const owner = (await one("select app.create_auth_user('owner@paybiz.example.com', 'owner-pass-12345', 'Pay Owner') id")).id as string;
    const mgr = (await one("select app.create_auth_user('mgr@paybiz.example.com', 'mgr-pass-123456', 'Pay Manager') id")).id as string;
    const ws = (await one("insert into public.workspaces (name, slug, industry) values ('Pay Biz', 'pay-biz', 'contractor') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'owner', 'Pay Owner'), ($1, $3, 'manager', 'Pay Manager')", [ws, owner, mgr]);
    await expect(as(mgr, () => q("select public.check_connect($1, 'com_PayBiz00001', 'wrk_PayBiz00001')", [ws]))).rejects.toThrow(/Only the owner/);
    await as(owner, () => q("select public.check_connect($1, 'com_PayBiz00001', 'wrk_PayBiz00001')", [ws]));
    expect(await one("select check_status from public.payroll_settings where workspace_id = $1", [ws])).toEqual({ check_status: "onboarding" });
    // Check says the bank account is still missing, then that setup is done.
    const company = (status: string, steps: string[]) => ({ event: "updated", data: { id: "com_PayBiz00001", onboard: { status, remaining_steps: steps } } });
    const bad = JSON.stringify(company("completed", []));
    await expect(as(null, () => q("select public.check_event($1, 'deadbeef', '')", [bad]))).rejects.toThrow(/Bad signature/);
    expect(await post(company("blocking", ["bank_account"]), "evt_c1")).toBe("company");
    expect(await one("select check_status, check_steps from public.payroll_settings where workspace_id = $1", [ws])).toEqual({ check_status: "onboarding", check_steps: ["bank_account"] });
    expect(await post(company("completed", []), "evt_c2")).toBe("company");
    expect(await post(company("blocking", ["bank_account"]), "evt_c2")).toBe("duplicate");
    expect((await one("select check_status from public.payroll_settings where workspace_id = $1", [ws])).check_status).toBe("ready");
  });

  it("follows a run sent to Check until Check says everyone is paid", async () => {
    // The latest run, as it stands once approved and before anyone marks it paid.
    const run = await one("update public.pay_runs set status = 'approved', paid_at = null where id = (select id from public.pay_runs order by pay_date desc limit 1) returning id, workspace_id");
    const ws = run.workspace_id as string;
    const owner = (await one("select user_id from public.members where workspace_id = $1 and role = 'owner' limit 1", [ws])).user_id as string;
    const draft = await one("select id from public.pay_runs where workspace_id = $1 and status = 'draft' limit 1", [ws]);
    if (draft) await expect(as(owner, () => q("select public.check_run_set($1, 'pay_Draft000001', 'pending', null, '')", [draft.id]))).rejects.toThrow(/Approve the run first/);
    await as(owner, () => q("select public.check_run_set($1, 'pay_Run00000001', 'pending', '{\"net\": 1234.56}', '')", [run.id]));
    await expect(as(owner, () => q("select public.check_run_set($1, null, 'shipped', null, '')", [run.id]))).rejects.toThrow(/Not a status Check uses/);
    // Once it's with Check, a stale "draft" from the desk doesn't pull it back.
    await as(owner, () => q("select public.check_run_set($1, null, 'draft', null, 'late')", [run.id]));
    expect((await one("select check_status from public.pay_runs where id = $1", [run.id])).check_status).toBe("pending");
    expect(await post({ event: "updated", data: { id: "pay_Run00000001", status: "processing" } }, "evt_p1")).toBe("payroll processing");
    expect(await post({ event: "updated", data: { id: "pay_Run00000001", status: "paid" } }, "evt_p2")).toBe("payroll paid");
    expect(await one("select status, check_status from public.pay_runs where id = $1", [run.id])).toEqual({ status: "paid", check_status: "paid" });
    expect(await post({ event: "updated", data: { id: "pay_SomeoneElse1", status: "paid" } }, "evt_p3")).toBe("unknown");
  });
});

describe("gyms and salons: the check-in kiosk, packages and gift cards", () => {
  const gym = () => demo.wellness;

  it("checks members in at a tablet by phone or code, saying only their first name and plan", async () => {
    await expect(as(null, () => q("select public.kiosk_add($1, 'Door')", [gym().ws]))).rejects.toThrow();
    const key = (await as(gym().user, () => one("select public.kiosk_add($1, 'Front door') k", [gym().ws]))).k as string;
    expect(key).toMatch(/^[A-Za-z0-9_-]{48}$/);
    await expect(as(gym().user, () => q("select key_hash from public.kiosks"))).rejects.toThrow(/permission denied/);
    const view = (await as(null, () => one("select public.kiosk_view($1) v", [key]))).v as Row;
    expect(view).toMatchObject({ business: expect.any(String), label: "Front door", demo: true, sample: expect.stringMatching(/^\d{10}$/) });
    const sample = view.sample as string;
    const member = await one("select id, first_name from public.contacts where workspace_id = $1 and phone = $2", [gym().ws, sample]);
    const r = (await as(null, () => one("select public.kiosk_check_in($1, $2, '', null) r", [key, sample]))).r as Row;
    expect(r).toMatchObject({ ok: true, first_name: member.first_name });
    expect(Object.keys(r).sort()).toEqual(["first_name", "ok", "plan", "visits_left"]);
    const again = (await as(null, () => one("select public.kiosk_check_in($1, $2, '', null) r", [key, sample]))).r as Row;
    expect(again).toMatchObject({ ok: false, reason: expect.stringMatching(/Already checked in/) });
    // By the code on their page.
    const other = await one(
      `select c.id from public.contacts c join public.memberships ms on ms.contact_id = c.id join public.membership_plans p on p.id = ms.plan_id
        where c.workspace_id = $1 and ms.status = 'active' and cardinality(p.service_ids) = 0 and (ms.renews_on is null or ms.renews_on >= current_date)
          and coalesce(ms.visits_left, 1) > 0 and c.id <> $2
          and not exists (select 1 from public.check_ins ci where ci.contact_id = c.id and ci.at > now() - interval '2 hours') limit 1`,
      [gym().ws, member.id],
    );
    const token = (await as(gym().user, () => one("select public.portal_link($1, $2) t", [gym().ws, other.id]))).t as string;
    const code = (await as(null, () => one("select public.portal_checkin_code($1) c", [token]))).c as string;
    expect(code).toMatch(/^[A-Z2-9]{10}$/);
    expect((await as(null, () => one("select public.portal_checkin_code($1) c", [token]))).c).toBe(code);
    expect(((await as(null, () => one("select public.kiosk_check_in($1, '', $2, null) r", [key, code.toLowerCase()]))).r as Row).ok).toBe(true);
    // A family on one number picks who's checking in.
    const fam = await q("select id from public.contacts where workspace_id = $1 and id not in ($2, $3) order by created_at desc limit 2", [gym().ws, member.id, other.id]);
    await q("update public.contacts set phone = '2105559898' where id = any($1)", [fam.map((f) => f.id)]);
    const pick = (await as(null, () => one("select public.kiosk_check_in($1, '(210) 555-9898', '', null) r", [key]))).r as Row;
    expect((pick.pick as Row[]).length).toBe(2);
    expect(String((pick.pick as Row[])[0].name)).toMatch(/^\S+ \S\.$/);
    // Guessing numbers stops after a few misses.
    for (let i = 0; i < 15; i++) await as(null, () => q("select public.kiosk_check_in($1, $2, '', null)", [key, `21055500${String(i).padStart(2, "0")}`]));
    expect(((await as(null, () => one("select public.kiosk_check_in($1, $2, '', null) r", [key, sample]))).r as Row).reason).toMatch(/Too many tries/);
    const kid = (await one("select id from public.kiosks where workspace_id = $1", [gym().ws])).id;
    await as(gym().user, () => q("select public.kiosk_off($1)", [kid]));
    expect((await as(null, () => one("select public.kiosk_view($1) v", [key]))).v).toBeNull();
    await expect(as(null, () => q("select public.kiosk_check_in($1, $2, '', null)", [key, sample]))).rejects.toThrow(/isn't set up/);
  });

  it("lets a package pay for appointments, and keeps those plans from opening the door", async () => {
    const pack = await one("select p.id, p.service_ids from public.membership_plans p where p.workspace_id = $1 and p.name = '5 massages, 60 min'", [gym().ws]);
    const ms = await one("select ms.id, ms.contact_id, ms.visits_left from public.memberships ms where ms.plan_id = $1 and ms.visits_left > 0 order by ms.visits_left desc limit 1", [pack.id]);
    const svc = (pack.service_ids as string[])[0];
    const appt = await one(
      `insert into public.appointments (workspace_id, contact_id, service_id, staff_id, starts_at, ends_at, price, title)
       select $1, $2, $3, s.id, t.at, t.at + interval '60 minutes', 85, 'Massage' from public.staff s,
              (select date_trunc('day', now()) + interval '70 days 9 hours' as at) t
        where s.workspace_id = $1 and s.name like 'Nora%' returning id`,
      [gym().ws, ms.contact_id, svc],
    );
    expect((await as(gym().user, () => one("select public.complete_appointment($1) i", [appt.id]))).i).toBeNull();
    expect(await one("select status, invoice_id, membership_id from public.appointments where id = $1", [appt.id])).toEqual({ status: "completed", invoice_id: null, membership_id: ms.id });
    expect((await one("select visits_left from public.memberships where id = $1", [ms.id])).visits_left).toBe(Number(ms.visits_left) - 1);
    // Finishing it again doesn't take another.
    await as(gym().user, () => q("select public.complete_appointment($1)", [appt.id]));
    expect((await one("select visits_left from public.memberships where id = $1", [ms.id])).visits_left).toBe(Number(ms.visits_left) - 1);
    // Someone with only a massage package can't check in at the door with it.
    const only = (await one("insert into public.contacts (workspace_id, first_name, last_name) values ($1, 'Pack', 'Only') returning id", [gym().ws])).id;
    await q("insert into public.memberships (workspace_id, contact_id, plan_id, status, visits_left) values ($1, $2, $3, 'active', 3)", [gym().ws, only, pack.id]);
    expect(((await as(gym().user, () => one("select public.check_in($1) r", [only]))).r as Row).reason).toMatch(/No active membership/);
  });

  it("sells gift cards, spends them on bills, and keeps them on the books as owed until they're used", async () => {
    const buyer = (await one("select id from public.contacts where workspace_id = $1 order by created_at limit 1", [gym().ws])).id;
    const g = (await as(gym().user, () => one("select public.gift_card_sell($1, 80, $2, 'Ana', 'Enjoy') r", [gym().ws, buyer]))).r as Row;
    expect(String(g.code)).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const bill = (await one("insert into public.invoices (workspace_id, kind, contact_id, status, tax_rate) values ($1, 'invoice', $2, 'open', 0) returning id", [gym().ws, buyer])).id;
    await q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values ($1, $2, 'service', 'Massage, 90 min', 1, 120)", [gym().ws, bill]);
    await expect(as(gym().user, () => q("select public.gift_card_spend($1, $2)", [bill, g.code]))).rejects.toThrow(/isn't paid for yet/);
    await as(gym().user, () => q("insert into public.payments (workspace_id, invoice_id, amount, method) values ($1, $2, 80, 'card')", [gym().ws, g.invoice_id]));
    expect(await one("select status, balance from public.gift_cards where id = $1", [g.id])).toEqual({ status: "active", balance: "80.00" });
    expect((await one("select body from public.outbox where dedupe = $1", [`gift:${g.id}`])).body).toMatch(new RegExp(`Code: ${g.code}`));
    // Typed without dashes, in lower case.
    const used = (await as(gym().user, () => one("select public.gift_card_spend($1, $2) r", [bill, String(g.code).replace(/-/g, "").toLowerCase()]))).r as Row;
    expect(used).toMatchObject({ applied: 80, left: 0 });
    expect(await one("select status, balance from public.gift_cards where id = $1", [g.id])).toEqual({ status: "used", balance: "0.00" });
    expect(await one("select paid, status from public.invoices where id = $1", [bill])).toEqual({ paid: "80.00", status: "open" });
    await expect(as(gym().user, () => q("select public.gift_card_spend($1, $2)", [bill, g.code]))).rejects.toThrow(/used up/);
    await expect(as(gym().user, () => q("insert into public.payments (workspace_id, invoice_id, amount, method) values ($1, $2, 5, 'gift_card')", [gym().ws, bill]))).rejects.toThrow(/spent from the bill/);
    expect((await one("select note from public.payments where invoice_id = $1 and method = 'gift_card'", [bill])).note).toBe(`Gift card ${g.code}`);
    // A gift card can't pay for a gift card.
    const g2 = (await as(gym().user, () => one("select public.gift_card_sell($1, 25, null, '', '') r", [gym().ws]))).r as Row;
    const g3 = (await as(gym().user, () => one("select public.gift_card_sell($1, 30, null, '', '') r", [gym().ws]))).r as Row;
    await as(gym().user, () => q("insert into public.payments (workspace_id, invoice_id, amount, method) values ($1, $2, 25, 'cash')", [gym().ws, g2.invoice_id]));
    await expect(as(gym().user, () => q("select public.gift_card_spend($1, $2)", [g3.invoice_id, g2.code]))).rejects.toThrow(/can't buy another gift card/);
    // Calling off one that wasn't paid voids its sale; one that was paid can't be.
    await as(gym().user, () => q("select public.gift_card_void($1)", [g3.id]));
    expect((await one("select status from public.invoices where id = $1", [g3.invoice_id])).status).toBe("void");
    await expect(as(gym().user, () => q("select public.gift_card_void($1)", [g2.id]))).rejects.toThrow(/wasn't paid for/);
    // The books: the sale is owed to the holder, and spending it pays the bill out of that.
    const acct = (await one("select id from public.ledger_accounts where workspace_id = $1 and system_key = 'gift_cards'", [gym().ws]))?.id;
    if (acct) {
      const sale = await one("select sum(jl.credit) c from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id where je.source = 'invoice' and je.source_id = $1 and jl.account_id = $2", [g.invoice_id, acct]);
      expect(Number(sale.c)).toBe(80);
      const pay = await one("select sum(jl.debit) d from public.journal_lines jl join public.journal_entries je on je.id = jl.entry_id join public.payments p on p.id = je.source_id where p.invoice_id = $1 and p.method = 'gift_card' and jl.account_id = $2", [bill, acct]);
      expect(Number(pay.d)).toBe(80);
    }
  });

  it("sells a gift card online, and shows its code only once it's paid", async () => {
    const slug = (await one("select slug from public.workspaces where id = $1", [gym().ws])).slug as string;
    await expect(as(null, () => q("select public.gift_card_buy($1, $2)", [slug, { amount: "3", first_name: "Rae", last_name: "Lopez", phone: "2105551234" }]))).rejects.toThrow(/\$5 to \$2,000/);
    await expect(as(null, () => q("select public.gift_card_buy($1, $2)", [slug, { amount: "50", first_name: "Rae", phone: "2105551234", website: "spam.example" }]))).rejects.toThrow(/didn't go through/);
    const b = (await as(null, () => one("select public.gift_card_buy($1, $2) r", [slug, { amount: "50", first_name: "Rae", last_name: "Lopez", phone: "(210) 555-1234", to_name: "Mom" }]))).r as Row;
    expect(b).toMatchObject({ amount: 50, demo: true });
    expect((await as(null, () => one("select public.gift_card_bought($1, $2) r", [b.card, b.key]))).r).toMatchObject({ status: "pending", code: null });
    expect((await as(null, () => one("select public.gift_card_bought($1, 'wrong') r", [b.card]))).r).toBeNull();
    await as(null, () => q("select public.gift_card_demo_pay($1, $2)", [b.card, b.key]));
    const done = (await as(null, () => one("select public.gift_card_bought($1, $2) r", [b.card, b.key]))).r as Row;
    expect(done).toMatchObject({ status: "active", to_name: "Mom", code: expect.stringMatching(/^[A-Z2-9]{4}-/) });
    await expect(as(null, () => q("select buy_key from public.gift_cards"))).rejects.toThrow(/permission denied/);
    // The demo seeded a spread of cards.
    expect((await q("select status from public.gift_cards where workspace_id = $1 and to_name in ('Sofia', 'Dad', 'Elena')", [gym().ws])).map((r) => r.status).sort()).toEqual(["active", "active", "used"]);
  });
});

describe("oil and gas: the field app's readings and the RRC's Form PR", () => {
  const og = () => demo.oil_gas;

  it("saves readings sent from a phone once, keeps a newer reading, and reports each row", async () => {
    const wells = await q("select id from public.wells where workspace_id = $1 and kind = 'oil' and status = 'producing' order by name limit 2", [og().ws]);
    const day = (await one("select ((now() at time zone 'America/Chicago')::date - 3)::text d")).d as string;
    const a = "11111111-1111-4111-8111-111111111111";
    const b = "22222222-2222-4222-8222-222222222222";
    const rows = [
      { client_id: a, well_id: wells[0].id, day, oil: "41.5", gas: "60", water: "12", hours: "24", reason: "", captured_at: new Date(Date.now() - 3600_000).toISOString() },
      { client_id: b, well_id: demo.clinic.ws, day, oil: "1" },
    ];
    const out = (await as(og().user, () => one("select public.readings_sync($1, $2) r", [og().ws, rows]))).r as Row[];
    expect(out[0]).toEqual({ client_id: a, status: "saved" });
    expect(out[1]).toMatchObject({ client_id: b, status: "error", message: expect.stringMatching(/isn't in this business/) });
    expect(Number((await one("select oil_bbl from public.well_readings where well_id = $1 and day = $2", [wells[0].id, day])).oil_bbl)).toBe(41.5);
    // Sent again from a phone that didn't hear back: saved once.
    expect(((await as(og().user, () => one("select public.readings_sync($1, $2) r", [og().ws, rows.slice(0, 1)]))).r as Row[])[0].status).toBe("duplicate");
    // The office corrects it; an older reading from a truck doesn't overwrite that.
    await as(og().user, () => q("select public.log_readings($1, $2::date, $3)", [og().ws, day, [{ well_id: wells[0].id, oil: "43", gas: "61", water: "12" }]]));
    const late = [{ client_id: "33333333-3333-4333-8333-333333333333", well_id: wells[0].id, day, oil: "39", captured_at: new Date(Date.now() - 7200_000).toISOString() }];
    expect(((await as(og().user, () => one("select public.readings_sync($1, $2) r", [og().ws, late]))).r as Row[])[0].status).toBe("kept_newer");
    expect(Number((await one("select oil_bbl from public.well_readings where well_id = $1 and day = $2", [wells[0].id, day])).oil_bbl)).toBe(43);
    const future = [{ client_id: "44444444-4444-4444-8444-444444444444", well_id: wells[1].id, day: "2099-01-01", oil: "1" }];
    expect(((await as(og().user, () => one("select public.readings_sync($1, $2) r", [og().ws, future]))).r as Row[])[0]).toMatchObject({ status: "error", message: expect.stringMatching(/hasn't happened yet/) });
    await expect(as(demo.clinic.user, () => q("select public.readings_sync($1, '[]')", [og().ws]))).rejects.toThrow(/Not allowed/);
  });

  it("works out a month's Form PR from the gauge sheet, balances it, and locks it once filed", async () => {
    const cycle = (await one("select (date_trunc('month', now()) - interval '1 month')::date::text c")).c as string;
    const n = (await as(og().user, () => one("select public.pr_prepare($1, $2) n", [og().ws, cycle]))).n as number;
    expect(n).toBeGreaterThan(0);
    await expect(as(og().user, () => q("select public.pr_prepare($1, date_trunc('month', now())::date)", [og().ws]))).rejects.toThrow(/once it's over/);
    const reps = await q("select p.*, l.oil_disposition, l.gas_disposition, l.rrc_number from public.pr_reports p join public.leases l on l.id = p.lease_id where p.workspace_id = $1 and p.cycle = $2 order by l.name", [og().ws, cycle]);
    const r = reps.find((x) => x.lease_type === "O" && Number(x.liq_produced) > 0) as Row;
    const expectGas = await one(
      "select round(sum(r.gas_mcf))::int g, round(sum(r.oil_bbl))::int o from public.well_readings r join public.wells w on w.id = r.well_id where w.lease_id = $1 and r.day >= $2::date and r.day < ($2::date + interval '1 month')",
      [r.lease_id, cycle],
    );
    expect({ gas: r.gas_produced, liq: r.liq_produced }).toEqual({ gas: expectGas.g ?? 0, liq: expectGas.o ?? 0 });
    expect(r.liq_disp).toEqual({ [String(r.oil_disposition)]: r.liq_produced });
    expect(String(r.rrc_number)).toMatch(/^\d{5}$/);
    const gasLease = reps.find((x) => x.lease_type === "G");
    if (gasLease) expect(String(gasLease.rrc_number)).toMatch(/^\d{6}$/);
    // Checked against the tanks: 30 barrels still in them, some gas flared.
    const liq = { [String(r.oil_disposition)]: Number(r.liq_produced) - 30 };
    const gas = { "2": Number(r.gas_produced) - 15, "10": 15 };
    await expect(as(og().user, () => q("select public.pr_save($1, $2, $3, '{}', 0)", [r.id, gas, liq]))).rejects.toThrow(/Oil doesn't balance/);
    await expect(as(og().user, () => q("select public.pr_save($1, $2, $3, '{}', 30)", [r.id, gas, liq]))).rejects.toThrow(/why gas was flared/);
    await expect(as(og().user, () => q("select public.pr_save($1, $2, $3, '{}', 30)", [r.id, { "2": 1 }, liq]))).rejects.toThrow(/Gas doesn't balance/);
    await expect(as(og().user, () => q("select public.pr_save($1, $2, $3, '{}', 30)", [r.id, { "9": Number(r.gas_produced) }, liq]))).rejects.toThrow(/isn't one the RRC takes/);
    await as(og().user, () => q("select public.pr_save($1, $2, $3, $4, 30)", [r.id, gas, liq, { gas10: "AR" }]));
    // Brought up to date again, what was checked by hand stays.
    await as(og().user, () => q("select public.pr_prepare($1, $2)", [og().ws, cycle]));
    expect(await one("select ending_storage, checked, gas_disp from public.pr_reports where id = $1", [r.id])).toEqual({ ending_storage: 30, checked: true, gas_disp: gas });
    await expect(as(og().user, () => q("select public.pr_filed($1, $2)", [og().ws, cycle]))).rejects.toThrow(/Check every lease first/);
    for (const x of reps.filter((y) => y.id !== r.id)) {
      await as(og().user, () => q("select public.pr_save($1, $2, $3, '{}', $4)", [x.id, x.gas_disp, x.liq_disp, x.ending_storage]));
    }
    const filed = (await as(og().user, () => one("select public.pr_filed($1, $2) n", [og().ws, cycle]))).n;
    expect(filed).toBe(reps.length);
    await expect(as(og().user, () => q("select public.pr_save($1, $2, $3, $4, 30)", [r.id, gas, liq, { gas10: "AR" }]))).rejects.toThrow(/was filed/);
    // Next month starts with what was left in the tanks.
    const next = (await one("select ($1::date + interval '1 month')::date::text c", [cycle])).c as string;
    if (next < ((await one("select date_trunc('month', now())::date::text c")).c as string)) {
      await as(og().user, () => q("select public.pr_prepare($1, $2)", [og().ws, next]));
      expect((await one("select beginning_storage from public.pr_reports where lease_id = $1 and cycle = $2", [r.lease_id, next])).beginning_storage).toBe(30);
    }
    const s = await one("select rrc_operator, rrc_agent_phone from public.oil_settings where workspace_id = $1", [og().ws]);
    expect(s).toEqual({ rrc_operator: "123456", rrc_agent_phone: "2105550100" });
  });
});

describe("a contractor's jobs: photos, payment schedules and change orders", () => {
  const JPG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAADAAQDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCrRRRXkHuH/9k=";
  const co = () => demo.contractor;
  let crew = "";
  beforeAll(async () => {
    crew = (await one("select app.create_auth_user('crew.photos@caliche.example.com', 'crew-pass-12345', 'Crew Lead') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'staff', 'Crew Lead')", [co().ws, crew]);
  });

  it("keeps job photos with the job, shows them only to the business, and shares them one by one", async () => {
    const job = await one("select id, contact_id from public.jobs where workspace_id = $1 and stage = 'in_progress' order by number limit 1", [co().ws]);
    const id = (await as(crew, () => one("select public.photo_add($1, 'before', ' Ridge before tear-off ', 4, 3, $2, $2) id", [job.id, JPG]))).id as string;
    await expect(as(crew, () => q("select public.photo_add($1, 'before', '', 4, 3, $2, $2)", [job.id, Buffer.from("not a jpeg").toString("base64")]))).rejects.toThrow(/JPEG/);
    await expect(as(crew, () => q("select public.photo_add($1, 'before', '', 4, 3, '%%%', '%%%')", [job.id]))).rejects.toThrow(/didn't come through/);
    expect(await as(crew, () => one("select caption, stage, shared, by_name from public.job_photos where id = $1", [id]))).toEqual({ caption: "Ridge before tear-off", stage: "before", shared: false, by_name: "Crew Lead" });
    await expect(as(crew, () => q("select bytes from public.job_photos where id = $1", [id]))).rejects.toThrow(/permission denied/);
    expect((await as(crew, () => one("select public.photo_get($1, true) b", [id]))).b).toBe(JPG);
    expect((await as(demo.clinic.user, () => one("select public.photo_get($1) b", [id]))).b).toBeNull();
    // Someone else on the crew can't change or remove it; the owner can.
    const other = (await one("select app.create_auth_user('crew.two@caliche.example.com', 'crew-pass-12345', 'Crew Two') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'staff', 'Crew Two')", [co().ws, other]);
    await expect(as(other, () => q("select public.photo_set($1, 'after', 'mine now', true)", [id]))).rejects.toThrow(/Only whoever took it/);
    await expect(as(other, () => q("select public.photo_remove($1)", [id]))).rejects.toThrow(/Only whoever took it/);
    // Shared photos show on the customer's own page, and only theirs.
    const token = (await as(co().user, () => one("select public.portal_link($1, $2) t", [co().ws, job.contact_id]))).t as string;
    expect((await as(null, () => one("select public.portal_photos($1) p", [token]))).p).toEqual([]);
    expect((await as(null, () => one("select public.portal_photo($1, null, $2) b", [token, id]))).b).toBeNull();
    await as(co().user, () => q("select public.photo_set($1, '', null, true)", [id]));
    expect((await one("select caption, stage from public.job_photos where id = $1", [id]))).toEqual({ caption: "Ridge before tear-off", stage: "before" });
    const shown = (await as(null, () => one("select public.portal_photos($1) p", [token]))).p as Row[];
    expect(shown).toMatchObject([{ id, caption: "Ridge before tear-off", stage: "before" }]);
    expect((await as(null, () => one("select public.portal_photo($1, null, $2, true) b", [token, id]))).b).toBe(JPG);
    const stranger = await one("select id from public.contacts where workspace_id = $1 and id <> $2 order by created_at limit 1", [co().ws, job.contact_id]);
    const theirs = (await as(co().user, () => one("select public.portal_link($1, $2) t", [co().ws, stranger.id]))).t as string;
    expect((await as(null, () => one("select public.portal_photo($1, null, $2) b", [theirs, id]))).b).toBeNull();
    expect((await one("select changed from public.audit_log where table_name = 'job_photos' and row_id = $1 and action = 'update' order by id desc limit 1", [id])).changed).toEqual(["shared"]);
    await as(crew, () => q("select public.photo_remove($1)", [id]));
    expect((await one("select count(*)::int n from public.job_photos where id = $1", [id])).n).toBe(0);
  });

  it("bills a contract in parts: the deposit at signing, each draw in order, retainage held and released at the end", async () => {
    const job = (await one("insert into public.jobs (workspace_id, contact_id, title, stage) select $1, id, 'Clinic suite remodel', 'estimating' from public.contacts where workspace_id = $1 order by created_at limit 1 returning id, contact_id", [co().ws])) as Row;
    const est = (await one("insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate) values ($1, 'estimate', $2, $3, 'open', 0) returning id", [co().ws, job.contact_id, job.id])).id as string;
    await q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values ($1, $2, 'labor', 'Demo, framing, drywall and finish', 1, 10000.01)", [co().ws, est]);
    const parts = [
      { title: "Deposit", due: "signing", percent: 33.33 },
      { title: "Framing inspection passed", due: "milestone", percent: 33.33 },
      { title: "Final walk-through", due: "completion", percent: 33.34 },
    ];
    await expect(as(co().user, () => q("select public.schedule_set($1, $2, 0)", [est, parts.slice(0, 2)]))).rejects.toThrow(/add up to 66.66 percent/);
    await expect(as(co().user, () => q("select public.schedule_set($1, $2, 25)", [est, parts]))).rejects.toThrow(/between 0 and 20/);
    await expect(as(crew, () => q("select public.schedule_set($1, $2, 10)", [est, parts]))).rejects.toThrow(/Not allowed/);
    await as(co().user, () => q("select public.schedule_set($1, $2, 10)", [est, parts]));
    const amounts = await q("select a.amount from app.milestone_amounts($1) a join public.payment_milestones m on m.id = a.milestone_id order by m.position", [est]);
    expect(amounts.map((r) => Number(r.amount))).toEqual([3333.0, 3333.0, 3334.01]);
    // Sent to sign, the customer sees the schedule.
    const sent = (await as(co().user, () => one("select public.estimate_send($1, $2) r", [co().ws, est]))).r as Row;
    const snap = (await one("select snapshot from public.form_requests where id = $1", [sent.id])).snapshot as Row;
    expect(snap).toMatchObject({ retainage: 10, schedule: [{ title: "Deposit", due: "signing", amount: 3333 }, { amount: 3333 }, { amount: 3334.01 }] });
    expect(String(snap.body)).toMatch(/paid on the schedule above/);
    // Accepted: only the deposit is billed, less retainage, and the job's value is the contract.
    const dep = (await as(co().user, () => one("select public.invoice_from_estimate($1) id", [est]))).id as string;
    expect(await one("select status from public.invoices where id = $1", [est])).toEqual({ status: "accepted" });
    expect(Number((await one("select total from public.invoices where id = $1", [dep])).total)).toBe(2999.7);
    expect((await q("select role, unit_price, description from public.invoice_lines where invoice_id = $1 order by role", [dep])).map((r) => [r.role, Number(r.unit_price), r.description])).toEqual([
      ["draw", 3333, "Deposit: 33.33% of the $10,000.01 contract (part 1 of 3)"],
      ["retainage", -333.3, "Retainage held, 10%, paid at the end"],
    ]);
    expect(Number((await one("select value from public.jobs where id = $1", [job.id])).value)).toBe(10000.01);
    await expect(as(co().user, () => q("select public.schedule_set($1, '[]', 0)", [est]))).rejects.toThrow(/already accepted/);
    const ms = await q("select id from public.payment_milestones where estimate_id = $1 order by position", [est]);
    await expect(as(co().user, () => q("select public.milestone_bill($1)", [ms[0].id]))).rejects.toThrow(/already billed/);
    await expect(as(co().user, () => q("select public.milestone_bill($1)", [ms[2].id]))).rejects.toThrow(/in order/);
    await expect(as(co().user, () => q("select public.retainage_release($1)", [est]))).rejects.toThrow(/Bill every part first/);
    await as(co().user, () => q("select public.milestone_bill($1)", [ms[1].id]));
    await as(co().user, () => q("select public.milestone_bill($1)", [ms[2].id]));
    let c = (await as(co().user, () => one("select public.contract_view($1) c", [job.id]))).c as Row;
    expect({ original: Number(c.original), billed: Number(c.billed), held: Number(c.held) }).toEqual({ original: 10000.01, billed: 10000.01, held: 1000 });
    const rel = (await as(co().user, () => one("select public.retainage_release($1) id", [est]))).id as string;
    expect(Number((await one("select total from public.invoices where id = $1", [rel])).total)).toBe(1000);
    await expect(as(co().user, () => q("select public.retainage_release($1)", [est]))).rejects.toThrow(/already billed/);
    c = (await as(co().user, () => one("select public.contract_view($1) c", [job.id]))).c as Row;
    expect({ billed: Number(c.billed), released: Number(c.released) }).toEqual({ billed: 10000.01, released: 1000 });
    // Every draw plus the retainage comes to the contract, to the cent.
    expect(Number((await one("select sum(total) s from public.invoices where job_id = $1 and kind = 'invoice'", [job.id])).s)).toBe(10000.01);

    // A change order shows the customer what the contract comes to, bills in full, and adds to the job.
    const ch = (await one("insert into public.invoices (workspace_id, kind, contact_id, job_id, status, tax_rate, change_order) values ($1, 'estimate', $2, $3, 'open', 0, true) returning id", [co().ws, job.contact_id, job.id])).id as string;
    await q("insert into public.invoice_lines (workspace_id, invoice_id, kind, description, qty, unit_price) values ($1, $2, 'labor', 'Add a sink to the break room', 1, 1850)", [co().ws, ch]);
    await expect(as(co().user, () => q("select public.schedule_set($1, $2, 0)", [ch, parts]))).rejects.toThrow(/billed when it's accepted/);
    const s2 = (await as(co().user, () => one("select public.estimate_send($1, $2) r", [co().ws, ch]))).r as Row;
    const snap2 = (await one("select snapshot from public.form_requests where id = $1", [s2.id])).snapshot as Row;
    expect(snap2.contract).toEqual({ before: 10000.01, after: 11850.01 });
    expect(String(snap2.body)).toMatch(/brings the contract to \$11,850\.01/);
    await as(co().user, () => q("select public.invoice_from_estimate($1)", [ch]));
    c = (await as(co().user, () => one("select public.contract_view($1) c", [job.id]))).c as Row;
    expect({ changes: Number(c.changes), billed: Number(c.billed) }).toEqual({ changes: 1850, billed: 11850.01 });
    expect(Number((await one("select value from public.jobs where id = $1", [job.id])).value)).toBe(11850.01);
  });

  it("seeds the demo with a job billed in parts and a change order out for signature", async () => {
    const j = await one(
      "select j.id from public.jobs j join public.invoices e on e.job_id = j.id join public.payment_milestones m on m.estimate_id = e.id where j.workspace_id = $1 and j.title <> 'Clinic suite remodel' group by j.id",
      [co().ws],
    );
    const c = (await as(co().user, () => one("select public.contract_view($1) c", [j.id]))).c as Row;
    const sched = c.schedule as Row[];
    expect(sched.length).toBe(3);
    expect(sched[0], JSON.stringify(sched[0])).toMatchObject({ due: "signing", invoice_status: "paid" });
    expect(sched[1].invoice_id).toBeNull();
    expect(Number(c.pending_changes)).toBeGreaterThan(0);
    expect((await one("select count(*)::int n from public.form_requests f join public.invoices i on i.id = f.invoice_id where i.job_id = $1 and i.change_order and f.status = 'sent'", [j.id])).n).toBe(1);
  });
});

describe("a clinic's connections: clearinghouse, e-prescribing, labs and video", () => {
  const clinic = () => demo.clinic;
  let desk = "";
  beforeAll(async () => {
    desk = (await one("select app.create_auth_user('front.labs@larkspur.example.com', 'desk-pass-12345', 'Front Desk') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'front_desk', 'Front Desk')", [clinic().ws, desk]);
  });

  it("hands the coverage check what the insurer needs, and logs the look", async () => {
    const pol = await one("select p.id, p.contact_id from public.insurance_policies p join public.contacts c on c.id = p.contact_id where c.workspace_id = $1 and p.active limit 1", [clinic().ws]);
    const ask = (await as(desk, () => one("select public.eligibility_ask($1) r", [pol.id]))).r as Row;
    expect(ask).toMatchObject({ contact_id: pol.contact_id, active: true, practice: { name: "Larkspur Family Medicine, PLLC" } });
    expect(String(ask.payer_code)).toMatch(/\w+/);
    expect((await one("select changed from public.audit_log where table_name = 'chart' and row_id = $1 order by id desc limit 1", [pol.contact_id])).changed).toEqual(["eligibility"]);
    await expect(as(null, () => q("select public.eligibility_ask($1)", [pol.id]))).rejects.toThrow();
  });

  it("notes what the insurer says about a claim, and never sends one twice on a timeout", async () => {
    const sent = await q("select id from public.claims where workspace_id = $1 and status = 'submitted' order by number limit 3", [clinic().ws]);
    expect(sent.length).toBe(3);
    const [a, b, c] = sent.map((r) => r.id as string);
    await expect(as(desk, () => q("select public.claim_status_note($1, 'A2', '20', 'Accepted', '')", [a]))).rejects.toThrow(/Only billing/);
    const words = await as(clinic().user, () => one("select public.claim_status_note($1, 'A2', '20', 'Accepted for processing', 'PCN7781') w", [a]));
    expect(words.w).toBe("Received and accepted");
    expect(await one("select status, payer_claim_number, status_note like 'Received and accepted%' noted from public.claims where id = $1", [a])).toEqual({ status: "accepted", payer_claim_number: "PCN7781", noted: true });
    await as(clinic().user, () => q("select public.claim_status_note($1, 'A7', '562', 'Entity identifier missing', '')", [b]));
    expect(await one("select status, denial from public.claims where id = $1", [b])).toEqual({ status: "rejected", denial: "Entity identifier missing" });
    // No answer from the clearinghouse: it stays sent, with a note to ask before sending again.
    await as(clinic().user, () => q("select public.claim_clearinghouse($1, null, '', 'timed out')", [c]));
    expect((await one("select status from public.claims where id = $1", [c])).status).toBe("submitted");
    expect((await one("select detail from public.claim_events where claim_id = $1 order by id desc limit 1", [c])).detail).toMatch(/ask the insurer before sending it again/);
    await as(clinic().user, () => q("select public.claim_clearinghouse($1, false, '', 'Invalid subscriber ID')", [c]));
    expect(await one("select status, denial from public.claims where id = $1", [c])).toEqual({ status: "rejected", denial: "Invalid subscriber ID" });
  });

  it("posts each payment file from the clearinghouse to the practice it pays, once", async () => {
    const admin = (await one("select app.create_auth_user('ops.clearinghouse@statxd.example.com', 'ops5-pass-12345', 'Ops Five') id")).id as string;
    await q("insert into public.platform_admins (user_id) values ($1)", [admin]);
    const key = (await as(admin, () => one("select public.cron_key_setup() k"))).k as string;
    const ws = (await one("insert into public.workspaces (name, slug, industry) values ('Mesa Family Medicine', 'mesa-fm', 'clinic') returning id")).id as string;
    await q("insert into public.billing_profiles (workspace_id, legal_name, npi, tin, clearinghouse) values ($1, 'Mesa Family Medicine PLLC', '1234567893', '74-1234567', 'stedi')", [ws]);
    // The demo clinic sends through Stedi too, but it's never where a real payment goes.
    const demoNpi = (await one("select npi, clearinghouse from public.billing_profiles where workspace_id = $1", [clinic().ws])) as { npi: string; clearinghouse: string };
    expect(demoNpi.clearinghouse).toBe("stedi");
    await q("update public.billing_profiles set npi = '1999999984' where workspace_id = $1", [clinic().ws]);
    const remit = { payer_name: "Aetna", payer_code: "60054", trace: "EFT889", paid_on: "2026-12-20", amount: 80, claims: [{ claim_number: "4041", paid: 80 }], source_id: "tx_001" };
    await expect(as(null, () => q("select public.remit_post_routed('wrong', '1234567893', '', $1)", [remit]))).rejects.toThrow(/Not allowed/);
    const first = (await as(null, () => one("select public.remit_post_routed($1, '', '741234567', $2) r", [key, remit]))).r as Row;
    expect(first).toMatchObject({ workspace_id: ws, posted: 0, unmatched: [{ claim_number: "4041" }] });
    expect((await as(null, () => one("select public.remit_post_routed($1, '1234567893', '', $2) r", [key, remit]))).r).toMatchObject({ duplicate: true });
    expect((await as(null, () => one("select public.remit_post_routed($1, '1999999984', '', $2) r", [key, { ...remit, source_id: "tx_002" }]))).r).toEqual({ unrouted: true });
    expect((await one("select count(*)::int n from public.remittances where workspace_id = $1", [ws])).n).toBe(1);
    const at = "2026-12-22T11:00:00+00:00";
    await as(null, () => q("select public.clearinghouse_poll_save($1, $2, '')", [key, at]));
    expect(new Date(String(((await as(null, () => one("select public.clearinghouse_poll_state($1) s", [key]))).s as Row).polled_until)).toISOString()).toBe("2026-12-22T11:00:00.000Z");
    await q("update public.billing_profiles set npi = $2 where workspace_id = $1", [clinic().ws, demoNpi.npi]);
  });

  it("keeps lab results to providers, logs every look, and moves an order from ordered to signed off", async () => {
    const queue = (await as(clinic().user, () => one("select public.labs_to_review($1) r", [clinic().ws]))).r as Row[];
    expect(queue.length).toBe(2);
    expect(queue[0]).toMatchObject({ critical: 1 });
    expect((await as(desk, () => one("select public.labs_to_review($1) r", [clinic().ws]))).r).toEqual([]);
    expect((await as(desk, () => q("select id from public.lab_results"))).length).toBe(0);
    expect((await as(clinic().user, () => q("select id from public.lab_results"))).length).toBeGreaterThan(5);
    const pt = queue[0].contact_id as string;
    const seen = (await as(desk, () => one("select public.labs_for($1) r", [pt]))).r as Row[];
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0].results).toBeNull();
    expect((await one("select changed from public.audit_log where table_name = 'chart' and row_id = $1 and user_id = $2 order by id desc limit 1", [pt, desk])).changed).toEqual(["labs"]);
    await expect(as(desk, () => q("select public.lab_order($1, $2)", [pt, { tests: [{ code: "4548-4", name: "Hemoglobin A1c" }] }]))).rejects.toThrow(/Only providers/);
    const id = (await as(clinic().user, () => one("select public.lab_order($1, $2) id", [pt, { tests: [{ code: "4548-4", name: "Hemoglobin A1c" }, { code: "", name: "" }], diagnoses: ["e11.9 "], fasting: true }]))).id as string;
    const o = await one("select number, status, tests, diagnoses from public.lab_orders where id = $1", [id]);
    expect(o).toMatchObject({ status: "ordered", tests: [{ code: "4548-4", name: "Hemoglobin A1c" }], diagnoses: ["E11.9"] });
    await as(desk, () => q("select public.lab_step($1, 'collected', 'QD1')", [id]));
    await expect(as(desk, () => q("select public.lab_step($1, 'collected', '')", [id]))).rejects.toThrow(/can't go to that step/);
    await as(desk, () => q("select public.lab_step($1, 'sent', '')", [id]));
    expect(await as(desk, () => one("select public.lab_find($1, $2) id", [clinic().ws, o.number]))).toEqual({ id: null });
    expect((await as(clinic().user, () => one("select public.lab_find($1, $2) id", [clinic().ws, o.number]))).id).toBe(id);
    await expect(as(desk, () => q("select public.lab_results_add($1, $2)", [id, [{ name: "A1c", value: "8.1" }]]))).rejects.toThrow(/Only providers/);
    const n = (await as(clinic().user, () => one("select public.lab_results_add($1, $2) n", [id, [{ name: "Hemoglobin A1c", value: "8.1", units: "%", ref_range: "<5.7", flag: "h" }, { name: "Note", value: "see comment", flag: "weird" }, { name: " " }]]))).n;
    expect(n).toBe(2);
    expect((await q("select flag from public.lab_results where order_id = $1 order by name", [id])).map((r) => r.flag)).toEqual(["H", "A"]);
    expect((await one("select status, accession from public.lab_orders where id = $1", [id]))).toEqual({ status: "resulted", accession: "QD1" });
    const req = (await as(desk, () => one("select public.lab_requisition($1) r", [id]))).r as Row;
    expect(req).toMatchObject({ order: { number: o.number, status: "resulted" }, practice: { name: "Larkspur Family Medicine, PLLC" } });
    expect((req.order as Row).review_note).toBeUndefined();
    expect((await one("select changed from public.audit_log where table_name = 'chart' and row_id = $1 order by id desc limit 1", [pt])).changed).toEqual(["labs", "requisition"]);
    await as(clinic().user, () => q("select public.lab_review($1, 'Up from 7.4. Start metformin; recheck in 3 months.')", [id]));
    await expect(as(clinic().user, () => q("select public.lab_review($1, '')", [id]))).rejects.toThrow(/waiting on review/);
    expect((await one("select status from public.lab_orders where id = $1", [id])).status).toBe("reviewed");
  });

  it("opens a video visit only around its time, and e-prescribing only for a provider with DoseSpot set up", async () => {
    const appt = await one("select a.id, a.contact_id from public.appointments a where a.workspace_id = $1 and a.video and a.status = 'booked' order by a.starts_at limit 1", [clinic().ws]);
    expect(appt).toBeTruthy();
    // Moves the visit, to whichever provider is free then (the schedule allows no double booking).
    const move = (from: string, minutes: number) =>
      q(
        `update public.appointments a set starts_at = t.s, ends_at = t.s + make_interval(mins => $3::int), staff_id = (
           select st.id from public.staff st where st.workspace_id = a.workspace_id and st.active
              and not exists (select 1 from public.appointments b where b.staff_id = st.id and b.id <> a.id and b.status <> 'cancelled'
                                and tstzrange(b.starts_at, b.ends_at) && tstzrange(t.s, t.s + make_interval(mins => $3::int)))
            order by st.name limit 1)
          from (select now() + $2::interval as s) t where a.id = $1`,
        [appt.id, from, minutes],
      );
    await move("10 minutes", 20);
    const token = (await as(clinic().user, () => one("select public.video_link($1) t", [appt.id]))).t as string;
    expect((await as(clinic().user, () => one("select public.video_link($1) t", [appt.id]))).t).toBe(token);
    let view = (await as(null, () => one("select public.video_view($1) v", [token]))).v as Row;
    expect(view).toMatchObject({ open: true, room: null });
    await as(clinic().user, () => q("select public.video_room_set($1, 'Rk3xq9Lw2Ze7')", [appt.id]));
    await as(clinic().user, () => q("select public.video_room_set($1, 'SomeOtherRoom')", [appt.id]));
    view = (await as(null, () => one("select public.video_view($1) v", [token]))).v as Row;
    expect(view).toMatchObject({ open: true, room: "Rk3xq9Lw2Ze7" });
    await move("3 hours", 20);
    view = (await as(null, () => one("select public.video_view($1) v", [token]))).v as Row;
    expect(view).toMatchObject({ open: false, room: null });
    expect((await as(null, () => one("select public.video_view('nope') v"))).v).toBeNull();
    // The day-before and same-day reminders for a video visit carry its link.
    const t2 = await one("select body, link_token from public.outbox where appointment_id = $1 and kind in ('reminder', 'soon') order by send_after limit 1", [appt.id]);
    if (t2) {
      expect(t2.link_token).toBe(`visit:${token}`);
      expect(t2.body).toMatch(/(video visit: join here from 15 minutes before|Es por video: entre aquí desde 15 minutos antes): \{link\}$/);
    }
    // Booking a telehealth visit makes it a video visit.
    const svc = (await one("select id from public.services where workspace_id = $1 and name = 'Telehealth visit'", [clinic().ws])).id;
    const made = await one(
      `insert into public.appointments (workspace_id, contact_id, service_id, staff_id, starts_at, ends_at, title)
       select $1, $2, $3, s.id, t.at, t.at + interval '20 minutes', 'Follow-up'
         from public.staff s, (select date_trunc('day', now()) + interval '61 days 15 hours 7 minutes' as at) t
        where s.workspace_id = $1 and s.active
          and not exists (select 1 from public.appointments a where a.staff_id = s.id and tstzrange(a.starts_at, a.ends_at) && tstzrange(t.at, t.at + interval '20 minutes'))
        order by s.name limit 1 returning video`,
      [clinic().ws, appt.contact_id, svc],
    );
    expect(made.video).toBe(true);
    const soon = await q("select kind, body, link_token from public.outbox where appointment_id = (select id from public.appointments where workspace_id = $1 and service_id = $2 and title = 'Follow-up' order by created_at desc limit 1) and kind in ('reminder', 'soon')", [clinic().ws, svc]);
    expect(soon.length).toBeGreaterThan(0);
    for (const t of soon) expect(String(t.link_token)).toMatch(/^visit:[A-Za-z0-9_-]{24}$/);

    await expect(as(desk, () => q("select public.erx_open($1)", [appt.contact_id]))).rejects.toThrow(/Only providers prescribe/);
    await expect(as(clinic().user, () => q("select public.erx_open($1)", [appt.contact_id]))).rejects.toThrow(/isn't connected/);
    await expect(as(desk, () => q("select public.erx_connect($1, '1234', 'sealed')", [clinic().ws]))).rejects.toThrow(/Only the owner/);
    await as(clinic().user, () => q("select public.erx_connect($1, '1234', 'v1:sealed-key')", [clinic().ws]));
    await expect(as(clinic().user, () => q("select public.erx_open($1)", [appt.contact_id]))).rejects.toThrow(/prescriber number/);
    const me = await one("select id from public.staff where workspace_id = $1 and user_id = $2", [clinic().ws, clinic().user]);
    if (me) await q("update public.staff set dosespot_user_id = '5678' where id = $1", [me.id]);
    else await q("insert into public.staff (workspace_id, user_id, name, dosespot_user_id) values ($1, $2, 'Owner', '5678')", [clinic().ws, clinic().user]);
    const open = (await as(clinic().user, () => one("select public.erx_open($1) r", [appt.contact_id]))).r as Row;
    expect(open).toMatchObject({ clinic_id: "1234", clinic_key_sealed: "v1:sealed-key", user_id: "5678" });
    expect((open.patient as Row).first_name).toBeTruthy();
    expect((await one("select changed from public.audit_log where table_name = 'chart' and row_id = $1 order by id desc limit 1", [appt.contact_id])).changed).toEqual(["erx"]);
    expect(await as(clinic().user, () => q("select clinic_id from public.erx_settings"))).toEqual([{ clinic_id: "1234" }]);
    expect(await as(desk, () => q("select clinic_id from public.erx_settings"))).toEqual([]);
  });

  it("holds real patient data back from each vendor until its agreement is signed", async () => {
    const ws = (await one("insert into public.workspaces (name, slug, industry, phi_enabled) values ('Live Clinic', 'live-clinic', 'clinic', true) returning id")).id as string;
    await q("update public.vendor_agreements set status = 'needed', signed_on = null where vendor in ('stedi', 'dosespot', 'daily')");
    expect(await one("select app.phi_ok($1, 'clearinghouse') c, app.phi_ok($1, 'erx') e, app.phi_ok($1, 'video') v, app.phi_ok($2, 'erx') d", [ws, clinic().ws])).toEqual({ c: false, e: false, v: false, d: true });
    await q("update public.vendor_agreements set status = 'signed', signed_on = current_date where vendor = 'dosespot'");
    expect(await one("select app.phi_ok($1, 'erx') e, app.phi_ok($1, 'video') v", [ws])).toEqual({ e: true, v: false });
    expect((await as(clinic().user, () => one("select public.baa_ready() r"))).r).toMatchObject({ erx: true, video: false, clearinghouse: false });
  });
});

describe("StatXD's business associate agreements", () => {
  it("keeps real patient data off until the database and hosting agreements are signed", async () => {
    await q("update public.vendor_agreements set status = 'needed', signed_on = null");
    const admin = (await one("select app.create_auth_user('ops@statxd.example.com', 'ops-pass-12345', 'Ops') id")).id as string;
    await q("insert into public.platform_admins (user_id) values ($1)", [admin]);
    const owner = (await one("select app.create_auth_user('dr@realclinic.example.com', 'real-pass-123', 'Dr') id")).id as string;
    const ws = (await one("insert into public.workspaces (name, slug, industry) values ('Real Clinic', 'real-clinic', 'clinic') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'owner')", [ws, owner]);
    await q("update public.workspaces set require_mfa = true where id = $1", [ws]);
    for (const k of (await q("select unnest(app.compliance_keys()) k")).map((r) => r.k)) await asAal(owner, "aal2", () => q("select public.set_compliance($1, $2, true)", [ws, k]));
    await expect(asAal(owner, "aal2", () => q("update public.workspaces set phi_enabled = true where id = $1", [ws]))).rejects.toThrow(/agreements with its database and hosting/);
    await expect(as(owner, () => q("select public.set_vendor_agreement('supabase', 'signed', current_date, '')"))).rejects.toThrow(/Only StatXD/);
    expect(await as(owner, () => q("select * from public.vendor_agreements"))).toEqual([]);
    await as(admin, () => q("select public.set_vendor_agreement('supabase', 'signed', current_date, 'Team + HIPAA add-on')"));
    await as(admin, () => q("select public.set_vendor_agreement('vercel', 'signed', current_date, '')"));
    await asAal(owner, "aal2", () => q("update public.workspaces set phi_enabled = true where id = $1", [ws]));
    expect((await as(owner, () => one("select public.baa_ready() r"))).r).toMatchObject({ database: true, hosting: true, ai: false, texting: false });
    // Taking an agreement back switches every clinic's real data off.
    await as(admin, () => q("select public.set_vendor_agreement('vercel', 'requested', null, 'renewing')"));
    expect((await one("select phi_enabled from public.workspaces where id = $1", [ws])).phi_enabled).toBe(false);
  });
});

describe("AI at work: the scribe, AIDE's look at claims, and what's out of the ordinary", () => {
  const clinic = () => demo.clinic;
  let desk = "";
  let biller = "";
  let enc: Row = {};
  let enc2: Row = {};
  let session = "";
  beforeAll(async () => {
    desk = (await one("select app.create_auth_user('front.scribe@larkspur.example.com', 'desk-pass-12345', 'Front Desk') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'front_desk', 'Front Desk')", [clinic().ws, desk]);
    biller = (await one("select app.create_auth_user('biller.scribe@larkspur.example.com', 'bill-pass-12345', 'Biller') id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role, name) values ($1, $2, 'billing', 'Biller')", [clinic().ws, biller]);
    [enc, enc2] = await q("select id, contact_id from public.encounters where workspace_id = $1 and status = 'open' order by started_at", [clinic().ws]);
  });

  it("records a visit only for providers, with the patient's agreement, and keeps the transcript behind the chart's door", async () => {
    await expect(as(desk, () => q("select public.scribe_start($1, false, true)", [enc.id]))).rejects.toThrow(/Only providers/);
    await expect(as(clinic().user, () => q("select public.scribe_start($1, false, false)", [enc.id]))).rejects.toThrow(/agreed to being recorded/);
    session = (await as(clinic().user, () => one("select public.scribe_start($1, false, true) id", [enc.id]))).id as string;
    expect(await one("select consented, sample, status from public.scribe_sessions where id = $1", [session])).toEqual({ consented: true, sample: false, status: "recording" });
    // Parts can come out of order, and a part sent twice is saved once.
    await as(clinic().user, () => q("select public.scribe_part($1, 1, 'Speaker 1: Your tonsils are swollen.', 60)", [session]));
    await as(clinic().user, () => q("select public.scribe_part($1, 0, $2, 118)", [session, "Speaker 1: What brings you in?\nSpeaker 2: Sore throat."]));
    await as(clinic().user, () => q("select public.scribe_part($1, 0, $2, 118)", [session, "Speaker 1: What brings you in?\nSpeaker 2: Sore throat since Sunday."]));
    await expect(as(desk, () => q("select public.scribe_part($1, 2, 'x', 1)", [session]))).rejects.toThrow(/Not found/);
    // Nobody reads the tables directly, not even the provider.
    await expect(as(clinic().user, () => q("select * from public.scribe_parts"))).rejects.toThrow(/permission denied/);
    await expect(as(clinic().user, () => q("select * from public.scribe_sessions"))).rejects.toThrow(/permission denied/);
    expect(await as(desk, () => one("select public.scribe_view($1) v", [enc.id]))).toEqual({ v: null });
    const v = (await as(clinic().user, () => one("select public.scribe_view($1) v", [enc.id]))).v as Row;
    expect(v).toMatchObject({ id: session, status: "recording", parts: 2, seconds: 178, sample: false });
    expect(v.transcript).toBe("Speaker 1: What brings you in?\nSpeaker 2: Sore throat since Sunday.\n\nSpeaker 1: Your tonsils are swollen.");
    expect((await one("select changed from public.audit_log where table_name = 'chart' and row_id = $1 order by id desc limit 1", [enc.contact_id])).changed).toEqual(["scribe"]);
    const c = (await as(clinic().user, () => one("select public.scribe_context($1) c", [session]))).c as Row;
    expect(c).toMatchObject({ encounter_status: "open", status: "recording" });
    expect(c.transcript).toBe("Speaker 1: What brings you in?\nSpeaker 2: Sore throat since Sunday.\n\n[Next part of the recording]\nSpeaker 1: Your tonsils are swollen.");
    expect(Object.keys(c.patient as Row).sort()).toEqual(["age", "lang", "sex"]);
    expect(Array.isArray(c.allergies) && Array.isArray(c.medications)).toBe(true);
  });

  it("puts the draft in the chart only when the provider saves the note, and deletes the transcript when it's signed", async () => {
    const draft = { subjective: "Sore throat since Sunday.", objective: "Tonsils swollen.", assessment: "Streptococcal pharyngitis.", plan: "Amoxicillin 500 mg twice a day for 10 days.", instructions: "Take all of it.", codes: [{ code: "J02.0", label: "Streptococcal pharyngitis" }], check: [] };
    await expect(as(desk, () => q("select public.scribe_draft_save($1, $2)", [session, draft]))).rejects.toThrow(/Not found/);
    await as(clinic().user, () => q("select public.scribe_draft_save($1, $2)", [session, draft]));
    expect((await as(clinic().user, () => one("select public.scribe_view($1) v", [enc.id]))).v).toMatchObject({ status: "ready", draft: { plan: draft.plan } });
    expect(await one("select assessment, scribe_drafted from public.clinical_notes where encounter_id = $1", [enc.id])).toEqual({ assessment: "", scribe_drafted: false });
    // Recording more after the draft is no longer possible on this session.
    await expect(as(clinic().user, () => q("select public.scribe_part($1, 2, 'x', 1)", [session]))).rejects.toThrow(/has ended/);
    await as(clinic().user, () => q("select public.chart_action($1, 'note_save', $2)", [enc.contact_id, { encounter_id: enc.id, assessment: draft.assessment, plan: draft.plan, scribe_session: session }]));
    expect(await one("select assessment, scribe_drafted from public.clinical_notes where encounter_id = $1", [enc.id])).toEqual({ assessment: draft.assessment, scribe_drafted: true });
    expect((await one("select status from public.scribe_sessions where id = $1", [session])).status).toBe("used");
    // Until the note is signed, the transcript is there to check the note against.
    expect(((await as(clinic().user, () => one("select public.scribe_view($1) v", [enc.id]))).v as Row).transcript).toContain("tonsils");
    await as(clinic().user, () => q("select public.chart_action($1, 'note_sign', $2)", [enc.contact_id, { encounter_id: enc.id }]));
    expect((await one("select count(*)::int n from public.scribe_parts where session_id = $1", [session])).n).toBe(0);
    expect(await one("select status, draft from public.scribe_sessions where id = $1", [session])).toEqual({ status: "used", draft: null });
    expect(await as(clinic().user, () => one("select public.scribe_view($1) v", [enc.id]))).toEqual({ v: null });
    await expect(as(clinic().user, () => q("select public.scribe_start($1, false, true)", [enc.id]))).rejects.toThrow(/already signed/);
  });

  it("lets the demo try a sample visit, replaces an old recording with a new one, and tidies away abandoned ones", async () => {
    const s1 = (await as(clinic().user, () => one("select public.scribe_start($1, true) id", [enc2.id]))).id as string;
    await as(clinic().user, () => q("select public.scribe_part($1, 0, 'Speaker 1: Hello.', 30)", [s1]));
    const s2 = (await as(clinic().user, () => one("select public.scribe_start($1, false, true) id", [enc2.id]))).id as string;
    expect(await one("select status, (select count(*)::int from public.scribe_parts where session_id = $1) parts from public.scribe_sessions where id = $1", [s1])).toEqual({ status: "discarded", parts: 0 });
    await as(clinic().user, () => q("select public.scribe_part($1, 0, 'Speaker 1: Hi again.', 30)", [s2]));
    await q("update public.scribe_sessions set updated_at = now() - interval '4 days' where id = $1", [s2]);
    await q("select app.scribe_tidy()");
    expect(await one("select status, (select count(*)::int from public.scribe_parts where session_id = $1) parts from public.scribe_sessions where id = $1", [s2])).toEqual({ status: "discarded", parts: 0 });
    // A provider can throw a recording away whenever they like.
    const s3 = (await as(clinic().user, () => one("select public.scribe_start($1, false, true) id", [enc2.id]))).id as string;
    await as(clinic().user, () => q("select public.scribe_part($1, 0, 'Speaker 1: Third try.', 30)", [s3]));
    await as(clinic().user, () => q("select public.scribe_discard($1)", [s3]));
    expect(await one("select status, (select count(*)::int from public.scribe_parts where session_id = $1) parts from public.scribe_sessions where id = $1", [s3])).toEqual({ status: "discarded", parts: 0 });
    // A real practice can't run the demo's scripted visit.
    const owner = (await one("select app.create_auth_user('dr.scribe@realclinic.example.com', 'real-pass-12345', 'Dr Scribe') id")).id as string;
    const ws = (await one("insert into public.workspaces (name, slug, industry) values ('Scribe Clinic', 'scribe-clinic', 'clinic') returning id")).id as string;
    await q("insert into public.members (workspace_id, user_id, role) values ($1, $2, 'owner')", [ws, owner]);
    const pt = (await one("insert into public.contacts (workspace_id, first_name, last_name) values ($1, 'Ana', 'Ruiz') returning id", [ws])).id as string;
    await as(owner, () => q("select public.chart_action($1, 'encounter', $2)", [pt, { visit_type: "Sick visit", reason: "Cough" }]));
    const e = (await one("select id from public.encounters where contact_id = $1", [pt])).id as string;
    await expect(as(owner, () => q("select public.scribe_start($1, true)", [e]))).rejects.toThrow(/for the demo/);
    expect((await as(owner, () => one("select public.scribe_start($1, false, true) id", [e]))).id).toBeTruthy();
    // And another business's provider can't reach it.
    await expect(as(clinic().user, () => q("select public.scribe_start($1, false, true)", [e]))).rejects.toThrow(/Only providers/);
  });

  it("keeps AIDE's look at a claim and the appeal letter to the billing side", async () => {
    const cl = (await one("select id from public.claims where workspace_id = $1 and status = 'denied' order by number limit 1", [clinic().ws])).id as string;
    const review = { at: "2026-12-22T15:00:00Z", by: "Biller", findings: [{ level: "fix", message: "Add modifier 25 to the visit." }] };
    await expect(as(desk, () => q("select public.claim_ai_save($1, $2, null)", [cl, review]))).rejects.toThrow(/Not allowed/);
    await expect(as(biller, () => q("select public.claim_ai_save($1, '[1]'::jsonb, null)", [cl]))).rejects.toThrow(/didn't come back right/);
    await as(biller, () => q("select public.claim_ai_save($1, $2, 'To the appeals department:')", [cl, review]));
    const v = (await as(biller, () => one("select public.claim_view($1) v", [cl]))).v as Row;
    expect(v).toMatchObject({ ai_review: { findings: [{ level: "fix" }] }, appeal_letter: "To the appeals department:" });
    // Saving the letter alone keeps the review.
    await as(biller, () => q("select public.claim_ai_save($1, null, '')", [cl]));
    expect(await one("select ai_review is not null kept, appeal_letter from public.claims where id = $1", [cl])).toEqual({ kept: true, appeal_letter: "" });
  });

  it("finds what's out of the ordinary against the weeks before, for the people who run the place", async () => {
    const odd = async (who: string, ws: string) => ((await as(who, () => one("select public.anomalies($1) a", [ws]))).a as Row[]).map((f) => f.kind);
    // The demo clinic's denials climbed in the last month.
    expect(await odd(clinic().user, clinic().ws)).toContain("denials");
    expect(await odd(desk, clinic().ws)).toEqual([]);
    expect(await odd(biller, clinic().ws)).toContain("denials");
    // The contractor's big jobs paid out this week.
    const shop = demo.contractor;
    expect(await odd(shop.user, shop.ws)).toContain("money_up");
    // Push this week's money back a week, and it reads as a slow week instead.
    await q("update public.payments set received_at = received_at - interval '8 days' where workspace_id = $1 and received_at > now() - interval '7 days'", [shop.ws]);
    const after = await odd(shop.user, shop.ws);
    expect(after).toContain("money_down");
    expect(after).not.toContain("money_up");
    // Three bills voided in a week is worth a look.
    for (const r of await q("select id from public.invoices where workspace_id = $1 and status = 'open' and total > 0 and kind = 'invoice' order by number limit 3", [shop.ws]))
      await q("update public.invoices set status = 'void' where id = $1", [r.id]);
    expect(await odd(shop.user, shop.ws)).toContain("voids");
    // The spa's no-shows doubled over the last two weeks.
    const spa = demo.wellness;
    await q("update public.appointments set status = 'no_show' where id in (select id from public.appointments where workspace_id = $1 and starts_at between now() - interval '13 days' and now() - interval '1 hour' and status = 'completed' order by starts_at limit 80)", [spa.ws]);
    expect(await odd(spa.user, spa.ws)).toContain("no_shows");
  });
});
