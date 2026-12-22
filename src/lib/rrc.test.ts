import { describe, expect, it } from "vitest";
import { currentCycle, prFile, prProblems, type PrReport, type PrSettings } from "@/lib/rrc";

const settings: PrSettings = { rrc_operator: "123456", rrc_agent_id: "JDOE01", rrc_agent_name: "Jane Doe", rrc_agent_email: "jane@example.com", rrc_agent_phone: "2105550100" };
const oil: PrReport = {
  lease: { name: "Mesquite Draw", rrc_number: "12345", district: "7C" },
  lease_type: "O",
  gas_produced: 1840,
  liq_produced: 912,
  gas_disp: { "2": 1700, "1": 120, "10": 20 },
  liq_disp: { "1": 880 },
  remarks: { gas10: "AR" },
  beginning_storage: 140,
  ending_storage: 172,
  checked: true,
};

describe("the RRC's Form PR file", () => {
  it("writes the identifying record and a 50-field PR record per lease, tab-delimited", () => {
    const f = prFile(settings, [oil], "2026-11", true);
    const [head, row, end] = f.split("\r\n");
    expect(head.split("\t")).toEqual(["tab", "JDOE01", "Jane Doe", "jane@example.com", "2105550100", "1", "Y"]);
    const r = row.split("\t");
    expect(r.length).toBe(50);
    expect(r.slice(0, 13)).toEqual(["PR ", "202611O12345", "123456", "7C", "O", "12345", "", "", "N", "N", "", "", "202611"]);
    expect({ gas: r[13], fuel: r[14], line: r[15], liq: r[24], truck: r[26], ending: r[42], flared: r[46], why: r[47] }).toEqual({
      gas: "1840",
      fuel: "120",
      line: "1700",
      liq: "912",
      truck: "880",
      ending: "172",
      flared: "20",
      why: "AR",
    });
    expect(end).toBe("");
  });

  it("won't let a file go that the RRC would turn away", () => {
    expect(prProblems(settings, [oil])).toEqual([]);
    expect(prProblems({ ...settings, rrc_operator: "12" }, [{ ...oil, ending_storage: 170, checked: false, lease: { ...oil.lease, district: "7" } }])).toEqual([
      "Add the six-digit RRC operator number.",
      "Mesquite Draw: the RRC district isn't one of theirs.",
      "Mesquite Draw: oil doesn't balance.",
      "Mesquite Draw: not checked against the tank gauges and run tickets yet.",
    ]);
    expect(prProblems(settings, [{ ...oil, lease_type: "G" }])).toContain("Mesquite Draw: a gas well ID is six digits.");
  });

  it("knows which month's report is due", () => {
    expect(currentCycle("2026-12-22")).toBe("2026-11");
    expect(currentCycle("2027-01-05")).toBe("2026-12");
  });
});
