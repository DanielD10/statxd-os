import { describe, expect, it } from "vitest";
import { addDays, age, clock, dayBounds, minutesIn, todayIn, zoned } from "./format";

describe("the business's own clock", () => {
  it("turns a wall-clock time in Texas into the right instant, either side of daylight saving", () => {
    expect(zoned("2026-07-01", 9 * 60, "America/Chicago").toISOString()).toBe("2026-07-01T14:00:00.000Z");
    expect(zoned("2026-12-20", 9 * 60, "America/Chicago").toISOString()).toBe("2026-12-20T15:00:00.000Z");
    // The morning the clocks go back (Nov 1, 2026): 9 AM is CST.
    expect(zoned("2026-11-01", 9 * 60, "America/Chicago").toISOString()).toBe("2026-11-01T15:00:00.000Z");
  });

  it("knows the local date when the server's date has already rolled over", () => {
    // 7:30 PM in San Antonio on Dec 20 is already Dec 21 in UTC.
    expect(todayIn("America/Chicago", new Date("2026-12-21T01:30:00Z"))).toBe("2026-12-20");
  });

  it("bounds a local day, and reads minutes after midnight back out", () => {
    const { start, end } = dayBounds("2026-03-08", "America/Chicago"); // spring forward: a 23-hour day
    expect((end.getTime() - start.getTime()) / 3600000).toBe(23);
    expect(minutesIn("2026-12-20T15:40:00Z", "America/Chicago")).toBe(9 * 60 + 40);
  });

  it("does small date sums and labels", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(age("1990-12-21", "2026-12-20")).toBe(35);
    expect(age("1990-12-20", "2026-12-20")).toBe(36);
    expect(clock(13 * 60 + 5)).toBe("1:05 PM");
    expect(clock(12 * 60)).toBe("12 PM");
  });
});
