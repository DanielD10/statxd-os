import { describe, expect, it, vi } from "vitest";
import { fill, sendOne, type Claimed } from "./outbox";
import { checkoutParams } from "./stripe";

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => fn() }));

const row = (o: Omit<Partial<Claimed>, "workspace"> & { workspace?: Partial<Claimed["workspace"]> } = {}): Claimed => ({
  id: "1",
  kind: "dunning",
  channel: "sms",
  body: "Caliche Roofing: your balance of $420.00 is past due. Pay here: {link}",
  link_token: "tok_tok_tok_tok_tok_tok_",
  phone: "2105550100",
  email: null,
  opted_out: false,
  signed: { texting: false, email: false },
  ...o,
  workspace: { slug: "caliche-roofing", name: "Caliche Roofing", industry: "contractor", phi_enabled: false, is_demo: false, ...o.workspace },
});

describe("texts going out", () => {
  it("fills in the pay link and the booking page", () => {
    expect(fill(row(), "https://os.statxd.com")).toBe("Caliche Roofing: your balance of $420.00 is past due. Pay here: https://os.statxd.com/pay/tok_tok_tok_tok_tok_tok_");
    expect(fill(row({ body: "Book it here: {book}" }), "https://os.statxd.com")).toBe("Book it here: https://os.statxd.com/p/caliche-roofing");
    expect(fill(row({ body: "Sign here: {link}", link_token: "sign:abcabcabcabcabcabcabcabc" }), "https://os.statxd.com")).toBe("Sign here: https://os.statxd.com/sign/abcabcabcabcabcabcabcabc");
    expect(fill(row({ body: "Join here: {link}", link_token: "visit:abcabcabcabcabcabcabcabc" }), "https://os.statxd.com")).toBe("Join here: https://os.statxd.com/visit/abcabcabcabcabcabcabcabc");
  });

  it("never sends from a demo, to someone who said STOP, or a clinic's texts without the agreements", async () => {
    const never = (async () => {
      throw new Error("should not send");
    }) as unknown as typeof fetch;
    expect((await sendOne(row({ workspace: { is_demo: true } }), "x", never)).status).toBe("logged");
    expect((await sendOne(row({ opted_out: true }), "x", never)).status).toBe("skipped");
    expect((await sendOne(row({ workspace: { industry: "clinic", phi_enabled: false } }), "x", never)).status).toBe("logged");
    expect((await sendOne(row({ workspace: { industry: "clinic", phi_enabled: true } }), "x", never))).toEqual({ status: "held", note: "Waiting on StatXD's texting agreement (BAA)." });
  });

  it("sends through Twilio when a number is connected", async () => {
    process.env.TWILIO_ACCOUNT_SID = "AC1";
    process.env.TWILIO_AUTH_TOKEN = "t";
    process.env.TWILIO_FROM = "+12105550000";
    const calls: { url: string; body: string }[] = [];
    const ok = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      return new Response("{}", { status: 201 });
    }) as unknown as typeof fetch;
    expect((await sendOne(row({ workspace: { industry: "clinic", phi_enabled: true }, signed: { texting: true, email: false } }), "Hello", ok)).status).toBe("sent");
    expect(calls[0].url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
    expect(new URLSearchParams(calls[0].body).get("To")).toBe("+12105550100");
    delete process.env.TWILIO_ACCOUNT_SID;
  });
});

describe("Stripe checkout", () => {
  it("charges the business's own account and never says what the payment was for", () => {
    const p = checkoutParams({ business: "Larkspur Family Medicine", cents: 4250, site: "https://os.statxd.com", token: "abc", workspaceId: "w1", contactId: "c1" });
    expect(p["line_items[0][price_data][unit_amount]"]).toBe("4250");
    expect(p["line_items[0][price_data][product_data][name]"]).toBe("Payment to Larkspur Family Medicine");
    expect(p.success_url).toBe("https://os.statxd.com/pay/abc?paid=1");
    expect(p["metadata[token]"]).toBe("abc");
    expect(Object.values(p).join(" ")).not.toMatch(/visit|strep|exam/i);
  });
});
