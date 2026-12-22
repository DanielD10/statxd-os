import { currentCycle, prFile, prProblems } from "@/lib/rrc";
import { loadWorkspace } from "@/lib/workspace";
import { loadPr } from "../load";

/** The month's Form PR as the RRC's EDI upload file, once every lease balances. */
export async function GET(req: Request, { params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  if (!["owner", "manager", "billing"].includes(ctx.role)) return new Response("Not allowed", { status: 403 });
  const cycle = new URL(req.url).searchParams.get("cycle") ?? "";
  if (!/^\d{4}-\d{2}$/.test(cycle)) return new Response("Pick a month.", { status: 400 });
  const { reports, settings } = await loadPr(ctx, cycle);
  const problems = prProblems(settings, reports);
  if (problems.length || !settings) return new Response(`Fix these first:\n${problems.join("\n")}\n`, { status: 422, headers: { "content-type": "text/plain; charset=utf-8" } });
  const body = prFile(settings, reports, cycle, cycle === currentCycle(ctx.today));
  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": `attachment; filename="PR-${settings.rrc_operator}-${cycle.replace("-", "")}.txt"`,
      "cache-control": "no-store",
    },
  });
}
