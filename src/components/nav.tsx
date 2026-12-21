"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

export type NavEntry = { href: string; label: string; count?: number };

export function Nav({ base, items }: { base: string; items: NavEntry[] }) {
  const path = usePathname();
  return (
    <nav className="rail-nav" aria-label="Workspace">
      {items.map((n) => {
        const href = n.href ? `${base}/${n.href}` : base;
        const current = n.href ? path === href || path.startsWith(`${href}/`) : path === base;
        return (
          <Link key={n.href} href={href} aria-current={current ? "page" : undefined}>
            <span>{n.label}</span>
            {n.count ? <span className="count mark">{n.count}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}

/** On a phone the rail folds into a menu; picking a page folds it back. */
export function MobileMenu({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const path = usePathname();
  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [path]);
  return (
    <details className="rail-menu" ref={ref}>
      <summary>Menu</summary>
      <div>{children}</div>
    </details>
  );
}
