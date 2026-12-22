import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ssoCodes, ssoUrl } from "@/lib/dosespot";
import { readAck, readEligibility, readStatus, splitName } from "@/lib/stedi";
import { parse835 } from "@/lib/claims/x12";

describe("the clearinghouse's answers", () => {
  it("reads coverage: active, the office copay, coinsurance and how much deductible is met", () => {
    const r = readEligibility({
      planStatus: [{ statusCode: "1", status: "Active Coverage", planDetails: "Open Access Plus" }],
      benefitsInformation: [
        { code: "1", serviceTypeCodes: ["30"] },
        { code: "B", serviceTypeCodes: ["98"], benefitAmount: "30", inPlanNetworkIndicatorCode: "Y" },
        { code: "B", serviceTypeCodes: ["98"], benefitAmount: "60", inPlanNetworkIndicatorCode: "N" },
        { code: "A", serviceTypeCodes: ["30"], benefitPercent: "0.2", inPlanNetworkIndicatorCode: "Y" },
        { code: "C", serviceTypeCodes: ["30"], coverageLevelCode: "IND", timeQualifierCode: "23", benefitAmount: "1500", inPlanNetworkIndicatorCode: "Y" },
        { code: "C", serviceTypeCodes: ["30"], coverageLevelCode: "IND", timeQualifierCode: "29", benefitAmount: "1080", inPlanNetworkIndicatorCode: "Y" },
        { code: "C", serviceTypeCodes: ["30"], coverageLevelCode: "FAM", timeQualifierCode: "23", benefitAmount: "3000", inPlanNetworkIndicatorCode: "Y" },
      ],
      payer: { name: "Cigna" },
    });
    expect(r).toEqual({ status: "active", copay: 30, coinsurance: 20, deductible: 1500, deductible_met: 420, note: "Open Access Plus, Cigna" });
  });

  it("says inactive, or passes on why the insurer couldn't answer", () => {
    expect(readEligibility({ benefitsInformation: [{ code: "6" }] }).status).toBe("inactive");
    expect(readEligibility({ errors: [{ description: "Patient not found", followupAction: "Correct and resubmit" }] })).toEqual({ status: "unknown", note: "Patient not found. Correct and resubmit" });
  });

  it("reads a claim's status and the acknowledgment that comes back with a sent claim", () => {
    expect(readStatus({ claims: [{ claimStatus: { statusCategoryCode: "F1", statusCategoryCodeValue: "Finalized/Payment", statusCode: "65", statusCodeValue: "Claim has been paid", claimPaymentAmount: "84.12", paidDate: "2026-12-18", tradingPartnerClaimNumber: "E99812" } }] })).toEqual({
      category: "F1",
      code: "65",
      text: "Finalized/Payment. Claim has been paid. Paid $84.12 on 2026-12-18",
      payerClaimNumber: "E99812",
    });
    expect(readStatus({ errors: [{ description: "Subscriber not found" }] })).toMatchObject({ category: "E0", text: "Subscriber not found" });
    const isa = "ISA*00*          *00*          *ZZ*STEDI          *ZZ*STATXD         *261222*1200*^*00501*000000001*0*P*:~";
    expect(readAck(`${isa}ST*277*0001~STC*A1:20*20261222*WQ*125~SE*3*0001~`)).toEqual({ ok: true, message: "" });
    expect(readAck(`${isa}ST*277*0001~STC*A7:562:85*20261222*U*125********Billing NPI invalid~SE*3*0001~`)).toEqual({ ok: false, message: "Turned away: A7:562:85 Billing NPI invalid" });
    expect(readAck(undefined)).toEqual({ ok: true, message: "" });
  });

  it("splits a subscriber's name either way it's written", () => {
    expect(splitName("Mendoza, Rosa")).toEqual({ firstName: "Rosa", lastName: "Mendoza" });
    expect(splitName("Rosa María Mendoza")).toEqual({ firstName: "Rosa María", lastName: "Mendoza" });
  });

  it("reads who a payment file pays, to route it to the right practice", () => {
    const x = [
      "ISA*00*          *00*          *ZZ*60054          *ZZ*STATXD         *261220*0900*^*00501*000000101*0*P*:",
      "GS*HP*60054*STATXD*20261220*0900*101*X*005010X221A1",
      "ST*835*0001",
      "BPR*I*80*C*ACH*CCP*01*999999999*DA*123456*1234567890**01*999999999*DA*654321*20261220",
      "TRN*1*EFT889*1234567890",
      "N1*PR*AETNA*XV*60054",
      "N1*PE*MESA FAMILY MEDICINE*XX*1234567893",
      "REF*TJ*741234567",
      "CLP*4041*1*120*80**12*E1*11",
      "SE*9*0001",
      "GE*1*101",
      "IEA*1*000000101",
    ].join("~");
    expect(parse835(x)).toMatchObject({ payer_name: "AETNA", payee_npi: "1234567893", payee_tin: "741234567", claims: [{ claim_number: "4041" }] });
  });
});

describe("DoseSpot's single sign-on", () => {
  it("hashes the phrase with the clinic key, as DoseSpot checks it", () => {
    const phrase = "A".repeat(32);
    const { code, verify } = ssoCodes("clinic-key-123", "5678", phrase);
    const h = (s: string) => createHash("sha512").update(s).digest("base64").replace(/==$/, "");
    expect(code).toBe(phrase + h(phrase + "clinic-key-123"));
    expect(verify).toBe(h("A".repeat(22) + "5678" + "clinic-key-123"));
    expect(code.length).toBe(32 + 86);
  });

  it("opens the patient DoseSpot knows, or fills in a new one", () => {
    const base = { clinicId: "1234", clinicKey: "k", userId: "5678", phrase: "B".repeat(32) };
    const pt = { id: null, first_name: "Rosa", last_name: "Mendoza", dob: "1979-02-14", sex: "F", phone: "2105550142", address: "12 Elm", city: "San Antonio", state: "TX", zip: "78205" };
    const fresh = new URL(ssoUrl({ ...base, patient: pt }));
    expect(fresh.pathname).toBe("/LoginSingleSignOn.aspx");
    expect(Object.fromEntries(["SingleSignOnClinicId", "SingleSignOnUserId", "FirstName", "DateOfBirth", "Gender", "ZipCode"].map((k) => [k, fresh.searchParams.get(k)]))).toEqual({
      SingleSignOnClinicId: "1234",
      SingleSignOnUserId: "5678",
      FirstName: "Rosa",
      DateOfBirth: "02/14/1979",
      Gender: "Female",
      ZipCode: "78205",
    });
    const known = new URL(ssoUrl({ ...base, patient: { ...pt, id: "9001" } }));
    expect(known.searchParams.get("PatientId")).toBe("9001");
    expect(known.searchParams.get("FirstName")).toBeNull();
  });
});
