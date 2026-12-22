import type { Enum } from "@/lib/database.types";

export type Industry = Enum<"industry">;
export type Role = Enum<"member_role">;

export type NavItem = { href: string; label: string; roles?: Role[] };

const ALL: Role[] = ["owner", "manager", "provider", "front_desk", "billing", "staff"];
const MONEY: Role[] = ["owner", "manager", "billing", "front_desk"];
const LEAD: Role[] = ["owner", "manager"];
const BOOKS: Role[] = ["owner", "manager", "billing"];

/** The rooms a business can have. */
export type Cap = "schedule" | "jobs" | "orders" | "members" | "clinical" | "production" | "field" | "gifts";

type Config = {
  label: string;
  /** What this business calls the people it serves. */
  people: string;
  person: string;
  billing: string;
  /** What a job is called here, when there are jobs. */
  job?: { one: string; many: string; asset?: string };
  /** What its stock is called. */
  stock: string;
  caps: Cap[];
  nav: NavItem[];
};

/**
 * One system, eight kinds of business. The data model is shared; what
 * changes is the vocabulary and which rooms are on the floor plan.
 */
export const INDUSTRY: Record<Industry, Config> = {
  clinic: {
    label: "Clinic",
    people: "Patients",
    person: "patient",
    billing: "Billing",
    stock: "Inventory",
    caps: ["schedule", "clinical"],
    nav: [
      { href: "", label: "Today" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Patients" },
      { href: "refills", label: "Refills", roles: ["owner", "provider", "front_desk", "billing"] },
      { href: "labs", label: "Labs", roles: ["owner", "provider", "front_desk"] },
      { href: "claims", label: "Claims", roles: ["owner", "manager", "billing", "provider"] },
      { href: "inventory", label: "Inventory" },
      { href: "billing", label: "Patient bills", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  restaurant: {
    label: "Restaurant",
    people: "Customers",
    person: "customer",
    billing: "Sales",
    stock: "Inventory",
    caps: ["orders", "gifts"],
    nav: [
      { href: "", label: "Today" },
      { href: "orders", label: "Orders" },
      { href: "menu", label: "Menu" },
      { href: "inventory", label: "Inventory" },
      { href: "people", label: "Customers" },
      { href: "billing", label: "Sales", roles: MONEY },
      { href: "gift-cards", label: "Gift cards", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  contractor: {
    label: "Contractor",
    people: "Clients",
    person: "client",
    billing: "Invoices",
    job: { one: "job", many: "jobs" },
    stock: "Materials",
    caps: ["jobs", "schedule"],
    nav: [
      { href: "", label: "Today" },
      { href: "jobs", label: "Jobs" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Clients" },
      { href: "inventory", label: "Materials" },
      { href: "billing", label: "Invoices", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Crew" },
    ],
  },
  wellness: {
    label: "Gym & studio",
    people: "Members",
    person: "member",
    billing: "Billing",
    stock: "Inventory",
    caps: ["schedule", "members", "gifts"],
    nav: [
      { href: "", label: "Today" },
      { href: "check-in", label: "Check-in" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Members" },
      { href: "memberships", label: "Plans" },
      { href: "inventory", label: "Inventory" },
      { href: "billing", label: "Billing", roles: MONEY },
      { href: "gift-cards", label: "Gift cards", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  salon: {
    label: "Salon & barber",
    people: "Clients",
    person: "client",
    billing: "Sales",
    stock: "Products",
    caps: ["schedule", "members", "gifts"],
    nav: [
      { href: "", label: "Today" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Clients" },
      { href: "memberships", label: "Packages" },
      { href: "inventory", label: "Products" },
      { href: "billing", label: "Sales", roles: MONEY },
      { href: "gift-cards", label: "Gift cards", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  auto: {
    label: "Auto repair",
    people: "Customers",
    person: "customer",
    billing: "Invoices",
    job: { one: "work order", many: "work orders", asset: "Vehicle" },
    stock: "Parts",
    caps: ["jobs", "schedule"],
    nav: [
      { href: "", label: "Today" },
      { href: "jobs", label: "Work orders" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Customers" },
      { href: "inventory", label: "Parts" },
      { href: "billing", label: "Invoices", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  home_services: {
    label: "Home services",
    people: "Customers",
    person: "customer",
    billing: "Invoices",
    job: { one: "service call", many: "service calls", asset: "Equipment" },
    stock: "Parts",
    caps: ["jobs", "schedule"],
    nav: [
      { href: "", label: "Today" },
      { href: "jobs", label: "Service calls" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Customers" },
      { href: "inventory", label: "Parts" },
      { href: "billing", label: "Invoices", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Techs" },
    ],
  },
  retail: {
    label: "Shop",
    people: "Customers",
    person: "customer",
    billing: "Sales",
    stock: "Products",
    caps: [],
    nav: [
      { href: "", label: "Today" },
      { href: "billing", label: "Sales", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "inventory", label: "Products" },
      { href: "people", label: "Customers" },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  oil_gas: {
    label: "Oil & gas",
    people: "Customers",
    person: "customer",
    billing: "Invoices",
    stock: "Supplies",
    caps: ["production", "field"],
    nav: [
      { href: "", label: "Today" },
      { href: "production", label: "Production" },
      { href: "wells", label: "Wells" },
      { href: "tickets", label: "Field tickets" },
      { href: "equipment", label: "Equipment" },
      { href: "people", label: "Customers" },
      { href: "inventory", label: "Supplies" },
      { href: "billing", label: "Invoices", roles: MONEY },
      { href: "collections", label: "Collections", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "books", label: "Books", roles: BOOKS },
      { href: "team", label: "Crew" },
    ],
  },
};

/** Does this kind of business have that room? */
export const has = (i: Industry, cap: Cap) => INDUSTRY[i].caps.includes(cap);

/** Up top for everyone: the conversations, and AIDE. */
export const TOP: NavItem[] = [
  { href: "inbox", label: "Inbox" },
  { href: "aide", label: "AIDE" },
];

/** Rooms every business has, whatever it does. */
export const SHARED: NavItem[] = [
  { href: "payroll", label: "Payroll", roles: LEAD },
  { href: "pay", label: "My pay", roles: ["provider", "front_desk", "billing", "staff"] },
];

export const SETTINGS: NavItem = { href: "settings", label: "Settings", roles: LEAD };

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Owner",
  manager: "Manager",
  provider: "Provider",
  front_desk: "Front desk",
  billing: "Billing",
  staff: "Staff",
};

export const ROLES = ALL;

export const can = (role: Role, roles?: Role[]) => !roles || roles.includes(role);

export const DEMO_DOORS: { industry: Industry; name: string; place: string; shows: string }[] = [
  { industry: "clinic", name: "Larkspur Family Medicine", place: "A three-provider family practice", shows: "Charts with signed notes, refills waiting on a nurse, vaccines tracked by lot and expiry." },
  { industry: "restaurant", name: "Copper Kettle Coffee", place: "A coffee window with breakfast tacos", shows: "Orders moving from ticket to pickup, recipes that take milk and tortillas off the shelf as they sell." },
  { industry: "contractor", name: "Caliche Roofing & Remodel", place: "A roofing and remodel crew", shows: "Jobs from lead to punch list, estimates that turn into invoices, shingles issued to each job." },
  { industry: "wellness", name: "Ironwood Fitness & Massage", place: "A gym with trainers and massage rooms", shows: "Members checking in at the door, plans that renew, trainer and massage bookings." },
  { industry: "oil_gas", name: "Escondido Draw Energy", place: "An Eagle Ford operator with its own service crew", shows: "Every well gauged every day, what changed overnight, and field tickets signed on location and billed." },
];
