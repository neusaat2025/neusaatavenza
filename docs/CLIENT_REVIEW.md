# PharmaRep OS — Feedback Confirmation (For Your Review)

**Date:** 5 July 2026 · **Status:** Please review and confirm

Thank you for the detailed feedback. We have gone through every point and written below, in plain
language, **what we understood** and **what we will do** for each item. Please read through and tell us:

- ✅ **Correct** — we understood it right, go ahead.
- ✏️ **Needs change** — we misunderstood, here's what you actually meant.
- ➕ **Missing** — something you wanted that isn't listed here.

At the end there is a short **"We need a few answers from you"** section — those replies will let us
start work without back-and-forth.

A quick note on two things you asked about:
- **Maps:** We will use a **free, no-cost mapping system** (no monthly Google bill) that still gives
  real road routes and directions for planning visits.
- **Farm/Veterinary:** We will add **"Farm" as its own customer type**, just like Doctors, Chemists,
  and Stockists — with its own list, visits, and coverage.

---

## What we will change, point by point

### 1. Dashboard
- We'll **shorten the welcome message** at the top so it's cleaner.
- In the **"Priority Actions"** area, next to **Doctors** we'll add two more shortcuts: **Chemists** and **Farm**.

### 2. Tour Plan (merging "Tour Plan" and "Route Planner" into one)
- The two separate menus become **one menu called "Tour Plan."**
- Planning will change from **"pick a doctor"** to **"pick a location first."**
  - You choose an assigned/available location (shown by name), find it on the map or search for it.
  - Once selected, the app shows **nearby doctors at that location** so you can tick the ones to visit.
  - Pick several locations, then press **"Plan My Route"** and the app works out the **best travel order and directions** to cover all points efficiently.
- For actual driving, the app will **hand off to the phone's map app** (Google/Apple Maps) for turn-by-turn — this keeps it free and reliable.
- *This is the biggest single change and will take the most time.*

### 3. New "Daily Plan" menu
- A new menu showing **each person's plan for the day** — samples given, complimentary items/gifts, the date, and the planned stops.
- What each role sees will be tailored (a rep sees their own day; a manager can see the team's).

### 4. Coverage page
- Today it only tracks **Doctor** coverage.
- We'll add **Chemist coverage** and **Farm coverage** as well, so you can see how well each customer type is being visited.

### 5. Doctors — more details, auto code, and bulk upload
- **Automatic doctor code** will be generated (for example **MGDT000001**) — no manual numbering.
- The doctor form will capture, in this order:
  Title (Mr/Mrs/Miss), First Name, Last Name, Qualification (searchable list), Speciality (searchable list),
  Gender, Hospital/Clinic name, full address (Street 1, Street 2, Landmark, Taluk, City, District, State, Pin code),
  Phone, Email, Division (Veterinary or Human), Doctor type (Prescriber / Non-prescriber),
  Category (Class A/B/C), Expected business (a range you pick, e.g. 0–1,000 up to 50,000+), and Headquarter/Territory.
- **Map help for address:** picking a spot on the map can **auto-fill** the address — but if you've already
  typed an address, the map will **not overwrite it**.
- **Bulk upload:** you can import many doctors at once from a spreadsheet. (The map location is not part of
  bulk upload — that's set for each doctor manually afterwards.)

### 6. Visits — different visit types + bulk upload
- Visits will support **Doctor Visit, Chemist Visit, Stockist Visit, and Farm Visit** (today it's doctors only).
- We'll add a **spreadsheet bulk upload with proper checks** so wrong data is caught before saving.

### 7. RCPA (competitor prescription tracking)
- We'll capture **which chemist** the doctor sends the prescription to, and **which brand**.
- After the brand, you choose **"our product" or "third-party":**
  - **Our product** → pick from your own product list.
  - **Third-party** → type the brand name and company.
- **About "10 Rx":** we understand this as **10 prescriptions per month.** We'll label the field clearly as
  "Prescriptions per month" so it's not confusing. *(Please confirm this is what you meant.)*

### 8. Samples
- **Distribution view:** add a **Territory** column (based on the doctor/rep).
- **Inventory view:** add a **Purchase rate** column, and **reorder columns** so **HSN code** sits next to
  Category, then Package size, then the rest.

### 9. Expenses — automatic allowances + extra expenses on DCR
- The system will **auto-calculate standard allowances** (e.g. per-kilometre travel and designation-based rates)
  from the **rate list you provide**.
- **Extra/miscellaneous expenses** can be added **while submitting the DCR**, and they'll be added to the
  standard amount for a single approval.

### 10. DCR — Joint work
- When a rep submits a DCR, they can mark it as a **joint effort.**
- Doing so makes it **visible to the seniors above them** in the reporting line, who can see who worked together.

### 11. DCR — Deviation from plan
- The system will **compare the approved plan against what actually happened** each day and show the
  **deviations**, with a place to record the reason.

### 12. New grouping: "Clients"
- **Doctors, Stockists, Chemists, and Farm** will be grouped together under one menu heading
  (e.g. **"Clients"**) so they're easy to find in one place.

### 13. Stockist / Chemist / Farm — standard details + auto code
- **Automatic codes:** Stockist **MGST…**, Chemist **MGCT…**, Farm **MGFM…**.
- Each will capture: Shop/Firm Name, Owner name, Contact person, Contact number 1, Contact number 2,
  Email, Address, GST No, Drug Licence No, and Food Licence No (optional where relevant).
- **Credit days / credit limit:** as you asked, **not required for now** (hidden/optional).
- **Secondary orders:** the stockist will be **picked automatically from the rep's assigned territory** —
  no manual stockist selection needed.

### 14. Primary Order
- Add a **Free quantity** field (discount already exists) and **show the MRP** for each product.

### 15. Secondary Order
- Add a **Free quantity** field and **show the MRP** for each product.

### 17. WhatsApp updates for orders
- For both Primary and Secondary orders, customers can get **short WhatsApp updates** as the order moves:
  **Draft → Submitted → Billed → Dispatched → In Transit → Delivered.**
- We'll keep the messages minimal (confirmed, dispatched, delivered).
- *Note:* WhatsApp requires **pre-approved message formats** and the **customer's consent** to message them —
  this is a WhatsApp/Meta rule, not something in our control, and needs to be set up before go-live.

### 18. Schemes
- Add a **Bulk Upload** option so many schemes can be added at once from a spreadsheet.

### 19. New "E-Learning" section (brand-new module)
- Admin can **publish learning material** (PDF / PPT / video) on a **monthly, quarterly, or yearly** basis.
- Reps and teams **take the learning**, then sit a **test** built from a question set the admin uploads.
- After the test, the score is compared to the **pass mark** to show **Pass or Fail.**
- We'll build this as a **complete, easy-to-use module** wired into the app.

### 20. Target section
- Good news: the **Targets area already works** in the system (it isn't just a placeholder).
- We'll **polish and expand it** — an easier way for managers to set targets and clearer progress views
  (including sales-value targets, not only visit counts).

---

## Summary at a glance

| # | Your feedback | What we'll do | Effort |
|---|---|---|---|
| 1 | Dashboard tidy + Chemists/Farm shortcuts | Trim message, add 2 shortcuts | Quick |
| 2 | Merge Tour/Route, location-based planning | One menu, map + best-route directions | Large |
| 3 | New Daily Plan menu | Per-day plan view by role | Medium |
| 4 | Coverage for Chemist & Farm | Add two coverage views | Medium |
| 5 | Doctor fields + auto code + bulk upload | Full form redesign + import | Large |
| 6 | Visit types + bulk upload | 4 visit types + validated import | Large |
| 7 | RCPA: chemist, own/third-party, brand | Add fields + product picker | Medium |
| 8 | Samples: territory, purchase rate, order | Add columns + reorder | Quick |
| 9 | Expense allowances + misc on DCR | Auto rates + DCR extras | Medium |
| 10 | DCR joint work | Joint flag visible to seniors | Medium |
| 11 | DCR deviation | Plan-vs-actual with reasons | Medium |
| 12 | Group Doctors/Stockist/Chemist/Farm | "Clients" menu group | Quick |
| 13 | Stockist/Chemist/Farm fields + codes | Standard fields + auto codes | Medium |
| 14 | Primary order: free qty + MRP | Add field + show MRP | Quick |
| 15 | Secondary order: free qty + MRP | Add field + show MRP | Quick |
| 17 | WhatsApp order updates | Status messages (needs Meta setup) | Medium |
| 18 | Schemes bulk upload | Add import | Medium |
| 19 | E-Learning module | Full new learning + test module | Large |
| 20 | Targets | Already works; polish & expand | Quick–Medium |

*(Numbering follows your original list.)*

---

## A few things we can't do exactly as asked (and what we'll do instead)

- **Google Maps:** it isn't truly free (it needs a paid billing account). We'll use a **free mapping system**
  that still gives real road routes and directions — no monthly cost to you.
- **In-app driving navigation:** instead of building our own turn-by-turn navigation, the app will **open your
  phone's map app** for driving. It's more reliable and free.
- **WhatsApp messages:** we can send them, but WhatsApp/Meta requires **approved message templates** and the
  **customer's consent** first. We'll guide you through that one-time setup.

---

## We need a few answers from you

1. **RCPA quantity:** Is **"10 Rx" = 10 prescriptions per month**? (We'll label it that way.)
2. **Expense rates:** Please share your **allowance rate list** (per-kilometre and by designation) so we can set up auto-calculation.
3. **E-Learning:** Are **videos, PDFs, and PPTs** enough for now? Should the **pass mark** be set per test? Any specific question format (multiple-choice only, or mixed)?
4. **Order stages:** Please confirm the exact stages: **Draft → Submitted → Billed → Dispatched → In Transit → Delivered** (plus "Cancelled").
5. **Codes:** Are you happy with codes like **MGDT000001** (a fixed "MG" start, then the type, then a running number)?

---

**Please review and confirm.** Once we have your ✅ and the answers above, we'll begin building in a safe,
tested order and keep you updated at each stage.
