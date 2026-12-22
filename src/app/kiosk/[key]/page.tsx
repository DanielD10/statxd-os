import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { Kiosk } from "@/components/kiosk";
import { supabasePublic } from "@/lib/supabase/public";

export const metadata: Metadata = { title: "Check in", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const viewport: Viewport = { themeColor: "#1c2633", width: "device-width", initialScale: 1, maximumScale: 1 };
export const dynamic = "force-dynamic";

/** The tablet by the door. Its link is its key; anyone at the door can check themselves in, and that's all. */
export default async function KioskPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const { data } = await supabasePublic().rpc("kiosk_view", { p_key: key });
  const v = data as unknown as { business: string; label: string; demo: boolean; phone: string | null; sample: string | null } | null;
  if (!v) notFound();
  return <Kiosk k={key} business={v.business} sample={v.demo ? v.sample : null} />;
}
