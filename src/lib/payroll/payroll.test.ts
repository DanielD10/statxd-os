import { describe, expect, it } from "vitest";
import { sealWith, unsealWith } from "./crypto";
import { depositDue, federalHolidays, nextBusinessDay, quarterReturnDue, yearEndDue } from "./dates";
import { achText, buildNacha, routingOk } from "./nacha";

describe("sealed numbers", () => {
  const key = "k".repeat(40);
  it("round-trips, differs every time, and refuses the wrong key", () => {
    const a = sealWith(key, "123456789");
    expect(a).not.toContain("123456789");
    expect(sealWith(key, "123456789")).not.toBe(a);
    expect(unsealWith(key, a)).toBe("123456789");
    expect(() => unsealWith("x".repeat(40), a)).toThrow();
    expect(unsealWith(key, "demo:900121234")).toBe("900121234");
  });
});

describe("ACH files", () => {
  it("checks routing numbers", () => {
    expect(routingOk("123456780")).toBe(true);
    expect(routingOk("021000021")).toBe(true);
    expect(routingOk("123456789")).toBe(false);
    expect(routingOk("12345678")).toBe(false);
  });

  it("writes 94-character records, blocked in tens, with the right totals and hash", () => {
    const file = buildNacha({
      bankRouting: "123456780",
      bankName: "Frost Bank",
      companyId: "1741234567",
      companyName: "Copper Kettle Coffee, LLC",
      effective: "2026-12-23",
      created: new Date("2026-12-21T15:04:00Z"),
      entries: [
        { id: "1001", name: "Joaquín Flores", routing: "021000021", account: "4400118822", type: "checking", cents: 60823 },
        { id: "1002", name: "Celia Reyes", routing: "123456780", account: "77700012", type: "savings", cents: 70167 },
      ],
    });
    const lines = file.trimEnd().split("\r\n");
    expect(lines.length % 10).toBe(0);
    expect(lines.every((l) => l.length === 94)).toBe(true);
    expect(lines[0].slice(0, 13)).toBe("101 123456780");
    expect(lines[1].slice(0, 4)).toBe("5220");
    expect(lines[1].slice(50, 53)).toBe("PPD");
    expect(lines[1].slice(69, 75)).toBe("261223");
    expect(lines[2].slice(0, 3)).toBe("622");
    expect(lines[2].slice(29, 39)).toBe("0000060823");
    expect(lines[2].slice(54, 76).trim()).toBe("JOAQUIN FLORES");
    expect(lines[3].slice(0, 3)).toBe("632");
    // Entry hash: the first eight digits of each receiving bank's routing number, added.
    expect(lines[4].slice(10, 20)).toBe(String(2100002 + 12345678).padStart(10, "0"));
    expect(lines[4].slice(32, 44)).toBe("000000130990");
    expect(lines[5].slice(0, 1)).toBe("9");
    expect(lines[5].slice(7, 13)).toBe("000001");
    expect(lines.slice(6).every((l) => l === "9".repeat(94))).toBe(true);
  });

  it("balances itself with an offsetting debit when the bank wants one", () => {
    const lines = buildNacha({
      bankRouting: "123456780",
      bankName: "Frost Bank",
      companyId: "1741234567",
      companyName: "Caliche Roofing",
      effective: "2026-12-23",
      entries: [{ id: "1", name: "Sam Ortiz", routing: "021000021", account: "1234", type: "checking", cents: 100000 }],
      offset: { routing: "123456780", account: "4400118822", type: "checking" },
    })
      .trimEnd()
      .split("\r\n");
    expect(lines[1].slice(1, 4)).toBe("200");
    expect(lines[3].slice(0, 3)).toBe("627");
    expect(lines[4].slice(20, 32)).toBe("000000100000");
    expect(lines[4].slice(32, 44)).toBe("000000100000");
  });

  it("refuses a bad account before the bank does", () => {
    expect(() =>
      buildNacha({ bankRouting: "123456780", bankName: "B", companyId: "1", companyName: "C", effective: "2026-12-23", entries: [{ id: "1", name: "X", routing: "123456789", account: "1", type: "checking", cents: 5 }] }),
    ).toThrow(/routing/);
    expect(achText("Ñandú & Sons, LLC!", 12)).toBe("NANDU & SONS");
  });
});

describe("tax due dates", () => {
  it("knows the federal holidays", () => {
    const h = federalHolidays(2027);
    expect(h.has("2027-01-18")).toBe(true); // Martin Luther King Jr. Day
    expect(h.has("2027-07-05")).toBe(true); // July 4 is a Sunday
    expect(h.has("2027-11-25")).toBe(true); // Thanksgiving
    expect(h.has("2027-12-24")).toBe(true); // Christmas is a Saturday
    expect(nextBusinessDay("2027-01-16")).toBe("2027-01-19");
  });

  it("dates deposits for monthly and semiweekly depositors", () => {
    expect(depositDue("monthly", "2026-12-09")).toBe("2027-01-15");
    expect(depositDue("monthly", "2027-01-06")).toBe("2027-02-16"); // Feb 15 is Presidents Day
    // Wednesday payday: the next Wednesday.
    expect(depositDue("semiweekly", "2026-12-09")).toBe("2026-12-16");
    // Friday payday: the next Wednesday.
    expect(depositDue("semiweekly", "2026-12-11")).toBe("2026-12-16");
    // Monday payday: that Friday, unless that's too soon.
    expect(depositDue("semiweekly", "2026-12-14")).toBe("2026-12-18");
    // Christmas week: the deposit moves past the holiday.
    expect(depositDue("semiweekly", "2026-12-21")).toBe("2026-12-28");
  });

  it("dates the quarterly and year-end returns", () => {
    expect(quarterReturnDue(2026, 4)).toBe("2027-02-01"); // Jan 31, 2027 is a Sunday
    expect(quarterReturnDue(2027, 1)).toBe("2027-04-30");
    expect(yearEndDue(2026)).toBe("2027-02-01");
  });
});
