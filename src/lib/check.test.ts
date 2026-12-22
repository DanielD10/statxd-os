import { describe, expect, it } from "vitest";
import { checkTotals, toCheckItem } from "@/lib/check";

describe("Check", () => {
  it("sends each kind of pay as the kind Check taxes it as", () => {
    const item = toCheckItem("emp_1", "wrk_1", [
      { label: "Regular", kind: "regular", hours: 40, rate: 20, amount: 800 },
      { label: "Overtime", kind: "overtime", hours: 2.5, rate: 30, amount: 75 },
      { label: "Cash tips", kind: "tips", hours: null, rate: null, amount: 120.5 },
      { label: "Holiday bonus", kind: "bonus", hours: null, rate: null, amount: 100 },
      { label: "Mileage", kind: "reimbursement", hours: null, rate: null, amount: 42.1 },
      { label: "Nothing", kind: "bonus", hours: null, rate: null, amount: 0 },
    ]);
    expect(item).toEqual({
      employee: "emp_1",
      earnings: [
        { type: "hourly", amount: "800.00", hours: 40, workplace: "wrk_1" },
        { type: "overtime", amount: "75.00", hours: 2.5, workplace: "wrk_1" },
        { type: "cash_tips", amount: "120.50", workplace: "wrk_1" },
        { type: "bonus", amount: "100.00", workplace: "wrk_1", description: "Holiday bonus" },
      ],
      reimbursements: [{ amount: "42.10", description: "Mileage" }],
    });
    expect(toCheckItem("emp_2", "wrk_1", [{ label: "Salary", kind: "salary", hours: null, rate: null, amount: 2500 }]).earnings).toEqual([{ type: "salaried", amount: "2500.00", workplace: "wrk_1" }]);
  });

  it("reads Check's totals for employees and contractors together", () => {
    expect(checkTotals({ id: "pay_1", status: "draft", payday: "2026-12-31", totals: { employee_gross: "1000.00", contractor_gross: "250.00", employee_net: "812.34", contractor_net: "250.00", company_taxes: "76.50", cash_requirement: "1338.84" } })).toEqual({
      gross: 1250,
      employee_taxes: null,
      employer_taxes: 76.5,
      net: 1062.34,
      cash: 1338.84,
    });
  });
});
