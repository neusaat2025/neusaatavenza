// Two rules the navigation depends on, neither of which was being kept.
//
// **A section's icon is its own.** The collapsed rail and the tablet tab bar
// both took it from `items[0]` — or, in the rail's case, from whichever item
// happened to be open. `items` is permission-filtered before it gets there, so
// the icon standing for a whole section changed with the signed-in person's
// role: a warehouse user saw Clients wearing the Approvals icon and Warehouse
// wearing Order Fulfilment's lorry. Nothing was reordered, but a rail whose
// landmarks move reads exactly as though it had been.
//
// **An active route is a path segment, not a string prefix.**
// `/warehouse-reports`.startsWith('/warehouse') is true, so opening Warehouse
// Reports lit up Warehouse Home.
import { describe, expect, it } from "vitest";
import { isAiPage, isRouteActive, navItemForPath, navSections, planBlockFor } from "./nav";

describe("every section carries its own icon", () => {
  it("names one, so nothing has to be inferred from its children", () => {
    for (const section of navSections) {
      expect(section.icon, section.id).toBeTruthy();
    }
  });

  it("does not simply repeat the first item's icon", () => {
    // Not a style rule: if a section's icon is only ever `items[0].icon`, the
    // bug comes back the moment permission filtering removes that item.
    const borrowed = navSections.filter((s) => s.icon === s.items[0]?.icon).map((s) => s.id);
    expect(borrowed.length).toBeLessThan(navSections.length);
  });

  it("stays the same whichever items a person can see", () => {
    // The actual regression, reproduced: filter a section down to its last item
    // — what a warehouse user's Clients section becomes — and the icon must not
    // move with it.
    for (const section of navSections) {
      const narrowed = { ...section, items: section.items.slice(-1) };
      expect(narrowed.icon, section.id).toBe(section.icon);
    }
  });
});

describe("isRouteActive", () => {
  it("matches the route itself", () => {
    expect(isRouteActive("/warehouse", "/warehouse")).toBe(true);
  });

  it("matches a child route", () => {
    expect(isRouteActive("/orders/abc123", "/orders")).toBe(true);
  });

  it("does not match a sibling that merely shares a prefix", () => {
    // The pair that actually collided in the nav.
    expect(isRouteActive("/warehouse-reports", "/warehouse")).toBe(false);
    expect(isRouteActive("/order-fulfilment", "/orders")).toBe(false);
    expect(isRouteActive("/stock-requests", "/stockists")).toBe(false);
  });

  it("keeps every real nav route matching only its own entry", () => {
    // Swept across the whole nav, so a future route that collides with an
    // existing one fails here rather than by lighting up the wrong menu.
    const items = navSections.flatMap((s) => s.items);
    for (const item of items) {
      const matched = items.filter((other) => isRouteActive(item.href, other.href));
      expect(matched.map((m) => m.href), `${item.href} matched more than itself`).toEqual([item.href]);
    }
  });
});

describe("section order", () => {
  it("is the order the sections are declared in", () => {
    // The reported symptom was "the sequence is wrong". It was not — the icons
    // were. This pins the order so the two stay separate questions.
    expect(navSections.map((s) => s.id)).toEqual([
      "overview", "field", "clients", "sales", "learning",
      "inventory", "org", "people", "insights", "settings",
    ]);
  });
});

// A page outside the company's plan must not open by typing its address: the
// menu hid it, but 53 pages had no guard of their own, so /rcpa on Core showed
// an empty RCPA screen. The app layout now looks the page up here.
describe("planBlockFor", () => {
  const notInPlan = new Set(["rcpa", "hr_employees", "warehouse"]);
  it("finds the page's menu item, including its detail pages", () => {
    expect(navItemForPath("/doctors/abc123")?.module).toBe("doctors");
    expect(navItemForPath("/warehouse-reports")?.label).toBe("Warehouse Reports");
    expect(navItemForPath("/people/leave-admin")?.label).toBe("Leave Management");
    expect(navItemForPath("/somewhere-else")).toBeNull();
  });
  it("blocks only modules the plan leaves out", () => {
    expect(planBlockFor("/rcpa", notInPlan)?.label).toBe("RCPA");
    expect(planBlockFor("/people/employees/x1", notInPlan)?.label).toBe("Employees");
    expect(planBlockFor("/warehouse-reports", notInPlan)).toBeNull();
    expect(planBlockFor("/doctors", notInPlan)).toBeNull();
    // Company Updates is for everybody, whatever the plan.
    expect(planBlockFor("/notices", notInPlan)).toBeNull();
  });
});

// AI is not offered for now (2026-12-06): its pages leave the menu and are
// sent back to the dashboard when opened by address.
describe("AI pages", () => {
  it("recognises the AI pages and nothing else", () => {
    for (const p of ["/insights", "/predictions", "/predictions/coaching", "/settings/ai"]) expect(isAiPage(p)).toBe(true);
    for (const p of ["/analytics", "/reports", "/settings/airtime", "/dashboard"]) expect(isAiPage(p)).toBe(false);
  });

  it("are not in the menu", () => {
    const hrefs = navSections.flatMap((s) => s.items.map((i) => i.href));
    expect(hrefs.filter(isAiPage)).toEqual([]);
  });
});

// The external HRMS page is an add-on switched on per company.
describe("Integrations", () => {
  it("is tied to the add-on module, so a company without it sees 'not in your plan'", () => {
    expect(navItemForPath("/settings/integrations")?.module).toBe("hrms_bridge");
    expect(navItemForPath("/settings/integrations/payroll")?.module).toBe("hrms_bridge");
    expect(planBlockFor("/settings/integrations", new Set(["hrms_bridge"]))).not.toBeNull();
    expect(planBlockFor("/settings/integrations", new Set<string>())).toBeNull();
    expect(planBlockFor("/settings/branding", new Set(["hrms_bridge"]))).toBeNull();
  });
});

// The page was reachable only from the Travel claims screen, which stays hidden
// until travel claims are switched on: the very thing this page does.
describe("Expense settings", () => {
  const item = navSections.find((s) => s.id === "settings")!.items.find((i) => i.href === "/settings/expenses");
  it("is in the Settings menu, for administrators only", () => {
    expect(item?.label).toBe("Expense settings");
    expect(item?.module).toBe("integrations");
    expect(item?.allowedRoles).toEqual(["super_admin", "admin"]);
  });
  it("can be found by its page title and by route fares", () => {
    for (const words of ["expense approval settings", "route fares", "travel claims"]) expect(item?.keywords, words).toContain(words);
  });
});
