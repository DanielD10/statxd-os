import "server-only";
import { createHash, randomBytes } from "node:crypto";

/**
 * DoseSpot: electronic prescribing (and EPCS for controlled substances), opened
 * for one prescriber and one patient by single sign-on. DoseSpot is where the
 * prescription is written, checked against interactions and sent to the pharmacy.
 */
export const dosespotBase = () => (process.env.DOSESPOT_ENV === "production" ? "https://my.dosespot.com" : "https://my.staging.dosespot.com");

const PHRASE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** DoseSpot's single sign-on: a random phrase, and SHA-512 hashes of it with the clinic key, base64 without trailing "==". */
export function ssoCodes(clinicKey: string, userId: string, phrase = randomPhrase()) {
  const hash = (s: string) => {
    const b64 = createHash("sha512").update(s, "utf8").digest("base64");
    return b64.endsWith("==") ? b64.slice(0, -2) : b64;
  };
  return {
    code: phrase + hash(phrase + clinicKey),
    verify: hash(phrase.slice(0, 22) + userId + clinicKey),
  };
}

function randomPhrase() {
  const bytes = randomBytes(32);
  return Array.from(bytes, (b) => PHRASE[b % PHRASE.length]).join("");
}

export type ErxPatient = {
  id: string | null;
  first_name: string;
  last_name: string;
  dob: string | null;
  sex: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
};

/** The link that opens DoseSpot signed in as the prescriber, on this patient (adding them if DoseSpot doesn't know them yet). */
export function ssoUrl(o: { clinicId: string; clinicKey: string; userId: string; patient: ErxPatient; phrase?: string }) {
  const { code, verify } = ssoCodes(o.clinicKey, o.userId, o.phrase);
  const p = o.patient;
  const q = new URLSearchParams({
    SingleSignOnClinicId: o.clinicId,
    SingleSignOnUserId: o.userId,
    SingleSignOnPhraseLength: "32",
    SingleSignOnCode: code,
    SingleSignOnUserIdVerify: verify,
  });
  if (p.id) q.set("PatientId", p.id);
  else {
    q.set("FirstName", p.first_name);
    q.set("LastName", p.last_name);
    if (p.dob) q.set("DateOfBirth", `${p.dob.slice(5, 7)}/${p.dob.slice(8, 10)}/${p.dob.slice(0, 4)}`);
    if (p.sex) q.set("Gender", p.sex === "F" ? "Female" : p.sex === "M" ? "Male" : "Unknown");
    if (p.address) q.set("Address1", p.address);
    if (p.city) q.set("City", p.city);
    if (p.state) q.set("State", p.state);
    if (p.zip) q.set("ZipCode", p.zip);
    if (p.phone) {
      q.set("PrimaryPhone", p.phone);
      q.set("PrimaryPhoneType", "Cell");
    }
  }
  return `${dosespotBase()}/LoginSingleSignOn.aspx?${q}`;
}
