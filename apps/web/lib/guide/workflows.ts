/**
 * "How it works" — the business walkthrough shown at `/guide`.
 *
 * Data only. Every word the guide shows lives here, so updating it means
 * editing this file rather than components, and `workflows.test.ts` can check
 * the content against the app it describes: every `screen` must be a real nav
 * route, every acronym must be in the glossary, every journey must end in an
 * outcome.
 *
 * Written for the client's management, not for users: each journey says who
 * acts, what gets decided and why it matters — never which button to press.
 * It describes what the app does today. Behaviour that is known to fall short
 * is left out rather than presented as a feature.
 */

/** A lane in a journey — who performs the step. */
export type Actor = "rep" | "customer" | "manager" | "warehouse" | "admin" | "system";

/** The four audiences the role filter can narrow the guide to. */
export type AudienceRole = "rep" | "manager" | "warehouse" | "admin";

/** Where the step happens. `sms` is the customer's own phone, not the app. */
export type Platform = "mobile" | "web" | "both" | "sms";

export type BranchTone = "success" | "warning" | "danger" | "info";

export interface Branch {
  label: string;
  /** What happens next on this branch, e.g. the resulting status. */
  result: string;
  tone: BranchTone;
}

export interface Step {
  actor: Actor;
  /** Two to four words — the text on the step card. */
  title: string;
  /** One or two plain sentences — shown when the step is selected. */
  detail: string;
  platform: Platform;
  /** The status the record is in once this step is done. */
  state?: string;
  /** Present when the step is a decision. */
  branches?: Branch[];
  /** The screen where this happens, as a nav `href`. */
  screen?: string;
}

export interface Journey {
  id: string;
  title: string;
  /** One line: what this journey is for. */
  purpose: string;
  steps: Step[];
  /** Where the journey ends up. */
  outcome: string;
  /** Why the business should care. */
  benefit: string;
  /** Who is told, and when. */
  notifies: string[];
}

export interface Chapter {
  id: string;
  title: string;
  summary: string;
  journeys: Journey[];
}

export interface LoopStage {
  id: string;
  label: string;
  caption: string;
  journeyId: string;
}

export interface GlossaryEntry {
  term: string;
  meaning: string;
}

export const ACTORS: Record<Actor, { label: string; color: string; description: string }> = {
  rep:       { label: "Rep",       color: "var(--pr-brand-500)",   description: "Medical representative in the field, working on the mobile app." },
  customer:  { label: "Customer",  color: "var(--pr-text-muted)",  description: "Stockist or chemist placing an order." },
  manager:   { label: "Manager",   color: "var(--pr-accent-500)",  description: "First-line and senior managers who approve and coach." },
  warehouse: { label: "Warehouse", color: "var(--pr-medical-500)", description: "The store team that holds, issues and ships stock." },
  admin:     { label: "Admin",     color: "var(--pr-warning-400)", description: "Head office: set-up, policy and final approvals." },
  system:    { label: "Automatic", color: "var(--pr-text-secondary)", description: "Done by the platform itself, with no one pressing a button." },
};

/** Lane order, top to bottom. Only lanes a journey uses are drawn. */
export const LANE_ORDER: Actor[] = ["rep", "customer", "manager", "warehouse", "admin", "system"];

export const AUDIENCE_ROLES: AudienceRole[] = ["rep", "manager", "warehouse", "admin"];

export const PLATFORMS: Record<Platform, string> = {
  mobile: "Mobile app",
  web: "Web",
  both: "Web and mobile",
  sms: "SMS",
};

/* -------------------------------------------------------------------------- */
/*  Chapters                                                                   */
/* -------------------------------------------------------------------------- */

export const CHAPTERS: Chapter[] = [
  {
    id: "setup",
    title: "Setting up",
    summary: "Head office connects HR, maps the organisation and decides who can do what. Everything else follows from this.",
    journeys: [
      {
        id: "hrms",
        title: "People come from HR",
        purpose: "The user list is never typed in by hand — it mirrors the company HRMS.",
        steps: [
          { actor: "admin", title: "Connect HRMS", detail: "Head office connects the company HRMS once and chooses which departments use the app.", platform: "web", screen: "/settings/integrations" },
          { actor: "system", title: "Sync people", detail: "Employees, designations and reporting lines are copied in. Each person gets a role — rep, manager or admin — from their designation.", platform: "web", state: "Synced" },
          {
            actor: "system", title: "Safety check", detail: "Before anyone is removed, the sync checks the size of the change.", platform: "web",
            branches: [
              { label: "Normal change", result: "Applied automatically", tone: "success" },
              { label: "Over 30% of people would go", result: "Paused for an admin to confirm", tone: "warning" },
            ],
          },
          { actor: "system", title: "Leavers lose access", detail: "People who leave in HRMS are locked out of the app on the next sync. Sign-in and passwords follow HRMS.", platform: "both", state: "Up to date" },
        ],
        outcome: "The app's people, roles and reporting lines always match HR.",
        benefit: "No manual onboarding, no forgotten accounts after someone leaves — and every approval goes to the right manager because reporting lines come from HR.",
        notifies: ["Admins, when a sync is paused for confirmation"],
      },
      {
        id: "org",
        title: "Map the organisation",
        purpose: "Headquarters and the reporting hierarchy decide what each person sees and who approves their work.",
        steps: [
          { actor: "admin", title: "Build the tree", detail: "Set up Routes and Areas beneath each Headquarter.", platform: "web", screen: "/org" },
          { actor: "admin", title: "Assign Headquarters", detail: "Each rep is placed in one or more Headquarters.", platform: "web", screen: "/territories" },
          { actor: "system", title: "Scope everything", detail: "Every doctor, chemist, stockist, order and report carries its Headquarter and optional Route/Area placement, so each person sees only the right clients and managers see their team's.", platform: "both", state: "Scoped" },
        ],
        outcome: "Visibility and reporting roll up the tree automatically.",
        benefit: "Data stays within the team that owns it, and hierarchy reports need no manual consolidation.",
        notifies: [],
      },
      {
        id: "access",
        title: "Decide who can do what",
        purpose: "One set of access rules drives the web, the mobile app and the server.",
        steps: [
          { actor: "admin", title: "Set role access", detail: "For each role and each module, head office picks one level: none, read, write or full.", platform: "web", screen: "/rbac" },
          { actor: "admin", title: "Name the store team", detail: "Head office chooses the department that runs the warehouse and handles samples.", platform: "web", screen: "/settings/integrations" },
          { actor: "system", title: "Applied everywhere", detail: "Menus, mobile screens and the server enforce the new rules straight away — no app update needed. The store team gets its own warehouse workspace.", platform: "both", state: "In force" },
        ],
        outcome: "Everyone sees exactly the screens their job needs.",
        benefit: "Policy changes take effect the same day, and the server refuses anything a role is not allowed to do even if a screen is bypassed.",
        notifies: [],
      },
    ],
  },
  {
    id: "field",
    title: "A day in the field",
    summary: "From the monthly plan to a verified visit, a daily report and an expense claim that reaches payroll.",
    journeys: [
      {
        id: "tour-plan",
        title: "Plan the month",
        purpose: "Every field day starts from a plan the manager has agreed.",
        steps: [
          { actor: "rep", title: "Draft the plan", detail: "The rep plans the month: which doctors, chemists and stockists to visit on which days.", platform: "mobile", state: "Draft", screen: "/tour-plan" },
          { actor: "rep", title: "Submit", detail: "The plan goes to the rep's reporting manager.", platform: "mobile", state: "Submitted" },
          {
            actor: "manager", title: "Review the plan", detail: "The manager checks coverage and routing. Someone with no manager above them is approved automatically.", platform: "both",
            branches: [
              { label: "Approve", result: "Approved", tone: "success" },
              { label: "Send back", result: "Rep revises and resubmits", tone: "warning" },
            ],
          },
          { actor: "system", title: "Becomes the daily plan", detail: "Each approved day turns into that day's list of stops and the route the rep follows.", platform: "both", state: "Approved", screen: "/daily-plan" },
        ],
        outcome: "An agreed monthly plan that becomes each day's route.",
        benefit: "Coverage is decided up front, not improvised, and managers can compare plan against actual.",
        notifies: ["Manager, when a plan is submitted", "Rep, when it is approved or sent back"],
      },
      {
        id: "field-day",
        title: "Work the day",
        purpose: "The manager knows who is in the field, where, and whether it is genuine.",
        steps: [
          { actor: "rep", title: "Start the day", detail: "The rep starts the field day. A precise location and a selfie are captured at the start.", platform: "mobile", state: "Active" },
          { actor: "system", title: "Check the phone", detail: "Fake-location apps and weak GPS are detected before the day can start.", platform: "mobile" },
          { actor: "manager", title: "Watch live", detail: "The manager sees the team on a live map throughout the day.", platform: "web", screen: "/live" },
          { actor: "rep", title: "Check in at stops", detail: "At each planned stop the rep checks in. It only counts inside the stop's geofence.", platform: "mobile", state: "Checked in" },
          {
            actor: "manager", title: "Handle alerts", detail: "If a rep stops sending location or goes off-plan, an alert is raised.", platform: "both", screen: "/field-days",
            branches: [
              { label: "Acknowledge and resolve", result: "Resolved", tone: "success" },
              { label: "Left unattended", result: "Escalated upward", tone: "danger" },
            ],
          },
          { actor: "rep", title: "End the day", detail: "The rep ends the day. A day left open is closed automatically.", platform: "mobile", state: "Completed" },
        ],
        outcome: "A verified record of every working day, stop by stop.",
        benefit: "Attendance and travel distance are proven by location, not self-reported.",
        notifies: ["Manager, when an alert is raised or escalated"],
      },
      {
        id: "visit",
        title: "Visit a doctor",
        purpose: "Each call records what was discussed, what was given and what the doctor prescribes.",
        steps: [
          { actor: "rep", title: "Record the call", detail: "The rep logs the visit and presents products with e-Detailing on the phone.", platform: "mobile", screen: "/visits" },
          { actor: "rep", title: "Give samples", detail: "Samples are issued from the territory's sample stock, oldest expiry first.", platform: "mobile", screen: "/samples" },
          { actor: "rep", title: "Capture RCPA", detail: "The rep notes what the doctor prescribes, including competitor brands.", platform: "mobile", screen: "/rcpa" },
          {
            actor: "system", title: "Score the visit", detail: "The visit gets a location-integrity score from 0 to 100, based on distance, speed, GPS freshness and fake-location signs.", platform: "mobile",
            branches: [
              { label: "Below 61", result: "Counts normally", tone: "success" },
              { label: "61 or above", result: "Strike issued, report held", tone: "danger" },
            ],
          },
        ],
        outcome: "A verified call that feeds the DCR, coverage and analytics.",
        benefit: "Visit counts can be trusted, sample stock is accounted for, and competitor intelligence arrives with every call.",
        notifies: ["Rep and manager, when a strike is issued"],
      },
      {
        id: "dcr",
        title: "Report the day",
        purpose: "The DCR is the rep's daily report — and it mostly writes itself.",
        steps: [
          { actor: "system", title: "DCR opens", detail: "The day's DCR is created and filled in from the visits already logged.", platform: "mobile", state: "Draft", screen: "/dcr" },
          { actor: "rep", title: "Submit", detail: "The rep adds notes and submits.", platform: "mobile", state: "Submitted" },
          { actor: "system", title: "Reminder", detail: "If a DCR is still not submitted after 48 hours, the rep is reminded.", platform: "mobile" },
          {
            actor: "manager", title: "Review", detail: "The manager checks the day's calls.", platform: "both",
            branches: [
              { label: "Approve", result: "Approved", tone: "success" },
              { label: "Reject with reason", result: "Rejected", tone: "danger" },
            ],
          },
        ],
        outcome: "An approved daily report for every field day.",
        benefit: "Managers review a day in seconds because the numbers come from verified visits, not typing.",
        notifies: ["Manager, when a DCR is submitted", "Rep, when it is approved or rejected"],
      },
      {
        id: "expenses",
        title: "Claim expenses",
        purpose: "Travel and daily allowance go from the phone to payroll without paper.",
        steps: [
          { actor: "rep", title: "Submit a claim", detail: "The rep claims travel and daily allowance and attaches bills. Distance comes from the verified field day.", platform: "mobile", state: "Pending", screen: "/expenses" },
          {
            actor: "manager", title: "Review", detail: "The manager checks the claim against the day.", platform: "both",
            branches: [
              { label: "Approve", result: "Approved", tone: "success" },
              { label: "Reject", result: "Rejected", tone: "danger" },
              { label: "Escalate", result: "Next level decides", tone: "info" },
            ],
          },
          { actor: "system", title: "Send to payroll", detail: "Approved claims are sent to HRMS payroll and move through accepted, included and paid.", platform: "web", state: "Paid" },
          { actor: "rep", title: "See the payment", detail: "The rep sees where each claim is in payroll.", platform: "both", screen: "/payroll-status" },
        ],
        outcome: "Approved claims paid through payroll, with status visible to the rep.",
        benefit: "No paper bills, no spreadsheet hand-off to finance, and no chasing for payment status.",
        notifies: ["Manager, when a claim is submitted", "Rep, on approval, rejection and payment"],
      },
    ],
  },
  {
    id: "selling",
    title: "Selling",
    summary: "Customers are verified before they are used, orders are confirmed by the customer, and sales are measured against targets.",
    journeys: [
      {
        id: "client-master",
        title: "Add a customer",
        purpose: "Doctors, chemists, stockists and farms are checked before anyone can sell to them.",
        steps: [
          { actor: "rep", title: "Add the record", detail: "The rep adds a doctor, chemist, stockist or farm: map pin, 10-digit phone, licences and GST number.", platform: "mobile", screen: "/doctors" },
          { actor: "system", title: "Change request", detail: "The new record goes to the rep's immediate manager for approval.", platform: "both", state: "Pending" },
          {
            actor: "manager", title: "Approve", detail: "The manager checks the details.", platform: "both", screen: "/client-approvals",
            branches: [
              { label: "Approve", result: "Published", tone: "success" },
              { label: "Return", result: "Rep corrects and resubmits", tone: "warning" },
              { label: "Reject", result: "Rejected", tone: "danger" },
              { label: "Escalate", result: "Admin decides", tone: "info" },
            ],
          },
          { actor: "admin", title: "Resolve the rest", detail: "Anything with no eligible manager lands in the admin queue.", platform: "web" },
          { actor: "system", title: "Client code", detail: "The published record gets a permanent client code and becomes available for visits and orders.", platform: "both", state: "Published" },
        ],
        outcome: "A clean customer master with verified contact and licence details.",
        benefit: "No duplicate or fake customers, and every order goes to a licensed party.",
        notifies: ["Manager, when a request arrives", "Rep, on approval, return or rejection"],
      },
      {
        id: "primary-order",
        title: "Primary order",
        purpose: "A stockist orders from the company, confirms it themselves, and the warehouse ships it.",
        steps: [
          { actor: "rep", title: "Draft the order", detail: "The rep drafts the order. Price, schemes and the stockist's credit limit are checked, and stock is held for 24 hours.", platform: "mobile", state: "Draft", screen: "/orders" },
          { actor: "customer", title: "Confirm by OTP", detail: "The stockist confirms with a one-time code sent by SMS, valid for 10 minutes.", platform: "sms" },
          {
            actor: "manager", title: "Approve", detail: "The order goes through its approval chain.", platform: "both",
            branches: [
              { label: "Approve", result: "Approved", tone: "success" },
              { label: "Return", result: "Back to the rep", tone: "warning" },
              { label: "Reject", result: "Rejected, stock released", tone: "danger" },
            ],
          },
          { actor: "warehouse", title: "Allocate and ship", detail: "The store team allocates stock by earliest expiry and dispatches it.", platform: "web", state: "Dispatched", screen: "/order-fulfilment" },
          { actor: "warehouse", title: "Deliver", detail: "Delivery is confirmed. Any shortfall is recorded as a discrepancy.", platform: "web", state: "Delivered" },
          { actor: "rep", title: "Record payment", detail: "Collections are recorded against the order until it is fully paid.", platform: "both", state: "Paid" },
        ],
        outcome: "An order the customer confirmed, shipped from the right batches and tracked to payment.",
        benefit: "No disputed orders, no overselling stock, no credit-limit surprises.",
        notifies: ["Approvers, at each step", "Store team, when an order is approved", "Rep, on dispatch and delivery"],
      },
      {
        id: "secondary-order",
        title: "Secondary order (POB)",
        purpose: "A chemist's order to their stockist, booked by the rep on the spot.",
        steps: [
          { actor: "rep", title: "Book the POB", detail: "During a chemist visit the rep books the order against the chemist's stockist.", platform: "mobile", state: "Draft", screen: "/secondary-orders" },
          { actor: "customer", title: "Confirm by OTP", detail: "The chemist confirms with a one-time SMS code.", platform: "sms" },
          { actor: "system", title: "Booked", detail: "The order is booked and a booking copy is produced for the stockist to fulfil.", platform: "both", state: "Booked" },
        ],
        outcome: "Chemist demand captured at the counter and passed to the stockist.",
        benefit: "Secondary sales — the true market off-take — are recorded as they happen and drive targets.",
        notifies: ["Rep, when the order is booked"],
      },
      {
        id: "targets",
        title: "Schemes and targets",
        purpose: "Offers apply themselves, and every rep can see how they are doing.",
        steps: [
          { actor: "admin", title: "Publish schemes", detail: "Head office sets trade schemes — free quantity, discounts and similar offers. Each change is kept as a new version.", platform: "web", screen: "/schemes" },
          { actor: "system", title: "Apply in orders", detail: "Eligible schemes are applied automatically when orders are drafted.", platform: "both" },
          { actor: "admin", title: "Set targets", detail: "Monthly, quarterly or yearly targets for reps or territories — in total or product by product (units and value) — on an April-to-March year, up to three years ahead. Set them on screen or by Excel upload.", platform: "web", screen: "/sales-targets" },
          { actor: "system", title: "Measure", detail: "Achievement is measured from secondary sales, excluding GST: a rep's by the orders they book, a territory's by orders for customers in it.", platform: "both" },
          { actor: "rep", title: "Track and compare", detail: "Reps see their progress and where they stand on the leaderboard.", platform: "both", screen: "/leaderboard" },
        ],
        outcome: "Live progress against target for every rep.",
        benefit: "No month-end spreadsheet: performance is visible while there is still time to act on it.",
        notifies: [],
      },
    ],
  },
  {
    id: "warehouse",
    title: "Warehouse",
    summary: "Stock moves from the store to the field under approval, batch by batch, oldest expiry first.",
    journeys: [
      {
        id: "stock-request",
        title: "Request stock",
        purpose: "Samples and company stock reach the field only after the right people agree.",
        steps: [
          { actor: "rep", title: "Raise a request", detail: "The rep asks for samples or company stock for their territory.", platform: "mobile", state: "Pending", screen: "/stock-requests" },
          {
            actor: "manager", title: "Manager and head", detail: "The rep's manager, then the territory head, review the request.", platform: "both",
            branches: [
              { label: "Approve", result: "Moves up the chain", tone: "success" },
              { label: "Return", result: "Back to the rep", tone: "warning" },
              { label: "Reject", result: "Rejected", tone: "danger" },
            ],
          },
          { actor: "admin", title: "Final approval", detail: "A central approver gives the final yes.", platform: "web", state: "Approved" },
          { actor: "warehouse", title: "Allocate and dispatch", detail: "The store team is notified, allocates by earliest expiry and dispatches. If stock is short, the request waits for stock.", platform: "web", state: "Dispatched" },
          { actor: "rep", title: "Confirm receipt", detail: "The rep confirms what arrived. A short delivery is closed as a shortfall or discrepancy.", platform: "mobile", state: "Received" },
        ],
        outcome: "Stock in the territory, with a full trail from request to receipt.",
        benefit: "No informal stock movement, and every unit in the field can be traced to an approval.",
        notifies: ["Each approver, in turn", "Store team, on final approval", "Rep, on dispatch"],
      },
      {
        id: "inventory",
        title: "Look after the stock",
        purpose: "Batches and expiry dates are tracked, so nothing expired or recalled reaches a customer.",
        steps: [
          { actor: "warehouse", title: "Receive goods", detail: "Stock is received against a batch number and expiry date.", platform: "web", screen: "/batches" },
          { actor: "system", title: "FEFO", detail: "Every issue — orders, samples, transfers — uses the earliest-expiring batch first.", platform: "both" },
          {
            actor: "warehouse", title: "Block a batch", detail: "A batch can be taken out of use.", platform: "web",
            branches: [
              { label: "Quarantine", result: "Held pending checks", tone: "warning" },
              { label: "Recall", result: "Withdrawn", tone: "danger" },
              { label: "Expired", result: "Blocked automatically", tone: "danger" },
            ],
          },
          { actor: "warehouse", title: "Report", detail: "Stock position, near-expiry, batch movement and fulfilment reports are available to the store team.", platform: "web", screen: "/warehouse-reports" },
        ],
        outcome: "Accurate stock by batch, with expiry risk visible in advance.",
        benefit: "Less write-off from expiry, and a recall can be traced to every customer that received the batch.",
        notifies: ["Store team, as batches near expiry"],
      },
    ],
  },
  {
    id: "control",
    title: "Control and insight",
    summary: "Misuse is caught automatically, everyone is told what needs them, and management sees the business in one place.",
    journeys: [
      {
        id: "compliance",
        title: "Stop misuse",
        purpose: "Location fraud has consequences, and a fair process to appeal them.",
        steps: [
          { actor: "system", title: "Score every visit", detail: "Each visit is scored for location integrity.", platform: "mobile" },
          { actor: "system", title: "Issue a strike", detail: "A score of 61 or above issues a strike. Strikes fade after 90 days.", platform: "both" },
          { actor: "system", title: "Lock at five", detail: "Five active strikes lock the account.", platform: "both", state: "Locked" },
          { actor: "rep", title: "Appeal", detail: "The rep submits an unlock request with an explanation and evidence, and receives a case number.", platform: "mobile" },
          {
            actor: "admin", title: "Access review", detail: "The appeal is reviewed with the full history of the case.", platform: "web", screen: "/access-reviews",
            branches: [
              { label: "Unlock", result: "Access restored", tone: "success" },
              { label: "Warn", result: "Restored with a warning", tone: "warning" },
              { label: "Escalate to HR", result: "HR decides", tone: "info" },
              { label: "Terminate", result: "Access ends", tone: "danger" },
            ],
          },
        ],
        outcome: "Every lock and every decision on it is recorded.",
        benefit: "Fraud is deterred without manual policing, and every outcome can be defended.",
        notifies: ["Rep, on each strike and lock", "Reviewers, when an appeal arrives"],
      },
      {
        id: "notifications",
        title: "Keep everyone informed",
        purpose: "People are told when something needs them — and only then.",
        steps: [
          { actor: "system", title: "Something happens", detail: "Submissions, approvals, returns, alerts and reminders each create a notification.", platform: "both" },
          { actor: "system", title: "Inbox and push", detail: "It appears in one inbox on web and mobile, and as a push notification on the phone.", platform: "both" },
          { actor: "admin", title: "Company updates", detail: "Head office posts announcements, circulars and offers to everyone.", platform: "web", screen: "/notices" },
          { actor: "admin", title: "Connect other systems", detail: "Webhooks send the same events to the company's other systems.", platform: "web", screen: "/settings/webhooks" },
        ],
        outcome: "No approval waits because someone did not know about it.",
        benefit: "Faster turnaround on every approval chain in the app.",
        notifies: [],
      },
      {
        id: "insight",
        title: "See the business",
        purpose: "Management gets one view of field activity, sales and stock.",
        steps: [
          { actor: "manager", title: "Dashboard", detail: "Headline numbers and live team activity.", platform: "web", screen: "/dashboard" },
          { actor: "manager", title: "Reports", detail: "More than 60 reports across 12 areas, downloadable as Excel or PDF. Reps get their own statements.", platform: "web", screen: "/reports" },
          // AI is not offered for now (2026-12-06): Insights and the daily brief are hidden.
          // { actor: "admin", title: "Insights", detail: "The platform flags patterns worth attention — coverage gaps, unusual activity, likely drop-offs.", platform: "web", screen: "/insights" },
          // { actor: "rep", title: "Daily brief", detail: "On the phone, a private assistant summarises the rep's day and priorities. It runs on the device itself.", platform: "mobile" },
        ],
        outcome: "Decisions made from current, verified data.",
        benefit: "Less time assembling numbers, more time acting on them.",
        notifies: [],
      },
    ],
  },
];

/* -------------------------------------------------------------------------- */
/*  Overview loop and glossary                                                 */
/* -------------------------------------------------------------------------- */

export const LOOP: LoopStage[] = [
  { id: "plan",   label: "Plan",    caption: "Monthly tour plan, agreed with the manager",  journeyId: "tour-plan" },
  { id: "visit",  label: "Visit",   caption: "Verified calls with samples and RCPA",         journeyId: "visit" },
  { id: "report", label: "Report",  caption: "DCR filled from the day's visits",             journeyId: "dcr" },
  { id: "sell",   label: "Sell",    caption: "Orders confirmed by the customer",             journeyId: "primary-order" },
  { id: "fulfil", label: "Fulfil",  caption: "Stock shipped by batch, oldest expiry first",  journeyId: "stock-request" },
  { id: "paid",   label: "Get paid", caption: "Claims to payroll, collections to orders",    journeyId: "expenses" },
];

export const GLOSSARY: GlossaryEntry[] = [
  { term: "MR", meaning: "Medical representative — the field rep who visits doctors and chemists." },
  { term: "DCR", meaning: "Daily call report — the rep's record of each working day's visits." },
  { term: "RCPA", meaning: "Retail chemist prescription audit — what doctors prescribe, including competitor brands." },
  { term: "POB", meaning: "Personal order booking — a chemist's order taken by the rep during a visit." },
  { term: "OTP", meaning: "One-time password — a code sent by SMS that the customer reads back to confirm an order." },
  { term: "FEFO", meaning: "First expiry, first out — always issue the batch that expires soonest." },
  { term: "HRMS", meaning: "The company's HR system, which the app takes its people and payroll from." },
  { term: "HQ", meaning: "Headquarters — the top of the territory tree." },
  { term: "GST", meaning: "Goods and services tax — targets are measured on sales excluding it." },
  { term: "Primary order", meaning: "An order from a stockist to the company." },
  { term: "Secondary order", meaning: "An order from a chemist to their stockist — the market off-take." },
  { term: "Geofence", meaning: "The circle around a stop that a check-in has to fall inside." },
  { term: "Strike", meaning: "A mark against a rep for a suspicious visit. Five active strikes lock the account." },
  { term: "Store team", meaning: "The department head office names to run the warehouse and handle samples." },
];

/** Everyday abbreviations that need no glossary entry. */
export const PLAIN_ACRONYMS = ["SMS", "GPS", "PDF", "HR"];

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                    */
/* -------------------------------------------------------------------------- */

export const ALL_JOURNEYS: Journey[] = CHAPTERS.flatMap((c) => c.journeys);

export function journeyById(id: string): Journey | undefined {
  return ALL_JOURNEYS.find((j) => j.id === id);
}

/** Lanes a journey uses, in display order. */
export function journeyLanes(journey: Journey): Actor[] {
  const used = new Set(journey.steps.map((s) => s.actor));
  return LANE_ORDER.filter((a) => used.has(a));
}

/** Whether a journey involves this audience. `null` means everyone. */
export function journeyInvolves(journey: Journey, role: AudienceRole | null): boolean {
  return role === null || journey.steps.some((s) => s.actor === role);
}

/** Chapters narrowed to the journeys a role takes part in; empty chapters dropped. */
export function chaptersFor(role: AudienceRole | null): Chapter[] {
  return CHAPTERS.map((c) => ({ ...c, journeys: c.journeys.filter((j) => journeyInvolves(j, role)) })).filter(
    (c) => c.journeys.length > 0,
  );
}
