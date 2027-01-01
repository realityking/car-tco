import { acquisitionCategories } from './categories';
import type { Dataset, Event, Rates, Vehicle } from './schema';

const day = 86_400_000;
const timestamp = (s: string) => Date.parse(s + 'T00:00:00Z');
export const ratio = (n: number, d: number | null): number | null => d !== null && d > 0 ? n/d : null;
export type FXConversion = {
  eur: number | null;
  status: 'exact' | 'fallback' | 'missing';
  requestedMonth: string;
  rateMonth: string | null;
};
export type ReportCurrency = 'EUR' | 'CZK';
function monthlyRate(currency:string, paymentDate:string, rates:Rates): Omit<FXConversion,'eur'> & {rate:number|null} {
  const requestedMonth = paymentDate.slice(0,7);
  if (currency === 'EUR') return {rate:1,status:'exact',requestedMonth,rateMonth:null};
  const rateMonth = Object.keys(rates).filter(month => month <= requestedMonth && rates[month]?.[currency] > 0).sort().at(-1) ?? null;
  if (!rateMonth) return {rate:null,status:'missing',requestedMonth,rateMonth:null};
  return {rate:rates[rateMonth][currency],status:rateMonth === requestedMonth ? 'exact' : 'fallback',requestedMonth,rateMonth};
}
export function convertToEUR(amount: number, currency: string, paymentDate: string, rates: Rates): FXConversion {
  const {rate,...fx} = monthlyRate(amount===0 ? 'EUR' : currency,paymentDate,rates);
  return {...fx,eur:rate===null ? null : amount/rate};
}
export function toEUR(amount: number, currency: string, paymentDate: string, rates: Rates): number | null {
  return convertToEUR(amount,currency,paymentDate,rates).eur;
}
export type FXIssue = FXConversion & {date:string; category:string; currency:string};
export type Basis = 'cash' | 'accrual';
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
}
export function annualShare(e: {date:string; coverage?: {start:string; end:string}}, year: number | null, basis: Basis, asOf = localToday()): number {
  if (basis === 'cash' || !e.coverage) return year === null ? 1 : +e.date.startsWith(String(year) + '-');
  const start = timestamp(e.coverage.start), end = timestamp(e.coverage.end) + day;
  const periodStart = year === null ? start : timestamp(`${year}-01-01`);
  const periodEnd = year === null ? end : timestamp(`${year+1}-01-01`);
  // Coverage and the as-of date are inclusive; UTC day arithmetic avoids DST drift.
  const overlap = Math.max(0, Math.min(end, periodEnd, timestamp(asOf) + day) - Math.max(start, periodStart));
  return overlap / (end-start);
}
// Keep prepaid records and their FX errors visible even before coverage starts.
function inReportingPeriod(e: {date:string; coverage?: {start:string; end:string}}, year: number | null, basis: Basis): boolean {
  return annualShare(e,year,basis,e.coverage?.end ?? e.date) > 0;
}
export function mileage(v: Vehicle, events: Event[], year: number | null) {
  const saleEvent = events.find(e => e.vehicle === v.id && e.type === 'income' && e.category === 'sale');
  const soldOn = saleEvent?.type === 'income' ? saleEvent.sale_date ?? saleEvent.date : null;
  const points = events.filter((e): e is Extract<Event, {type:'odometer'}> => e.vehicle === v.id && e.type === 'odometer').map(e => ({date:e.date, km:e.odometer_km}));
  if (v.handover && v.initial_state.odometer_km !== null) points.unshift({date:v.handover, km:v.initial_state.odometer_km});
  if (soldOn && v.closing_state?.odometer_km != null) points.push({date:soldOn, km:v.closing_state.odometer_km});
  points.sort((a,b) => a.date.localeCompare(b.date));
  const latest = points.at(-1);
  // A recorded year-end reading closes one year and opens the next.
  // Keep the January 1 convention for datasets without a December 31 reading.
  function boundary(y:number) {
    const december = `${y-1}-12-31`;
    return events.some(e=>e.vehicle===v.id && e.type==='odometer' && e.date===december)
      ? december : `${y}-01-01`;
  }
  let start = v.handover;
  let end = soldOn ?? latest?.date;
  if (year!==null) {
    const opening = boundary(year);
    if (!start || start<opening) start = opening;
    const closing = boundary(year+1);
    end = [soldOn,latest?.date,closing].filter((d):d is string=>!!d).sort()[0];
    if (end < `${year}-01-01`) end = undefined;
  }
  // On handover day the initial reading precedes any recorded driving.
  const first = year!==null && start===`${year-1}-12-31`
    ? points.findLast(p=>p.date===start) : points.find(p=>p.date===start);
  const last = points.findLast(p=>p.date===end);
  const total = first && last && end && start && end >= start ? last.km - first.km : null;
  const excluded = events.filter(e => e.vehicle === v.id && e.type === 'non_useful_mileage' && start && end && e.date >= start && e.date <= end && (year === null || e.date.startsWith(`${year}-`))).reduce((s,e) => s + (e.type === 'non_useful_mileage' ? e.km : 0),0);
  const useful = total === null || excluded > total ? null : total - excluded;
  return {total, excluded, useful, start, end: end ?? null, invalid: total !== null && excluded > total};
}
export function report(data: Dataset, vehicleId: string, year: number | null = null, basis: Basis = 'accrual', asOf = localToday(), currency:ReportCurrency = 'EUR') {
  const v = data.vehicles.find(v => v.id === vehicleId);
  if (!v) throw new Error('Unknown vehicle');
  const events = data.events.filter(e => e.vehicle === vehicleId);
  const saleEvent = events.find(e => e.type === 'income' && e.category === 'sale');
  const soldOn = saleEvent?.type === 'income' ? saleEvent.sale_date ?? saleEvent.date : null;
  const ownershipEnd = soldOn && soldOn < asOf ? soldOn : asOf;
  const purchaseEvent = events.find(e => e.type === 'expense' && e.category === 'purchase');
  const purchaseShare = !purchaseEvent ? 0 : basis === 'cash' || year === null || !v.handover
    ? annualShare(purchaseEvent,year,'cash',asOf)
    : ownershipEnd < v.handover ? 0
    : annualShare({date:purchaseEvent.date,coverage:{start:v.handover,end:ownershipEnd}},year,'accrual',asOf);
  const conversions = new Map<Event, FXConversion & {converted:number|null; credit:number}>();
  const fxIssues: FXIssue[] = [];
  for (const e of events) {
    if (e.type !== 'expense' && e.type !== 'income') continue;
    const creditEUR = e.type==='expense' ? (e.payback_points ?? 0)/100 : 0;
    const native = e.currency===currency;
    if (e.amount===null && !creditEUR) continue;
    const source = convertToEUR(e.amount ?? 0,e.currency,e.date,data.rates);
    if (e.amount===null) source.eur = null;
    // Native payments need no exchange rate unless a EUR credit must be converted.
    const needsTarget = (!native && e.amount!==null && e.amount!==0) || creditEUR>0;
    const target = monthlyRate(needsTarget ? currency : 'EUR',e.date,data.rates);
    const converted = target.rate===null ? null : native ? e.amount : source.eur===null ? null : source.eur*target.rate;
    const targetFX = {eur:source.eur,status:target.status,rateMonth:target.rateMonth,requestedMonth:target.requestedMonth};
    const fx = native || target.status==='missing' || source.status==='exact' && target.status==='fallback' ? targetFX : source;
    conversions.set(e,{...fx,converted,credit:creditEUR*(target.rate ?? 0)});
    const energyInPeriod = e.type === 'expense' && e.category === 'charging' && (year === null || (e.occurred_on ?? e.date).startsWith(`${year}-`));
    if (inReportingPeriod(e,year,basis) || energyInPeriod || e.category === 'purchase') {
      if (!native && source.status!=='exact') fxIssues.push({...source,date:e.date,category:e.category,currency:e.currency});
      if (target.status!=='exact') fxIssues.push({...targetFX,date:e.date,category:e.category,currency});
    }
  }

  const purchase = purchaseEvent ? conversions.get(purchaseEvent)?.converted ?? null : null;
  const purchaseInPeriod = purchaseShare ? purchase === null ? null : purchase*purchaseShare : 0;
  const purchasedOn = purchaseEvent?.type === 'expense' ? purchaseEvent.purchase_date ?? purchaseEvent.date : null;
  const breakdown: Record<string,number> = {};
  let grossOperating=0, acquisition=0, thg=0, reimbursements=0, payback=0, operatingPayback=0, unknownPrices=0, chargingSubscriptions=0;
  const linkedFees: {card:string; cost:number; coverage?:{start:string; end:string}}[] = [];
  const ledger: {cardProvider?:string; date:string; label:string; note?:string; paybackPoints?:number; paybackEUR?:number; credit?:number; converted:number|null; session?:{time_fee?:number; billable_minutes?:number; date:string; energy_kwh?:number; duration_minutes?:number; card_provider?:string; charger_provider?:string; charging_type?:'AC'|'DC'}; coverage?:{start:string; end:string}; original:number|null; currency:string; eur:number|null; allocated:number|null; fx:FXConversion|null}[] = [];
  for (const e of events) {
    if (e.type !== 'expense' && e.type !== 'income') continue;
    if (e === purchaseEvent ? !purchaseShare : !inReportingPeriod(e,year,basis)) continue;
    const share = e === purchaseEvent ? purchaseShare : annualShare(e,year,basis,asOf);
    const fx = conversions.get(e) ?? null;
    const converted = fx?.converted ?? null;
    const points = e.type === 'expense' ? e.payback_points : undefined;
    const credit = (fx?.credit ?? 0)*share;
    if (fx?.status !== 'missing') {
      payback += credit;
      if (e.type === 'expense' && e.category !== 'purchase' && !acquisitionCategories.includes(e.category)) operatingPayback += credit;
    }
    ledger.push({cardProvider:e.type === 'expense' && e.category === 'charging_subscriptions' ? e.card_provider : undefined,paybackPoints:points,paybackEUR:fx?.status === 'missing' ? undefined : (points ?? 0)/100*share,credit:fx?.status==='missing' ? undefined : credit,date:e.date,label:e.category,note:e.note,coverage:e.coverage,original:e.amount,currency:e.currency,eur:fx?.eur ?? null,converted,fx,session:e.type === 'expense' && e.category === 'charging' ? {time_fee:e.time_fee,billable_minutes:e.billable_minutes,date:e.occurred_on ?? e.date,energy_kwh:e.energy_kwh,duration_minutes:e.duration_minutes,card_provider:e.card_provider,charger_provider:e.charger_provider,charging_type:e.charging_type} : undefined,allocated:converted === null ? null : converted*share});
    if (converted === null) { if (e.amount === null) unknownPrices++; continue; }
    const amount = converted*share;
    if (e.type === 'expense' && e.category === 'charging_subscriptions') {
      chargingSubscriptions += amount-credit;
      if (e.card_provider && share>0) linkedFees.push({card:e.card_provider,cost:amount-credit,coverage:e.coverage});
    }
    if (e.type === 'income') { if (e.category === 'thg') thg+=amount; else if (e.category === 'employer_reimbursement') reimbursements+=amount; }
    else {
      const category = e.category;
      breakdown[category]=(breakdown[category]??0)+amount;
      if (e.category === 'purchase') continue;
      if (acquisitionCategories.includes(e.category)) acquisition+=amount; else grossOperating+=amount;
    }
  }
  const saleDate = saleEvent?.date ?? null;
  const sale = saleEvent ? conversions.get(saleEvent)?.converted ?? null : null;
  const missingFX = fxIssues.filter(issue => issue.status === 'missing').length;
  const saleInPeriod = saleDate && (year === null || saleDate.startsWith(`${year}-`)) ? sale : 0;
  const distance = mileage(v,events,year);
  const operating = grossOperating-thg-operatingPayback;
  const gross = grossOperating+acquisition+(purchaseInPeriod??0);
  const netVehicle = gross-thg-payback;
  const netPersonal = netVehicle-reimbursements;
  const realized = year === null && saleEvent && purchase !== null && sale !== null && !unknownPrices && !missingFX ? netVehicle-sale : null;
  const chargingInPeriod = events.filter((e): e is Extract<Event,{type:'expense'}> => e.type === 'expense' && e.category === 'charging' && (year === null || (e.occurred_on ?? e.date).startsWith(`${year}-`)));
  const excludedCharging = chargingInPeriod.filter(e => conversions.get(e)?.status === 'missing').length;
  const charging = chargingInPeriod.filter(e => conversions.get(e)?.status !== 'missing');
  const withEnergy = charging.filter(e => e.energy_kwh !== undefined);
  const energy = withEnergy.reduce((s,e) => s+(e.energy_kwh??0),0);
  const pricedEnergy = withEnergy.filter(e => e.amount !== null);
  const pricedKwh = pricedEnergy.reduce((s,e) => s+(e.energy_kwh??0),0);
  const sessionCost = (e:typeof charging[number]) => {
    const fx = conversions.get(e);
    return (fx?.converted ?? 0) - (fx?.credit ?? 0);
  };
  const pricedCost = pricedEnergy.reduce((s,e) => s+sessionCost(e),0);
  // The accounting basis determines the fee amount. Coverage determines which sessions earned it.
  const sessionFees = new Map<typeof charging[number],number>();
  const unmatchedFees = new Map<string,number>();
  for (const {card,cost,coverage} of linkedFees) {
    const eligible = pricedEnergy.filter(e=>{
      if (e.card_provider!==card) return false;
      const date = e.occurred_on ?? e.date;
      return !coverage || (date>=coverage.start && date<=coverage.end);
    });
    const kwh = eligible.reduce((sum,e)=>sum+(e.energy_kwh ?? 0),0);
    if (!kwh) {
      unmatchedFees.set(card,(unmatchedFees.get(card) ?? 0)+cost);
      continue;
    }
    for (const e of eligible) {
      sessionFees.set(e,(sessionFees.get(e) ?? 0)+cost*(e.energy_kwh ?? 0)/kwh);
    }
  }
  const feeShare = (e:typeof charging[number]) => sessionFees.get(e) ?? 0;
  const summarizeTypes = (charges: typeof charging, includeFees = false) => (['AC','DC','unknown'] as const).map(type => {
    const sessions = charges.filter(e => (e.charging_type ?? 'unknown') === type);
    const measured = sessions.filter(e => e.energy_kwh !== undefined);
    const priced = measured.filter(e => e.amount !== null);
    const subscriptionShare = includeFees ? priced.reduce((sum,e)=>sum+feeShare(e),0) : 0;
    return {
      type, sessions:sessions.length,
      kwh:measured.reduce((sum,e)=>sum+(e.energy_kwh ?? 0),0),
      averagePrice:ratio(priced.reduce((sum,e)=>sum+sessionCost(e),subscriptionShare),priced.reduce((sum,e)=>sum+(e.energy_kwh ?? 0),0)),
    };
  });
  const byType = summarizeTypes(charging);
  function groupPrices(mode:'card'|'operator'|'both') {
    type Group = {provider:string; kind:'card'|'operator'|'unknown'; operator?:string; unmatchedFee?:number; sessions:typeof charging};
    const groups = new Map<string,Group>();
    function groupFor(card?:string, charger?:string, unmatched=false) {
      const kind = card ? 'card' : charger ? 'operator' : 'unknown';
      const provider = card ?? charger ?? 'Unspecified provider';
      const operator = mode==='both' && card && !unmatched ? charger ?? 'Unspecified provider' : undefined;
      const key = JSON.stringify([kind,provider,operator]);
      let group = groups.get(key);
      if (!group) {
        group = {provider,kind,operator,sessions:[]};
        groups.set(key,group);
      }
      return group;
    }
    for (const session of charging) {
      groupFor(mode==='operator' ? undefined : session.card_provider,session.charger_provider).sessions.push(session);
    }
    // Fees without priced energy have no operator to attribute them to.
    if (mode!=='operator') {
      for (const [card,fee] of unmatchedFees) groupFor(card,undefined,true).unmatchedFee = fee;
    }
    return [...groups.values()]
      .sort((a,b)=>a.provider.localeCompare(b.provider) || a.kind.localeCompare(b.kind) || (a.operator ?? '').localeCompare(b.operator ?? ''))
      .map(({provider,kind,operator,unmatchedFee,sessions})=>{
        const subscriptionCost = sessions.reduce((sum,e)=>sum+feeShare(e),unmatchedFee ?? 0);
        return {provider,kind,operator,subscriptionCost,unmatchedFee,byType:summarizeTypes(sessions,true)};
      });
  }
  const byProvider = groupPrices('card');
  const byOperator = groupPrices('operator');
  const byCardAndOperator = groupPrices('both');
  const measurements = [...new Set(withEnergy.map(e => e.measurement ?? 'unknown'))];
  const missingEnergy = charging.length-withEnergy.length;
  const opening = v.battery?.usable_capacity_kwh != null && v.initial_state.soc_percent !== null ? v.battery.usable_capacity_kwh*v.initial_state.soc_percent/100 : null;
  const closing = v.battery?.usable_capacity_kwh != null && v.closing_state?.soc_percent != null ? v.battery.usable_capacity_kwh*v.closing_state.soc_percent/100 : null;
  const adjusted = year === null && saleEvent && opening !== null && closing !== null && !missingEnergy && !excludedCharging && energy+opening-closing >= 0 ? energy+opening-closing : null;
  return {v,year,basis,asOf,currency,fxIssues,missingFX,hasPurchase:!!purchaseEvent,hasSale:!!saleEvent,soldOn,operating,grossOperating,operatingPayback,acquisition,purchasedOn,purchase,purchaseInPeriod,sale,saleInPeriod,gross,netVehicle,netPersonal,thg,reimbursements,payback,realized,realizedPersonal: realized === null ? null : realized-reimbursements,unknownPrices,breakdown,ledger:ledger.sort((a,b)=>b.date.localeCompare(a.date)),distance,
    operatingPerTotal:ratio(operating,distance.total),operatingPerUseful:ratio(operating,distance.useful),netOperatingPerUseful:ratio(operating-reimbursements,distance.useful),
    energy:{byProvider,byOperator,byCardAndOperator,byType,excludedCharging,kwh:energy,sessions:charging.length,missingEnergy,missingPrices:charging.filter(e=>e.amount===null).length,measurements,averagePrice:ratio(pricedCost+chargingSubscriptions,pricedKwh),per100:ratio(energy*100,distance.total),kmPerKwh:distance.total === null ? null : ratio(distance.total,energy),opening,closing,adjusted,adjustedPer100:adjusted===null?null:ratio(adjusted*100,distance.total)}};
}
export function preliminaryTCO(data: Dataset, vehicle: string, resale: number, basis: Basis = 'accrual', asOf = localToday(), currency:ReportCurrency = 'EUR') {
  if (!Number.isFinite(resale) || resale < 0) throw new Error('Resale value must be nonnegative');
  const r = report(data,vehicle,null,basis,asOf,currency);
  return r.purchase === null || r.hasSale || r.unknownPrices || r.missingFX ? null : r.netVehicle-resale;
}
export function availableYears(data: Dataset, asOf = localToday()): number[] {
  const years = new Set<number>();
  const add = (d?: string|null) => { if (d) years.add(Number(d.slice(0,4))); };
  for (const e of data.events) {
    add(e.date);
    if (e.type === 'expense') add(e.occurred_on);
    if ((e.type === 'expense' || e.type === 'income') && e.coverage) for (let y=Number(e.coverage.start.slice(0,4)); y<=Number(e.coverage.end.slice(0,4)); y++) years.add(y);
  }
  for (const v of data.vehicles) {
    add(v.handover);
    const sale = data.events.find(e=>e.vehicle === v.id && e.type === 'income' && e.category === 'sale');
    const end = sale?.type === 'income' ? sale.sale_date ?? sale.date : asOf;
    if (v.handover) for (let y=Number(v.handover.slice(0,4)); y<=Number((end < asOf ? end : asOf).slice(0,4)); y++) years.add(y);
  }
  return [...years].sort((a,b)=>b-a);
}
