import "server-only";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { done, fail, type Result } from "@/lib/actions";
import type { Role } from "@/lib/industry";
import { loadWorkspace, type Ctx } from "@/lib/workspace";

/**
 * Every server action goes through here: it re-checks who's signed in and
 * their role in this workspace, runs the change (under row-level security,
 * so the database has the last word), and refreshes the workspace's pages.
 */
export async function run(slug: string, fn: (ctx: Ctx) => Promise<Result | string>, roles?: Role[]): Promise<Result> {
  try {
    const ctx = await loadWorkspace(slug);
    if (roles && !roles.includes(ctx.role)) throw new Error("Your role can't do that here.");
    const r = await fn(ctx);
    revalidatePath(`/w/${slug}`, "layout");
    return typeof r === "string" ? done(r) : r;
  } catch (e) {
    unstable_rethrow(e);
    return fail(e);
  }
}

export const MONEY: Role[] = ["owner", "manager", "billing", "front_desk"];
export const LEADS: Role[] = ["owner", "manager"];
