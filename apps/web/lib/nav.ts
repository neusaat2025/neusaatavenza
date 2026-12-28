import {
  Award,
  Briefcase,
  DoorOpen,
  Landmark,
  ShieldAlert,
  FileSignature,
  UserPlus,
  BadgeIndianRupee,
  Calculator,
  HandCoins,
  BadgePercent,
  Banknote,
  Route,
  FileText,
  Layers,
  MapPinCheck,
  Fingerprint,
  Timer,
  Contact,
  CreditCard,
  IdCard,
  SlidersHorizontal,
  LayoutDashboard,
  MapPin,
  Users,
  CalendarClock,
  ClipboardList,
  Pill,
  Receipt,
  BarChartBig,
  Building2,
  UsersRound,
  Trophy,
  Sparkles,
  FileBarChart2,
  ShieldCheck,
  Settings,
  UserCog,
  ShoppingCart,
  Store,
  KeyRound,
  Paintbrush,
  ShoppingBag,
  FlaskConical,
  Tag,
  Warehouse,
  PackageSearch,
  CalendarRange,
  CalendarCog,
  CalendarCheck,
  ClipboardCheck,
  Target,
  Gift,
  Network,
  Presentation,
  CalendarHeart,
  CalendarDays,
  Tractor,
  GraduationCap,
  Unlock,
  Telescope,
  Webhook,
  Megaphone,
  FileCheck2,
  Boxes,
  PackagePlus,
  Truck,
  BookOpen,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  label: string;
  short: string;
  href: string;
  icon: LucideIcon;
  /** Module id used to check RBAC permissions */
  module: string;
  /** Extra words the page search matches for this item. */
  keywords?: string;
  /** Tenant master AI policy must also be enabled. */
  requiresAi?: boolean;
  /** Configuration routes that are intentionally restricted by product role. */
  allowedRoles?: Array<"super_admin" | "admin" | "manager" | "mr" | "employee">;
}

export interface NavSection {
  id: string;
  label: string;
  /**
   * The section's own icon, for the collapsed rail and the tablet tab bar.
   *
   * Explicit rather than borrowed from `items[0]`, which is what it used to be.
   * `items` is permission-filtered before it reaches either of those, so the
   * first surviving item — and therefore the icon standing for the whole
   * section — changed with the signed-in person's role: a warehouse user saw
   * Clients wearing the Approvals icon and Warehouse wearing Order Fulfilment's
   * lorry. The collapsed rail additionally swapped in whichever item was open,
   * so the same section changed icon as you navigated.
   *
   * A navigation rail is a set of fixed landmarks. When its icons move, nothing
   * is reordered but everything reads as though it were.
   */
  icon: LucideIcon;
  items: NavItem[];
}

/**
 * Whether this route is the one on screen.
 *
 * `startsWith(href)` alone also matches a sibling that merely shares a prefix —
 * `/warehouse-reports` matched `/warehouse`, so opening Warehouse Reports lit up
 * Warehouse Home instead. The boundary check is what makes it a path segment
 * rather than a string prefix.
 */
export function isRouteActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export const navSections: NavSection[] = [
  {
    id: "overview",
    label: "Overview",
    icon: LayoutDashboard,
    items: [
      { label: "Dashboard",     short: "Dash",  href: "/dashboard", icon: LayoutDashboard, module: "dashboard" },
      { label: "Live Tracking", short: "Live",  href: "/live",      icon: MapPin,          module: "live" },
      // The field-day manager endpoints had no web client at all until now;
      // alerts could only be actioned from the phone.
      { label: "Field Days",    short: "Days",  href: "/field-days", icon: CalendarClock,  module: "live" },
      { label: "Company Updates", short: "News", href: "/notices", icon: Megaphone, module: "dashboard" },
    ],
  },
  {
    id: "field",
    label: "Field",
    icon: CalendarRange,
    items: [
      { label: "Tour Plan",     short: "Tour",  href: "/tour-plan",  icon: CalendarRange,   module: "tour_plan" },
      { label: "Daily Plan",    short: "Day",   href: "/daily-plan", icon: CalendarDays,    module: "daily_plan" },
      { label: "Coverage",      short: "Cov",   href: "/coverage",   icon: Target,          module: "coverage" },
      { label: "Visits",        short: "Visit", href: "/visits",     icon: CalendarClock,   module: "visits" },
      { label: "DCR",           short: "DCR",   href: "/dcr",        icon: ClipboardList,   module: "dcr" },
      { label: "e-Detailing",   short: "Dtl",   href: "/detailing",  icon: Presentation,    module: "detailing" },
      { label: "RCPA",          short: "RCPA",  href: "/rcpa",       icon: BarChartBig,     module: "rcpa" },
      { label: "Samples",       short: "Smpl",  href: "/samples",    icon: Pill,            module: "samples" },
      { label: "Expenses",      short: "Exp",   href: "/expenses",   icon: Receipt,         module: "expenses" },
      { label: "Events / CME",  short: "Evnt",  href: "/events",     icon: CalendarHeart,   module: "events" },
    ],
  },
  {
    id: "clients",
    label: "Clients",
    icon: Users,
    items: [
      { label: "Doctors",   short: "Docs", href: "/doctors",   icon: Users,        module: "doctors" },
      { label: "Chemists",  short: "Chem", href: "/chemists",  icon: FlaskConical, module: "chemists" },
      { label: "Stockists", short: "Stck", href: "/stockists", icon: Store,        module: "stockists" },
      { label: "Farms",     short: "Farm", href: "/farms",     icon: Tractor,      module: "farms" },
      { label: "Approvals", short: "Appr", href: "/client-approvals", icon: FileCheck2, module: "client_approvals" },
    ],
  },
  {
    id: "sales",
    label: "Sales",
    icon: ShoppingCart,
    items: [
      { label: "Primary Orders",   short: "P.Ord", href: "/orders",           icon: ShoppingCart,  module: "orders" },
      { label: "Secondary Orders", short: "S.Ord", href: "/secondary-orders", icon: ShoppingBag,   module: "secondary_orders" },
      { label: "Schemes",          short: "Schm",  href: "/schemes",          icon: Tag,           module: "schemes" },
    ],
  },
  {
    id: "learning",
    label: "Learning",
    icon: GraduationCap,
    items: [
      { label: "E-Learning", short: "Learn", href: "/elearning", icon: GraduationCap, module: "elearning" },
    ],
  },
  {
    id: "inventory",
    label: "Warehouse",
    icon: Warehouse,
    items: [
      { label: "Inventory Hub",       short: "Invt", href: "/inventory",         icon: Boxes,          module: "inventory" },
      { label: "Warehouse Home",      short: "Store", href: "/warehouse",        icon: Warehouse,      module: "warehouse" },
      { label: "Stock Requests",      short: "Req", href: "/stock-requests",     icon: PackagePlus,    module: "stock_requests" },
      { label: "Order Fulfilment",    short: "Orders", href: "/order-fulfilment", icon: Truck,           module: "order_fulfilment" },
      { label: "Batch Tracking",      short: "Btch", href: "/batches",           icon: PackageSearch,   module: "batches" },
      { label: "Warehouse Reports",   short: "Reports", href: "/warehouse-reports", icon: FileBarChart2, module: "warehouse_reports" },
    ],
  },
  {
    id: "org",
    label: "Org",
    icon: Network,
    items: [
      { label: "Org Chart",   short: "Org",  href: "/org",         icon: Network,     module: "org" },
      { label: "Headquarters", short: "HQ", href: "/territories", icon: Building2,  module: "territories" },
      { label: "Team",        short: "Team", href: "/team",        icon: UsersRound,  module: "team" },
      { label: "Users",       short: "User", href: "/users",       icon: UserCog,     module: "users" },
      { label: "Compliance",  short: "Comp", href: "/compliance",  icon: ShieldCheck, module: "compliance" },
      { label: "Access Reviews", short: "Acc", href: "/access-reviews", icon: Unlock, module: "compliance" },
    ],
  },
  {
    id: "people",
    label: "People",
    icon: IdCard,
    items: [
      { label: "HR Dashboard",  short: "Dash",  href: "/people/dashboard", icon: LayoutDashboard,   module: "hr_self" },
      { label: "Employees",     short: "Emp",   href: "/people/employees", icon: IdCard,            module: "hr_employees" },
      { label: "HR Setup",      short: "Setup", href: "/people/setup",     icon: SlidersHorizontal, module: "hr_setup" },
      { label: "Leave Management", short: "LvM", href: "/people/leave-admin", icon: CalendarCog,   module: "hr_leave" },
      { label: "My Leave",      short: "Lv",    href: "/people/leave",     icon: CalendarDays,      module: "hr_my_leave" },
      { label: "Attendance",    short: "Att",   href: "/people/attendance", icon: CalendarCheck,    module: "hr_attendance" },
      { label: "My Attendance", short: "MyAt",  href: "/people/my-attendance", icon: ClipboardCheck, module: "hr_my_attendance" },
      { label: "Shifts & Overtime", short: "Shift", href: "/people/shifts", icon: CalendarClock,   module: "hr_shifts" },
      { label: "Biometric Devices", short: "Bio", href: "/people/biometric", icon: Fingerprint,    module: "hr_biometric" },
      { label: "Field Attendance", short: "Field", href: "/people/field-attendance", icon: MapPinCheck, module: "hr_field_attendance" },
      { label: "My Overtime",   short: "OT",    href: "/people/overtime",  icon: Timer,             module: "hr_my_overtime" },
      { label: "Salary Components", short: "Comp", href: "/people/salary-components", icon: Layers, module: "hr_ctc_components" },
      { label: "Compensation",  short: "Pay",   href: "/people/compensation", icon: BadgeIndianRupee,  module: "hr_compensation" },
      { label: "Payroll",       short: "Payrl", href: "/people/payroll",   icon: Banknote,          module: "hr_payroll" },
      { label: "Claims & Incentive Pay", short: "CPay", href: "/people/expense-payroll", icon: Route, module: "hr_payroll" },
      { label: "Agent Payouts", short: "Agents", href: "/people/agent-payouts", icon: BadgePercent, module: "hr_payroll" },
      { label: "Wage Register", short: "Wage",  href: "/people/wage-register", icon: HandCoins,     module: "hr_wage_register" },
      { label: "Tax",           short: "Tax",   href: "/people/tax",       icon: Calculator,        module: "hr_tax" },
      { label: "My Tax",        short: "MyTax", href: "/people/my-tax",    icon: Receipt,           module: "hr_my_tax" },
      { label: "Appraisals",    short: "Appr",  href: "/people/appraisals", icon: Award,           module: "hr_appraisals" },
      { label: "My Appraisal",  short: "MyAppr", href: "/people/my-appraisal", icon: Target,       module: "hr_my_appraisal" },
      { label: "Recruitment",   short: "Hire",  href: "/people/recruitment", icon: Briefcase,      module: "hr_recruitment" },
      { label: "Offer Letters", short: "Offer", href: "/people/offers",    icon: FileSignature,     module: "hr_offers" },
      { label: "Onboarding",    short: "Join",  href: "/people/onboarding", icon: UserPlus,         module: "hr_onboarding" },
      { label: "Exits",         short: "Exit",  href: "/people/exits",     icon: DoorOpen,          module: "hr_offboarding" },
      { label: "Licences",      short: "Lic",   href: "/people/licences",  icon: ShieldAlert,       module: "hr_licences" },
      { label: "Statutory Registers", short: "Stat", href: "/people/statutory", icon: Landmark,        module: "hr_statutory" },
      { label: "My Payslips",   short: "Slip",  href: "/people/payslips",  icon: FileText,          module: "hr_my_payslips" },
      { label: "Reporting Lines", short: "Lines", href: "/people/org-chart", icon: Network,         module: "hr_self" },
      { label: "HR Reports",    short: "Rep",   href: "/people/reports",   icon: FileBarChart2,     module: "hr_reports" },
      { label: "HR Roles",      short: "Roles", href: "/people/roles",     icon: ShieldCheck,       module: "hr_roles", allowedRoles: ["admin", "super_admin"] },
      { label: "My HR Profile", short: "Me",    href: "/people/me",        icon: Contact,           module: "hr_self" },
    ],
  },
  {
    id: "insights",
    label: "Reports",
    icon: BarChartBig,
    items: [
      { label: "Leaderboard", short: "Lead",  href: "/leaderboard", icon: Trophy,        module: "leaderboard" },
      { label: "Sales Targets", short: "Tgt", href: "/sales-targets", icon: Target, module: "targets" },
      { label: "Incentives", short: "Inc", href: "/incentives", icon: Gift, module: "targets" },
      { label: "Travel & Attendance", short: "Travel", href: "/travel-attendance", icon: MapPin, module: "travel_attendance" },
      { label: "My Payroll Payments", short: "Payments", href: "/payroll-status", icon: Receipt, module: "payroll_status" },
      { label: "Analytics",   short: "Stats", href: "/analytics",   icon: BarChartBig,   module: "analytics" },
      // AI is not offered for now (2026-12-06): Insights and Predictions are hidden.
      // { label: "Insights",    short: "Signal", href: "/insights",    icon: Sparkles,      module: "insights", requiresAi: true },
      // { label: "Predictions", short: "Pred",  href: "/predictions", icon: Telescope,     module: "insights" },
      { label: "Reports",     short: "Rpts",  href: "/reports",     icon: FileBarChart2, module: "reports" },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    icon: Settings,
    items: [
      { label: "Admin Console",   short: "Admin", href: "/admin",                  icon: UserCog, module: "users" },
      { label: "My plan",         short: "Plan", href: "/settings/plan",         icon: CreditCard, module: "users", allowedRoles: ["super_admin", "admin"] },
      { label: "Warehouse staff", short: "WH",   href: "/settings/warehouse-staff", icon: Warehouse, module: "users", allowedRoles: ["super_admin", "admin"] },
      { label: "Branding",        short: "Brnd", href: "/settings/branding",     icon: Paintbrush, module: "integrations" },
      // External HRMS: an add-on Neusaat switches on per company (module hrms_bridge).
      { label: "Integrations",    short: "Intg", href: "/settings/integrations", icon: Settings, module: "hrms_bridge" },
      // Same page as /expenses/travel/settings; its own address keeps "Expenses" from lighting up too.
      { label: "Expense settings", short: "ExpS", href: "/settings/expenses", icon: Receipt, module: "integrations", allowedRoles: ["super_admin", "admin"], keywords: "expense approval settings approver travel claims route fares kilometres km" },
      { label: "Webhooks",        short: "Hook", href: "/settings/webhooks",     icon: Webhook, module: "integrations" },
      { label: "Security",        short: "Sec",  href: "/settings/security",     icon: ShieldCheck, module: "integrations" },
      // AI is not offered for now (2026-12-06).
      // { label: "AI availability", short: "AI",   href: "/settings/ai",           icon: Sparkles, module: "integrations", allowedRoles: ["super_admin", "admin"] },
      { label: "Review flow",     short: "Flow", href: "/settings/compliance",  icon: Unlock, module: "compliance", allowedRoles: ["super_admin", "admin"] },
      { label: "Access Control",  short: "RBAC", href: "/rbac",                  icon: KeyRound, module: "rbac" },
      { label: "How it works",    short: "Guide", href: "/guide",                 icon: BookOpen, module: "guide" },
    ],
  },
];

const allNavItems = navSections.flatMap((section) => section.items);

/** The menu item a page belongs to: the longest matching address, so detail pages count too. */
/** Pages that exist only for AI, hidden while AI is not offered (2026-12-06). */
const AI_PAGES = ["/insights", "/predictions", "/settings/ai"];
export function isAiPage(pathname: string): boolean {
  return AI_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function navItemForPath(pathname: string): NavItem | null {
  let best: NavItem | null = null;
  for (const item of allNavItems) {
    if (isRouteActive(pathname, item.href) && (!best || item.href.length > best.href.length)) best = item;
  }
  return best;
}

/**
 * The menu item of a page whose module the company's plan leaves out, or null.
 * Only the plan is checked: it applies to everybody in the company, so it never
 * hides a page a role uses through another allow-list (office staff, warehouse).
 */
export function planBlockFor(pathname: string, notInPlan: ReadonlySet<string>): NavItem | null {
  const item = navItemForPath(pathname);
  return item && notInPlan.has(item.module) ? item : null;
}

function navItemByHref(href: string): NavItem {
  const item = allNavItems.find((navItem) => navItem.href === href);
  if (!item) throw new Error(`Missing nav item for ${href}`);
  return item;
}

/** Flat list of primary tab items (first 8 in tabbar). */
export const tabPrimary: NavItem[] = [
  navItemByHref("/dashboard"),
  navItemByHref("/live"),
  navItemByHref("/doctors"),
  navItemByHref("/visits"),
  navItemByHref("/dcr"),
  navItemByHref("/expenses"),
  navItemByHref("/analytics"),
  navItemByHref("/reports"),
];

export const tabSecondary: NavItem[] = navSections
  .flatMap((s) => s.items)
  .filter((i) => !tabPrimary.some((p) => p.href === i.href));

/** Mobile bottom-tab — 5 items + More. */
export const mobileBottomTabs: NavItem[] = tabPrimary.slice(0, 5);
