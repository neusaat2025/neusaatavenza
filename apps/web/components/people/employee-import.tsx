"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { muted } from "@/components/people/leave";
import { Button } from "@/components/ui/Button";
import { Field, FormError } from "@/components/ui/Field";
import { Modal } from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import { downloadExcelTemplate, readExcelTemplate } from "@/lib/excel";
import { errorText } from "@/lib/hr";
import { employeeImport, type ImportResult } from "@/lib/hrTools";

/** V2 (2026-12-14) adds pay basis and minimum wage. Sheets downloaded before still upload. */
const SIGNATURE = "NEUSAAT_AVENZA_EMPLOYEES_V2";
const SIGNATURE_V1 = "NEUSAAT_AVENZA_EMPLOYEES_V1";
/** Sheet column, then the field the API reads. */
export const IMPORT_COLUMNS: Array<[header: string, field: string]> = [
  ["Name", "name"], ["Email", "email"], ["Access", "role"], ["Employee code", "employeeCode"], ["Joining date", "joiningDate"],
  ["Designation", "designation"], ["Department", "department"], ["Division", "division"], ["Grade", "grade"], ["Work location", "workLocation"],
  ["Category", "category"], ["Reports to", "manager"], ["Employment type", "employmentType"], ["Phone", "phone"], ["Date of birth", "dateOfBirth"], ["Gender", "gender"],
  ["Pay basis", "payBasis"], ["Minimum monthly wage", "minimumMonthlyWage"],
];
const HEADERS = IMPORT_COLUMNS.map(([h]) => h);
/** The V1 sheet had the same columns without the last two. */
export const TEMPLATE_HEADERS: Record<string, string[]> = { [SIGNATURE]: HEADERS, [SIGNATURE_V1]: HEADERS.slice(0, -2) };

/** Sheet rows to API rows, skipping rows with nothing in them. */
export function toImportRows(sheet: Array<Record<string, string>>, sheetRows: number[]) {
  const rows: Array<Record<string, string>> = [];
  const lines: number[] = [];
  sheet.forEach((r, i) => {
    const row = Object.fromEntries(IMPORT_COLUMNS.map(([h, f]) => [f, String(r[h] ?? "").trim()]).filter(([, v]) => v));
    if (!Object.keys(row).length) return;
    rows.push(row);
    lines.push(sheetRows[i] ?? i + 2);
  });
  return { rows, lines };
}

function downloadTemplate() {
  downloadExcelTemplate({
    signature: SIGNATURE,
    filename: "employees-import.xlsx",
    dataSheet: { name: "Employees", headers: HEADERS, rows: Array.from({ length: 50 }, () => HEADERS.map(() => "")), columnWidths: HEADERS.map((h) => Math.max(14, h.length + 4)) },
    instructions: {
      title: "Add many employees at once",
      rules: [
        "One row per person. Empty rows are skipped.",
        "Every row is checked first. If any row is wrong, nothing is saved and you see which rows to fix.",
        "New people get an email to choose their password. An email that already belongs to one of your users adds a record for them; they keep their login.",
        "Department, division, grade, work location and category: use the name or code from HR setup.",
        "Reports to: the email or employee code of a manager or admin, already in the company or higher up in this sheet with Access 'manager'.",
        "Identity and bank numbers are not imported. Add them on each employee's record, where they are kept encrypted.",
        "Pay basis: salaried (or empty), commission for someone topped up to the minimum wage (then give the minimum monthly wage), or agent for a commission agent paid outside payroll. Agents need the built-in payroll.",
      ],
      columns: [
        { column: "Name", required: true, type: "Text", description: "Full name (not needed for an existing user)", example: "Anand Pillai" },
        { column: "Email", required: true, type: "Email", description: "Used to sign in", example: "anand@company.com" },
        { column: "Access", required: false, type: "Choice", description: "employee, mr or manager. Empty means employee", example: "employee" },
        { column: "Employee code", required: false, type: "Text", description: "Empty takes the next code in the series", example: "" },
        { column: "Joining date", required: true, type: "Date", description: "2024-04-01 or 01/04/2024", example: "2024-04-01" },
        { column: "Reports to", required: false, type: "Text", description: "Manager's email or employee code", example: "manager@company.com" },
        { column: "Employment type", required: false, type: "Choice", description: "full time, part time, contract or intern", example: "full time" },
        { column: "Date of birth", required: false, type: "Date", description: "2000-12-31 or 31/12/2000", example: "" },
        { column: "Pay basis", required: false, type: "Choice", description: "salaried, commission or agent. Empty means salaried", example: "salaried" },
        { column: "Minimum monthly wage", required: false, type: "Number", description: "Rupees a month, for commission only: the state's minimum for the job", example: "" },
      ],
    },
  });
}

export function EmployeeImport({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [file, setFile] = useState<{ rows: Array<Record<string, string>>; lines: number[] } | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [check, setCheck] = useState<ImportResult | null>(null);

  const read = useMutation({
    mutationFn: async (f: File) => {
      setFile(null); setErrors([]); setCheck(null);
      const sheet = await readExcelTemplate(f, [SIGNATURE, SIGNATURE_V1], TEMPLATE_HEADERS);
      if (!sheet.ok) { setErrors([sheet.error]); return; }
      const parsed = toImportRows(sheet.rows, sheet.rowNumbers);
      if (!parsed.rows.length) { setErrors(["The sheet has no filled rows."]); return; }
      if (parsed.rows.length > 1000) { setErrors(["Up to 1,000 people at a time. Split the sheet and upload each part."]); return; }
      const result = await employeeImport(parsed.rows, true);
      setFile(parsed);
      setCheck(result);
      setErrors(result.problems.map((p) => `Row ${parsed.lines[p.row] ?? p.row + 2}: ${p.message}`));
    },
  });
  const save = useMutation({
    mutationFn: () => employeeImport(file!.rows, false),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["hr"] });
      toast({ title: `${r.created.length} employees added`, description: r.newUsers ? `${r.newUsers} will get an email to choose a password.` : undefined, tone: "success" });
      onClose();
    },
  });
  const failed = [read, save].find((m) => m.isError);
  const ready = check && !check.problemCount ? check.ready : 0;

  return (
    <Modal open onClose={onClose} title="Import employees from Excel" description="Up to 1,000 people. Nothing is saved until every row is right." maxWidth={620}>
      <div className="space-y-4 text-sm">
        <FormError message={failed ? errorText(failed.error) : null} />
        <div>
          <Button variant="secondary" onClick={downloadTemplate}><Download size={14} aria-hidden /> Download the sheet</Button>
          <p className="mt-1 text-xs" style={muted}>The &quot;How to Use&quot; tab explains each column.</p>
        </div>
        <Field label="Upload the filled-in sheet" htmlFor="employee-file">
          <input id="employee-file" type="file" accept=".xlsx" disabled={read.isPending}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) read.mutate(f); }} />
        </Field>
        {read.isPending && <p role="status" style={muted}>Checking the file…</p>}
        {errors.length > 0 && (
          <div role="alert" className="pr-alert pr-alert-danger block">
            <p className="font-medium">{errors.length === 1 ? "1 row needs fixing" : `${errors.length} rows need fixing`}. Nothing has been saved.</p>
            <ul className="mt-2 max-h-56 list-disc space-y-1 overflow-y-auto pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        )}
        {ready > 0 && check && (
          <p role="status" className="font-medium">
            {ready} ready: {check.newUsers} new {check.newUsers === 1 ? "person" : "people"}{check.existingUsers ? `, ${check.existingUsers} existing ${check.existingUsers === 1 ? "user" : "users"}` : ""}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!ready} loading={save.isPending} onClick={() => save.mutate()}>Add {ready || ""} {ready === 1 ? "employee" : "employees"}</Button>
        </div>
      </div>
    </Modal>
  );
}
