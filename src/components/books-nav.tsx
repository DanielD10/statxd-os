import Link from "next/link";

const LINKS = [
  { href: "", label: "Overview" },
  { href: "/bank", label: "Bank feed" },
  { href: "/expenses", label: "Expenses" },
  { href: "/bills", label: "Bills" },
  { href: "/pnl", label: "Profit and loss" },
  { href: "/balance", label: "Balance sheet" },
  { href: "/accounts", label: "Accounts" },
  { href: "/journal", label: "Journal" },
];

/** The books' own pages, one row under the page title. */
export function BooksNav({ base, here }: { base: string; here: string }) {
  return (
    <nav className="books-nav" aria-label="Books">
      {LINKS.map((l) => (
        <Link key={l.href} href={`${base}/books${l.href}`} aria-current={here === l.href ? "page" : undefined}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
