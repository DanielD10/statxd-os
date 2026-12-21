// Run SQL against a fresh database built from the migrations, with the demos seeded:
//   node scripts/sql.mjs "select status, count(*) from claims group by 1"
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
const root = new URL("..", import.meta.url).pathname;
const db = new PGlite({ extensions: { pgcrypto, btree_gist } });
const t = readFileSync(join(root, "tests/db.test.ts"),"utf8"); const s = t.indexOf("const SUPABASE = `")+18;
await db.exec(t.slice(s, t.indexOf("`;", s)));
for (const f of readdirSync(join(root, "supabase/migrations")).sort()) {
  try {
    await db.exec(readFileSync(join(root, "supabase/migrations", f), "utf8"));
  } catch (e) {
    console.log(`${f}: ${e.message}${e.where ? ` (${e.where.split("\n")[0]})` : ""}${e.position ? ` at ${e.position}` : ""}`);
    process.exit(1);
  }
}
const show = async (q) => { try { console.log(JSON.stringify((await db.query(q)).rows)); } catch (e) { console.log("ERR", e.message); } };
for (const q of process.argv.slice(2)) await show(q);
