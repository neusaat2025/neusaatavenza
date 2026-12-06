/**
 * Runs the real HRMS payroll code on the made-up employees and saves its
 * answers. See README.md. Run from apps/api:
 *
 *   npx tsx src/services/hr/payroll/golden/make-answers.mts <hrms folder>
 *
 * Nothing from HRMS is copied or changed. Only the parts that fetch its data are
 * replaced, with the case's own values, and nothing connects to a database.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { PAYROLL_CASES, STRUCTURE_CASES, payrollCase, structureCase, type PayrollCase } from "./cases.js";

const hrms = process.argv[2];
if (!hrms) throw new Error("Give the path of the HRMS folder.");
const here = dirname(fileURLToPath(import.meta.url));
const serviceFile = join(hrms, "backend/src/modules/payroll/payroll.service.ts");
const formFile = join(hrms, "frontend/src/app/(dashboard)/employees/[id]/page.tsx");
// The same text whatever the line endings, so the recorded hash can be compared.
const read = (file: string) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const compile = (code: string) =>
  ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true, emitDecoratorMetadata: false },
  }).outputText;

/* --------------------------------------------------------------- payslips */

class HttpException extends Error {}
const nest = {
  Injectable: () => () => undefined, HttpException,
  NotFoundException: HttpException, BadRequestException: HttpException, ForbiddenException: HttpException,
  Logger: class { log() {} warn(text: string) { warnings.add(text); } error() {} },
};
const warnings = new Set<string>();
const exports: { PayrollService?: new (...parts: unknown[]) => { processPayroll(dto: unknown, by: string): Promise<Record<string, unknown>> } } = {};
vm.runInNewContext(compile(read(serviceFile)), {
  exports, module: { exports }, console, process: { env: {} }, Buffer,
  // Everything else it imports is only a type or an injected part, given below.
  require: (name: string) => (name === "@nestjs/common" ? nest : {}),
}, { filename: serviceFile });

async function hrmsPayslip(c: PayrollCase) {
  const summary = { present_days: 0, half_days: 0, leave_days: 0, absent_days: 0, ...c.attendance, holidays: c.holidays };
  const payroll = {
    findByEmployeeMonthYear: async () => null, resetOtPosted: async () => {}, markOtPosted: async () => {},
    avenzaCoverage: async () => (c.alwaysUseAttendance ? { summary } : null),
    getHolidayCountForDateRange: async () => c.holidays, getHolidayCountForMonth: async () => c.holidays,
    avenzaPayments: async () => structuredClone(c.variable),
    getApprovedOtHours: async () => ({ ...c.overtime, count: c.overtime.totalOtHours ? 1 : 0 }),
    getApprovedCompOffDays: async () => c.compOffDays,
    create: async (data: Record<string, unknown>) => data,
  };
  const [first, ...last] = c.employee.name.split(" ");
  const f = c.fallbackSalary;
  const employees = {
    findById: async () => ({
      status: "active", employment_type: "full_time", first_name: first, last_name: last.join(" "), employee_id: c.employee.code,
      salary_basic: f?.basic, salary_hra: f?.hra, salary_allowances: f?.allowances,
    }),
  };
  const attendance = { getSummaryByDateRange: async () => c.attendance, getMonthlySummary: async () => c.attendance };
  const ctc = { getEmployeeCtc: async () => c.components };
  const settings = {
    getSetting: async (key: string) => (key === "work_schedule" ? { workingDays: c.workingDays } : key === "payroll_cycle" ? c.cycle : null),
    getStatutoryRules: async () => c.statutory,
  };
  const tax = {
    getEmployeeDeclarationForFY: async () => c.tax.declaration,
    getActiveFinancialYear: async () => (c.tax.regimes ? { id: "fy" } : null),
    getRegimesByFinancialYear: async () => structuredClone(c.tax.regimes),
  };
  const service = new exports.PayrollService!(payroll, employees, attendance, ctc, settings, {}, {}, tax);
  const { employeeId: _e, status: _s, processedBy: _p, workingDays: _w, avenzaPaymentSnapshot: _v, avenzaAttendanceSnapshot: _a, ...payslip } =
    await service.processPayroll({ employeeId: "e", month: c.month, year: c.year, totalWorkingDays: c.totalWorkingDays, notes: c.notes }, "hr");
  return payslip;
}

/* ------------------------------------------------------- salary structure */

const form = read(formFile);
const part = (from: string, to: string) => {
  const start = form.indexOf(from), end = form.indexOf(to, start);
  if (start < 0 || end < 0 || form.indexOf(from, start + 1) >= 0) throw new Error(`Not found exactly once in the form: ${from}`);
  return form.slice(start, end);
};
// The form's own functions, without the screen around them.
const formCode = [
  part("const computePercentageAmount = ", "// Build initial amounts from existing CTC"),
  part("const buildInitial = ", "const [amounts, setAmounts]"),
  part("const recalcPercentages = ", "const handleAmountChange"),
].join("\n");
const toSave = part("const ctcComponents = Object.entries(amounts)", "await ctcApi.setEmployeeCtc");
const formExports: { run?: (...args: unknown[]) => unknown } = {};
vm.runInNewContext(compile(`exports.run = (components: any[], existingCtc: any[], basicSalary: number, rules: any, change: any) => {
  const basicComp = components.find((c: any) => c.code === 'BASIC');
  ${formCode}
  const initial: any = buildInitial();
  const changed: any = recalcPercentages({ ...initial, [change.id]: change.value });
  const save = (amounts: any) => { ${toSave}; return ctcComponents; };
  return { initial, changed, saved: save(changed) };
};`), { exports: formExports, Object, Math, Number });

/* ---------------------------------------------------------------- results */

const payslips: unknown[] = [];
for (let i = 0; i < PAYROLL_CASES; i++) {
  try {
    payslips.push(await hrmsPayslip(payrollCase(i)));
  } catch (e) {
    // Only HRMS's own refusals are answers. Anything else is a fault in this file.
    if (!(e instanceof HttpException)) throw e;
    payslips.push({ error: e.message });
  }
}
// HRMS hides a failed tax calculation by using its built-in slabs.
if (warnings.size) throw new Error(`HRMS reported problems, so its answers cannot be used: ${[...warnings].slice(0, 3).join("; ")}`);
const structures = Array.from({ length: STRUCTURE_CASES }, (_, i) => {
  const c = structureCase(i);
  return formExports.run!(structuredClone(c.components), c.existing, c.basicSalary, c.rules, c.change);
});

const source = { "payroll.service.ts": hash(read(serviceFile)), "employees/[id]/page.tsx": hash(form) };
const lines = (list: unknown[]) => list.map((x) => JSON.stringify(x)).join(",\n");
writeFileSync(join(here, "answers.json"), `{"source":${JSON.stringify(source)},\n"payslips":[\n${lines(payslips)}\n],\n"structures":[\n${lines(structures)}\n]}\n`);
console.log(`Saved ${payslips.length} payslips (${payslips.filter((p) => (p as { error?: string }).error).length} refused by HRMS) and ${structures.length} salary structures.`);
