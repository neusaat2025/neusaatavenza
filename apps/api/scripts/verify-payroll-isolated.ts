/** Run only against the disposable PostgreSQL test cluster described in the
 * integration tracker. Never reads .env, migrates a configured app database,
 * or removes existing data. Synthetic fixtures are retained for inspection. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const raw = process.env.PAYROLL_TEST_DATABASE_URL;
if (!raw) throw new Error('PAYROLL_TEST_DATABASE_URL must explicitly name the disposable database');
const url = new URL(raw);
if (url.hostname !== '127.0.0.1' || url.port !== '55437' || url.pathname !== '/payroll_validation' || url.username !== 'payroll_test') {
  throw new Error('Refusing to run outside the isolated payroll_validation database on loopback port 55437');
}
process.env.DATABASE_URL = raw;
const { prisma } = await import('../src/db.js');
const { calculateWorkday } = await import('../src/services/payroll/workday-ledger.js');
const { decideExpense, reviseExpense } = await import('../src/services/payroll/expense-approval.js');
const { preparePayrollSource } = await import('../src/services/payroll/preparation.js');
const { sourceHash } = await import('../src/services/payroll/source-contract.js');
const { applySettlementEvent } = await import('../src/services/payroll/settlement.js');
let checks = 0;
try {
  // Execute the actual additive DDL against minimal pre-feature prerequisites.
  // This is a migration compatibility probe, not a production-clone migration.
  const schema = `payroll_probe_${randomUUID().replaceAll('-', '')}`;
  await prisma.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
    for (const name of ['Tenant', 'User', 'Expense', 'TourPlan']) await tx.$executeRawUnsafe(`CREATE TABLE "${name}" (id TEXT PRIMARY KEY)`);
    await tx.$executeRawUnsafe(`CREATE TYPE "WorkType" AS ENUM ('field','office','leave','holiday')`);
    await tx.$executeRawUnsafe(`INSERT INTO "Expense" VALUES ('historical')`);
    await tx.$executeRawUnsafe(`INSERT INTO "TourPlan" VALUES ('historical')`);
    for (const migration of ['20260915110000_payroll_integration_foundation', '20260915150000_approved_tour_plan_revisions', '20260915170000_payroll_preparation_incidents', '20260916110000_payroll_configuration_mirror', '20260916120000_payroll_notification_events', '20260916150000_payroll_settlement']) {
      const sql = await readFile(new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url), 'utf8');
      for (const statement of sql.replace(/--[^\n]*/g, '').split(';').map(s => s.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
    }
    const expenses = await tx.$queryRawUnsafe<Array<{ revision: number; approvedAt: Date | null }>>(`SELECT revision,"approvedAt" FROM "Expense"`);
    assert.deepEqual(expenses, [{ revision: 1, approvedAt: null }]);
    const plans = await tx.$queryRawUnsafe<Array<{ approvedRevision: number }>>(`SELECT "approvedRevision" FROM "TourPlan"`);
    assert.deepEqual(plans, [{ approvedRevision: 0 }]);
  }, { timeout: 30000 });
  checks++;

  const tag = randomUUID();
  const tenant = await prisma.tenant.create({ data: { name: 'Payroll synthetic test', slug: `payroll-test-${tag}` } });
  const manager = await prisma.user.create({ data: { tenantId: tenant.id, email: `manager-${tag}@example.invalid`, name: 'Synthetic manager', passwordHash: 'not-a-login-password', role: 'manager' } });
  const rep = await prisma.user.create({ data: { tenantId: tenant.id, email: `rep-${tag}@example.invalid`, name: 'Synthetic rep', passwordHash: 'not-a-login-password', managerId: manager.id } });
  const connection = await prisma.hrmsPayrollConnection.create({ data: { tenantId: tenant.id, externalId: randomUUID() } });
  await prisma.hrmsPayrollEnrollment.create({ data: { tenantId: tenant.id, connectionId: connection.id, repId: rep.id,
    hrmsEmployeeId: randomUUID(), effectiveFrom: new Date('2026-09-01') } });
  const expense = await prisma.expense.create({ data: { tenantId: tenant.id, repId: rep.id, currentApproverId: manager.id,
    category: 'meals', amount: '123.45', date: new Date('2026-09-14') } });
  const decisions = await Promise.allSettled(Array.from({ length: 6 }, () => decideExpense(
    { tenantId: tenant.id, sub: manager.id, role: 'manager' }, expense.id, 'approved')));
  assert.equal(decisions.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(await prisma.payrollExpenseRevision.count({ where: { tenantId: tenant.id, expenseId: expense.id } }), 1);
  assert.equal(await prisma.payrollOutbox.count({ where: { tenantId: tenant.id, sourceId: expense.id } }), 1);
  assert.equal(await prisma.approvalStep.count({ where: { tenantId: tenant.id, entityId: expense.id, action: 'approved' } }), 1);
  assert.equal(await prisma.payrollNotificationEvent.count({where:{tenantId:tenant.id,entityId:expense.id,userId:rep.id}}),1);
  assert.equal(await prisma.alert.count({where:{tenantId:tenant.id,entityId:expense.id,userId:rep.id}}),1);
  checks++;

  const outbox=await prisma.payrollOutbox.findFirstOrThrow({where:{tenantId:tenant.id,sourceId:expense.id}});
  const employeeId=(outbox.payload as {employeeId:string}).employeeId;
  await prisma.user.update({where:{id:rep.id},data:{hrmsEmployeeId:employeeId,hrmsStatus:'active'}});
  const event={id:randomUUID(),payload:{protocolVersion:1,connectionId:connection.externalId,sourceType:'expense',sourceId:expense.id,revision:expense.revision,
    payloadHash:outbox.payloadHash,employeeId,sourceDate:'2026-09-14',stateVersion:3,state:'paid',reason:null,totalAmount:'123.45',paidAmount:'123.45',currency:'INR',entries:[],externalSettlement:null}};
  await Promise.all(Array.from({length:6},()=>applySettlementEvent(connection,event)));
  assert.equal(await prisma.payrollSettlementEvent.count({where:{outboxId:outbox.id}}),1);
  assert.equal(await prisma.payrollNotificationEvent.count({where:{tenantId:tenant.id,entityId:outbox.id}}),1);
  assert.equal(await prisma.alert.count({where:{tenantId:tenant.id,entityId:outbox.id}}),1);
  assert.equal((await prisma.payrollExpenseRevision.findFirstOrThrow({where:{expenseId:expense.id}})).settlementStatus,'paid');
  await applySettlementEvent(connection,{...event,id:randomUUID(),payload:{...event.payload,stateVersion:2,state:'included'}});
  assert.equal((await prisma.payrollOutbox.findUniqueOrThrow({where:{id:outbox.id}})).financialStateVersion,3);
  assert.equal(await prisma.payrollNotificationEvent.count({where:{tenantId:tenant.id,entityId:outbox.id}}),1);
  checks++;

  const plan = await prisma.tourPlan.create({ data: { tenantId: tenant.id, repId: rep.id, month: '2026-09', status: 'approved', approvedRevision: 1 } });
  const corrections=await Promise.allSettled(Array.from({length:6},()=>reviseExpense({tenantId:tenant.id,sub:rep.id,role:'mr'},expense.id,{expectedRevision:1,amount:80,reason:'Correct approved meal amount after duplicate receipt'})));
  assert.equal(corrections.filter(r=>r.status==='fulfilled').length,1);
  await decideExpense({tenantId:tenant.id,sub:manager.id,role:'manager'},expense.id,'approved');
  const approved=await prisma.payrollExpenseRevision.findMany({where:{expenseId:expense.id},orderBy:{revision:'asc'}});
  assert.deepEqual(approved.map(r=>[r.revision,r.amount.toFixed(2),r.settlementStatus]),[[1,'123.45','paid'],[2,'80.00','unpaid']]);
  assert.equal(await prisma.payrollOutbox.count({where:{sourceId:expense.id}}),2);
  checks++;
  const snapshot = { protocolVersion: 1, days: [{ date: '2026-09-14', workType: 'training' }] };
  await prisma.approvedTourPlanRevision.create({ data: { tenantId: tenant.id, tourPlanId: plan.id, repId: rep.id,
    month: '2026-09', revision: 1, planVersion: 1, approvedById: manager.id, approvedAt: new Date('2026-09-13'), snapshot, payloadHash: sourceHash(snapshot) } });
  const day = await prisma.fieldDaySession.create({ data: { tenantId: tenant.id, mrId: rep.id, workDate: new Date('2026-09-14'),
    routeSnapshot: {}, trackingPolicy: {}, startedAt: new Date('2026-09-14T04:00:00Z'),
    startLat: 12, startLng: 77, startAccuracy: 10, startClientMutationId: randomUUID() } });
  const revisions = await Promise.all(Array.from({ length: 6 }, () => calculateWorkday(tenant.id, day.id)));
  assert.equal(new Set(revisions.map(r => r?.id)).size, 1);
  assert.equal(await prisma.verifiedWorkday.count({ where: { sessionId: day.id } }), 1);
  assert.equal(await prisma.payrollOutbox.count({ where: { tenantId: tenant.id, sourceType: 'workday' } }), 1);
  checks++;

  // A preparation incident must survive concurrent failures, then recover.
  const source = { tenantId: tenant.id, connectionId: connection.id, sourceType: 'workday', sourceId: day.id };
  const failures = await Promise.all(Array.from({ length: 6 }, () => preparePayrollSource(source, async () => { throw new Error('synthetic failure'); })));
  assert(failures.every(v => v === false));
  const incidents = await prisma.payrollIntegrationIncident.findMany({ where: { tenantId: tenant.id } });
  assert.equal(incidents.length, 1); assert.equal(incidents[0]?.generation, 1);
  assert.equal(await preparePayrollSource(source, async () => {}), true);
  assert.equal((await prisma.payrollIntegrationIncident.findUniqueOrThrow({ where: { id: incidents[0]!.id } })).status, 'recovered');
  checks++;
  console.log(`PASS: ${checks} isolated PostgreSQL scenarios (additive DDL, concurrent approval, settlement deduplication/out-of-order recovery, concurrent calculation/outbox, incident recovery).`);
} finally {
  await prisma.$disconnect();
}
