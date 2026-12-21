import "server-only";
import { cache } from "react";
import { supabasePublic } from "@/lib/supabase/public";

export type PayView = {
  workspace_id: string;
  contact_id: string;
  business: { name: string; phone: string | null; address: string | null; industry: string; demo: boolean };
  first_name: string;
  bills: { number: number | null; issued_on: string; due_on: string | null; balance: number; label: string }[];
  balance: number;
  plan: { next_amount: number; next_due: string; done: boolean } | null;
  stripe_account: string | null;
};

export const loadPay = cache(async (token: string) => {
  const { data } = await supabasePublic().rpc("pay_view", { p_token: token });
  return data as unknown as PayView | null;
});
