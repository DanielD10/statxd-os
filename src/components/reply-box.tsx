"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Writing, WritingArea, type WritingSetup } from "@/components/writing";
import { draftReply, sendReply } from "@/lib/act/aide";

/** Reply to a conversation: write it, or let AIDE draft it and change what you like before it goes. */
export function ReplyBox({
  slug,
  contactId,
  canEmail,
  ready,
  writing,
  purpose = "reply",
  placeholder = "Write a reply",
}: {
  slug: string;
  contactId: string;
  canEmail: boolean;
  ready: boolean;
  writing: WritingSetup;
  /** On a collections account, AIDE drafts a note about the balance. */
  purpose?: "reply" | "collections";
  placeholder?: string;
}) {
  const [body, setBody] = useState("");
  const [channel, setChannel] = useState<"sms" | "email">("sms");
  const [note, setNote] = useState<{ ok?: string; error?: string } | null>(null);
  const [drafting, startDraft] = useTransition();
  const [sending, startSend] = useTransition();
  const router = useRouter();

  return (
    <form
      className="reply"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("body", body);
        fd.set("channel", channel);
        startSend(async () => {
          const r = await sendReply(slug, contactId, fd);
          setNote(r ? { ok: r.ok, error: r.error } : null);
          if (r?.ok) {
            setBody("");
            router.refresh();
          }
        });
      }}
    >
      <Writing setup={writing} kind="message">
        <WritingArea name="body" label="Reply" hideLabel value={body} onChange={setBody} rows={3} maxLength={1600} placeholder={placeholder} />
      </Writing>
      <div className="reply-foot">
        <button
          type="button"
          className="btn ghost small"
          disabled={!ready || drafting}
          title={ready ? undefined : "AIDE turns on once the server has its key"}
          onClick={() =>
            startDraft(async () => {
              setNote(null);
              const r = await draftReply(slug, contactId, purpose);
              if (r.draft) setBody(r.draft);
              else setNote({ error: r.error });
            })
          }
        >
          {drafting ? "Drafting…" : body ? "Draft again with AIDE" : "Draft with AIDE"}
        </button>
        <span className="reply-send">
          {canEmail ? (
            <select value={channel} onChange={(e) => setChannel(e.target.value as "sms" | "email")} aria-label="Send as">
              <option value="sms">Text</option>
              <option value="email">Email</option>
            </select>
          ) : null}
          <button type="submit" className="btn small" disabled={sending || !body.trim()}>
            {sending ? "Sending…" : "Send"}
          </button>
        </span>
      </div>
      {note ? (
        <p className={`status ${note.error ? "error" : "ok"}`} role={note.error ? "alert" : "status"}>
          {note.error ?? note.ok}
        </p>
      ) : null}
    </form>
  );
}
