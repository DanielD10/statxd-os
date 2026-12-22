import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { clock, minutesIn, nowMs, phone as formatPhone, todayIn } from "@/lib/format";
import type { Industry } from "@/lib/industry";
import { supabasePublic } from "@/lib/supabase/public";
import { Booking } from "./booking";
import { EstimateRequest } from "./estimate";
import { OrderAhead } from "./order";

type Front = {
  name: string;
  industry: Industry;
  phone: string | null;
  address: string | null;
  timezone: string;
  hours: ([number, number] | null)[];
  is_demo: boolean;
  tax_rate: number;
  books: boolean;
  services: { id: string; name: string; category: string; minutes: number; price: number }[];
  menu: { id: string; name: string; category: string; price: number }[];
  job_kinds: string[];
};

const load = cache(async (slug: string) => {
  const { data } = await supabasePublic().rpc("storefront", { p_slug: slug });
  return data as unknown as Front | null;
});

const ASK: Record<Industry, string> = {
  clinic: "Book a visit",
  wellness: "Book a session",
  salon: "Book an appointment",
  auto: "Book a service appointment",
  restaurant: "Order ahead for pickup",
  contractor: "Ask for a free estimate",
  home_services: "Ask for a service call",
  retail: "Visit the shop",
  oil_gas: "Call for a rig or a truck",
};

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const f = await load(slug);
  return { title: f ? `${f.name}: ${ASK[f.industry].toLowerCase()}` : "Not found", robots: f?.is_demo ? { index: false } : undefined };
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default async function Storefront({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const f = await load(slug);
  if (!f) notFound();
  const now = nowMs();
  const today = todayIn(f.timezone, new Date(now));
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const h = f.hours[dow];
  const minute = minutesIn(new Date(now), f.timezone);
  const openNow = Boolean(h && minute >= h[0] && minute < h[1]);

  return (
    <main className="front">
      {f.is_demo ? (
        <p className="notice">
          <strong>A demo business.</strong> What you book or order here lands in its demo workspace, where you can see it arrive. <Link href="/">See all the demos</Link>
        </p>
      ) : null}
      <header className="front-head">
        <h1>{f.name}</h1>
        <p>
          {f.address ? <span>{f.address}</span> : null}
          {f.phone ? <a href={`tel:${f.phone}`}>{formatPhone(f.phone)}</a> : null}
          <span>{h ? `${openNow ? "Open now" : "Today"}, ${clock(h[0])} to ${clock(h[1])}` : "Closed today"}</span>
        </p>
      </header>

      <h2 className="front-ask">{ASK[f.industry]}</h2>
      {f.books && f.services.length ? (
        <Booking slug={slug} services={f.services} hours={f.hours} today={today} tz={f.timezone} clinic={f.industry === "clinic"} phone={f.phone} />
      ) : f.industry === "restaurant" && f.menu.length ? (
        <OrderAhead slug={slug} menu={f.menu} taxRate={Number(f.tax_rate)} hours={f.hours} tz={f.timezone} openNow={openNow} phone={f.phone} nowMs={now} />
      ) : f.industry === "contractor" || f.industry === "home_services" ? (
        <EstimateRequest slug={slug} kinds={f.job_kinds} phone={f.phone} service={f.industry === "home_services"} />
      ) : (
        <p className="front-closed">
          {f.industry === "retail" ? "Come see us during the hours below." : "Online booking isn\u2019t open yet."} {f.phone ? `Call ${formatPhone(f.phone)}.` : ""}
        </p>
      )}

      {["wellness", "salon", "restaurant"].includes(f.industry) ? (
        <p className="front-gift">
          <Link href={`/p/${slug}/gift`}>Buy a gift card</Link>
        </p>
      ) : null}

      <footer className="front-foot">
        <dl className="front-hours">
          {DAYS.map((d, i) => (
            <div key={d} className={i === dow ? "today" : undefined}>
              <dt>{d}</dt>
              <dd>{f.hours[i] ? `${clock(f.hours[i]![0])} to ${clock(f.hours[i]![1])}` : "Closed"}</dd>
            </div>
          ))}
        </dl>
        <p className="small quiet">Runs on StatXD</p>
      </footer>
    </main>
  );
}
