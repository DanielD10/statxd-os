"use server";

import { digits, done, maybe, must, text } from "@/lib/actions";
import { run } from "@/lib/act/run";
import { customFields } from "@/lib/custom";
import { readCustom } from "@/lib/oil";
import type { Ctx } from "@/lib/workspace";

/** The business's own fields, when the form carried them. */
const own = async (ctx: Ctx, fd: FormData, entity: string) => (fd.has("has_custom") ? { custom: readCustom(fd, await customFields(ctx, entity)) } : {});

function fields(fd: FormData) {
  const lang = text(fd, "lang") === "es" ? "es" : "en";
  return {
    first_name: text(fd, "first_name"),
    last_name: text(fd, "last_name"),
    phone: digits(maybe(fd, "phone")),
    email: maybe(fd, "email")?.toLowerCase() ?? null,
    dob: maybe(fd, "dob"),
    address: maybe(fd, "address"),
    lang,
    notes: text(fd, "notes"),
    // Clinic billing fields, only when the form has them.
    ...(fd.has("zip")
      ? {
          city: maybe(fd, "city"),
          state: maybe(fd, "state")?.toUpperCase() ?? null,
          zip: maybe(fd, "zip"),
          sex: maybe(fd, "sex"),
          prior_visit_on: maybe(fd, "prior_visit_on"),
        }
      : {}),
  };
}

export async function addPerson(slug: string, fd: FormData) {
  return run(slug, async (ctx) => {
    const { supabase, ws, base, words } = ctx;
    const f = fields(fd);
    if (!f.first_name) throw new Error("A first name is needed.");
    const row = must(await supabase.from("contacts").insert({ workspace_id: ws.id, ...f, ...(await own(ctx, fd, "contacts")) }).select("id").single());
    return done(`Added. Opening the ${words.person} record.`, `${base}/people/${row.id}`);
  });
}

export async function savePerson(slug: string, id: string, fd: FormData) {
  return run(slug, async (ctx) => {
    const f = fields(fd);
    if (!f.first_name) throw new Error("A first name is needed.");
    must(await ctx.supabase.from("contacts").update({ ...f, ...(await own(ctx, fd, "contacts")) }).eq("id", id));
    return "Saved.";
  });
}

export async function archivePerson(slug: string, id: string, archived: boolean) {
  return run(slug, async ({ supabase, base }) => {
    must(await supabase.from("contacts").update({ archived }).eq("id", id));
    return archived ? done("Archived.", `${base}/people`) : "Back on the list.";
  });
}

export async function sendMessage(slug: string, contactId: string, fd: FormData) {
  return run(slug, async ({ supabase, ws }) => {
    const body = text(fd, "body");
    if (!body) throw new Error("Write a message first.");
    must(await supabase.from("messages").insert({ workspace_id: ws.id, contact_id: contactId, direction: "out", body, by_aide: false }));
    return "Logged. (Texting goes live once a phone number is connected.)";
  });
}
