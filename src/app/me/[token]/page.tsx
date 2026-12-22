import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { cancelFromPortal, leavePortal, messageFromPortal, unlockPortal } from "@/lib/act/sign";
import { cardName } from "@/lib/card-text";
import { REQUEST_STATUS } from "@/lib/forms";
import { dateYear, money, phone as formatPhone, shortDate, time } from "@/lib/format";
import { loadPortal, portalCheckin, portalPhotos, portalVideos, type PortalGate, type PortalPhoto, type PortalView } from "@/lib/portal";

// The link is the key to the page: it isn't indexed, and it isn't passed on to the sites it links to.
export const metadata: Metadata = { title: "Your page", robots: { index: false, follow: false }, referrer: "no-referrer" };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export default async function Me({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ cancelled?: string }> }) {
  const { token } = await params;
  const { cancelled } = await searchParams;
  const v = await loadPortal(token);
  if (!v) notFound();
  if (!("upcoming" in v)) return <Gate token={token} g={v} />;
  const [videos, photos, checkin] = await Promise.all([
    v.upcoming.length ? portalVideos(token) : Promise.resolve({}),
    v.business.industry === "contractor" ? portalPhotos(token) : Promise.resolve([]),
    v.business.industry === "wellness" ? portalCheckin(token) : Promise.resolve(null),
  ]);
  return <Page token={token} v={v} cancelled={!!cancelled} videos={videos} photos={photos} checkin={checkin} />;
}

/** A clinic's page asks for the patient's birth date before it shows anything. */
function Gate({ token, g }: { token: string; g: PortalGate }) {
  const call = g.phone ? (
    <a href={`tel:${g.phone}`}>call {formatPhone(g.phone)}</a>
  ) : (
    "call the office"
  );
  return (
    <main className="front portal">
      <header className="front-head">
        <h1>{g.business}</h1>
        <p>{g.phone ? <a href={`tel:${g.phone}`}>{formatPhone(g.phone)}</a> : null}</p>
      </header>
      {g.no_dob ? (
        <p className="pay-note">This page opens with your birth date, and the office doesn&rsquo;t have it yet. Please {call} so they can add it.</p>
      ) : g.locked ? (
        <p className="pay-note error">Too many tries. This page is locked for an hour. If you need something sooner, please {call}.</p>
      ) : (
        <section className="portal-gate">
          <p className="pay-hi">Hi{g.first_name ? ` ${g.first_name}` : ""}. To keep your information private, enter your birth date to open your page.</p>
          <ActionForm action={unlockPortal.bind(null, token)} className="form dob" reset={false}>
            <div className="dob-row">
              <label className="field">
                Month
                <select name="month" required defaultValue="" autoComplete="bday-month">
                  <option value="" disabled>
                    Month
                  </option>
                  {MONTHS.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Day
                <input name="day" inputMode="numeric" pattern="[0-9]{1,2}" maxLength={2} required autoComplete="bday-day" />
              </label>
              <label className="field">
                Year
                <input name="year" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required placeholder="1980" autoComplete="bday-year" />
              </label>
            </div>
            <Submit className="btn big" busy="Checking…">
              Open my page
            </Submit>
          </ActionForm>
          <p className="small quiet">It stays open for 30 minutes on this device.</p>
        </section>
      )}
      <footer className="pay-foot small quiet">
        <p>Runs on StatXD</p>
      </footer>
    </main>
  );
}

function Page({
  token,
  v,
  cancelled,
  videos,
  photos,
  checkin,
}: {
  token: string;
  v: PortalView;
  cancelled: boolean;
  videos: Record<string, string>;
  photos: PortalPhoto[];
  checkin: { code: string; svg: string } | null;
}) {
  const b = v.business;
  const tz = b.timezone;
  const clinic = b.industry === "clinic";
  const owed = v.bills.reduce((s, x) => s + Number(x.owed), 0);
  // Everything still open, and the last few paid; a clinic's bills already list its visits by date.
  const open = v.bills.filter((x) => Number(x.owed) > 0);
  const bills = [...open, ...v.bills.filter((x) => Number(x.owed) <= 0).slice(0, Math.max(0, 4 - open.length))];
  const past = clinic ? [] : v.past;
  const waiting = v.forms.filter((f) => f.status === "sent" || f.status === "viewed");
  const done = v.forms.filter((f) => !(f.status === "sent" || f.status === "viewed"));
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" });

  return (
    <main className="front portal">
      {b.demo ? (
        <p className="notice">
          <strong>A demo business.</strong> Nothing here books, charges or sends anything real.
        </p>
      ) : null}
      <header className="front-head">
        <h1>{b.name}</h1>
        <p>
          {b.address ? <span>{b.address}</span> : null}
          {b.phone ? <a href={`tel:${b.phone}`}>{formatPhone(b.phone)}</a> : null}
        </p>
      </header>

      {cancelled ? (
        <p className="pay-note ok" role="status">
          Cancelled. {b.name} can see it{b.books_online ? ", and you can book another time below" : ""}.
        </p>
      ) : null}
      <p className="pay-hi">Hi {v.first_name}. Here&rsquo;s everything you have with {b.name}.</p>

      {waiting.length ? (
        <section className="portal-part todo">
          <h2>To fill out</h2>
          <ul className="portal-list">
            {waiting.map((f) => (
              <li key={f.token}>
                <span>
                  {f.title}
                  <span className="sub">{f.kind === "estimate" ? "Look it over and sign to accept" : "A few minutes, on your phone"}</span>
                </span>
                <Link className="btn small" href={`/sign/${f.token}`}>
                  {f.kind === "estimate" ? "Review" : "Fill out"}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {checkin ? (
        <section className="portal-part checkin-code">
          <h2>Your check-in code</h2>
          <p className="small">Hold it up to the tablet by the door, or check in with your phone number.</p>
          <div className="qr" aria-label={`Check-in code ${checkin.code}`} dangerouslySetInnerHTML={{ __html: checkin.svg }} />
          <p className="mono-code">{checkin.code}</p>
        </section>
      ) : null}

      {photos.length ? (
        <section className="portal-part">
          <h2>Photos from your job</h2>
          <ul className="portal-photos">
            {photos.map((p) => (
              <li key={p.id}>
                <a href={`/me/${token}/photos/${p.id}`} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element -- served from our own route behind the page's gate */}
                  <img src={`/me/${token}/photos/${p.id}?size=thumb`} alt={p.caption || `Photo from ${p.job}`} width={p.width} height={p.height} loading="lazy" />
                </a>
                <p>{p.caption || p.job}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="portal-part">
        <h2>{clinic ? "Your appointments" : "Coming up"}</h2>
        {v.upcoming.length ? (
          <ul className="portal-list">
            {v.upcoming.map((a) => (
              <li key={a.id}>
                <span>
                  <strong>{day(a.starts_at)}</strong> at {time(a.starts_at, tz)}
                  <span className="sub">
                    {videos[a.id] ? "Video visit: " : ""}
                    {a.what}
                    {a.with ? ` with ${a.with}` : ""}
                    {a.minutes ? `, ${a.minutes} minutes` : ""}
                  </span>
                  {videos[a.id] ? (
                    <Link className="btn small portal-join" href={`/visit/${videos[a.id]}`}>
                      Join the video visit
                    </Link>
                  ) : null}
                </span>
                {a.can_cancel ? (
                  <ActionButton action={cancelFromPortal.bind(null, token, a.id)} className="btn ghost small" busy="Cancelling…" confirm={`Cancel your ${day(a.starts_at)} appointment?`}>
                    Cancel
                  </ActionButton>
                ) : (
                  <span className="small quiet">{b.phone ? `To change it, call ${formatPhone(b.phone)}` : "Call to change it"}</span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="quiet">Nothing booked right now.</p>
        )}
        {b.books_online ? (
          <p>
            <Link className="btn ghost" href={`/p/${b.slug}`}>
              Book a time
            </Link>
          </p>
        ) : null}
      </section>

      <section className="portal-part">
        <h2>Bills</h2>
        {owed > 0 ? (
          <div className="portal-owed">
            <p className="pay-total">
              <span className="small quiet">You owe</span>
              <b>{money(owed)}</b>
            </p>
            {v.pay ? (
              <Link className="btn big" href={`/pay/${v.pay}`}>
                Pay {money(owed)}
              </Link>
            ) : null}
          </div>
        ) : (
          <p className="quiet">{v.bills.length ? "You're all paid up. Thank you." : "No bills."}</p>
        )}
        {v.autopay?.card ? (
          <p className="portal-autopay">
            {v.autopay.card.failing
              ? `Autopay is stopped: the last charge to your ${cardName(v.autopay.card, false)} didn't go through.`
              : v.autopay.card.autopay
                ? `Autopay is on: bills are charged to your ${cardName(v.autopay.card, false)} on their due date.`
                : `Your ${cardName(v.autopay.card, false)} is on file, with autopay off.`}{" "}
            {v.pay ? <Link href={`/pay/${v.pay}#autopay`}>{v.autopay.card.failing ? "Update the card" : "Change it"}</Link> : null}
          </p>
        ) : v.autopay?.offered && v.pay ? (
          <p className="portal-autopay">
            <Link href={`/pay/${v.pay}#autopay`}>Pay automatically</Link>: save a card, and bills are charged on their due date.
          </p>
        ) : null}
        {bills.length ? (
          <table className="pay-bills">
            <tbody>
              {bills.map((x, i) => (
                <tr key={i}>
                  <td>
                    {clinic ? `Visit on ${dateYear(x.issued_on)}` : `Invoice #${x.number} from ${dateYear(x.issued_on)}`}
                    <span className="sub">{Number(x.owed) > 0 ? (x.due_on ? `Due ${shortDate(x.due_on)}` : "Open") : "Paid"}</span>
                  </td>
                  <td className="num">{money(Number(Number(x.owed) > 0 ? x.owed : x.total))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>

      {done.length || past.length ? (
        <section className="portal-part">
          <h2>On file</h2>
          <ul className="portal-list quiet-list">
            {done.map((f) => (
              <li key={f.token}>
                <span>
                  {f.title}
                  <span className="sub">
                    {REQUEST_STATUS[f.status] ?? f.status} {dateYear(f.at, tz)}
                  </span>
                </span>
                {f.status === "completed" ? (
                  <Link className="small" href={`/sign/${f.token}`}>
                    See your copy
                  </Link>
                ) : null}
              </li>
            ))}
            {past.map((a, i) => (
              <li key={`p${i}`}>
                <span>
                  {a.what}
                  <span className="sub">{dateYear(a.starts_at, tz)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="portal-part">
        <h2>Write to {b.name}</h2>
        <ActionForm action={messageFromPortal.bind(null, token)}>
          <label className="field">
            <span className="sr-only">Your message</span>
            <textarea name="body" rows={3} maxLength={1600} required placeholder={clinic ? "A question for the office. For an emergency, call 911." : "A question, a change, anything."} />
          </label>
          <div className="form-foot">
            <Submit busy="Sending…">Send</Submit>
          </div>
        </ActionForm>
      </section>

      <footer className="pay-foot small quiet">
        {clinic ? (
          <p>
            <ActionButton action={leavePortal.bind(null, token)} className="btn ghost small">
              Close my page on this device
            </ActionButton>
          </p>
        ) : null}
        <p>This page is only for you. Please don&rsquo;t share the link.</p>
        <p>Runs on StatXD</p>
      </footer>
    </main>
  );
}
