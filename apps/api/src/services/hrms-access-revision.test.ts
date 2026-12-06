import {beforeEach,expect,it,vi} from 'vitest';
const {db}=vi.hoisted(()=>({db:{
  user:{findMany:vi.fn()},territory:{findMany:vi.fn()},orgUnit:{findMany:vi.fn()},
  repTerritoryAssignment:{findMany:vi.fn()},tenant:{update:vi.fn()},
}}));
vi.mock('../db.js',()=>({prisma:db}));
import {withHrmsAccessRevision} from './hrms-access-revision.js';
beforeEach(()=>{vi.resetAllMocks();for(const table of [db.user,db.territory,db.orgUnit,db.repTerritoryAssignment]) table.findMany.mockResolvedValue([]);});
it('does not invalidate screens on repeated identical directory syncs',async()=>{
  db.user.findMany.mockResolvedValue([{id:'rep',managerId:'manager',role:'mr'}]);
  for(let i=0;i<2;i++) await withHrmsAccessRevision('tenant',false,async()=> 'ok');
  expect(db.tenant.update).not.toHaveBeenCalled();
  expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{tenantId:'tenant'}}));
  const select=db.user.findMany.mock.calls[0]![0].select;
  expect(select).not.toHaveProperty('hrmsSyncedAt');expect(select).not.toHaveProperty('updatedAt');
});
it.each(['user','territory','orgUnit','repTerritoryAssignment'] as const)('invalidates once when %s access changes',async table=>{
  db[table].findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{id:'changed'}]);
  expect(await withHrmsAccessRevision('tenant',false,async()=>42)).toBe(42);
  expect(db.tenant.update).toHaveBeenCalledOnce();
  expect(db.tenant.update).toHaveBeenCalledWith({where:{id:'tenant'},data:{accessScopeRevision:{increment:1}}});
});
it('keeps revocation effective after a partially committed sync fails',async()=>{
  db.user.findMany.mockResolvedValueOnce([{id:'rep',accountStatus:'ACTIVE'}]).mockResolvedValueOnce([{id:'rep',accountStatus:'LOCKED'}]);
  const failure=new Error('sync interrupted');
  await expect(withHrmsAccessRevision('tenant',false,async()=>{throw failure;})).rejects.toBe(failure);
  expect(db.tenant.update).toHaveBeenCalledOnce();
});
it('does not touch access revisions or snapshots during preview',async()=>{
  expect(await withHrmsAccessRevision('tenant',true,async()=> 'preview')).toBe('preview');
  expect(db.user.findMany).not.toHaveBeenCalled();expect(db.tenant.update).not.toHaveBeenCalled();
});
