import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RefreshAt } from "@/components/refresh-at";
import { money } from "@/lib/format";
import { supabasePublic } from "@/lib/supabase/public";

export const metadata: Metadata = { title: "Your gift card", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

type Bought = { business: string; amount: number; to_name: string; status: string; demo: boolean; code: string | null; balance: number };

/** After paying: the code, as soon as the payment has landed. */
export default async function GiftDone({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ c?: string; k?: string }> }) {
  const { slug } = await params;
  const { c, k } = await searchParams;
  if (!c || !k || !/^[0-9a-f-]{36}$/i.test(c)) notFound();
  const { data } = await supabasePublic().rpc("gift_card_bought", { p_card: c, p_key: k });
  const g = data as unknown as Bought | null;
  if (!g) notFound();
  return (
    <main className="front">
      <header className="front-head">
        <h1>{g.business}</h1>
        <p>
          <Link href={`/p/${slug}`}>Book or order</Link>
        </p>
      </header>
      {g.code ? (
        <section className="gift-done">
          <p className="pay-hi">
            Your {money(g.amount)} gift card{g.to_name ? ` for ${g.to_name}` : ""} is ready.
          </p>
          <p className="gift-code">{g.code}</p>
          <p>Give them this code. They say it at the counter, or read it out when they pay. {g.demo ? "" : "We also texted it to you."}</p>
        </section>
      ) : (
        <>
          <p className="pay-note">Your payment is going through. The code shows here in a moment.</p>
          <RefreshAt every={4} />
        </>
      )}
    </main>
  );
}
