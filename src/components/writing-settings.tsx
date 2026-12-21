import { deleteSnippet, removeWord, saveSnippet } from "@/lib/act/writing";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { Writing, WritingArea } from "@/components/writing";
import type { Ctx } from "@/lib/workspace";
import { writingSetup } from "@/lib/writing/setup";

/** Settings: note shortcuts everyone can use, and the words this business taught its spelling check. */
export async function WritingSettings({ ctx }: { ctx: Ctx }) {
  const { supabase, ws, user, role } = ctx;
  const slug = ws.slug;
  const lead = role === "owner" || role === "manager";
  const [{ data: snippets }, { data: words }, writing] = await Promise.all([
    supabase.from("snippets").select("id, trigger, title, body, created_by").eq("workspace_id", ws.id).order("trigger"),
    supabase.from("dictionary_words").select("word").eq("workspace_id", ws.id).order("word").limit(500),
    writingSetup(ctx),
  ]);

  return (
    <section className="section">
      <div className="section-head">
        <h2>Notes and writing</h2>
        <span className="aside">Shortcuts and your own dictionary, for every note and message here</span>
      </div>
      <p className="small quiet" style={{ marginTop: 0 }}>
        Type a period, the shortcut and a space in any note, like <b>.{snippets?.[0]?.trigger ?? "pe"}</b>, and it turns into the full text. Put ___ where something gets filled in: the cursor lands there, and Tab jumps to the next one. The spelling check runs on this device, so what you write isn&rsquo;t sent anywhere to be checked.
      </p>
      {snippets?.length ? (
        <ul className="lines">
          {snippets.map((s) => (
            <li key={s.id}>
              <span>
                <b>.{s.trigger}</b> {s.title}
                <span className="sub">{s.body.length > 140 ? `${s.body.slice(0, 140)}…` : s.body}</span>
              </span>
              {lead || s.created_by === user.id ? (
                <span className="end">
                  <ActionButton action={deleteSnippet.bind(null, slug, s.id)} className="linkish small" confirm={`Delete .${s.trigger}?`}>
                    Delete
                  </ActionButton>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">No shortcuts yet. Make one for the exam you write every day, or the report you type after every job.</p>
      )}
      <details className="fold">
        <summary>Add a shortcut</summary>
        <ActionForm action={saveSnippet.bind(null, slug)}>
          <div className="grid-2">
            <label className="field">
              Shortcut
              <input name="trigger" required maxLength={21} pattern="\.?[a-zA-Z0-9]{1,20}" placeholder="pe" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
              <span className="hint">One word, letters and numbers. Saving one that exists replaces it.</span>
            </label>
            <label className="field">
              What it&rsquo;s for
              <input name="title" maxLength={60} placeholder="Normal exam" />
            </label>
          </div>
          <Writing setup={writing}>
            <WritingArea name="body" label="It turns into" rows={4} maxLength={4000} required />
          </Writing>
          <div className="form-foot">
            <Submit className="btn ghost">Save shortcut</Submit>
          </div>
        </ActionForm>
      </details>
      <h3 className="small-head">Your dictionary</h3>
      {words?.length ? (
        <ul className="word-list">
          {words.map((w) => (
            <li key={w.word}>
              {w.word}
              {lead ? (
                <ActionButton action={removeWord.bind(null, slug, w.word)} className="linkish small" busy="…">
                  <span aria-hidden="true">×</span>
                  <span className="sr-only">Remove {w.word}</span>
                </ActionButton>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Empty so far. When the check flags a word you use (a name, a part, a medicine), choose Add to dictionary and it stops flagging it for everyone here.</p>
      )}
    </section>
  );
}
