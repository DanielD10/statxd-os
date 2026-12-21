"use server";

import { maybe, maybeNumber, must, text } from "@/lib/actions";
import { LEADS, run } from "@/lib/act/run";

const COLORS = ["#72bbff", "#63d6a3", "#f1b552", "#c79bf2", "#f28b82", "#7fd1d8", "#b5c35e"];

export async function addStaff(slug: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const { count } = await supabase.from("staff").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id);
      const row = must(
        await supabase
          .from("staff")
          .insert({
            workspace_id: ws.id,
            name: text(fd, "name"),
            title: text(fd, "title"),
            phone: maybe(fd, "phone")?.replace(/\D/g, "") || null,
            bookable: fd.get("bookable") === "on",
            color: COLORS[(count ?? 0) % COLORS.length],
          })
          .select("id")
          .single(),
      );
      const rate = maybeNumber(fd, "rate");
      if (rate != null) must(await supabase.from("staff_pay").insert({ staff_id: row.id, workspace_id: ws.id, pay_type: (text(fd, "pay_type") || "hourly") as "hourly", rate }));
      return `Added ${text(fd, "name")}.`;
    },
    LEADS,
  );
}

export async function toggleStaff(slug: string, id: string, field: "bookable" | "active", value: boolean) {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.from("staff").update(field === "bookable" ? { bookable: value } : { active: value }).eq("id", id));
      return field === "bookable" ? (value ? "Now taking bookings." : "No longer taking bookings.") : value ? "Back on the team." : "Marked as gone.";
    },
    LEADS,
  );
}

export async function setPay(slug: string, staffId: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const rate = maybeNumber(fd, "rate") ?? 0;
      const pay_type = (text(fd, "pay_type") || "hourly") as "hourly" | "salary" | "commission";
      must(await supabase.from("staff_pay").upsert({ staff_id: staffId, workspace_id: ws.id, pay_type, rate }));
      return "Pay saved.";
    },
    LEADS,
  );
}

export async function clockIn(slug: string, staffId: string) {
  return run(slug, async ({ supabase, ws }) => {
    const open = must(await supabase.from("time_entries").select("id").eq("staff_id", staffId).is("clock_out", null).limit(1));
    if (open.length) throw new Error("Already clocked in.");
    must(await supabase.from("time_entries").insert({ workspace_id: ws.id, staff_id: staffId, clock_in: new Date().toISOString() }));
    return "Clocked in.";
  });
}

export async function clockOut(slug: string, entryId: string) {
  return run(slug, async ({ supabase }) => {
    must(await supabase.from("time_entries").update({ clock_out: new Date().toISOString() }).eq("id", entryId));
    return "Clocked out.";
  });
}

export async function requestTimeOff(slug: string, fd: FormData) {
  return run(slug, async ({ supabase, ws }) => {
    const starts = text(fd, "starts_on");
    const ends = text(fd, "ends_on") || starts;
    if (ends < starts) throw new Error("The last day comes before the first.");
    must(
      await supabase.from("time_off").insert({
        workspace_id: ws.id,
        staff_id: text(fd, "staff_id"),
        kind: (text(fd, "kind") || "vacation") as "vacation",
        starts_on: starts,
        ends_on: ends,
        note: text(fd, "note"),
      }),
    );
    return "Requested. A manager approves it here.";
  });
}

export async function decideTimeOff(slug: string, id: string, status: "approved" | "denied") {
  return run(
    slug,
    async ({ supabase }) => {
      must(await supabase.from("time_off").update({ status }).eq("id", id));
      return status === "approved" ? "Approved." : "Denied.";
    },
    LEADS,
  );
}
