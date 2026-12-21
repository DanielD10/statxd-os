/** What the payroll functions in the database send back. */

export type PayrollReport = {
  from: string;
  to: string;
  year: number;
  quarter: number | null;
  business: { legal_name: string; ein: string | null; twc_account: string; suta_rate: number; deposit_schedule: "monthly" | "semiweekly" };
  f941: {
    employees: number;
    wages: number;
    fit: number;
    ss_wages: number;
    ss_tips: number;
    medicare_wages: number;
    addl_medicare_wages: number;
    ss_tax: number;
    medicare_tax: number;
    addl_medicare_tax: number;
    actual: number;
  };
  months: { month: string; liability: number }[];
  paydays: { pay_date: string; liability: number }[];
  futa: { wages: number; taxable: number; tax: number };
  twc: { wages: number; taxable: number; tax: number; people: { staff_id: string; name: string; wages: number; taxable: number }[] };
  w2: { staff_id: string; name: string; box1: number; box2: number; box3: number; box4: number; box5: number; box6: number; box7: number; d: number; w: number; tp: number; tt: number }[];
  nec: { staff_id: string; name: string; paid: number; file: boolean }[];
  nec_threshold: number;
};

export type Earning = { label: string; kind: string; hours: number | null; rate: number | null; amount: number };
export type Deduction = { label: string; kind: string; amount: number; pretax: boolean };

export type StubView = {
  stub: {
    id: string;
    staff_id: string;
    kind: "w2" | "1099";
    pay_type: string;
    regular_hours: number;
    overtime_hours: number;
    earnings: Earning[];
    gross: number;
    tips: number;
    reimbursements: number;
    fit: number;
    ss: number;
    medicare: number;
    addl_medicare: number;
    deductions: Deduction[];
    pretax: number;
    post_tax: number;
    net: number;
    employer_ss: number;
    employer_medicare: number;
    futa: number;
    suta: number;
    pay_method: string;
    check_number: number | null;
    notes: string[];
  };
  run: { id: string; number: number; kind: string; status: string; period_start: string; period_end: string; pay_date: string };
  business: { legal_name: string; address: string; city: string; state: string; zip: string; ein: string | null };
  employee: {
    name: string;
    legal_name: string;
    title: string;
    address: string;
    city: string;
    state: string;
    zip: string;
    ssn_last4: string | null;
    bank_last4: string | null;
    filing_status: string;
    w4_on_file: boolean;
  };
  ytd: { gross: number; fit: number; ss: number; medicare: number; pretax: number; post_tax: number; net: number; tips: number };
};

export const FREQUENCY: Record<string, string> = { weekly: "Every week", biweekly: "Every two weeks", semimonthly: "Twice a month", monthly: "Monthly" };

export const ITEM: Record<string, string> = {
  bonus: "Bonus",
  tips: "Cash tips",
  hours: "Hours",
  reimbursement: "Reimbursement",
  commission: "Commission",
  other: "Other pay",
};

export const DEDUCTIONS: Record<string, string> = {
  "401k": "401(k)",
  roth_401k: "Roth 401(k)",
  section125: "Health insurance (pre-tax)",
  hsa: "HSA",
  garnishment: "Garnishment",
  loan: "Loan repayment",
  other: "Other",
};

export const RUN_STATUS: Record<string, string> = { draft: "draft", approved: "approved", paid: "paid", void: "void" };
