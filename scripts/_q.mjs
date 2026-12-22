import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
const root = new URL("..", import.meta.url).pathname;
const db = new PGlite({ extensions: { pgcrypto, btree_gist } });
const test = readFileSync(join(root, "tests/db.test.ts"), "utf8");
const start = test.indexOf("const SUPABASE = `") + 18;
await db.exec(test.slice(start, test.indexOf("`;", start)));
const dir = join(root, "supabase/migrations");
for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(join(dir, f), "utf8"));
const sqls = readFileSync(process.argv[2], "utf8").split(/;\s*\n---\s*\n/);
for (const s of sqls) {
  if (!s.trim()) continue;
  try {
    const r = await db.query(s);
    console.log("--", s.trim().split("\n")[0].slice(0, 100));
    console.table(r.rows.slice(0, 60));
  } catch (e) { console.log("ERR", s.slice(0, 80), e.message, e.where ?? ""); }
}
