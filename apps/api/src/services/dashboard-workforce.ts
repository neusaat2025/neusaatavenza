/** Local access and HRMS employment status are independent. Local-only users remain eligible. */
export function dashboardEmployeeActive(user:{accountStatus:string;hrmsEmployeeId?:string|null;hrmsStatus?:string|null}) {
  return user.accountStatus==='ACTIVE'&&(!user.hrmsEmployeeId||user.hrmsStatus==='active');
}

/** Collapse inactive reporting links for presentation, retaining active descendants once. */
export function dashboardWorkforce<T extends {id:string;managerId:string|null;accountStatus:string;hrmsEmployeeId?:string|null;hrmsStatus?:string|null}>(people:T[]):T[] {
  const byId=new Map(people.map(p=>[p.id,p]));
  return people.filter(dashboardEmployeeActive).map(person=>{
    let managerId=person.managerId;
    const seen=new Set([person.id]);
    while(managerId) {
      if(seen.has(managerId)){managerId=null;break;}
      seen.add(managerId);
      const manager=byId.get(managerId);
      if(!manager){managerId=null;break;}
      if(dashboardEmployeeActive(manager))break;
      managerId=manager.managerId;
    }
    return {...person,managerId};
  });
}
