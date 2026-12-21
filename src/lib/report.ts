/** What public.money_report returns. */
export type Report = {
  from: string;
  to: string;
  industry: string;
  tax_rate: number;
  money_in: {
    payments: { method: string; amount: number; count: number }[];
    insurance: { amount: number; count: number };
    orders: { amount: number; count: number };
    total: number;
  };
  /** Settled without money coming in. */
  written_off: { amount: number; count: number };
  sales_tax: { months: { month: string; sales: number; taxable: number; tax: number }[]; tax: number };
  cogs: { lines: { category: string; amount: number }[]; total: number };
  labor: { people: { name: string; title: string; pay_type: string; rate: number; hours: number; gross: number }[]; total: number } | null;
  top: { name: string; count: number; amount: number }[];
  ar: { buckets: number[]; count: number };
};
