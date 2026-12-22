import { ENTITY, type Entity } from "@/lib/import/fields";
import type { Mapping } from "@/lib/import/map";
import { date, dateOrder, dateTime, email, lang, minutes, money, number, phone10, time, type DateOrder } from "@/lib/import/values";

/** error: kept out, fix it. skip: kept out on purpose (nothing owed, say). warn: brought in with a value left off. */
export type Problem = { level: "error" | "warn" | "skip"; message: string };
export type Prepared = { row: number; values: Record<string, string>; problems: Problem[] };

/** Texting numbers first: mobile and cell beat main, main beats home and work. */
function phoneRank(header: string): number {
  const h = header.toLowerCase();
  if (/mobile|cell|sms|text/.test(h)) return 0;
  if (/main|primary/.test(h)) return 1;
  if (/home/.test(h)) return 2;
  if (/work|office|business/.test(h)) return 3;
  return 1;
}

/**
 * Every row read into the values the database takes, with what's wrong:
 * errors keep a row out, warnings let it in with that value left off.
 */
export function prepare(entity: Entity, headers: string[], rows: string[][], map: Mapping, tz: string, now = new Date()): Prepared[] {
  const info = ENTITY[entity];
  const cols = (key: string) => {
    const idx = map.flatMap((k, i) => (k === key ? [i] : []));
    return key === "phone" ? idx.sort((a, b) => phoneRank(headers[a]) - phoneRank(headers[b])) : idx;
  };
  const byKey = Object.fromEntries(info.fields.map((f) => [f.key, cols(f.key)]));
  const orders: Record<string, DateOrder> = {};
  for (const f of info.fields)
    if ((f.kind === "date" || f.kind === "datetime") && byKey[f.key].length) orders[f.key] = dateOrder(rows.slice(0, 500).map((r) => r[byKey[f.key][0]] ?? ""));

  return rows.map((r, i) => {
    const problems: Problem[] = [];
    const values: Record<string, string> = {};
    const raw = (key: string) => byKey[key]?.map((c) => r[c] ?? "").filter((v) => v.trim()) ?? [];
    const first = (key: string) => raw(key)[0] ?? "";
    const warn = (message: string) => problems.push({ level: "warn", message });
    const error = (message: string) => problems.push({ level: "error", message });

    for (const f of info.fields) {
      const vals = raw(f.key);
      if (!vals.length) continue;
      switch (f.kind) {
        case "phone": {
          const ok = vals.map(phone10).find(Boolean);
          if (ok) values[f.key] = ok;
          else warn(`Phone “${vals[0]}” left off: it needs 10 digits`);
          break;
        }
        case "email": {
          // Some exports put several addresses in one cell.
          const ok = vals.flatMap((v) => v.split(/[;,\s]+/)).map(email).find(Boolean);
          if (ok) values[f.key] = ok;
          else warn(`Email “${vals[0]}” left off: it doesn't look like an address`);
          break;
        }
        case "date": {
          const d = date(vals[0], orders[f.key], { birthday: f.key === "dob", now });
          if (d) values[f.key] = d;
          else if (f.key === "dob") warn(`Birthday “${vals[0]}” left off: it couldn't be read as a date`);
          else warn(`${f.label} “${vals[0]}” couldn't be read, so it was left off`);
          break;
        }
        case "datetime": {
          const dt = dateTime(vals[0], orders[f.key], tz, now);
          if (dt.date) values[f.key] = dt.date;
          if (dt.time && !first("time")) values.time = dt.time;
          if (!dt.date) error(`${f.label} “${vals[0]}” couldn't be read as a date`);
          break;
        }
        case "time": {
          const t = time(vals[0]) ?? dateTime(vals[0], "mdy", tz, now).time;
          if (t) values[f.key] = t;
          else warn(`Time “${vals[0]}” couldn't be read, so it starts at 9:00 AM`);
          break;
        }
        case "money": {
          const n = money(vals[0]);
          if (n == null) warn(`${f.label} “${vals[0]}” isn't a number, so it was left off`);
          else values[f.key] = String(n);
          break;
        }
        case "number": {
          const n = number(vals[0]);
          if (n == null) warn(`${f.label} “${vals[0]}” isn't a number, so it was left off`);
          else values[f.key] = String(n);
          break;
        }
        case "minutes": {
          const n = minutes(vals[0]);
          if (n == null || n < 5 || n > 600) warn(`Length “${vals[0]}” couldn't be used, so the service's usual length is used`);
          else values[f.key] = String(n);
          break;
        }
        case "lang": {
          const l = lang(vals[0]);
          if (l) values[f.key] = l;
          break;
        }
        case "tags":
          values[f.key] = vals.flatMap((v) => v.split(/[,;|]/)).map((t) => t.trim()).filter(Boolean).slice(0, 12).join(",");
          break;
        default:
          values[f.key] = f.key === "notes" ? vals.join("\n") : vals.join(", ");
      }
    }

    // A street address with its city, state and ZIP, as one line.
    if (values.address || values.city || values.state || values.zip) {
      const tail = [values.city, [values.state, values.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
      values.address = [values.address, tail].filter(Boolean).join(", ").slice(0, 200);
      delete values.city;
      delete values.state;
      delete values.zip;
    }

    // Names: first and last when there are both, the full name split when there's only that.
    if (entity === "staff") {
      if (!values.name && (values.first_name || values.last_name)) values.name = [values.first_name, values.last_name].filter(Boolean).join(" ");
      delete values.first_name;
      delete values.last_name;
    } else if (entity !== "items") {
      if (!values.first_name && values.name) {
        let full = values.name.trim();
        // "Garza, Maria" is last-name-first.
        const comma = full.match(/^([^,]+),\s*(.+)$/);
        if (comma) full = `${comma[2]} ${comma[1]}`;
        const parts = full.split(/\s+/);
        values.first_name = parts[0];
        values.last_name = parts.slice(1).join(" ");
      }
      delete values.name;
      // Only a last name ("Tran"): it becomes the name rather than losing the person.
      if (!values.first_name && values.last_name) {
        values.first_name = values.last_name;
        values.last_name = "";
        warn("Only a last name, so that's used as the name");
      }
      if (values.first_name) values.first_name = values.first_name.slice(0, 60);
      if (values.last_name) values.last_name = values.last_name.slice(0, 60);
    }

    switch (entity) {
      case "people":
      case "staff":
        if (!(values.first_name || values.name)) error("No name");
        break;
      case "items":
        if (!values.name) error("No name");
        break;
      case "balances": {
        if (!(values.first_name || values.phone || values.email)) error("No name, phone or email to tell who owes it");
        const amt = Number(values.amount ?? "");
        if (!values.amount) {
          if (!problems.some((p) => p.message.startsWith("Amount"))) error("No amount owed");
          else problems.forEach((p) => p.message.startsWith("Amount") && (p.level = "error"));
        } else if (amt === 0) problems.push({ level: "skip", message: "Nothing owed" });
        else if (!(amt > 0)) problems.push({ level: "skip", message: "A credit, not a balance: credits aren't brought over" });
        break;
      }
      case "appointments":
        if (!(values.first_name || values.phone || values.email)) error("No name, phone or email to tell who it's for");
        if (!values.date && !problems.some((p) => p.level === "error")) error("No date");
        break;
    }
    return { row: i + 1, values, problems };
  });
}

export const goesIn = (p: Prepared) => !p.problems.some((x) => x.level !== "warn");
