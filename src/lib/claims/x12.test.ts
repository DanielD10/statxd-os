import { describe, expect, it } from "vitest";
import { build837, demo835, filingCode, parse835, personName, type ExportData } from "./x12";

const DATA: ExportData = {
  batch: { id: "b", number: 1042, created_at: "2026-12-18T15:00:00Z" },
  practice: {
    legal_name: "Larkspur Family Medicine, PLLC", npi: "1234567893", tin: "74-1234567", taxonomy: "207Q00000X", address: "4800 Fredericksburg Rd, Suite 210",
    city: "San Antonio", state: "TX", zip: "78229-3801", phone: "(210) 555-0100", submitter_id: "LARKSPUR01", receiver_id: "CLEARINGHOUSE", receiver_name: "Your clearinghouse", test_mode: true,
  },
  claims: [
    {
      number: 1344, service_date: "2026-12-17", pos: "11", frequency: "1", payer_claim_number: "", diagnoses: ["J06.9", "Z23"], charge: 225,
      payer: { name: "Blue Cross Blue Shield of Texas", code: "84980", kind: "commercial" },
      policy: { member_id: "XJ 123-4567", group_no: "G1013", relationship: "self", subscriber_name: "", subscriber_dob: null },
      patient: { first_name: "María", last_name: "Garza", dob: "1981-04-02", sex: "F", address: "12 Elm St", city: "San Antonio", state: "TX", zip: "78229", phone: null },
      provider: { name: "Dr. Elena Ruiz", npi: "1246813570", taxonomy: "207Q00000X" },
      lines: [
        { line_no: 1, code: "99213", modifiers: ["25"], pointers: [1], units: 1, charge: 145, ndc: "" },
        { line_no: 2, code: "90656", modifiers: [], pointers: [2], units: 1, charge: 45, ndc: "" },
        { line_no: 3, code: "90471", modifiers: [], pointers: [2], units: 1, charge: 35, ndc: "" },
      ],
    },
    {
      number: 1345, service_date: "2026-12-17", pos: "10", frequency: "7", payer_claim_number: "26340000123", diagnoses: ["E11.9"], charge: 145,
      payer: { name: "Medicare", code: "04412", kind: "medicare" },
      policy: { member_id: "1EG4-TE5-MK73", group_no: "", relationship: "spouse", subscriber_name: "Hector Ramos", subscriber_dob: "1955-02-11" },
      patient: { first_name: "Luz", last_name: "Ramos", dob: "1957-09-30", sex: "F", address: "40 Oak Ln", city: "San Antonio", state: "TX", zip: "78201", phone: null },
      provider: { name: "Jamie Cole, NP", npi: "1468025793", taxonomy: "363LF0000X" },
      lines: [{ line_no: 1, code: "99213", modifiers: [], pointers: [1], units: 1, charge: 145, ndc: "" }],
    },
  ],
};

const segments = (x12: string) => x12.split("~\n").filter(Boolean);

describe("the 837P claim file", () => {
  const file = build837(DATA, { now: new Date("2026-12-18T15:04:00Z") });
  const segs = segments(file);

  it("opens with a fixed-width ISA and closes every envelope it opens", () => {
    expect(segs[0]).toHaveLength(105);
    expect(segs[0]).toBe("ISA*00*          *00*          *ZZ*LARKSPUR01     *ZZ*CLEARINGHOUSE  *261218*1504*^*00501*000001042*1*T*:");
    expect(segs[1]).toBe("GS*HC*LARKSPUR01*CLEARINGHOUSE*20261218*1504*1042*X*005010X222A1");
    expect(segs.at(-2)).toBe("GE*1*1042");
    expect(segs.at(-1)).toBe("IEA*1*000001042");
  });

  it("counts its segments in SE", () => {
    const st = segs.findIndex((s) => s.startsWith("ST*"));
    const se = segs.findIndex((s) => s.startsWith("SE*"));
    expect(segs[se]).toBe(`SE*${se - st + 1}*0001`);
  });

  it("names the practice by group NPI with a 9-digit ZIP and its EIN", () => {
    expect(segs).toContain("NM1*85*2*LARKSPUR FAMILY MEDICINE, PLLC*****XX*1234567893");
    expect(segs).toContain("N4*SAN ANTONIO*TX*782293801");
    expect(segs).toContain("REF*EI*741234567");
  });

  it("writes the patient as subscriber, the diagnoses without decimals, and each line with its modifiers and pointers", () => {
    expect(segs).toContain("SBR*P*18*G1013******BL");
    expect(segs).toContain("NM1*IL*1*GARZA*MARIA****MI*XJ1234567");
    expect(segs).toContain("CLM*1344*225***11:B:1*Y*A*Y*Y");
    expect(segs).toContain("HI*ABK:J069*ABF:Z23");
    expect(segs).toContain("NM1*82*1*RUIZ*ELENA****XX*1246813570");
    expect(segs).toContain("SV1*HC:99213:25*145*UN*1***1");
    expect(segs).toContain("SV1*HC:90471*35*UN*1***2");
    expect(segs).toContain("DTP*472*D8*20261217");
  });

  it("puts a dependent in their own loop, and sends a corrected claim with the insurer's number", () => {
    expect(segs).toContain("HL*3*1*22*1");
    expect(segs).toContain("SBR*P********MB");
    expect(segs).toContain("NM1*IL*1*RAMOS*HECTOR****MI*1EG4TE5MK73");
    expect(segs).toContain("HL*4*3*23*0");
    expect(segs).toContain("PAT*01");
    expect(segs).toContain("CLM*1345*145***10:B:7*Y*A*Y*Y");
    expect(segs).toContain("REF*F8*26340000123");
    expect(segs).toContain("NM1*82*1*COLE*JAMIE****XX*1468025793");
  });

  it("knows names and filing codes", () => {
    expect(personName("Dr. Paul Bennett")).toEqual({ last: "BENNETT", first: "PAUL" });
    expect(filingCode("commercial", "Aetna")).toBe("CI");
    expect(filingCode("medicaid", "Texas Medicaid")).toBe("MC");
  });
});

describe("the 835 payment file", () => {
  it("reads back what an insurer paid, adjusted and left to the patient", () => {
    const file = demo835(
      { name: "Blue Cross Blue Shield of Texas", code: "84980", kind: "commercial" },
      { legal_name: "Larkspur Family Medicine, PLLC", npi: "1234567893" },
      [{ number: 1344, charge: 225, copay: 25, patient: { first_name: "Maria", last_name: "Garza", member_id: "XJ1234567" },
         lines: [
           { line_no: 1, code: "99213", modifiers: ["25"], charge: 145, units: 1, allowed: 118.3 },
           { line_no: 2, code: "90656", modifiers: [], charge: 45, units: 1, allowed: 28.6 },
           { line_no: 3, code: "90471", modifiers: [], charge: 35, units: 1, allowed: 28.6 },
         ] }],
      new Date("2026-12-28T12:00:00Z"),
    );
    const r = parse835(file);
    expect(r).toMatchObject({ payer_name: "BLUE CROSS BLUE SHIELD OF TEXAS", payer_code: "84980", paid_on: "2026-12-28", amount: 150.5 });
    const c = r.claims[0];
    expect(c).toMatchObject({ claim_number: "1344", status_code: "1", paid: 150.5, patient_resp: 25, patient: "MARIA GARZA" });
    expect(c.lines[0]).toEqual({
      line_no: 1, code: "99213", modifiers: ["25"], charge: 145, paid: 93.3, units: 1, allowed: 118.3,
      adjustments: [{ group: "CO", reason: "45", amount: 26.7 }, { group: "PR", reason: "3", amount: 25 }],
    });
  });

  it("takes whatever separators the sender used", () => {
    const isa = "ISA|00|          |00|          |ZZ|PAYER          |ZZ|PRACTICE       |261228|1200|^|00501|000000001|0|P|>";
    const text = [isa, "GS|HP|PAYER|PRACTICE|20261228|1200|1|X|005010X221A1", "ST|835|0001", "BPR|I|80|C|ACH|CCP|01|000000000|DA|0|1000000000||01|000000000|DA|0|20261228",
      "TRN|1|EFT1|1000000000", "N1|PR|AETNA", "REF|2U|60054", "CLP|1500|4|95|0|0|CI|X1", "CAS|CO|50|95", "SE|9|0001", "GE|1|1", "IEA|1|000000001"].join("~") + "~";
    const r = parse835(text);
    expect(r.payer_code).toBe("60054");
    expect(r.claims[0]).toMatchObject({ claim_number: "1500", status_code: "4", adjustments: [{ group: "CO", reason: "50", amount: 95 }] });
  });

  it("refuses files that aren't 835s", () => {
    expect(() => parse835("hello")).toThrow(/start with ISA/);
    const claimFile = build837(DATA);
    expect(() => parse835(claimFile)).toThrow(/not an 835/);
  });
});
