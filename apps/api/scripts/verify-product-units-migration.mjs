// Integration check for an EMPTY, ISOLATED repository-baseline database only.
// Initialize that database from the pre-unit Prisma schema, then run with:
// UNIT_TEST_DATABASE_URL=postgresql://...@127.0.0.1:55479/avenza_units_test
// UNIT_TEST_PSQL=<path to psql> node scripts/verify-product-units-migration.mjs
// Never reads DATABASE_URL/.env or connects to a non-local/non-test database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

const url = new URL(process.env.UNIT_TEST_DATABASE_URL ?? 'http://not-configured');
assert(['postgres:', 'postgresql:'].includes(url.protocol), 'Set UNIT_TEST_DATABASE_URL explicitly');
assert(['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/avenza_units_test', 'Only the isolated local avenza_units_test database is permitted');
const db = new PrismaClient({datasources:{db:{url:url.href}}});
const bottle = {quantityUnit:'bottle',contentQuantity:100,contentUnit:'ml',unitVersion:1};
const tenantId = 'unit-migration-test';
const allocation = (productId, snapshot, id=crypto.randomUUID()) => ({id,tenantId,productId,mrId:'rep-fixture',doctorId:'doctor-fixture',month:'2026-10',allocatedUnits:3,usedUnits:0,...(snapshot ? {unitSnapshot:snapshot} : {})});
const product = (id) => db.product.create({data:{id,tenantId,name:id,category:'Test',mrp:80,stock:0,...bottle}});
const deferred = () => {let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
try {
  assert.equal(await db.$queryRaw`SELECT COUNT(*)::int AS count FROM "Tenant"`.then(r=>r[0].count),0,'Test database must be empty');
  await db.$executeRaw`INSERT INTO "Tenant" ("id","name","slug") VALUES (${tenantId},'Unit tests','unit-tests')`;
  await db.$executeRaw`INSERT INTO "Product" ("id","tenantId","name","category","mrp","stock","packSize","samplePackSize") VALUES ('legacy-unit-product',${tenantId},'Legacy','Test',80,19,10,2)`;
  execFileSync(process.env.UNIT_TEST_PSQL ?? 'psql', [url.href,'-v','ON_ERROR_STOP=1','-q'],{
    input:readFileSync(new URL('../prisma/migrations/20261026090000_product_units/migration.sql',import.meta.url)),stdio:['pipe','pipe','pipe'],
  });
  const legacy=await db.product.findUniqueOrThrow({where:{id:'legacy-unit-product'}});
  assert.equal(legacy.stock,19);assert.equal(Number(legacy.mrp),80);assert.equal(legacy.samplePackSize,2);assert.equal(legacy.packSize,10);assert.equal(legacy.quantityUnit,null);
  await db.sampleAllocation.create({data:allocation(legacy.id,null,'legacy-allocation')});
  await db.product.update({where:{id:legacy.id},data:{...bottle}});
  assert.equal((await db.sampleAllocation.findUniqueOrThrow({where:{id:'legacy-allocation'}})).unitSnapshot,null);
  await assert.rejects(db.product.update({where:{id:legacy.id},data:{quantityUnit:'strip'}}),/product_unit_locked/);
  console.log('PASS: migration preserves legacy quantities, prices, sample limits and historical snapshots');

  // First use commits while a SERIALIZABLE configuration transaction is waiting.
  const first=await product('first-use-wins');const entered=deferred();const release=deferred();
  const use=db.$transaction(async tx=>{await tx.sampleAllocation.create({data:allocation(first.id,bottle)});entered.resolve();await release.promise;},{timeout:10000});
  await entered.promise;
  const configured=deferred();
  const edit=db.$transaction(async tx=>{await tx.product.findUniqueOrThrow({where:{id:first.id}});configured.resolve();await tx.product.update({where:{id:first.id},data:{quantityUnit:'strip',unitVersion:2}});},{isolationLevel:'Serializable',timeout:10000}).then(()=>null,error=>error);
  await configured.promise;release.resolve();await use;
  const blocked=await edit;assert(blocked && (blocked.code === 'P2034' || /product_unit_locked/.test(blocked.message)));
  assert.equal((await db.product.findUniqueOrThrow({where:{id:first.id}})).quantityUnit,'bottle');
  console.log('PASS: first quantity use prevents a concurrent physical unit change');

  // Configuration wins: a quantity prepared against the old definition fails
  // atomically, rather than saving a bottle snapshot against a strip product.
  const second=await product('configuration-wins');const editing=deferred();const finish=deferred();
  const change=db.$transaction(async tx=>{await tx.product.update({where:{id:second.id},data:{quantityUnit:'strip',unitVersion:2}});editing.resolve();await finish.promise;},{timeout:10000});
  await editing.promise;
  const write=db.sampleAllocation.create({data:allocation(second.id,bottle,'stale-allocation')}).then(()=>null,error=>error);
  finish.resolve();await change;
  assert.match((await write)?.message ?? '',/product_unit_version_conflict/);
  assert.equal(await db.sampleAllocation.count({where:{id:'stale-allocation'}}),0);
  assert.equal((await db.product.findUniqueOrThrow({where:{id:second.id}})).unitUsedAt,null);
  console.log('PASS: stale first-use snapshot is rejected, including rollback of the usage marker');

  const user=await db.user.create({data:{tenantId,email:'test@units.invalid',name:'Test rep',passwordHash:'fixture-not-a-login-hash'}});
  const stockist=await db.stockist.create({data:{tenantId,name:'Test stockist'}});
  const third=await product('order-parent-scope');
  const order=await db.order.create({data:{tenantId,repId:user.id,stockistId:stockist.id,items:{create:{productId:third.id,quantity:3,unitPrice:80,unitSnapshot:bottle}}},include:{items:true}});
  assert.equal(order.items[0].quantity*Number(order.items[0].unitPrice),240);
  assert((await db.product.findUniqueOrThrow({where:{id:third.id}})).unitUsedAt);
  await db.tenant.create({data:{id:'other-unit-tenant',name:'Other',slug:'other-unit-tenant'}});
  await assert.rejects(db.sampleAllocation.create({data:{...allocation(third.id,bottle),tenantId:'other-unit-tenant'}}),/product_unit_scope/);
  console.log('PASS: order-line parent tenant scope, three bottles × ₹80, and cross-tenant rejection');
  const triggers=await db.$queryRaw`SELECT count(*)::int AS count FROM pg_trigger WHERE tgname IN ('product_unit_first_use','stock_request_product_unit_use','used_product_unit_guard') AND NOT tgisinternal`;
  assert.equal(triggers[0].count,16);
  console.log('PASS: all 16 migration guards installed');
} finally { await db.$disconnect(); }
