import type { CustomField } from "@/lib/oil";
import type { Ctx } from "@/lib/workspace";

/** A business's own fields for one kind of record, in the order it set. */
export async function customFields(ctx: Pick<Ctx, "supabase" | "ws">, entity: string): Promise<CustomField[]> {
  const { data } = await ctx.supabase
    .from("custom_fields")
    .select("id, entity, key, label, kind, unit, options")
    .eq("workspace_id", ctx.ws.id)
    .eq("entity", entity)
    .eq("active", true)
    .order("position");
  return (data ?? []) as CustomField[];
}
