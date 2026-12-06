/**
 * Which feature area each report's data belongs to.
 *
 * `reports` itself is in every plan, so without this a customer on a plan
 * without Orders could still download the sales registers. A report is available
 * only when the RBAC module that owns its data is enabled for the tenant.
 * `null` means the report belongs to every plan.
 *
 * Deliberately explicit rather than derived from `category`: categories group
 * reports for readers and cut across plans (`market` holds both RCPA and the
 * doctor relationship score). `entitlement.test.ts` fails when a report is added
 * without an entry here, and an unlisted report is refused rather than leaked.
 */
export const REPORT_MODULES: Record<string, string | null> = {
  // activity
  visit_register: "visits",
  missed_call_report: "visits",
  dcr_statement: "dcr",
  dcr_approval_status: "dcr",
  joint_working_report: "dcr",
  // compliance
  visit_integrity: "compliance",
  selfie_verification: "compliance",
  strike_lock_register: "compliance",
  field_day_alert: "live",
  audit_trail: null,
  // coverage
  coverage_analysis: "coverage",
  coverage_gaps: "coverage",
  call_frequency_compliance: "coverage",
  hq_coverage: "coverage",
  // engagement
  cme_event_statement: "events",
  event_attendance: "events",
  detailing_sessions: "detailing",
  learning_progress: "elearning",
  // expenses
  expense_statement: "expenses",
  expense_summary_by_head: "expenses",
  expense_approval_status: "expenses",
  expense_budget_vs_actual: "expenses",
  allowance_rate_card: "expenses",
  // field force
  field_working_days: "visits",
  rep_performance: "visits",
  target_vs_achievement: "coverage", // reads RepTarget: call targets, not sales targets
  distance_travelled: "live",
  // market
  rcpa_report: "rcpa",
  competitor_brand_analysis: "rcpa",
  prescription_intent: "rcpa",
  doctor_relationship_score: "doctors",
  // masters
  doctor_master: "doctors",
  territory_assignment_map: "territories",
  unmapped_customers: "doctors",
  duplicate_doctors: "doctors",
  product_price_list: "products",
  user_hierarchy: "users",
  // sales
  primary_sales_register: "orders",
  incentive_payout_register: "targets",
  secondary_sales_register: "secondary_orders",
  primary_vs_secondary: "orders",
  product_wise_sales: "orders",
  stockist_wise_sales: "orders",
  chemist_wise_sales: "secondary_orders",
  gst_summary: "orders",
  order_status_pending: "orders",
  outstanding_receivables: "orders",
  free_goods_discount: "orders",
  // samples
  sample_issue_register: "samples",
  sample_accountability: "samples",
  territory_sample_stock: "samples",
  sample_stock_ledger: "samples",
  unbacked_sample_movements: "samples",
  batch_expiry: "batches",
  sample_plan_variance: "samples",
  sample_valuation_summary: "samples",
  // tour plan
  monthly_tour_plan: "tour_plan",
  tour_plan_approval_status: "tour_plan",
  tp_vs_dcr: "tour_plan",
  tour_plan_sample_requirement: "samples",
  // warehouse
  warehouse_stock_availability: "inventory",
  warehouse_low_stock_reorder: "inventory",
  warehouse_batch_expiry: "batches",
  warehouse_inventory_movements: "inventory",
  warehouse_goods_receipts: "inventory",
  warehouse_inventory_exceptions: "inventory",
  warehouse_order_fulfilment: "order_fulfilment",
  warehouse_shipments: "order_fulfilment",
  warehouse_stock_requests: "stock_requests",
};

/**
 * Is this report available given the modules the tenant's plan blocks?
 * Nothing blocked (no plan, or the full plan) allows every report.
 */
export function reportInPlan(reportId: string, blockedModules: ReadonlySet<string>): boolean {
  if (blockedModules.size === 0) return true;
  const module = REPORT_MODULES[reportId];
  if (module === undefined) return false;
  return module === null || !blockedModules.has(module);
}
