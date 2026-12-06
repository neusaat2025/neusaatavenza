// The grid's arithmetic and its paste, which are what the screen is for.
//
// A planner types forty numbers grouped by territory and manager and watches the
// subtotals move. Two things have to be exactly right for that to be trustworthy:
// the totals must come from what is *typed* rather than what is saved, and a
// column pasted out of a spreadsheet must land on the rows the person expects.
//
// Both were written inside the component originally — the paste rules inside a
// callback — where the only way to exercise them was to render a grid and
// synthesise a clipboard event. They are pure functions now precisely so these
// tests can be about the rules.
import { describe, expect, it } from "vitest";
import { buildRows, cellValue, formatInr, parsePastedColumn } from "./TargetGrid";
import type { TargetBoard } from "@/lib/api";

type Rows = ReturnType<typeof buildRows>["rows"];
type GroupRow = Extract<Rows[number], { kind: "territory" | "manager" }>;

/**
 * A roll-up row by kind and name.
 *
 * `find` with a compound predicate hands back the whole union, and only the
 * group rows carry a `target` — so the narrowing has to be explicit rather than
 * asserted away with a non-null bang.
 */
function groupRow(rows: Rows, kind: GroupRow["kind"], name?: string): GroupRow {
  const row = rows.find((r) => r.kind === kind && (name === undefined || r.name === name));
  if (!row || row.kind === "rep") throw new Error(`no ${kind} row ${name ?? ""}`);
  return row;
}

/** Two territories, three managers, four reps — enough to nest properly. */
function board(over: Partial<TargetBoard> = {}): TargetBoard {
  return {
    period: {
      type: "monthly",
      key: "2026-04",
      label: "Apr 2026",
      start: "2026-03-31T18:30:00.000Z",
      end: "2026-04-30T18:30:00.000Z",
    },
    elapsed: 0.5,
    editable: true,
    total: { target: 1000, achieved: 400, reps: 4 },
    territories: [
      {
        territoryId: "ter1",
        territoryName: "Chennai North",
        target: 600,
        achieved: 250,
        managers: [
          {
            managerId: "m1",
            managerName: "Manager One",
            target: 300,
            achieved: 100,
            reps: [
              { repId: "r1", repName: "Rep A", target: 100, achieved: 40, orders: 2 },
              { repId: "r2", repName: "Rep B", target: 200, achieved: 60, orders: 1 },
            ],
          },
          {
            managerId: "m2",
            managerName: "Manager Two",
            target: 300,
            achieved: 150,
            reps: [{ repId: "r3", repName: "Rep C", target: 300, achieved: 150, orders: 3 }],
          },
        ],
      },
      {
        territoryId: null,
        territoryName: "Unassigned",
        target: 400,
        achieved: 150,
        managers: [
          {
            managerId: null,
            managerName: "No reporting manager",
            target: 400,
            achieved: 150,
            reps: [{ repId: "r4", repName: "Rep D", target: 400, achieved: 150, orders: 0 }],
          },
        ],
      },
    ],
    ...over,
  };
}

describe("buildRows", () => {
  it("ends branches at final siblings and continues the territory trunk through earlier managers", () => {
    const { rows } = buildRows(board(), {}, new Set());
    expect(rows.find(r => r.id === "t:ter1|m:m1")).toMatchObject({ lastSibling: false, hasChildren: true });
    expect(rows.find(r => r.id === "t:ter1|m:m2")).toMatchObject({ lastSibling: true });
    expect(rows.find(r => r.id === "r1")).toMatchObject({ lastSibling: false, continuesTerritory: true });
    expect(rows.find(r => r.id === "r2")).toMatchObject({ lastSibling: true, continuesTerritory: true });
    expect(rows.find(r => r.id === "r3")).toMatchObject({ lastSibling: true, continuesTerritory: false });
    expect(rows.find(r => r.id === "r4")).toMatchObject({ lastSibling: true, continuesTerritory: false });
  });

  it("keeps sibling branches correct when an earlier manager is collapsed", () => {
    const { rows, cellOrder } = buildRows(board(), {}, new Set(["t:ter1|m:m1"]));
    expect(rows.find(r => r.id === "t:ter1|m:m1")).toMatchObject({ lastSibling: false });
    expect(rows.find(r => r.id === "r3")).toMatchObject({ lastSibling: true, continuesTerritory: false });
    expect(cellOrder).toEqual(["r3", "r4"]);
  });

  it("does not draw child stems for empty groups", () => {
    const b = board();
    b.territories[0]!.managers[0]!.reps = [];
    b.territories[1]!.managers = [];
    const { rows } = buildRows(b, {}, new Set());
    expect(rows.find(r => r.id === "t:ter1|m:m1")).toMatchObject({ hasChildren: false });
    expect(rows.find(r => r.id === "t:none")).toMatchObject({ hasChildren: false });
  });

  it("flattens the tree into one navigable column of cells", () => {
    // Flat rather than nested tables, because arrow-key movement has to cross a
    // group boundary without the focus order breaking.
    const { rows, cellOrder } = buildRows(board(), {}, new Set());

    expect(rows.map((r) => r.kind)).toEqual([
      "territory", "manager", "rep", "rep", "manager", "rep",
      "territory", "manager", "rep",
    ]);
    // The cell order is the typing order, top to bottom.
    expect(cellOrder).toEqual(["r1", "r2", "r3", "r4"]);
  });

  it("numbers each rep cell by its position in that order", () => {
    const { rows } = buildRows(board(), {}, new Set());
    const reps = rows.filter((r) => r.kind === "rep") as Array<{ id: string; cellIndex: number }>;
    expect(reps.map((r) => [r.id, r.cellIndex])).toEqual([
      ["r1", 0], ["r2", 1], ["r3", 2], ["r4", 3],
    ]);
  });

  it("totals from the saved figures when nothing is typed", () => {
    const { rows } = buildRows(board(), {}, new Set());
    expect(groupRow(rows, "manager").target).toBe(300);
    expect(groupRow(rows, "territory").target).toBe(600);
  });

  it("totals from what is typed, not from what is saved", () => {
    // The point of the whole screen: the number on the subtotal line has to be
    // the number that would be saved, or a planner is reconciling two figures in
    // their head while typing a third.
    const { rows } = buildRows(board(), { r1: "500" }, new Set());

    // 500 typed over 100, plus r2's stored 200.
    expect(groupRow(rows, "manager").target).toBe(700);
    // And the territory carries it up: 700 + Manager Two's untouched 300.
    expect(groupRow(rows, "territory").target).toBe(1000);
  });

  it("treats a cleared cell as zero rather than falling back to the stored value", () => {
    // Emptying a field means "this rep is asked for nothing", which is a real
    // decision. Falling back to the saved number would silently refuse it.
    const { rows } = buildRows(board(), { r1: "" }, new Set());
    expect(groupRow(rows, "manager").target).toBe(200);
  });

  it("ignores what cannot be a number", () => {
    const { rows } = buildRows(board(), { r1: "abc" }, new Set());
    expect(groupRow(rows, "manager").target).toBe(200);
  });

  it("hides the rows under a collapsed group but keeps its total", () => {
    const { rows, cellOrder } = buildRows(board(), { r1: "500" }, new Set(["t:ter1"]));

    // The territory line survives, with the typed total on it.
    expect(groupRow(rows, "territory", "Chennai North").target).toBe(1000);
    // Its managers and reps are gone from the render list...
    expect(rows.filter((r) => r.kind === "manager" && r.name === "Manager One")).toHaveLength(0);
    // ...and so are their cells, so arrow keys skip what is not on screen.
    expect(cellOrder).toEqual(["r4"]);
  });

  it("collapses a single manager without hiding its siblings", () => {
    const { rows, cellOrder } = buildRows(board(), {}, new Set(["t:ter1|m:m1"]));

    expect(rows.some((r) => r.kind === "manager" && r.name === "Manager One")).toBe(true);
    expect(cellOrder).toEqual(["r3", "r4"]);
  });

  it("keys the unassigned buckets distinctly from a real group", () => {
    // Both the territory and the manager can be null, and two nulls must not
    // collapse into one key — that would toggle unrelated groups together.
    const { rows } = buildRows(board(), {}, new Set());
    const ids = rows.filter((r) => r.kind !== "rep").map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("t:none");
    expect(ids).toContain("t:none|m:none");
  });

  it("counts the reps under each group", () => {
    const { rows } = buildRows(board(), {}, new Set());
    expect(groupRow(rows, "territory").repCount).toBe(3);
  });
});

describe("cellValue", () => {
  it("prefers what is typed", () => {
    expect(cellValue(board(), { r1: "750" }, "r1")).toBe("750");
  });

  it("falls back to the stored figure", () => {
    expect(cellValue(board(), {}, "r2")).toBe("200");
  });

  it("shows a stored zero as empty, so the placeholder reads", () => {
    // A rep with no target yet is the row that still needs filling in; a literal
    // "0" in the box reads as a decision already taken.
    const b = board();
    b.territories[0]!.managers[0]!.reps[0]!.target = 0;
    expect(cellValue(b, {}, "r1")).toBe("");
  });

  it("keeps an explicitly typed empty string empty", () => {
    expect(cellValue(board(), { r1: "" }, "r1")).toBe("");
  });

  it("returns empty for a rep not on the board", () => {
    expect(cellValue(board(), {}, "nobody")).toBe("");
  });
});

describe("parsePastedColumn", () => {
  it("reads a plain column", () => {
    expect(parsePastedColumn("100\n200\n300")).toEqual(["100", "200", "300"]);
  });

  it("survives Windows line endings", () => {
    // Copying out of Excel on Windows is the common case, not the edge one.
    expect(parsePastedColumn("100\r\n200\r\n300")).toEqual(["100", "200", "300"]);
  });

  it("strips what a spreadsheet decorates numbers with", () => {
    expect(parsePastedColumn("₹1,00,000\n ₹ 2,50,000 \n300")).toEqual(["100000", "250000", "300"]);
  });

  it("takes only the first column of a multi-column selection", () => {
    // Copying a name-and-number block should fill the numbers, not try to parse
    // the names — and here the numbers are the first column.
    expect(parsePastedColumn("100\tRep A\n200\tRep B")).toEqual(["100", "200"]);
  });

  it("drops blank lines rather than writing them as zero", () => {
    // A trailing newline is on almost every copied selection. Writing it as 0
    // would blank out whichever rep it happened to land on.
    expect(parsePastedColumn("100\n\n200\n")).toEqual(["100", "200"]);
  });

  it("drops a text row, such as a total label", () => {
    expect(parsePastedColumn("100\n200\nTotal")).toEqual(["100", "200"]);
  });

  it("keeps decimals", () => {
    expect(parsePastedColumn("1000.50\n2000.25")).toEqual(["1000.50", "2000.25"]);
  });

  it("has nothing to say about nothing", () => {
    expect(parsePastedColumn("")).toEqual([]);
    expect(parsePastedColumn("\n\n")).toEqual([]);
    expect(parsePastedColumn("   ")).toEqual([]);
  });

  it("reads a single value, so one cell pasted into one cell still works", () => {
    expect(parsePastedColumn("4500")).toEqual(["4500"]);
  });
});

describe("formatInr", () => {
  it("groups the Indian way", () => {
    // 12,34,567 — not 1,234,567. Getting this wrong makes every figure on the
    // page read as the wrong order of magnitude to the people using it.
    expect(formatInr(1234567)).toBe("₹12,34,567");
    expect(formatInr(100000)).toBe("₹1,00,000");
    expect(formatInr(999)).toBe("₹999");
  });

  it("rounds rather than showing paise", () => {
    expect(formatInr(1000.6)).toBe("₹1,001");
  });

  it("handles zero and negatives", () => {
    // Negative appears on the dashboard as "ahead by", where the caller has
    // already taken the absolute value — but it must not render as NaN if not.
    expect(formatInr(0)).toBe("₹0");
    expect(formatInr(-500)).toContain("500");
  });
});

describe("a rep whose total is made of product targets", () => {
  it("has no cell, so arrows and pasted columns skip them, but still counts in the totals", () => {
    const b = board();
    b.territories[0]!.managers[0]!.reps[0]!.fromProducts = true;
    const { rows, cellOrder } = buildRows(b, { r1: "999" }, new Set());
    expect(cellOrder).not.toContain("r1");
    expect(rows.find((r) => r.id === "r1")).toMatchObject({ fromProducts: true, cellIndex: -1 });
    // A stray draft value for that rep never moves the totals.
    expect(groupRow(rows, "manager", "Manager One").target).toBe(300);
  });

  it("shows a territory's own target beside the reps' sum", () => {
    const b = board();
    b.territories[0]!.ownTarget = 750;
    expect(groupRow(buildRows(b, {}, new Set()).rows, "territory", "Chennai North")).toMatchObject({ ownTarget: 750 });
  });
});
