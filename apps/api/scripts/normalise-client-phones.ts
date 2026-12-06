import { prisma } from "../src/db.js";
import { normalisePhone, TEN_DIGITS } from "../src/lib/client-validation.js";

type PhoneRow = { id: string; tenantId: string; phone: string | null; phone2?: string | null };

async function cleanModel(name: string, delegate: any, hasAlternate = false) {
  const rows = await delegate.findMany({ select: { id: true, tenantId: true, phone: true, ...(hasAlternate ? { phone2: true } : {}) } }) as PhoneRow[];
  let updated = 0;
  const malformed: Array<{ model: string; tenantId: string; id: string; field: string; value: string }> = [];
  for (const row of rows) {
    const data: Record<string, string> = {};
    for (const field of hasAlternate ? ["phone", "phone2"] as const : ["phone"] as const) {
      const raw = row[field];
      if (!raw) continue;
      const normalised = normalisePhone(raw);
      if (!TEN_DIGITS.test(normalised)) {
        malformed.push({ model: name, tenantId: row.tenantId, id: row.id, field, value: raw });
      } else if (normalised !== raw) data[field] = normalised;
    }
    if (Object.keys(data).length) {
      await delegate.update({ where: { id: row.id }, data });
      updated += 1;
    }
  }
  return { updated, malformed };
}

const results = await Promise.all([
  cleanModel("doctor", prisma.doctor),
  cleanModel("chemist", prisma.chemist, true),
  cleanModel("stockist", prisma.stockist, true),
  cleanModel("farm", prisma.farm, true),
]);
const malformed = results.flatMap(result => result.malformed);
console.log(JSON.stringify({ updated: results.reduce((sum, result) => sum + result.updated, 0), malformed }, null, 2));
await prisma.$disconnect();
