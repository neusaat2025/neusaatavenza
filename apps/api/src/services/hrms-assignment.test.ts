import {describe,it,expect} from 'vitest';
import {moveHrmsAssignment} from './hrms-assignment.js';

function fixture() {
  let rows:any[] = [
    {tenantId:'t',repId:'u',territoryId:'old',isPrimary:true,hrmsManaged:true,manualGranted:false},
    {tenantId:'t',repId:'u',territoryId:'manual',isPrimary:false,hrmsManaged:false,manualGranted:true},
    {tenantId:'t',repId:'u',territoryId:'unknown',isPrimary:false,hrmsManaged:false,manualGranted:null},
    {tenantId:'other',repId:'u',territoryId:'other',isPrimary:true,hrmsManaged:true,manualGranted:false},
  ];
  const matches=(r:any,w:any)=>Object.entries(w).every(([k,v])=>typeof v==='object' && v!==null ? r[k] !== (v as any).not : r[k]===v);
  const tx={repTerritoryAssignment:{
    deleteMany:async({where}:any)=>{rows=rows.filter(r=>!matches(r,where));},
    updateMany:async({where,data}:any)=>{rows.forEach(r=>{if(matches(r,where))Object.assign(r,data);});},
    upsert:async({where,create,update}:any)=>{const row=rows.find(r=>r.tenantId==='t'&&matches(r,where.repId_territoryId));if(row)Object.assign(row,update);else rows.push(create);},
  }};
  return {tx,rows:()=>rows};
}
describe('HRMS assignment movement',()=>{
  it('moves only HRMS authority and preserves explicit, unknown and other-tenant grants',async()=>{
    const f=fixture();await moveHrmsAssignment(f.tx,'t','u','new');await moveHrmsAssignment(f.tx,'t','u','new');
    expect(f.rows().map(r=>r.territoryId).sort()).toEqual(['manual','new','other','unknown']);
    expect(f.rows().filter(r=>r.territoryId==='new')).toHaveLength(1);
    expect(f.rows().find(r=>r.territoryId==='new').isPrimary).toBe(true);
  });
  it('preserves an explicit grant when it also held HRMS ownership',async()=>{
    const f=fixture();f.rows()[0].manualGranted=true;
    await moveHrmsAssignment(f.tx,'t','u','new');
    expect(f.rows().find(r=>r.territoryId==='old')).toMatchObject({manualGranted:true,hrmsManaged:false,isPrimary:false});
  });
  it('clears HRMS-only access when the HRMS Headquarter is removed',async()=>{
    const f=fixture();await moveHrmsAssignment(f.tx,'t','u',null);
    expect(f.rows().some(r=>r.territoryId==='old')).toBe(false);
    expect(f.rows().filter(r=>r.tenantId==='t'&&r.isPrimary)).toHaveLength(0);
  });
});
