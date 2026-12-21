"use server";

import { done, maybe, must, shareable, text } from "@/lib/actions";
import type { Enum, Json } from "@/lib/database.types";
import { origin } from "@/app/actions/auth";
import { LEADS, run } from "@/lib/act/run";

const toMinutes = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return Number.isFinite(h) ? h * 60 + (m || 0) : null;
};

export async function saveBusiness(slug: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const hours = Array.from({ length: 7 }, (_, d) => {
        if (fd.get(`closed_${d}`) === "on") return null;
        const open = toMinutes(text(fd, `open_${d}`));
        const close = toMinutes(text(fd, `close_${d}`));
        if (open == null || close == null) return null;
        if (close <= open) throw new Error("A closing time comes before its opening time.");
        return [open, close];
      });
      const rate = Number(text(fd, "tax_rate"));
      if (!Number.isFinite(rate) || rate < 0 || rate > 20) throw new Error("Sales tax should be a percent between 0 and 20.");
      const patch: { phone: string | null; address: string | null; timezone: string; tax_rate: number; hours: Json; name?: string } = {
        phone: maybe(fd, "phone")?.replace(/\D/g, "") || null,
        address: maybe(fd, "address"),
        timezone: text(fd, "timezone") || ws.timezone,
        tax_rate: Math.round(rate * 100) / 10000,
        hours,
      };
      if (!ws.is_demo) patch.name = text(fd, "name");
      must(await supabase.from("workspaces").update(patch).eq("id", ws.id));
      return "Saved.";
    },
    LEADS,
  );
}

export async function invite(slug: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      const token = must(await supabase.rpc("create_invite", { p_ws: ws.id, p_email: text(fd, "email"), p_role: text(fd, "role") as Enum<"member_role"> }));
      return shareable(`Send this link to ${text(fd, "email")}. It works once, for 7 days, and it won't be shown again.`, `${await origin()}/invite/${token}`);
    },
    LEADS,
  );
}

export async function setRole(slug: string, userId: string, fd: FormData) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.from("members").update({ role: text(fd, "role") as Enum<"member_role"> }).eq("workspace_id", ws.id).eq("user_id", userId));
      return "Role changed.";
    },
    ["owner"],
  );
}

export async function removeMember(slug: string, userId: string) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.from("members").delete().eq("workspace_id", ws.id).eq("user_id", userId));
      return "Removed. Their login no longer opens this business.";
    },
    ["owner"],
  );
}

export async function tick(slug: string, key: string, value: boolean) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.rpc("set_compliance", { p_ws: ws.id, p_key: key, p_done: value }));
      return value ? "Marked done." : "Unmarked.";
    },
    ["owner"],
  );
}

export async function enablePatientData(slug: string) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.from("workspaces").update({ phi_enabled: true }).eq("id", ws.id));
      return done("Real patient information can go in now.");
    },
    ["owner"],
  );
}

/** The public page: on or off. */
export async function setPublicPage(slug: string, on: boolean) {
  return run(
    slug,
    async ({ supabase, ws }) => {
      must(await supabase.from("workspaces").update({ public_page: on }).eq("id", ws.id));
      return on ? "Your public page is on." : "Your public page is off.";
    },
    LEADS,
  );
}
