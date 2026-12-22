import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RefreshAt } from "@/components/refresh-at";
import { dailyReady, roomToken, roomUrl } from "@/lib/daily";
import { nowMs, phone as formatPhone, shortDate, time } from "@/lib/format";
import { supabasePublic } from "@/lib/supabase/public";

// The link is the way in: it isn't indexed, and it isn't passed on to other sites.
export const metadata: Metadata = { title: "Your video visit", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

type Visit = {
  business: { name: string; phone: string | null; timezone: string; demo: boolean };
  first_name: string;
  starts_at: string;
  ends_at: string;
  status: string;
  with: string | null;
  room: string | null;
  open: boolean;
};

export default async function VideoVisit({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const { data } = await supabasePublic().rpc("video_view", { p_token: token });
  if (!data) notFound();
  const v = data as unknown as Visit;
  const tz = v.business.timezone;
  const call = v.business.phone ? (
    <a href={`tel:${v.business.phone}`}>call {formatPhone(v.business.phone)}</a>
  ) : (
    "call the office"
  );
  const opens = new Date(new Date(v.starts_at).getTime() - 15 * 60_000).toISOString();
  const over = v.status === "completed" || v.status === "no_show" || new Date(v.ends_at).getTime() + 3600_000 < nowMs();

  let body: React.ReactNode;
  if (v.status === "cancelled") {
    body = <p className="pay-note">This visit was cancelled. To book another, please {call}.</p>;
  } else if (over) {
    body = <p className="pay-note">This visit is over. If you need anything else, please {call}.</p>;
  } else if (!v.open) {
    body = (
      <>
        <p className="pay-note">The room opens 15 minutes before your visit, at {time(opens, tz)}. Keep this page open and it will open the room on its own.</p>
        <Tips />
        <RefreshAt at={opens} />
      </>
    );
  } else if (v.business.demo || !dailyReady()) {
    body = (
      <>
        <p className="pay-note">
          {v.business.demo
            ? "This is the demo, so the video room doesn't open. With video set up, your visit starts right here in your browser, with nothing to download."
            : "Video visits aren't switched on yet. Please " + (v.business.phone ? `call ${formatPhone(v.business.phone)}` : "call the office") + " and they'll see you by phone."}
        </p>
        <Tips />
      </>
    );
  } else if (!v.room) {
    body = (
      <>
        <p className="pay-note">You&rsquo;re early, and that&rsquo;s good. {v.with ?? "Your provider"} will open the room shortly; this page checks every 20 seconds and opens it then.</p>
        <Tips />
        <RefreshAt every={20} />
      </>
    );
  } else {
    const key = await roomToken(v.room, v.first_name || "Patient", false, v.ends_at);
    body = (
      <>
        <iframe className="visit-frame" src={roomUrl(v.room, key)} allow="camera; microphone; fullscreen; display-capture; autoplay" title="Your video visit" />
        <p className="small quiet" style={{ marginTop: 10 }}>
          Can&rsquo;t see or hear? Allow the camera and microphone when your browser asks, or {call}.
        </p>
      </>
    );
  }

  return (
    <main className="front portal">
      <header className="front-head">
        <h1>{v.business.name}</h1>
        <p>{v.business.phone ? <a href={`tel:${v.business.phone}`}>{formatPhone(v.business.phone)}</a> : null}</p>
      </header>
      <p className="pay-hi">
        Hi{v.first_name ? ` ${v.first_name}` : ""}. Your video visit{v.with ? ` with ${v.with}` : ""} is {shortDate(v.starts_at, tz)} at {time(v.starts_at, tz)}.
      </p>
      {body}
    </main>
  );
}

function Tips() {
  return (
    <ul className="visit-tips">
      <li>Use a phone, tablet or computer with a camera, in a quiet, private spot.</li>
      <li>Have your medicines, or a list of them, close by.</li>
      <li>Your browser will ask to use the camera and microphone. Say yes.</li>
    </ul>
  );
}
