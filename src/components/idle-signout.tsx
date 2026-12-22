"use client";

import { useEffect } from "react";

/** Signs the browser out after a stretch with no typing, clicking or scrolling, so a screen left open doesn't stay open. */
export function IdleSignOut({ minutes }: { minutes: number }) {
  useEffect(() => {
    const limit = minutes * 60_000;
    let last = Date.now();
    const touch = () => (last = Date.now());
    const events = ["mousemove", "mousedown", "keydown", "scroll", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    const t = setInterval(() => {
      if (Date.now() - last < limit) return;
      clearInterval(t);
      const f = Object.assign(document.createElement("form"), { method: "post", action: "/auth/signout?idle=1" });
      document.body.appendChild(f);
      f.submit();
    }, 15_000);
    return () => {
      clearInterval(t);
      for (const e of events) window.removeEventListener(e, touch);
    };
  }, [minutes]);
  return null;
}
