"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reloads the page's data at a moment (the room opening), or every so often while waiting on someone. */
export function RefreshAt({ at, every }: { at?: string; every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (at) {
      const wait = new Date(at).getTime() - Date.now();
      // Timers longer than about 24 days overflow; a visit that far off is refreshed by hand.
      if (wait > 0 && wait < 2 ** 31 - 1) timers.push(setTimeout(() => router.refresh(), wait + 1000));
    }
    if (every) {
      const t = setInterval(() => router.refresh(), every * 1000);
      return () => {
        clearInterval(t);
        timers.forEach(clearTimeout);
      };
    }
    return () => timers.forEach(clearTimeout);
  }, [at, every, router]);
  return null;
}
