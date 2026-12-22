/** How a saved card reads: "Visa ending 4242, expires 8/29". */
const BRANDS: Record<string, string> = {
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
  diners: "Diners Club",
  jcb: "JCB",
  unionpay: "UnionPay",
};

export function cardName(c: { brand: string | null; last4: string | null; exp_month?: number | null; exp_year?: number | null }, withExpiry = true) {
  const brand = c.brand ? (BRANDS[c.brand] ?? c.brand.charAt(0).toUpperCase() + c.brand.slice(1)) : "Card";
  const end = c.last4 ? ` ending ${c.last4}` : "";
  const exp = withExpiry && c.exp_month && c.exp_year ? `, expires ${c.exp_month}/${String(c.exp_year).slice(-2)}` : "";
  return `${brand}${end}${exp}`;
}

export const CHARGE_STATUS: Record<string, string> = {
  pending: "Starting",
  processing: "Charging",
  succeeded: "Paid",
  failed: "Declined",
  cancelled: "Cancelled",
};

export const CHARGE_KIND: Record<string, string> = {
  autopay: "Autopay",
  card_on_file: "Card on file",
  reader: "Card reader",
};
