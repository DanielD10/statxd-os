import { build837, type ExportData } from "@/lib/claims/x12";
import { loadWorkspace } from "@/lib/workspace";

/** The batch's 837P file, written when the batch was sent (or now, if it wasn't). */
export async function GET(_req: Request, { params }: { params: Promise<{ ws: string; batch: string }> }) {
  const { ws: slug, batch } = await params;
  const { supabase, ws, role } = await loadWorkspace(slug);
  if (ws.industry !== "clinic" || !["owner", "manager", "billing"].includes(role)) return new Response("Not allowed", { status: 403 });
  const { data: b } = await supabase.from("claim_batches").select("id, number, file").eq("id", batch).eq("workspace_id", ws.id).maybeSingle();
  if (!b) return new Response("Not found", { status: 404 });
  let file = b.file;
  if (!file) {
    const { data, error } = await supabase.rpc("claim_export", { p_batch: b.id });
    if (error || !data) return new Response(error?.message ?? "Couldn't build the file", { status: 500 });
    file = build837(data as unknown as ExportData);
    await supabase.rpc("batch_file", { p_batch: b.id, p_file: file });
  }
  return new Response(file, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="837P-batch-${b.number}.txt"`,
      "cache-control": "no-store",
    },
  });
}
