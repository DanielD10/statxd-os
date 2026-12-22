import type { Metadata } from "next";
import Link from "next/link";
import { addPerson } from "@/lib/act/people";
import { ActionForm, Submit } from "@/components/forms";
import { PersonFields } from "@/components/person-fields";
import { age, fullName, phone, plural } from "@/lib/format";
import { loadWorkspace } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

export const metadata: Metadata = { title: "People" };

export default async function People({ params, searchParams }: { params: Promise<{ ws: string }>; searchParams: Promise<{ q?: string; archived?: string }> }) {
  const { ws: slug } = await params;
  const { q = "", archived } = await searchParams;
  const ctx = await loadWorkspace(slug);
  const { supabase, ws, base, words, today } = ctx;
  const withDob = ws.industry === "clinic" || ws.industry === "wellness";

  let query = supabase
    .from("contacts")
    .select("id, first_name, last_name, phone, email, dob, lang, tags, created_at")
    .eq("workspace_id", ws.id)
    .eq("archived", archived === "1")
    .order("first_name")
    .order("last_name")
    .limit(500);
  const term = q.trim().replace(/[%,()*"\\]/g, " ").replace(/\s+/g, " ").trim();
  if (term) {
    const d = term.replace(/\D/g, "");
    const parts = [`first_name.ilike.%${term}%`, `last_name.ilike.%${term}%`, `email.ilike.%${term}%`];
    const [first, ...rest] = term.split(/\s+/);
    if (rest.length) parts.push(`and(first_name.ilike.%${first}%,last_name.ilike.%${rest.join(" ")}%)`);
    if (d.length >= 3) parts.push(`phone.like.%${d}%`);
    query = query.or(parts.join(","));
  }
  const { data: people } = await query;
  const list = people ?? [];

  const writing = await writingSetup(ctx, []);
  return (
    <>
      <div className="head">
        <div>
          <h1>{words.people}</h1>
          <p className="lede">{term ? `${plural(list.length, "match", "matches")} for “${term}”.` : `${plural(list.length, words.person)}${archived === "1" ? " archived" : ""}.`}</p>
        </div>
        <form className="inline" role="search" action={`${base}/people`}>
          <label className="field" style={{ minWidth: 260 }}>
            <span className="sr-only">Search</span>
            <input name="q" type="search" defaultValue={q} placeholder="Name, phone or email" />
          </label>
          <button className="btn ghost">Search</button>
          <Link className="btn ghost" href={`${base}/forms`}>
            Forms sent
          </Link>
        </form>
      </div>

      <div className="cols">
        <div className="table-wrap">
          <table className="ledger">
            <thead>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th>Email</th>
                {withDob ? <th className="num">Age</th> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link href={`${base}/people/${p.id}`}>{fullName(p)}</Link>
                    {p.lang === "es" ? (
                      <span className="tag" style={{ marginLeft: 8 }}>
                        Spanish
                      </span>
                    ) : null}
                  </td>
                  <td className="num" style={{ textAlign: "left" }}>
                    {phone(p.phone)}
                  </td>
                  <td>{p.email}</td>
                  {withDob ? <td className="num">{age(p.dob, today) ?? ""}</td> : null}
                </tr>
              ))}
              {!list.length ? (
                <tr>
                  <td colSpan={4} className="quiet">
                    {term ? "Nobody by that name, number or email. Check the spelling, or add them." : `No ${words.people.toLowerCase()} yet. Add the first one.`}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
          <p className="small" style={{ marginTop: 14 }}>
            {archived === "1" ? <Link href={`${base}/people`}>Back to the main list</Link> : <Link href={`${base}/people?archived=1`}>See archived {words.people.toLowerCase()}</Link>}
          </p>
        </div>

        <aside>
          <section className="section">
            <div className="section-head">
              <h2>Add a {words.person}</h2>
            </div>
            <ActionForm action={addPerson.bind(null, slug)}>
              <PersonFields dob={withDob} billing={ws.industry === "clinic"} writing={writing} />
              <div className="form-foot">
                <Submit busy="Adding…">Add {words.person}</Submit>
              </div>
            </ActionForm>
          </section>
        </aside>
      </div>
    </>
  );
}
