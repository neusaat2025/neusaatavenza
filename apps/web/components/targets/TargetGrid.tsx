"use client";

import { useCallback, useMemo, useRef } from "react";
import { ChevronDown, ChevronRight, MapPin, Users, UserRound } from "lucide-react";
import type { TargetBoard } from "@/lib/api";
import styles from "./TargetGrid.module.css";

/**
 * Setting a whole company's numbers, in one screen that behaves like a spreadsheet.
 *
 * The job it has to do is unglamorous and specific: somebody sits down with a
 * plan and types forty to four hundred numbers, grouped by territory and by the
 * manager each rep reports to, and needs to see every subtotal move as they go.
 * Anything that breaks that rhythm — a save button per row, a modal per rep, a
 * total that only updates after a round trip — turns twenty minutes into an
 * afternoon.
 *
 * So the things that make it feel like Excel are the whole point, not polish:
 *
 *  - **Arrow keys and Enter move between cells.** A planner's hands do not leave
 *    the number pad. Enter goes down the column, because that is the direction a
 *    list of reps runs.
 *  - **Paste a column.** Copying forty cells out of the spreadsheet the plan
 *    actually lives in and pasting them into the first rep fills forty rows.
 *    This is the single biggest time saver and costs one event handler.
 *  - **Totals recompute as you type**, from the edited values rather than from
 *    the server's, so the number you are looking at is the number you would save.
 *  - **One save for everything.** A planning session is one act.
 *
 * Roll-ups are read-only on purpose: a manager's figure is the sum of their
 * reps', and a territory's is the sum of its managers'. There is no cell to type
 * them into, because a second number that is allowed to disagree eventually does.
 */

/** The editing buffer: repId → what is currently typed, as a string. */
export type TargetDraft = Record<string, string>;

/**
 * A flat render list, because a grid has to be one continuous column of cells to
 * navigate with the keyboard — nesting real `<table>`s per group would break
 * arrow-key movement at every boundary.
 */
type Row =
  | { kind: "territory"; id: string; name: string; target: number; achieved: number; repCount: number; hasChildren: boolean; ownTarget: number | null }
  | { kind: "manager"; id: string; name: string; target: number; achieved: number; repCount: number; hasChildren: boolean; lastSibling: boolean }
  | { kind: "rep"; id: string; name: string; achieved: number; orders: number; cellIndex: number; lastSibling: boolean; continuesTerritory: boolean; fromProducts: boolean };

export function buildRows(
  board: TargetBoard,
  draft: TargetDraft,
  collapsed: Set<string>,
): { rows: Row[]; cellOrder: string[] } {
  const rows: Row[] = [];
  const cellOrder: string[] = [];
  const amountOf = (repId: string, stored: number) => {
    const typed = draft[repId];
    if (typed === undefined) return stored;
    const parsed = Number(typed.replace(/[^\d.]/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  };
  // A total made of product targets is never typed, so only its stored figure counts.
  const repAmount = (r: { repId: string; target: number; fromProducts?: boolean }) =>
    r.fromProducts ? r.target : amountOf(r.repId, r.target);

  for (const territory of board.territories) {
    const territoryKey = `t:${territory.territoryId ?? "none"}`;
    // Subtotals come from the draft, not from the server's stored figures — the
    // number on screen must be the number that would be saved.
    const territoryTarget = territory.managers.reduce(
      (sum, m) => sum + m.reps.reduce((s, r) => s + repAmount(r), 0),
      0,
    );
    const repCount = territory.managers.reduce((n, m) => n + m.reps.length, 0);
    rows.push({
      kind: "territory",
      id: territoryKey,
      name: territory.territoryName,
      target: territoryTarget,
      achieved: territory.achieved,
      repCount,
      hasChildren: territory.managers.length > 0,
      ownTarget: territory.ownTarget ?? null,
    });
    if (collapsed.has(territoryKey)) continue;

    for (const [managerIndex, manager] of territory.managers.entries()) {
      const lastManager = managerIndex === territory.managers.length - 1;
      const managerKey = `${territoryKey}|m:${manager.managerId ?? "none"}`;
      const managerTarget = manager.reps.reduce((s, r) => s + repAmount(r), 0);
      rows.push({
        kind: "manager",
        id: managerKey,
        name: manager.managerName,
        target: managerTarget,
        achieved: manager.achieved,
        repCount: manager.reps.length,
        hasChildren: manager.reps.length > 0,
        lastSibling: lastManager,
      });
      if (collapsed.has(managerKey)) continue;

      for (const [repIndex, rep] of manager.reps.entries()) {
        // A total made of product targets has no cell: it is not typed, and
        // keyboard movement and column pastes skip it.
        const locked = !!rep.fromProducts;
        rows.push({
          kind: "rep",
          id: rep.repId,
          name: rep.repName,
          achieved: rep.achieved,
          orders: rep.orders,
          cellIndex: locked ? -1 : cellOrder.length,
          lastSibling: repIndex === manager.reps.length - 1,
          continuesTerritory: !lastManager,
          fromProducts: locked,
        });
        if (!locked) cellOrder.push(rep.repId);
      }
    }
  }
  return { rows, cellOrder };
}

/** The value a rep's cell should show: what is typed, else what is stored. */
export function cellValue(board: TargetBoard, draft: TargetDraft, repId: string): string {
  if (draft[repId] !== undefined) return draft[repId];
  for (const t of board.territories) {
    for (const m of t.managers) {
      for (const r of m.reps) {
        if (r.repId === repId) return r.target === 0 ? "" : String(r.target);
      }
    }
  }
  return "";
}

/**
 * The numbers in a column copied out of a spreadsheet.
 *
 * Separated from the paste handler because this is where all the judgement is,
 * and a rule living inside a closure can only be tested by rendering a grid and
 * synthesising a clipboard event.
 *
 * What it has to survive is what people actually copy: a trailing blank line, a
 * total row, ₹ signs, thousands separators, and a multi-column selection where
 * only the first column is wanted. Blank lines are dropped rather than written
 * as zero — a stray newline on the end of a selection must not blank out the rep
 * it happens to land on.
 */
export function parsePastedColumn(text: string): string[] {
  return text
    .split(/\r?\n/)
    // Only the first column of a multi-column copy. Pasting a name-and-number
    // selection should fill in the numbers, not try to parse the names.
    .map((line) => line.split("\t")[0] ?? "")
    .map((cell) => cell.replace(/[^\d.]/g, ""))
    .filter((cell) => cell !== "");
}

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** ₹ with Indian digit grouping — 12,34,567, not 1,234,567. */
export function formatInr(value: number): string {
  return `₹${inr.format(Math.round(value))}`;
}

export function TargetGrid({
  board,
  draft,
  collapsed,
  onChange,
  onToggle,
  readOnly,
  onOpenProducts,
}: {
  board: TargetBoard;
  draft: TargetDraft;
  collapsed: Set<string>;
  onChange: (next: TargetDraft) => void;
  onToggle: (key: string) => void;
  readOnly: boolean;
  /** Open a rep's product targets — offered where their total is made of them. */
  onOpenProducts?: (repId: string) => void;
}) {
  const { rows, cellOrder } = useMemo(
    () => buildRows(board, draft, collapsed),
    [board, draft, collapsed],
  );
  const inputs = useRef(new Map<string, HTMLInputElement>());

  const focusCell = useCallback(
    (index: number) => {
      const repId = cellOrder[index];
      if (!repId) return;
      const el = inputs.current.get(repId);
      el?.focus();
      el?.select();
    },
    [cellOrder],
  );

  /**
   * Paste a column of numbers, filling downward from the cell pasted into.
   *
   * The plan almost always exists in a spreadsheet already, so this is the path
   * most sessions will actually take. Rows beyond the end of the grid are
   * ignored rather than erroring — a copied selection usually has a stray blank
   * line or a total row on the end.
   */
  const handlePaste = useCallback(
    (startIndex: number, text: string) => {
      const values = parsePastedColumn(text);
      if (values.length === 0) return;

      const next = { ...draft };
      values.forEach((value, offset) => {
        // Rows past the end of the grid are ignored rather than erroring: a
        // copied selection usually carries a total row or a blank on the end.
        const repId = cellOrder[startIndex + offset];
        if (repId) next[repId] = value;
      });
      onChange(next);
      focusCell(Math.min(startIndex + values.length - 1, cellOrder.length - 1));
    },
    [cellOrder, draft, focusCell, onChange],
  );

  return (
    <div className="pr-table-scroll">
      <table className={`w-full text-sm ${styles.table}`} aria-label="Sales targets by territory, manager and rep">
        <thead className="pr-table-sticky-header">
          <tr
            className="text-left"
            style={{ background: "color-mix(in srgb, var(--pr-surface-raised) 82%, white 18%)" }}
          >
            <th className={TH}>Headquarter / manager / rep</th>
            <th className={`${TH} text-right`}>Target (₹)</th>
            <th className={`${TH} text-right`}>Achieved</th>
            <th className={`${TH} text-right`}>%</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            if (row.kind === "rep") {
              return (
                <tr key={row.id} data-node-kind="rep" className="border-t" style={{ borderColor: "var(--pr-border)" }}>
                  <td className={`pr-td ${styles.hierarchyCell}`}>
                    <TreeBranches row={row} expanded={false} />
                    <div className={`${styles.node} ${styles.rep}`} data-tree-node="rep">
                      <span className={styles.disclosureSpace} aria-hidden="true" />
                      <UserRound size={18} className={styles.nodeIcon} aria-hidden="true" />
                      <span className={styles.label}>
                        <span className="sr-only">Rep: </span>{row.name}
                        {row.orders > 0 && (
                          <span className={styles.count}>
                            {row.orders} order{row.orders === 1 ? "" : "s"}
                          </span>
                        )}
                      </span>
                    </div>
                  </td>
                  <td className="pr-td text-right">
                    {row.fromProducts ? (
                      <span className="inline-flex flex-col items-end gap-0.5">
                        <span className="font-medium tabular-nums">{formatInr(Number(cellValue(board, draft, row.id) || 0))}</span>
                        <button
                          type="button"
                          className="text-[11px] font-medium underline-offset-2 hover:underline"
                          style={{ color: "var(--pr-brand-600)" }}
                          onClick={() => onOpenProducts?.(row.id)}
                          title="This total is the sum of the rep's product targets. Change it there."
                        >
                          Sum of product targets
                        </button>
                      </span>
                    ) : (
                    <input
                      ref={(el) => {
                        if (el) inputs.current.set(row.id, el);
                        else inputs.current.delete(row.id);
                      }}
                      className="pr-input w-32 text-right tabular-nums"
                      // `numeric`, not `number`: a spinner is useless here and a
                      // number input silently drops what it cannot parse while
                      // the user is mid-edit.
                      inputMode="numeric"
                      disabled={readOnly}
                      value={cellValue(board, draft, row.id)}
                      placeholder="0"
                      aria-label={`Target for ${row.name}`}
                      onChange={(e) =>
                        onChange({ ...draft, [row.id]: e.target.value.replace(/[^\d.]/g, "") })
                      }
                      onPaste={(e) => {
                        const text = e.clipboardData.getData("text");
                        // Only intercept a multi-line paste. A single value
                        // pasted into one cell should behave exactly as normal.
                        if (!/[\r\n\t]/.test(text)) return;
                        e.preventDefault();
                        handlePaste(row.cellIndex, text);
                      }}
                      onKeyDown={(e) => {
                        // Enter and the arrows walk the column; a planner's hands
                        // never leave the number pad.
                        if (e.key === "ArrowDown" || e.key === "Enter") {
                          e.preventDefault();
                          focusCell(row.cellIndex + 1);
                        } else if (e.key === "ArrowUp") {
                          e.preventDefault();
                          focusCell(row.cellIndex - 1);
                        }
                      }}
                    />
                    )}
                  </td>
                  <td className="pr-td text-right tabular-nums">{formatInr(row.achieved)}</td>
                  <td className="pr-td text-right">
                    <Attainment
                      achieved={row.achieved}
                      target={Number(cellValue(board, draft, row.id) || 0)}
                      elapsed={board.elapsed}
                    />
                  </td>
                </tr>
              );
            }

            const isTerritory = row.kind === "territory";
            return (
              <tr
                key={row.id}
                data-node-kind={row.kind}
                className="border-t"
                style={{
                  borderColor: "var(--pr-border)",
                  background: isTerritory
                    ? "color-mix(in srgb, var(--pr-brand-500) 8%, transparent)"
                    : "var(--pr-surface-raised)",
                }}
              >
                <td className={`pr-td font-semibold ${styles.hierarchyCell}`}>
                  <TreeBranches row={row} expanded={!collapsed.has(row.id)} />
                  <button
                    type="button"
                    className={`${styles.node} ${styles.group} ${isTerritory ? styles.territory : styles.manager}`}
                    data-tree-node={row.kind}
                    onClick={() => onToggle(row.id)}
                    aria-label={`${isTerritory ? "Headquarter" : "Manager"}: ${row.name}, ${row.repCount} rep${row.repCount === 1 ? "" : "s"}`}
                    aria-expanded={row.hasChildren ? !collapsed.has(row.id) : undefined}
                    disabled={!row.hasChildren}
                  >
                    {!row.hasChildren ? <span className={styles.disclosureSpace} aria-hidden="true" /> : collapsed.has(row.id) ? <ChevronRight size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
                    {isTerritory ? <MapPin size={18} className={styles.nodeIcon} aria-hidden="true" /> : <Users size={18} className={styles.nodeIcon} aria-hidden="true" />}
                    <span className={styles.label}>
                      {row.name}
                      <span className={styles.count}>
                        {row.repCount} rep{row.repCount === 1 ? "" : "s"}
                      </span>
                      {row.kind === "territory" && row.ownTarget !== null && (
                        <span className={styles.count} title="The Headquarter's own target (Headquarter · total ₹), tracked by customer Headquarter">
                          own target {formatInr(row.ownTarget)}
                        </span>
                      )}
                    </span>
                  </button>
                </td>
                {/* Read-only: this figure is the sum of the reps below it, and a
                    cell to type over it would be a second number free to
                    disagree with the first. */}
                <td className="pr-td text-right font-semibold tabular-nums">{formatInr(row.target)}</td>
                <td className="pr-td text-right font-semibold tabular-nums">{formatInr(row.achieved)}</td>
                <td className="pr-td text-right">
                  <Attainment achieved={row.achieved} target={row.target} elapsed={board.elapsed} bold />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const TH = "pr-th text-xs font-semibold uppercase tracking-[0.14em]";

/** Decorative connectors span the full cell, including shared table padding.
 * A territory trunk continues through a manager's reps only if another manager
 * follows. Each final child gets an elbow, never a dangling vertical line.
 * Keep a native table: the existing spreadsheet keyboard behavior is unchanged.
 */
function TreeBranches({ row, expanded }: { row: Row; expanded: boolean }) {
  return (
    <span className={styles.branches} aria-hidden="true">
      {row.kind === "manager" && <span className={`${styles.branch} ${styles.territoryBranch} ${row.lastSibling ? styles.last : ""}`} />}
      {row.kind === "rep" && <>
        {row.continuesTerritory && <span className={`${styles.trunk} ${styles.territoryBranch}`} />}
        <span className={`${styles.branch} ${styles.managerBranch} ${row.lastSibling ? styles.last : ""}`} />
      </>}
      {row.kind !== "rep" && row.hasChildren && expanded && (
        <span className={`${styles.stem} ${row.kind === "territory" ? styles.territoryBranch : styles.managerBranch}`} />
      )}
    </span>
  );
}

/**
 * Attainment, judged against how much of the period has gone.
 *
 * A bare percentage is close to meaningless mid-period: 40% on the third of the
 * month is ahead of the game, and the same 40% on the twenty-eighth is a problem.
 * Colouring against elapsed time is what makes the number answer the question
 * somebody actually has.
 */
export function Attainment({
  achieved,
  target,
  elapsed,
  bold,
}: {
  achieved: number;
  target: number;
  elapsed: number;
  bold?: boolean;
}) {
  if (target <= 0) {
    return <span style={{ color: "var(--pr-text-muted)" }}>—</span>;
  }
  const pct = (achieved / target) * 100;
  const expected = elapsed * 100;
  // A five-point grace band either side, so normal variation is not painted as a
  // crisis every third day.
  const colour =
    pct >= expected + 5
      ? "var(--pr-success-600)"
      : pct <= expected - 10
        ? "var(--pr-danger-600)"
        : "var(--pr-text-primary)";
  return (
    <span
      className={`tabular-nums ${bold ? "font-semibold" : ""}`}
      style={{ color: colour }}
      title={`${Math.round(expected)}% of the period elapsed`}
    >
      {Math.round(pct)}%
    </span>
  );
}
