/**
 * What can be brought in, the fields each kind of row has, and the column
 * names other systems use for them, so most files map themselves.
 */

export type Entity = "people" | "balances" | "appointments" | "items" | "staff";

export type Kind = "text" | "name" | "phone" | "email" | "date" | "time" | "datetime" | "money" | "number" | "minutes" | "lang" | "tags";

export type Field = {
  key: string;
  label: string;
  kind: Kind;
  /** Several columns can feed one field: phones take the first filled, text joins. */
  many?: boolean;
  aliases: string[];
  hint?: string;
};

export type EntityInfo = {
  entity: Entity;
  title: string;
  blurb: string;
  needs: string;
  fields: Field[];
  /** At least one of these groups must be mapped. */
  required: string[][];
  sample: string[][];
};

const PERSON: Field[] = [
  { key: "name", label: "Full name", kind: "name", aliases: ["name", "full name", "customer", "customer name", "client", "client name", "patient", "patient name", "display name", "contact", "contact name", "member", "member name", "bill to", "guest", "guest name"] },
  { key: "first_name", label: "First name", kind: "text", aliases: ["first name", "first", "firstname", "given name", "fname", "patient first name", "client first name", "first name legal"] },
  { key: "last_name", label: "Last name", kind: "text", aliases: ["last name", "last", "lastname", "surname", "family name", "lname", "patient last name", "client last name"] },
  {
    key: "phone",
    label: "Phone",
    kind: "phone",
    many: true,
    aliases: ["phone", "phone number", "mobile", "mobile phone", "mobile number", "mobile phone number", "cell", "cell phone", "cellphone", "main phone", "home phone", "home number", "work phone", "phone numbers", "main phone #s", "mobile phone #s", "primary phone", "contact phone", "telephone", "tel", "sms", "text number"],
  },
  { key: "email", label: "Email", kind: "email", many: true, aliases: ["email", "e-mail", "email address", "e-mails", "emails", "main email", "primary email", "contact email", "email 1"] },
];

const ADDRESS: Field[] = [
  { key: "address", label: "Street address", kind: "text", many: true, aliases: ["address", "street", "street address", "address 1", "address line 1", "street address 1", "billing street", "billing street 1", "billing address", "address1", "street 1", "service street 1", "mailing address", "home address", "street address 2", "address 2", "address line 2"] },
  { key: "city", label: "City", kind: "text", aliases: ["city", "town", "billing city", "service city", "locality"] },
  { key: "state", label: "State", kind: "text", aliases: ["state", "province", "billing state", "service state", "region", "state/province", "st"] },
  { key: "zip", label: "ZIP", kind: "text", aliases: ["zip", "zip code", "zipcode", "postal code", "postcode", "billing zip", "billing zip code", "service zip code", "postal"] },
];

export const ENTITIES: EntityInfo[] = [
  {
    entity: "people",
    title: "Customers, patients or clients",
    blurb: "Everyone you do business with: names, phones, emails, birthdays and addresses.",
    needs: "A name for each person.",
    fields: [
      ...PERSON,
      { key: "dob", label: "Birthday", kind: "date", aliases: ["dob", "date of birth", "birthday", "birth date", "birthdate", "patient dob", "born"] },
      ...ADDRESS,
      { key: "lang", label: "Language", kind: "lang", aliases: ["language", "lang", "preferred language", "primary language"] },
      { key: "tags", label: "Tags", kind: "tags", many: true, aliases: ["tags", "tag", "groups", "customer groups", "group", "labels", "categories", "segment", "client tags"] },
      { key: "notes", label: "Notes", kind: "text", many: true, aliases: ["notes", "note", "memo", "comments", "comment", "description", "customer notes", "client notes", "internal notes"] },
    ],
    required: [["name", "first_name"]],
    sample: [
      ["First name", "Last name", "Phone", "Email", "Birthday", "Address", "City", "State", "ZIP", "Language", "Notes"],
      ["Maria", "Garza", "(210) 555-0134", "maria@example.com", "03/14/1985", "412 Elm St", "San Antonio", "TX", "78209", "Spanish", "Prefers mornings"],
    ],
  },
  {
    entity: "balances",
    title: "What people owe you",
    blurb: "Open balances from your old system, so collections start on day one. Each line becomes an open bill.",
    needs: "Who owes it and how much.",
    fields: [
      ...PERSON,
      { key: "amount", label: "Amount owed", kind: "money", aliases: ["open balance", "balance", "amount owed", "balance due", "amount due", "due", "outstanding", "patient balance", "balance total", "total due", "remaining", "open amount", "unpaid", "amount"] },
      { key: "issued_on", label: "Bill date", kind: "date", aliases: ["date", "invoice date", "bill date", "issued", "issue date", "transaction date", "service date", "date of service", "dos", "created"] },
      { key: "due_on", label: "Due date", kind: "date", aliases: ["due date", "due", "due on", "payment due"] },
      { key: "number_ref", label: "Their bill number", kind: "text", aliases: ["num", "number", "invoice", "invoice number", "invoice #", "invoice no", "ref", "reference", "statement", "claim", "transaction", "no."] },
      { key: "description", label: "What it's for", kind: "text", aliases: ["description", "memo", "for", "service", "item", "product/service", "memo/description", "details"] },
    ],
    required: [["name", "first_name", "phone", "email"], ["amount"]],
    sample: [
      ["Customer", "Phone", "Invoice date", "Due date", "Num", "Open balance"],
      ["Maria Garza", "210-555-0134", "11/02/2026", "12/02/2026", "1042", "$185.00"],
    ],
  },
  {
    entity: "appointments",
    title: "Bookings",
    blurb: "Upcoming visits and jobs, and past ones for history. Brought-over bookings don't text anyone.",
    needs: "A date and who it's for. Add your team first so each booking has someone to go to.",
    fields: [
      ...PERSON,
      { key: "date", label: "Date", kind: "datetime", aliases: ["date", "appointment date", "start date", "start", "starts", "start time date", "scheduled", "scheduled date", "visit date", "day", "booking date", "start date time", "start datetime", "appointment start"] },
      { key: "time", label: "Start time", kind: "time", aliases: ["time", "start time", "appointment time", "begins", "from", "scheduled time"] },
      { key: "minutes", label: "Length", kind: "minutes", aliases: ["duration", "length", "minutes", "duration (min)", "duration minutes", "mins", "appointment length", "duration (minutes)"] },
      { key: "service", label: "Service", kind: "text", aliases: ["service", "service name", "appointment type", "type", "reason", "appointment reason", "visit type", "class", "treatment", "job type", "service type", "title"] },
      { key: "staff", label: "With", kind: "text", aliases: ["staff", "provider", "staff member", "employee", "team member", "technician", "tech", "stylist", "therapist", "trainer", "assigned to", "resource", "rendering provider", "with", "practitioner", "doctor"] },
      { key: "status", label: "Status", kind: "text", aliases: ["status", "appointment status", "state", "visit status", "booking status"] },
      { key: "price", label: "Price", kind: "money", aliases: ["price", "amount", "total", "cost", "charge", "fee", "service price"] },
      { key: "notes", label: "Notes", kind: "text", many: true, aliases: ["notes", "note", "comments", "memo", "appointment notes", "instructions"] },
    ],
    required: [["name", "first_name", "phone", "email"], ["date"]],
    sample: [
      ["Customer", "Phone", "Date", "Time", "Duration", "Service", "Staff", "Status"],
      ["Maria Garza", "210-555-0134", "01/08/2027", "10:30 AM", "60", "Deep tissue", "Ana", "Booked"],
    ],
  },
  {
    entity: "items",
    title: "Inventory and products",
    blurb: "Parts, supplies and things you sell, with what you have on hand and when to reorder.",
    needs: "A name for each item.",
    fields: [
      { key: "name", label: "Name", kind: "text", aliases: ["name", "item", "item name", "product", "product name", "product/service", "product/service name", "description", "part", "part name", "title"] },
      { key: "sku", label: "SKU", kind: "text", aliases: ["sku", "item code", "part number", "part #", "code", "upc", "barcode", "item #", "item number", "product code"] },
      { key: "category", label: "Category", kind: "text", aliases: ["category", "type", "group", "department", "class", "reporting category"] },
      { key: "unit", label: "Unit", kind: "text", aliases: ["unit", "uom", "unit of measure", "units", "unit type"] },
      { key: "cost", label: "Cost", kind: "money", aliases: ["cost", "unit cost", "purchase cost", "default unit cost", "purchase price", "our cost", "cost price"] },
      { key: "price", label: "Price", kind: "money", aliases: ["price", "sales price", "sales price / rate", "rate", "sale price", "retail price", "unit price", "selling price", "msrp"] },
      { key: "on_hand", label: "On hand", kind: "number", aliases: ["on hand", "qty on hand", "quantity on hand", "quantity", "qty", "stock", "in stock", "current quantity", "count", "inventory"] },
      { key: "reorder_point", label: "Reorder at", kind: "number", aliases: ["reorder point", "reorder at", "reorder level", "min", "minimum", "stock alert", "low stock alert", "par", "par level", "alert quantity"] },
      { key: "reorder_qty", label: "Reorder amount", kind: "number", aliases: ["reorder qty", "reorder quantity", "order qty", "reorder amount", "max", "order quantity"] },
    ],
    required: [["name"]],
    sample: [
      ["Name", "SKU", "Category", "Unit", "Cost", "Price", "On hand", "Reorder at"],
      ['3/4" PVC elbow', "PVC-075-90", "Plumbing", "each", "0.68", "1.50", "120", "40"],
    ],
  },
  {
    entity: "staff",
    title: "Your team",
    blurb: "Everyone who takes bookings or clocks in. Logins are invited separately from Settings.",
    needs: "A name for each person.",
    fields: [
      { key: "name", label: "Name", kind: "name", aliases: ["name", "full name", "employee", "employee name", "staff", "staff name", "team member", "provider", "provider name", "technician"] },
      { key: "first_name", label: "First name", kind: "text", aliases: ["first name", "first", "given name"] },
      { key: "last_name", label: "Last name", kind: "text", aliases: ["last name", "last", "surname"] },
      { key: "title", label: "Title", kind: "text", aliases: ["title", "job title", "role", "position", "job", "credentials", "specialty"] },
      { key: "phone", label: "Phone", kind: "phone", many: true, aliases: ["phone", "mobile", "cell", "phone number", "mobile phone", "cell phone", "work phone"] },
      { key: "bookable", label: "Takes bookings", kind: "text", aliases: ["bookable", "takes bookings", "accepts appointments", "online booking", "can be booked"] },
    ],
    required: [["name", "first_name"]],
    sample: [
      ["Name", "Title", "Phone", "Takes bookings"],
      ["Ana Ruiz", "Massage therapist", "210-555-0177", "Yes"],
    ],
  },
];

export const ENTITY: Record<Entity, EntityInfo> = Object.fromEntries(ENTITIES.map((e) => [e.entity, e])) as Record<Entity, EntityInfo>;

/** Systems people move from, told apart by columns only they export. */
export const SOURCES: { name: string; marks: string[] }[] = [
  { name: "QuickBooks", marks: ["open balance", "transaction type", "num", "product/service", "sales price / rate", "qty on hand", "balance total", "bill to", "main phone", "main email", "company name", "aging"] },
  { name: "Jobber", marks: ["display name", "main phone #s", "mobile phone #s", "e-mails", "billing street 1", "j-id", "client id", "service street 1"] },
  { name: "Tebra", marks: ["patient id", "date of birth", "patient balance", "primary insurance", "appointment reason", "rendering provider", "resource", "patient name"] },
  { name: "Square", marks: ["square customer id", "email address", "phone number", "creation source", "first visit", "last visit", "transaction count", "total spend", "item name", "variation name", "customer groups"] },
  { name: "Mindbody", marks: ["client id", "mobile phone", "home phone", "birth date", "membership", "visits", "client name"] },
  { name: "Housecall Pro", marks: ["mobile number", "home number", "lead source", "customer tags", "job type"] },
  { name: "Vagaro", marks: ["cell phone", "customer since", "last visit date", "stylist", "service provider"] },
];
