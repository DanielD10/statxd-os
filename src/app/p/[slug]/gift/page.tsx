import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { supabasePublic } from "@/lib/supabase/public";

type Front = { name: string; industry: string; phone: string | null; is_demo: boolean };

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const { data } = await supabasePublic().rpc("storefront", { p_slug: slug });
  const f = data as unknown as Front | null;
  return { title: f ? `${f.name}: gift cards` : "Not found", robots: f?.is_demo ? { index: false } : undefined };
}

const AMOUNTS = [25, 50, 100, 150];

/** A gift card, bought online: pick an amount, say who it's for, and pay with a card. */
export default async function Gift({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ e?: string; canceled?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const { data } = await supabasePublic().rpc("storefront", { p_slug: slug });
  const f = data as unknown as Front | null;
  if (!f || !["wellness", "salon", "restaurant"].includes(f.industry)) notFound();

  return (
    <main className="front">
      {f.is_demo ? (
        <p className="notice">
          <strong>A demo business.</strong> Nothing is charged here: the card is made as if you paid. <Link href="/">See all the demos</Link>
        </p>
      ) : null}
      <header className="front-head">
        <h1>{f.name}</h1>
        <p>
          <Link href={`/p/${slug}`}>Book or order</Link>
        </p>
      </header>
      <h2 className="front-ask">A gift card</h2>
      {sp.e ? (
        <p className="pay-note error" role="alert">
          {sp.e.slice(0, 200)}
        </p>
      ) : sp.canceled ? (
        <p className="pay-note">The payment was canceled. Nothing was charged.</p>
      ) : null}
      <form className="form gift-form" method="post" action={`/p/${slug}/gift/buy`}>
        <fieldset className="gift-amounts">
          <legend>Amount</legend>
          {AMOUNTS.map((a, i) => (
            <label key={a} className="gift-amount">
              <input type="radio" name="amount" value={a} defaultChecked={i === 1} />
              <span>${a}</span>
            </label>
          ))}
          <label className="gift-amount other">
            <input type="radio" name="amount" value="other" />
            <span>
              Other: $<input name="other" inputMode="decimal" aria-label="Other amount" placeholder="75" />
            </span>
          </label>
        </fieldset>
        <div className="grid-2">
          <label className="field">
            Who it&rsquo;s for
            <input name="to_name" maxLength={80} placeholder="Their name" />
          </label>
          <label className="field">
            A note
            <input name="message" maxLength={300} placeholder="Happy birthday!" />
          </label>
        </div>
        <p className="small quiet">We send the code to you, to give them however you like.</p>
        <div className="grid-2">
          <label className="field">
            Your first name
            <input name="first_name" required maxLength={60} autoComplete="given-name" />
          </label>
          <label className="field">
            Last name
            <input name="last_name" maxLength={60} autoComplete="family-name" />
          </label>
        </div>
        <div className="grid-2">
          <label className="field">
            Your phone
            <input name="phone" required inputMode="tel" autoComplete="tel" />
          </label>
          <label className="field">
            Email
            <input name="email" type="email" autoComplete="email" />
          </label>
        </div>
        <label className="honey" aria-hidden="true">
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
        <div className="form-foot">
          <button type="submit" className="btn big">
            {f.is_demo ? "Get the gift card" : "Pay with a card"}
          </button>
        </div>
        <p className="small quiet">Gift cards don&rsquo;t expire. They&rsquo;re good for anything {f.name} sells.</p>
      </form>
    </main>
  );
}
