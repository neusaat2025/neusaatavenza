export type Point = { date: string; value: number };
export type Bucket = Point & { to: string; partial: boolean };
const day = 86400000;
export function dashboardBuckets(series: Point[]): Bucket[] {
  const rows = series.filter(p => /^\d{4}-\d{2}-\d{2}$/.test(p.date) && Number.isFinite(p.value)).sort((a,b)=>a.date.localeCompare(b.date));
  if(!rows.length) return [];
  const first=Date.parse(rows[0]!.date), days=(Date.parse(rows.at(-1)!.date)-first)/day+1;
  const groups=new Map<string,Point[]>();
  for(const p of rows) {const key=days<=31?p.date:days<=120?String(Math.floor((Date.parse(p.date)-first)/day/7)):p.date.slice(0,7);groups.set(key,[...(groups.get(key)??[]),p]);}
  return [...groups.values()].map(g=>{const from=g[0]!.date,to=g.at(-1)!.date;return {date:from,to,value:g.reduce((n,p)=>n+p.value,0),partial:days<=31?false:days<=120?(Date.parse(to)-Date.parse(from))/day<6:!from.endsWith('-01')||new Date(Date.parse(to)+day).getUTCDate()!==1};});
}
export function preserveDashboardSections<T extends {sectionStates?:Record<string,string>; generatedAt:string}>(next:T,previous?:T):T {
  if(!previous) return next;
  const result={...next} as T & Record<string,unknown>, saved:string[]=[];
  for(const [section,state] of Object.entries(next.sectionStates??{})) {
    if(state!=='temporarily_unavailable'||previous.sectionStates?.[section]!=='available') continue;
    const keys=section==='calls'?['calls','series']:section==='sales'?['salesSeries','primaryOrders','secondaryOrders']:section==='plannedCompletion'?['plannedCompletion','plannedSeries']:[section];
    for(const key of keys) (result as Record<string,unknown>)[key]=(previous as Record<string,unknown>)[key];
    saved.push(section);
  }
  if(saved.length) Object.assign(result,{_savedSections:saved,_savedAt:previous.generatedAt});
  return result;
}
export function dashboardState(data: {sectionStates?:Record<string,string>; unavailable?:string[]}|undefined,key:string,value:unknown):string {
  if(!data) return 'temporarily_unavailable';
  const saved=(data as {_savedSections?:string[]})._savedSections;
  if(saved?.includes(key)) return 'available';
  if(data.sectionStates?.[key]) return data.sectionStates[key]!;
  return value==null?'temporarily_unavailable':'available';
}

export function preserveSalesSections<T extends {sectionStates:Record<string,string>}>(next:T,previous?:T):T {
  if(!previous) return next;
  const result={...next} as T & Record<string,unknown>,saved:string[]=[];
  for(const key of ['primary','secondary','target']) if(next.sectionStates[key]==='temporarily_unavailable'&&previous.sectionStates[key]==='available') {
    (result as Record<string,unknown>)[key]=(previous as Record<string,unknown>)[key];
    if(key==='secondary') (result as Record<string,unknown>).customerMix=(previous as Record<string,unknown>).customerMix;
    if(((next as Record<string,unknown>).comparison as {type?:string})?.type===key) (result as Record<string,unknown>).comparison=(previous as Record<string,unknown>).comparison;
    saved.push(key);
  }
  if(saved.length) Object.assign(result,{_savedSections:saved,_savedAt:(previous as Record<string,unknown>)._savedAt??(previous as Record<string,unknown>).generatedAt});
  return result;
}
