import { WELL_STATUS } from "@/lib/oil";
/** Small status words, worded for people rather than for the database. */

export function ApptTag({ status }: { status: string }) {
  switch (status) {
    case "completed":
      return <span className="tag ok">done</span>;
    case "checked_in":
      return <span className="tag wait">here now</span>;
    case "in_progress":
      return <span className="tag wait">in progress</span>;
    case "no_show":
      return <span className="tag bad">no-show</span>;
    case "cancelled":
      return <span className="tag off">cancelled</span>;
    default:
      return <span className="tag">booked</span>;
  }
}

export function InvoiceTag({ status, kind, overdue }: { status: string; kind?: string; overdue?: boolean }) {
  if (kind === "estimate") {
    if (status === "accepted") return <span className="tag ok">accepted</span>;
    if (status === "declined") return <span className="tag off">declined</span>;
    return <span className="tag">estimate</span>;
  }
  switch (status) {
    case "paid":
      return <span className="tag ok">paid</span>;
    case "void":
      return <span className="tag off">void</span>;
    case "written_off":
      return <span className="tag off">written off</span>;
    case "draft":
      return <span className="tag off">draft</span>;
    default:
      return overdue ? <span className="tag wait">overdue</span> : <span className="tag">open</span>;
  }
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function PoTag({ status }: { status: string }) {
  if (status === "received") return <span className="tag ok">received</span>;
  if (status === "sent") return <span className="tag">sent, waiting</span>;
  if (status === "cancelled") return <span className="tag off">cancelled</span>;
  return <span className="tag wait">draft, not sent</span>;
}

export function RunTag({ status }: { status: string }) {
  if (status === "paid") return <span className="tag ok">paid</span>;
  if (status === "approved") return <span className="tag wait">approved, not paid</span>;
  if (status === "void") return <span className="tag off">void</span>;
  return <span className="tag">draft</span>;
}

export function WellTag({ status }: { status: string }) {
  const cls = status === "producing" ? "ok" : status === "shut_in" || status === "temp_abandoned" ? "wait" : status === "plugged" ? "off" : "";
  return <span className={`tag ${cls}`}>{WELL_STATUS[status]?.toLowerCase() ?? status}</span>;
}

export function TicketTag({ status }: { status: string }) {
  if (status === "invoiced") return <span className="tag ok">invoiced</span>;
  if (status === "signed") return <span className="tag wait">signed, not billed</span>;
  if (status === "void") return <span className="tag off">void</span>;
  return <span className="tag">draft</span>;
}
