import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseCsv, readSheet, sheetFrom, toCsv } from "@/lib/import/csv";
import { autoMap, detectSource, missing } from "@/lib/import/map";
import { goesIn, prepare } from "@/lib/import/prepare";
import { date, dateOrder, dateTime, email, minutes, money, phone10, time } from "@/lib/import/values";
import { readXlsx } from "@/lib/import/xlsx";

const NOW = new Date("2026-12-21T12:00:00Z");

describe("reading files", () => {
  it("handles quotes, commas, line breaks and BOMs", () => {
    const rows = parseCsv('\uFEFFName,Notes\r\n"Garza, Maria","Line one\nline ""two"""\r\nBo,x\r\n');
    expect(rows).toEqual([
      ["Name", "Notes"],
      ["Garza, Maria", 'Line one\nline "two"'],
      ["Bo", "x"],
    ]);
  });

  it("reads semicolon and tab files", () => {
    expect(readSheet("a;b\n1;2\n").rows).toEqual([["1", "2"]]);
    expect(readSheet("a\tb\n1\t2\n").headers).toEqual(["a", "b"]);
  });

  it("skips report titles above the columns and totals below", () => {
    const s = readSheet(
      ["Acme Plumbing", "A/R Aging Detail", "As of December 21, 2026", "", "Date,Transaction Type,Num,Customer,Due Date,Amount,Open Balance", "11/02/2026,Invoice,1042,Maria Garza,12/02/2026,185.00,185.00", "TOTAL,,,,,185.00,185.00"].join("\n"),
    );
    expect(s.headers[3]).toBe("Customer");
    expect(s.rows).toHaveLength(1);
  });

  it("writes CSV that Excel won't run as a formula", () => {
    expect(toCsv([["=HYPERLINK(1)", "-45.00", 'say "hi"']])).toBe(`'=HYPERLINK(1),-45.00,"say ""hi"""\r\n`);
  });

  it("reads the first sheet of an Excel file, dates included", () => {
    const file = zipSync({
      "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="Clients" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      "xl/sharedStrings.xml": strToU8("<sst><si><t>Name</t></si><si><t>Birthday</t></si><si><r><t>Maria </t></r><r><t>Garza &amp; Co</t></r></si><si><t>Phone</t></si></sst>"),
      "xl/styles.xml": strToU8('<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>'),
      "xl/worksheets/sheet1.xml": strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>3</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" s="1"><v>31120</v></c><c r="C2"><v>2105550134</v></c></row></sheetData></worksheet>',
      ),
    });
    const s = sheetFrom(readXlsx(file));
    expect(s.headers).toEqual(["Name", "Birthday", "Phone"]);
    expect(s.rows[0]).toEqual(["Maria Garza & Co", "1985-03-14", "2105550134"]);
  });

  it("says so when a file isn't a workbook", () => {
    expect(() => readXlsx(strToU8("just text"))).toThrow(/Excel/);
  });
});

describe("reading values", () => {
  it("phones: dashes, country code, extensions, fakes", () => {
    expect(phone10("(210) 555-0134")).toBe("2105550134");
    expect(phone10("+1 210.555.0134")).toBe("2105550134");
    expect(phone10("210-555-0134 ext 22")).toBe("2105550134");
    expect(phone10("555-0134")).toBeNull();
    expect(phone10("123-456-7890")).toBeNull();
  });

  it("emails", () => {
    expect(email(" Maria@Example.COM ")).toBe("maria@example.com");
    expect(email("maria@")).toBeNull();
  });

  it("dates in every order people write them", () => {
    expect(date("03/14/1985")).toBe("1985-03-14");
    expect(date("14/03/1985", "dmy")).toBe("1985-03-14");
    expect(date("1985-03-14")).toBe("1985-03-14");
    expect(date("March 14th, 1985")).toBe("1985-03-14");
    expect(date("14 Mar 1985")).toBe("1985-03-14");
    expect(date("2/30/2026")).toBeNull();
    expect(date("3/14/85", "mdy", { birthday: true, now: NOW })).toBe("1985-03-14");
    expect(date("1/8/27", "mdy", { now: NOW })).toBe("2027-01-08");
    expect(date("45000")).toBe("2023-03-15");
    expect(dateOrder(["01/02/2026", "25/02/2026"])).toBe("dmy");
    expect(dateOrder(["01/02/2026", "02/25/2026"])).toBe("mdy");
  });

  it("times, lengths and money", () => {
    expect(time("2:30 PM")).toBe("14:30");
    expect(time("12:15 a.m.")).toBe("00:15");
    expect(time("9am")).toBe("09:00");
    expect(time("14:30:00")).toBe("14:30");
    expect(time("25:00")).toBeNull();
    expect(minutes("1h 30m")).toBe(90);
    expect(minutes("1:15")).toBe(75);
    expect(minutes("1.5 hours")).toBe(90);
    expect(minutes("45 min")).toBe(45);
    expect(money("$1,204.50")).toBe(1204.5);
    expect(money("(45.00)")).toBe(-45);
    expect(money("1.234,56")).toBe(1234.56);
    expect(money("-")).toBe(0);
    expect(money("n/a")).toBeNull();
  });

  it("a booking's date and time in one cell", () => {
    expect(dateTime("1/8/2027 10:30 AM", "mdy", "America/Chicago")).toEqual({ date: "2027-01-08", time: "10:30" });
    expect(dateTime("2027-01-08T16:30:00Z", "ymd", "America/Chicago")).toEqual({ date: "2027-01-08", time: "10:30" });
    expect(dateTime("Jan 8, 2027", "mdy", "America/Chicago")).toEqual({ date: "2027-01-08", time: null });
  });
});

describe("matching columns", () => {
  it("knows a QuickBooks aging report and maps the open balance, not the original amount", () => {
    const headers = ["Date", "Transaction Type", "Num", "Customer", "Due Date", "Amount", "Open Balance"];
    const rows = [["11/02/2026", "Invoice", "1042", "Maria Garza", "12/02/2026", "185.00", "120.00"]];
    expect(detectSource(headers)).toBe("QuickBooks");
    const map = autoMap("balances", headers, rows);
    expect(map[3]).toBe("name");
    expect(map[6]).toBe("amount");
    expect(map[5]).toBeNull();
    expect(map[0]).toBe("issued_on");
    expect(map[4]).toBe("due_on");
    expect(map[2]).toBe("number_ref");
    expect(missing("balances", map)).toEqual([]);
  });

  it("maps a Square customer export, phones and all", () => {
    const headers = ["First Name", "Last Name", "Email Address", "Phone Number", "Birthday", "Street Address 1", "City", "State", "Postal Code", "Memo", "Square Customer ID"];
    expect(detectSource(headers)).toBe("Square");
    const map = autoMap("people", headers, [["Maria", "Garza", "m@x.com", "2105550134", "1985-03-14", "412 Elm", "San Antonio", "TX", "78209", "", "ABC"]]);
    expect(map).toEqual(["first_name", "last_name", "email", "phone", "dob", "address", "city", "state", "zip", "notes", null]);
  });

  it("keeps a column out when its values don't fit, and says what's missing", () => {
    const map = autoMap("balances", ["Name", "Due"], [["Maria", "12/02/2026"]]);
    expect(map[1]).toBe("due_on");
    expect(missing("balances", map)).toEqual(["amount owed"]);
  });
});

describe("preparing rows", () => {
  const tz = "America/Chicago";

  it("people: names split, phones picked by type, address joined, bad values left off", () => {
    const headers = ["Client", "Home Phone", "Mobile", "Email", "DOB", "Address", "City", "State", "Zip", "Language"];
    const rows = [
      ["Garza, Maria", "(210) 555-0100", "(210) 555-0134", "maria@example.com", "3/14/85", "412 Elm St", "San Antonio", "TX", "78209", "Spanish"],
      ["Bo", "555", "", "not-an-email", "never", "", "", "", "", ""],
      ["", "2105550199", "", "", "", "", "", "", "", ""],
    ];
    const map = autoMap("people", headers, rows);
    const [a, b, c] = prepare("people", headers, rows, map, tz, NOW);
    expect(a.values).toMatchObject({ first_name: "Maria", last_name: "Garza", phone: "2105550134", email: "maria@example.com", dob: "1985-03-14", address: "412 Elm St, San Antonio, TX 78209", lang: "es" });
    expect(goesIn(a)).toBe(true);
    expect(b.values.first_name).toBe("Bo");
    expect(b.problems.map((p) => p.level)).toEqual(["warn", "warn", "warn"]);
    expect(goesIn(b)).toBe(true);
    expect(goesIn(c)).toBe(false);
  });

  it("balances: zero and credits are skipped, a missing amount is an error", () => {
    const headers = ["Customer", "Open Balance"];
    const rows = [
      ["Maria Garza", "$185.00"],
      ["Bo Diaz", "0.00"],
      ["Al Ruiz", "(20.00)"],
      ["Ann Lee", "lots"],
    ];
    const out = prepare("balances", headers, rows, ["name", "amount"], tz, NOW);
    expect(out[0].values).toMatchObject({ first_name: "Maria", last_name: "Garza", amount: "185" });
    expect(out.map(goesIn)).toEqual([true, false, false, false]);
    expect(out[1].problems[0].level).toBe("skip");
    expect(out[2].problems[0].level).toBe("skip");
    expect(out[3].problems[0].level).toBe("error");
  });

  it("bookings: a start written as one cell gives the date and time", () => {
    const headers = ["Patient Name", "Start", "Duration", "Provider"];
    const rows = [["Maria Garza", "01/08/2027 10:30 AM", "1h", "Dr. Ruiz"], ["Bo Diaz", "someday", "", ""]];
    const map = autoMap("appointments", headers, rows);
    expect(map).toEqual(["name", "date", "minutes", "staff"]);
    const [a, b] = prepare("appointments", headers, rows, map, tz, NOW);
    expect(a.values).toMatchObject({ date: "2027-01-08", time: "10:30", minutes: "60", staff: "Dr. Ruiz" });
    expect(goesIn(b)).toBe(false);
  });

  it("someone with only a last name keeps it as their name", () => {
    const [p] = prepare("people", ["First", "Last"], [["", "Tran"]], ["first_name", "last_name"], tz, NOW);
    expect(p.values).toMatchObject({ first_name: "Tran", last_name: "" });
    expect(goesIn(p)).toBe(true);
  });

  it("team: first and last become one name", () => {
    const out = prepare("staff", ["First", "Last", "Role"], [["Ana", "Ruiz", "Therapist"]], ["first_name", "last_name", "title"], tz, NOW);
    expect(out[0].values).toEqual({ name: "Ana Ruiz", title: "Therapist" });
  });
});
