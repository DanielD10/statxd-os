import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Social Security numbers and bank account numbers are sealed (AES-256-GCM)
 * before they reach the database, with a key only the server has. The
 * database keeps the sealed text and the last four digits; nobody reading
 * the tables, the backups or the audit log sees the whole number.
 */
const VERSION = "v1:";

const keyFrom = (secret: string) => createHash("sha256").update(secret).digest();

export function sealWith(secret: string, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return VERSION + Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

export function unsealWith(secret: string, sealed: string): string {
  // The demos' made-up numbers are stored as they are.
  if (sealed.startsWith("demo:")) return sealed.slice(5);
  if (!sealed.startsWith(VERSION)) throw new Error("That number wasn't sealed by StatXD.");
  const raw = Buffer.from(sealed.slice(VERSION.length), "base64");
  const d = createDecipheriv("aes-256-gcm", keyFrom(secret), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

const secret = () => {
  const s = process.env.PAYROLL_ENCRYPTION_KEY ?? "";
  if (s.length < 32) throw new Error("SSNs and bank accounts can't be saved until PAYROLL_ENCRYPTION_KEY (32+ characters) is set on the server.");
  return s;
};

export const canSeal = () => (process.env.PAYROLL_ENCRYPTION_KEY ?? "").length >= 32;
export const seal = (plain: string) => sealWith(secret(), plain);
export const unseal = (sealed: string) => (sealed.startsWith("demo:") ? sealed.slice(5) : unsealWith(secret(), sealed));
