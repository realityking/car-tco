import { ratio, type report } from './calculate';
import { acquisitionCategories } from './categories';

type BreakdownGroup = { label: string; total: number; expandable: boolean; categories: {category:string; amount:number}[] };

/** Presentation groups only; accounting categories and energy metrics stay separate. */
export function groupBreakdown(breakdown: Record<string,number>): BreakdownGroup[] {
  const groups = new Map<string,BreakdownGroup>();
  for (const [category,amount] of Object.entries(breakdown)) {
    const group = acquisitionCategories.includes(category) ? 'acquisition_costs'
      : ['charging','charging_subscriptions'].includes(category) ? 'charging_and_subscriptions' : category;
    const label = group === 'acquisition_costs' ? 'Acquisition & Improvements'
      : group === 'charging_and_subscriptions' ? 'Charging & subscriptions'
      : category.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());
    const entry = groups.get(group) ?? {label,total:0,expandable:group!==category || group==='acquisition_costs',categories:[]};
    entry.total += amount;
    entry.categories.push({category,amount});
    groups.set(group,entry);
  }
  return [...groups.values()].map(group=>({...group,categories:group.categories.sort((a,b)=>b.amount-a.amount || a.category.localeCompare(b.category))})).sort((a,b)=>b.total-a.total || a.label.localeCompare(b.label));
}

type KilometreReport = Pick<ReturnType<typeof report>,
  'breakdown'|'distance'|'operating'|'thg'|'payback'|'operatingPayback'|'netVehicle'>;

export function costPerKm(r: KilometreReport, mode: 'useful'|'total') {
  const km = r.distance[mode];
  const row = (label:string, amount:number) => ({label,amount,perKm:ratio(amount,km)});
  const operating: ReturnType<typeof row>[] = [];
  const ownership: ReturnType<typeof row>[] = [];
  for (const [category,amount] of Object.entries(r.breakdown).sort((a,b)=>b[1]-a[1])) {
    const target = category==='purchase' || acquisitionCategories.includes(category) ? ownership : operating;
    target.push(row(category.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()),amount));
  }
  if (r.thg) operating.push(row('THG income',-r.thg));
  if (r.operatingPayback) operating.push(row('Operating Payback',-r.operatingPayback));
  const otherPayback = r.payback-r.operatingPayback;
  if (otherPayback) ownership.push(row('Purchase & acquisition Payback',-otherPayback));
  return {
    km, operating, ownership,
    operatingTotal:row('Operating cost',r.operating),
    netTotal:row('Net vehicle cost',r.netVehicle),
  };
}
