import { describe, expect, it } from "vitest";
import { parseOru } from "@/lib/labs";

const ORU = [
  "MSH|^~\\&|QUEST|QD|STATXD|LARKSPUR|202612220830||ORU^R01|MSG0001|P|2.5.1",
  "PID|1||1042||MENDOZA^ROSA||19790214|F",
  "OBR|1|1007|QD48213307|24323-8^Comprehensive metabolic panel^LN|||202612190815",
  "OBX|1|NM|2345-7^Glucose^LN||118|mg/dL|65-99|H|||F|||202612190815",
  "OBX|2|NM|2823-3^Potassium^LN||4.4|mmol/L^millimoles per liter|3.5-5.3|N|||F",
  "NTE|1||Fasting specimen.",
  "OBR|2|1008|QD48213308|4548-4^Hemoglobin A1c^LN",
  "OBX|1|NM|4548-4^Hemoglobin A1c^LN||7.9|%|<5.7|H|||P",
].join("\r");

describe("lab results files", () => {
  it("reads each order with its results, flags and notes", () => {
    const r = parseOru(ORU);
    expect(r.map((x) => [x.placer, x.accession, x.results.length])).toEqual([
      ["1007", "QD48213307", 2],
      ["1008", "QD48213308", 1],
    ]);
    expect(r[0].results[0]).toMatchObject({ code: "2345-7", name: "Glucose", value: "118", units: "mg/dL", ref_range: "65-99", flag: "H", final: true, observed_at: "2026-12-19T08:15:00" });
    expect(r[0].results[1]).toMatchObject({ units: "millimoles per liter", flag: "", note: "Fasting specimen." });
    expect(r[1].results[0]).toMatchObject({ flag: "H", final: false });
  });

  it("says plainly when a file isn't results", () => {
    expect(() => parseOru("ISA*00*")).toThrow(/HL7 results file/);
    expect(() => parseOru("MSH|^~\\&|X\rPID|1")).toThrow(/no results/);
  });
});
