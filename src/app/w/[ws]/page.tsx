import type { Metadata } from "next";
import { loadWorkspace } from "@/lib/workspace";
import { TodayClinic } from "./_today/clinic";
import { TodayContractor } from "./_today/contractor";
import { TodayGeneral } from "./_today/general";
import { TodayOil } from "./_today/oil";
import { TodayRestaurant } from "./_today/restaurant";
import { TodayWellness } from "./_today/wellness";

export const metadata: Metadata = { title: "Today" };

export default async function Today({ params }: { params: Promise<{ ws: string }> }) {
  const { ws: slug } = await params;
  const ctx = await loadWorkspace(slug);
  switch (ctx.ws.industry) {
    case "clinic":
      return <TodayClinic ctx={ctx} />;
    case "restaurant":
      return <TodayRestaurant ctx={ctx} />;
    case "contractor":
    case "auto":
    case "home_services":
      return <TodayContractor ctx={ctx} />;
    case "wellness":
      return <TodayWellness ctx={ctx} />;
    case "oil_gas":
      return <TodayOil ctx={ctx} />;
    default:
      return <TodayGeneral ctx={ctx} />;
  }
}
