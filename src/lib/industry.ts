import type { Enum } from "@/lib/database.types";

export type Industry = Enum<"industry">;
export type Role = Enum<"member_role">;

export type NavItem = { href: string; label: string; roles?: Role[] };

const ALL: Role[] = ["owner", "manager", "provider", "front_desk", "billing", "staff"];
const MONEY: Role[] = ["owner", "manager", "billing", "front_desk"];
const LEAD: Role[] = ["owner", "manager"];
const BOOKS: Role[] = ["owner", "manager", "billing"];

type Config = {
  label: string;
  /** What this business calls the people it serves. */
  people: string;
  person: string;
  billing: string;
  nav: NavItem[];
};

/**
 * One system, four kinds of business. The data model is shared; what
 * changes is the vocabulary and which rooms are on the floor plan.
 */
export const INDUSTRY: Record<Industry, Config> = {
  clinic: {
    label: "Clinic",
    people: "Patients",
    person: "patient",
    billing: "Billing",
    nav: [
      { href: "", label: "Today" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Patients" },
      { href: "refills", label: "Refills", roles: ["owner", "provider", "front_desk", "billing"] },
      { href: "claims", label: "Claims", roles: ["owner", "manager", "billing", "provider"] },
      { href: "inventory", label: "Inventory" },
      { href: "billing", label: "Patient bills", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  restaurant: {
    label: "Restaurant",
    people: "Customers",
    person: "customer",
    billing: "Sales",
    nav: [
      { href: "", label: "Today" },
      { href: "orders", label: "Orders" },
      { href: "menu", label: "Menu" },
      { href: "inventory", label: "Inventory" },
      { href: "people", label: "Customers" },
      { href: "billing", label: "Sales", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
  contractor: {
    label: "Contractor",
    people: "Clients",
    person: "client",
    billing: "Invoices",
    nav: [
      { href: "", label: "Today" },
      { href: "jobs", label: "Jobs" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Clients" },
      { href: "inventory", label: "Materials" },
      { href: "billing", label: "Invoices", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "team", label: "Crew" },
    ],
  },
  wellness: {
    label: "Gym & studio",
    people: "Members",
    person: "member",
    billing: "Billing",
    nav: [
      { href: "", label: "Today" },
      { href: "check-in", label: "Check-in" },
      { href: "schedule", label: "Schedule" },
      { href: "people", label: "Members" },
      { href: "memberships", label: "Plans" },
      { href: "inventory", label: "Inventory" },
      { href: "billing", label: "Billing", roles: MONEY },
      { href: "money", label: "Money", roles: BOOKS },
      { href: "team", label: "Team" },
    ],
  },
};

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
];
