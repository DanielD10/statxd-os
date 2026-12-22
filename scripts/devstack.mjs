// A local stand-in for Supabase, for previews and screenshots only (never
// deployed): the real migrations on an in-memory Postgres (PGlite), behind
// just enough of PostgREST and Supabase Auth for supabase-js. Every request
// runs as `anon` or `authenticated` with the caller's id, so row-level
// security behaves as it does in production.
//
//   node scripts/devstack.mjs            # listens on :54321
//   NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321 NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=dev DEMO_PASSWORD=demo-password-123 next dev
import crypto from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import QRCode from "qrcode";

const PORT = Number(process.env.PORT ?? 54321);
const SECRET = "local-dev-only-secret";
const root = new URL("..", import.meta.url).pathname;
const db = new PGlite({ extensions: { pgcrypto, btree_gist } });

const test = readFileSync(join(root, "tests/db.test.ts"), "utf8");
const s0 = test.indexOf("const SUPABASE = `") + 18;
await db.exec(test.slice(s0, test.indexOf("`;", s0)));
for (const f of readdirSync(join(root, "supabase/migrations")).sort()) await db.exec(readFileSync(join(root, "supabase/migrations", f), "utf8"));
// Extra local fixtures, if asked for: DEVSTACK_SQL=path/to/file.sql
if (process.env.DEVSTACK_SQL) await db.exec(readFileSync(process.env.DEVSTACK_SQL, "utf8"));
await db.query("insert into app.settings values ('demo_password_hash', extensions.crypt($1, extensions.gen_salt('bf'))), ('setup_code_hash', extensions.crypt($2, extensions.gen_salt('bf')))", [
  process.env.DEMO_PASSWORD ?? "demo-password-123",
  process.env.SETUP_CODE ?? "local-setup-code",
]);

/* ─────────── catalog ─────────── */

const q = async (sql, params) => (await db.query(sql, params)).rows;
const columns = {};
for (const r of await q(`select c.relname t, a.attname c, format_type(a.atttypid, a.atttypmod) ty from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
                         where n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped order by a.attnum`))
  (columns[r.t] ??= []).push({ name: r.c, type: r.ty });
const fks = await q(`select cl.relname tbl, fcl.relname ref, array_agg(att.attname order by k.ord) cols, array_agg(fatt.attname order by k.ord) refcols
  from pg_constraint con join pg_class cl on cl.oid = con.conrelid join pg_namespace n on n.oid = cl.relnamespace join pg_class fcl on fcl.oid = con.confrelid join pg_namespace fn on fn.oid = fcl.relnamespace
  cross join lateral unnest(con.conkey, con.confkey) with ordinality as k(attnum, fattnum, ord)
  join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.attnum join pg_attribute fatt on fatt.attrelid = con.confrelid and fatt.attnum = k.fattnum
  where con.contype = 'f' and n.nspname = 'public' and fn.nspname = 'public' group by con.conname, cl.relname, fcl.relname`);
const pks = {};
for (const r of await q(`select c.relname t, array_agg(a.attname order by a.attnum) cols from pg_index i join pg_class c on c.oid = i.indrelid join pg_namespace n on n.oid = c.relnamespace
                         join pg_attribute a on a.attrelid = c.oid and a.attnum = any (i.indkey) where n.nspname = 'public' and i.indisprimary group by c.relname`))
  pks[r.t] = r.cols;
const fns = {};
for (const r of await q(`select p.proname n, p.proretset setof, format_type(p.prorettype, null) ret, p.proargnames names, p.proargmodes modes,
                         array(select format_type(t, null) from unnest(p.proargtypes) t) types from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public'`))
  fns[r.n] = r;

const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw httpError(400, "PGRST100", `Bad name: ${s}`);
  return `"${s}"`;
};
const httpError = (status, code, message, details = null) => Object.assign(new Error(message), { status, code, details });

/* ─────────── select= ─────────── */

function splitTop(s, sep = ",") {
  const out = [];
  let depth = 0, cur = "", quoted = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && ch === "(") depth++;
    if (!quoted && ch === ")") depth--;
    if (!quoted && depth === 0 && ch === sep) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function parseSelect(s) {
  return splitTop(s || "*").map((item) => {
    const m = /^(?:([a-z_][a-z0-9_]*):)?([a-z_*][a-z0-9_]*)(?:!([a-z_]+))?(?:\((.*)\))?$/s.exec(item.trim());
    if (!m) throw httpError(400, "PGRST100", `Can't parse select: ${item}`);
    const [, alias, name, , inner] = m;
    return inner !== undefined ? { embed: name, alias: alias ?? name, items: parseSelect(inner) } : { col: name, alias: alias ?? name };
  });
}

let aliasN = 0;
function selectList(table, t, items) {
  return items
    .flatMap((it) => {
      if (it.col === "*") return columns[table].map((c) => `${t}.${ident(c.name)} as ${ident(c.name)}`);
      if (it.col) return [`${t}.${ident(it.col)} as ${ident(it.alias)}`];
      const target = it.embed;
      const sub = `t${++aliasN}`;
      const inner = selectList(target, sub, it.items);
      const toOne = fks.find((f) => f.tbl === table && f.ref === target);
      if (toOne) {
        const on = toOne.cols.map((c, i) => `${sub}.${ident(toOne.refcols[i])} = ${t}.${ident(c)}`).join(" and ");
        return [`(select row_to_json(s) from (select ${inner} from public.${ident(target)} ${sub} where ${on}) s) as ${ident(it.alias)}`];
      }
      const toMany = fks.find((f) => f.tbl === target && f.ref === table);
      if (!toMany) throw httpError(400, "PGRST200", `Could not find a relationship between '${table}' and '${target}'`);
      const on = toMany.cols.map((c, i) => `${sub}.${ident(c)} = ${t}.${ident(toMany.refcols[i])}`).join(" and ");
      return [`coalesce((select json_agg(row_to_json(s)) from (select ${inner} from public.${ident(target)} ${sub} where ${on}) s), '[]'::json) as ${ident(it.alias)}`];
    })
    .join(", ");
}

/* ─────────── filters ─────────── */

function unquote(v) {
  return v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
}

function condition(t, col, opval, params) {
  let negate = false;
  if (opval.startsWith("not.")) {
    negate = true;
    opval = opval.slice(4);
  }
  const dot = opval.indexOf(".");
  const op = opval.slice(0, dot);
  const raw = opval.slice(dot + 1);
  const c = `${t}.${ident(col)}`;
  const p = (v) => {
    params.push(v);
    return `$${params.length}`;
  };
  let sql;
  switch (op) {
    case "eq": sql = `${c}::text = ${p(unquote(raw))}`; break;
    case "neq": sql = `${c}::text <> ${p(unquote(raw))}`; break;
    case "gt": case "gte": case "lt": case "lte": {
      const sym = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[op];
      sql = `${c} ${sym} ${p(unquote(raw))}`;
      break;
    }
    case "like": sql = `${c} like ${p(unquote(raw).replace(/\*/g, "%"))}`; break;
    case "ilike": sql = `${c} ilike ${p(unquote(raw).replace(/\*/g, "%"))}`; break;
    case "is": sql = `${c} is ${({ null: "null", true: "true", false: "false" })[raw] ?? "null"}`; break;
    case "in": {
      const list = splitTop(raw.replace(/^\(|\)$/g, "")).map((v) => unquote(v.trim()));
      sql = `${c}::text = any(${p(list)}::text[])`;
      break;
    }
    default:
      throw httpError(400, "PGRST100", `Unknown operator ${op}`);
  }
  return negate ? `not (${sql})` : sql;
}

function logic(t, kind, body, params) {
  const parts = splitTop(body.replace(/^\(|\)$/g, "")).map((item) => {
    const m = /^(not\.)?(and|or)(\(.*\))$/s.exec(item);
    if (m) {
      const inner = logic(t, m[2], m[3], params);
      return m[1] ? `not (${inner})` : inner;
    }
    const dot = item.indexOf(".");
    return condition(t, item.slice(0, dot), item.slice(dot + 1), params);
  });
  return `(${parts.join(kind === "or" ? " or " : " and ")})`;
}

const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
function where(t, url, params) {
  const out = [];
  for (const [k, v] of url.searchParams) {
    if (RESERVED.has(k)) continue;
    if (k === "or" || k === "and") out.push(logic(t, k, v, params));
    else out.push(condition(t, k, v, params));
  }
  return out.length ? `where ${out.join(" and ")}` : "";
}

function orderBy(t, url) {
  const o = url.searchParams.get("order");
  if (!o) return "";
  return (
    "order by " +
    o
      .split(",")
      .map((part) => {
        const [col, ...mods] = part.split(".");
        let s = `${t}.${ident(col)}`;
        if (mods.includes("desc")) s += " desc";
        if (mods.includes("nullsfirst")) s += " nulls first";
        if (mods.includes("nullslast")) s += " nulls last";
        return s;
      })
      .join(", ")
  );
}

/* ─────────── values in ─────────── */

function toParam(table, col, v) {
  if (v === null || v === undefined) return null;
  const type = columns[table]?.find((c) => c.name === col)?.type ?? "text";
  if (type.endsWith("[]")) return `{${v.map((x) => `"${String(x).replace(/"/g, '\\"')}"`).join(",")}}`;
  if (type === "jsonb" || type === "json") return JSON.stringify(v);
  if (typeof v === "object") return JSON.stringify(v);
  return v;
}
const castOf = (table, col) => columns[table]?.find((c) => c.name === col)?.type ?? "text";

/* ─────────── auth ─────────── */

const b64 = (b) => Buffer.from(b).toString("base64url");
function sign(payload) {
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64(JSON.stringify(payload));
  return `${head}.${body}.${crypto.createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
function verify(token) {
  const [h, b, sig] = String(token ?? "").split(".");
  if (!sig) return null;
  const want = crypto.createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url");
  if (want !== sig) return null;
  const claims = JSON.parse(Buffer.from(b, "base64url").toString());
  return claims.exp * 1000 > Date.now() ? claims : null;
}
const refresh = new Map();
async function session(userId, aal = "aal1") {
  const [u] = await q("select id, email, created_at from auth.users where id = $1", [userId]);
  const now = Math.floor(Date.now() / 1000);
  const amr = [{ method: "password", timestamp: now }, ...(aal === "aal2" ? [{ method: "totp", timestamp: now }] : [])];
  const access_token = sign({ sub: u.id, email: u.email, role: "authenticated", aud: "authenticated", iat: now, exp: now + 3600, session_id: crypto.randomUUID(), aal, amr });
  const refresh_token = crypto.randomBytes(16).toString("hex");
  refresh.set(refresh_token, { id: u.id, aal });
  return { access_token, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token, user: await userJson(u) };
}
const userJson = async (u) => ({
  id: u.id,
  aud: "authenticated",
  role: "authenticated",
  email: u.email,
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: {},
  identities: [],
  factors: await q("select id, friendly_name, factor_type, status, created_at, updated_at from auth.mfa_factors where user_id = $1 order by created_at", [u.id]),
  created_at: u.created_at,
  updated_at: u.created_at,
});

/* Two-step sign-in, the way Supabase Auth does it: TOTP (RFC 6238), 30-second steps, 6 digits. */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const b32 = (buf) => {
  let bits = "";
  for (const b of buf) bits += b.toString(2).padStart(8, "0");
  return bits.match(/.{1,5}/g).map((c) => B32[parseInt(c.padEnd(5, "0"), 2)]).join("");
};
const unb32 = (s) => {
  const bits = [...s.replace(/=+$/, "").toUpperCase()].map((c) => B32.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
};
function totp(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", unb32(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, "0");
}
const challenges = new Map();

/* ─────────── one request at a time, in a transaction, as the caller ─────────── */

let chain = Promise.resolve();
const serial = (fn) => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
};

async function asCaller(claims, fn) {
  await db.exec("begin");
  try {
    await db.query("select set_config('role', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('request.jwt.claims', $3, true)", [
      claims ? "authenticated" : "anon",
      claims?.sub ?? "",
      JSON.stringify(claims ?? { role: "anon" }),
    ]);
    const out = await fn();
    await db.exec("commit");
    return out;
  } catch (e) {
    await db.exec("rollback");
    throw e;
  }
}

async function readRows(table, url, ids) {
  const params = [];
  const t = "t0";
  aliasN = 0;
  const sel = selectList(table, t, parseSelect(url.searchParams.get("select")));
  let w = where(t, url, params);
  if (ids) {
    const pk = pks[table][0];
    params.push(ids);
    w = `${w ? `${w} and` : "where"} ${t}.${ident(pk)}::text = any($${params.length}::text[])`;
  }
  const lim = url.searchParams.get("limit");
  const off = url.searchParams.get("offset");
  const sql = `select ${sel} from public.${ident(table)} ${t} ${w} ${orderBy(t, url)} ${lim ? `limit ${Number(lim)}` : ""} ${off ? `offset ${Number(off)}` : ""}`;
  const [{ rows }] = await q(`select coalesce(json_agg(r), '[]'::json) as rows from (${sql}) r`, params);
  return { rows, count: async () => (await q(`select count(*)::int n from public.${ident(table)} ${t} ${w}`, params))[0].n };
}

async function rest(req, url, claims, body) {
  const path = url.pathname.replace(/^\/rest\/v1\//, "");
  const prefer = req.headers.prefer ?? "";
  const wantOne = (req.headers.accept ?? "").includes("vnd.pgrst.object");

  if (path.startsWith("rpc/")) {
    const name = path.slice(4);
    const f = fns[name];
    if (!f) throw httpError(404, "PGRST202", `Could not find the function public.${name}`);
    const names = (f.names ?? []).slice(0, f.types.length);
    const args = body ?? {};
    const params = [];
    const list = names
      .filter((n) => n in args)
      .map((n) => {
        const ty = f.types[names.indexOf(n)];
        const v = args[n];
        // Postgres arrays take array literals; PostgREST converts JSON arrays the same way.
        if (Array.isArray(v) && ty.endsWith("[]")) params.push(`{${v.map((x) => JSON.stringify(String(x))).join(",")}}`);
        else params.push(v === null ? null : typeof v === "object" ? JSON.stringify(v) : v);
        return `${ident(n)} => $${params.length}::${ty}`;
      });
    const call = `public.${ident(name)}(${list.join(", ")})`;
    const rows = await q(f.ret === "void" ? `select ${call}, null::json as r` : `select to_json(${call}) as r`, params);
    return { status: 200, data: rows[0]?.r ?? null };
  }

  const table = path;
  if (!columns[table]) throw httpError(404, "42P01", `relation "public.${table}" does not exist`);
  const pk = pks[table] ?? ["id"];

  if (req.method === "GET" || req.method === "HEAD") {
    const { rows, count } = await readRows(table, url, null);
    const headers = {};
    if (/count=exact/.test(prefer)) {
      const n = await count();
      headers["content-range"] = rows.length ? `0-${rows.length - 1}/${n}` : `*/${n}`;
    }
    if (wantOne) {
      if (rows.length !== 1) throw httpError(406, "PGRST116", "JSON object requested, multiple (or no) rows returned", `The result contains ${rows.length} rows`);
      return { status: 200, data: rows[0], headers };
    }
    return { status: 200, data: req.method === "HEAD" ? null : rows, headers };
  }

  let affected = [];
  if (req.method === "POST") {
    const list = Array.isArray(body) ? body : [body];
    const keys = [...new Set(list.flatMap((r) => Object.keys(r)))];
    const params = [];
    const values = list.map(
      (r) =>
        `(${keys
          .map((k) => {
            if (!(k in r)) return "default";
            params.push(toParam(table, k, r[k]));
            return `$${params.length}::${castOf(table, k)}`;
          })
          .join(", ")})`,
    );
    let conflict = "";
    if (/resolution=merge-duplicates/.test(prefer)) {
      const target = url.searchParams.get("on_conflict")?.split(",") ?? pk;
      const set = keys.filter((k) => !target.includes(k)).map((k) => `${ident(k)} = excluded.${ident(k)}`);
      conflict = `on conflict (${target.map(ident).join(", ")}) do ${set.length ? `update set ${set.join(", ")}` : "nothing"}`;
    }
    affected = await q(`insert into public.${ident(table)} (${keys.map(ident).join(", ")}) values ${values.join(", ")} ${conflict} returning ${pk.map(ident).join(", ")}`, params);
  } else if (req.method === "PATCH") {
    const params = [];
    const set = Object.entries(body).map(([k, v]) => {
      params.push(toParam(table, k, v));
      return `${ident(k)} = $${params.length}::${castOf(table, k)}`;
    });
    const w = where("t0", url, params);
    affected = await q(`update public.${ident(table)} t0 set ${set.join(", ")} ${w} returning ${pk.map((c) => `t0.${ident(c)}`).join(", ")}`, params);
  } else if (req.method === "DELETE") {
    const params = [];
    affected = await q(`delete from public.${ident(table)} t0 ${where("t0", url, params)} returning ${pk.map((c) => `t0.${ident(c)}`).join(", ")}`, params);
  }

  if (!/return=representation/.test(prefer)) return { status: req.method === "POST" ? 201 : 204, data: null };
  const ids = affected.map((r) => String(r[pk[0]]));
  const select = new URL(url);
  for (const k of [...select.searchParams.keys()]) if (k !== "select") select.searchParams.delete(k);
  const { rows } = await readRows(table, select, ids);
  if (wantOne) {
    if (rows.length !== 1) throw httpError(406, "PGRST116", "JSON object requested, multiple (or no) rows returned", `The result contains ${rows.length} rows`);
    return { status: 201, data: rows[0] };
  }
  return { status: 201, data: rows };
}

async function auth(req, url, body) {
  const path = url.pathname.replace(/^\/auth\/v1/, "");
  if (path === "/token") {
    const grant = url.searchParams.get("grant_type");
    if (grant === "password") {
      const [u] = await q("select id from auth.users where lower(email) = lower($1) and encrypted_password = extensions.crypt($2, encrypted_password)", [body.email, body.password]);
      if (!u) throw httpError(400, "invalid_credentials", "Invalid login credentials");
      return { status: 200, data: await session(u.id) };
    }
    if (grant === "refresh_token") {
      const r = refresh.get(body.refresh_token);
      if (!r) throw httpError(400, "refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found");
      refresh.delete(body.refresh_token);
      return { status: 200, data: await session(r.id, r.aal) };
    }
  }
  const f = path.match(/^\/factors(?:\/([0-9a-f-]{36})(?:\/(challenge|verify))?)?$/);
  if (f) {
    const claims = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (!claims) throw httpError(401, "bad_jwt", "invalid JWT");
    const [id, step] = [f[1], f[2]];
    if (!id && req.method === "POST") {
      const secret = b32(crypto.randomBytes(20));
      const [u] = await q("select email from auth.users where id = $1", [claims.sub]);
      const uri = `otpauth://totp/${encodeURIComponent(body?.issuer || "StatXD OS")}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${encodeURIComponent(body?.issuer || "StatXD OS")}`;
      const [row] = await q("insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret) values (gen_random_uuid(), $1, $2, 'totp', 'unverified', $3) returning id",
        [claims.sub, body?.friendly_name ?? null, secret]);
      const qr_code = await QRCode.toString(uri, { type: "svg", margin: 1 });
      return { status: 200, data: { id: row.id, type: "totp", friendly_name: body?.friendly_name ?? "", totp: { qr_code, secret, uri } } };
    }
    const [factor] = await q("select * from auth.mfa_factors where id = $1 and user_id = $2", [id, claims.sub]);
    if (!factor) throw httpError(404, "mfa_factor_not_found", "Factor not found");
    if (step === "challenge") {
      const cid = crypto.randomUUID();
      challenges.set(cid, { factor: id, at: Date.now() });
      return { status: 200, data: { id: cid, type: "totp", expires_at: Math.floor(Date.now() / 1000) + 300 } };
    }
    if (step === "verify") {
      const ch = challenges.get(body?.challenge_id);
      if (!ch || ch.factor !== id || Date.now() - ch.at > 300000) throw httpError(422, "mfa_challenge_expired", "MFA challenge has expired, verify against another challenge or create a new challenge.");
      const now = Math.floor(Date.now() / 30000);
      if (![now - 1, now, now + 1].some((t) => totp(factor.secret, t) === String(body?.code ?? ""))) throw httpError(422, "mfa_verification_failed", "Invalid TOTP code entered");
      challenges.delete(body.challenge_id);
      await q("update auth.mfa_factors set status = 'verified', updated_at = now() where id = $1", [id]);
      return { status: 200, data: await session(claims.sub, "aal2") };
    }
    if (req.method === "DELETE") {
      if (factor.status === "verified" && claims.aal !== "aal2") throw httpError(422, "insufficient_aal", "AAL2 required to unenroll verified factor");
      await q("delete from auth.mfa_factors where id = $1", [id]);
      return { status: 200, data: { id } };
    }
  }
  if (path === "/user") {
    const claims = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (!claims) throw httpError(401, "bad_jwt", "invalid JWT");
    const [u] = await q("select id, email, created_at from auth.users where id = $1", [claims.sub]);
    if (!u) throw httpError(404, "user_not_found", "User from sub claim in JWT does not exist");
    return { status: 200, data: await userJson(u) };
  }
  if (path === "/logout") return { status: 204, data: null };
  throw httpError(404, "not_found", `No auth route ${path}`);
}

http
  .createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () =>
      serial(async () => {
        const url = new URL(req.url, `http://localhost:${PORT}`);
        const body = raw ? JSON.parse(raw) : null;
        const send = (status, data, headers = {}) => {
          res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*", ...headers });
          res.end(data == null ? "" : JSON.stringify(data));
        };
        try {
          if (url.pathname.startsWith("/auth/v1")) {
            const r = await auth(req, url, body);
            return send(r.status, r.data);
          }
          if (url.pathname.startsWith("/rest/v1")) {
            const claims = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
            const r = await asCaller(claims, () => rest(req, url, claims, body));
            return send(r.status, r.data, r.headers);
          }
          send(404, { message: "not found" });
        } catch (e) {
          const status = e.status ?? (e.code === "42501" ? 403 : 400);
          if (url.pathname.startsWith("/auth/v1")) return send(status, { code: status, error_code: e.code, msg: e.message, message: e.message });
          send(status, { code: e.code ?? "XX000", message: e.message, details: e.details ?? e.detail ?? null, hint: e.hint ?? null });
          if (!e.status) console.error(`${req.method} ${url.pathname}${url.search} → ${e.code} ${e.message}`);
        }
      }),
    );
  })
  .listen(PORT, () => console.log(`devstack on http://localhost:${PORT}`));
