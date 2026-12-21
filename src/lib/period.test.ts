import { describe, expect, it } from "vitest";
import { cell, csv, period } from "./period";

describe("report periods", () => {
  it("knows the month, last month across a new year, the quarter and the year", () => {
    expect(period("month", "2026-12-21")).toMatchObject({ from: "2026-12-01", to: "2026-12-21" });
    expect(period("last", "2026-01-09")).toMatchObject({ from: "2025-12-01", to: "2025-12-31" });
    expect(period("last", "2024-03-02")).toMatchObject({ from: "2024-02-01", to: "2024-02-29" });
    expect(period("quarter", "2026-11-05")).toMatchObject({ from: "2026-10-01", to: "2026-11-05" });
    expect(period("year", "2026-12-21")).toMatchObject({ from: "2026-01-01" });
    expect(period("nonsense", "2026-12-21").key).toBe("month");
  });
});

describe("CSV", () => {
  it("quotes what needs quoting and defuses formulas", () => {
    expect(cell('Garza, "Bea"')).toBe('"Garza, ""Bea"""');
    expect(cell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(cell("@cmd")).toBe("'@cmd");
    expect(cell("-42.5")).toBe("-42.5");
    expect(csv([["a", 1], ["b", null]])).toBe("a,1\r\nb,\r\n");
  });
});
