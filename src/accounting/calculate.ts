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
export function convertToEUR(amount: number, currency: string, paymentDate: string, rates: Rates): FXConversion {
  const requestedMonth = paymentDate.slice(0,7);
  if (currency === 'EUR' || amount === 0) return {eur:amount,status:'exact',requestedMonth,rateMonth:null};
  const rateMonth = Object.keys(rates).filter(month => month <= requestedMonth && rates[month]?.[currency] > 0).sort().at(-1) ?? null;
  if (!rateMonth) return {eur:null,status:'missing',requestedMonth,rateMonth:null};
  // Rates are foreign currency units per one EUR. Never use a future month.
  return {eur:amount/rates[rateMonth][currency],status:rateMonth === requestedMonth ? 'exact' : 'fallback',requestedMonth,rateMonth};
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
  const start = year === null ? v.handover : (v.handover && v.handover > `${year}-01-01` ? v.handover : `${year}-01-01`);
  const end = year === null ? (soldOn ?? latest?.date) : [soldOn, latest?.date, `${year+1}-01-01`].filter((d):d is string => !!d).sort()[0];
  const first = points.find(p => p.date === start), last = [...points].reverse().find(p => p.date === end);
  const total = first && last && end && start && end >= start ? last.km - first.km : null;
  const excluded = events.filter(e => e.vehicle === v.id && e.type === 'non_useful_mileage' && start && end && e.date >= start && e.date <= end && (year === null || e.date.startsWith(`${year}-`))).reduce((s,e) => s + (e.type === 'non_useful_mileage' ? e.km : 0),0);
  const useful = total === null || excluded > total ? null : total - excluded;
  return {total, excluded, useful, start, end: end ?? null, invalid: total !== null && excluded > total};
}
export function report(data: Dataset, vehicleId: string, year: number | null = null, basis: Basis = 'accrual', asOf = localToday()) {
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
  const conversions = new Map<Event, FXConversion>();
  const fxIssues: FXIssue[] = [];
  for (const e of events) {
    if ((e.type !== 'expense' && e.type !== 'income') || e.amount === null) continue;
    const fx = convertToEUR(e.amount,e.currency,e.date,data.rates);
    conversions.set(e,fx);
    const energyInPeriod = e.type === 'expense' && e.category === 'charging' && (year === null || (e.occurred_on ?? e.date).startsWith(`${year}-`));
    if (fx.status !== 'exact' && (inReportingPeriod(e,year,basis) || energyInPeriod || e.category === 'purchase')) {
      fxIssues.push({...fx,date:e.date,category:e.category,currency:e.currency});
    }
  }

  const purchase = purchaseEvent ? conversions.get(purchaseEvent)?.eur ?? null : null;
  const purchaseInPeriod = purchaseShare ? purchase === null ? null : purchase*purchaseShare : 0;
  const purchasedOn = purchaseEvent?.type === 'expense' ? purchaseEvent.purchase_date ?? purchaseEvent.date : null;
  const breakdown: Record<string,number> = {};
  let grossOperating=0, acquisition=0, thg=0, reimbursements=0, payback=0, operatingPayback=0, unknownPrices=0, chargingSubscriptions=0;
  const subscriptionByCard = new Map<string,number>();
  const ledger: {cardProvider?:string; date:string; label:string; note?:string; paybackPoints?:number; paybackEUR?:number; session?:{time_fee?:number; billable_minutes?:number; date:string; energy_kwh?:number; duration_minutes?:number; card_provider?:string; charger_provider?:string; charging_type?:'AC'|'DC'}; coverage?:{start:string; end:string}; original:number|null; currency:string; eur:number|null; allocated:number|null; fx:FXConversion|null}[] = [];
  for (const e of events) {
    if (e.type !== 'expense' && e.type !== 'income') continue;
    if (e === purchaseEvent ? !purchaseShare : !inReportingPeriod(e,year,basis)) continue;
    const share = e === purchaseEvent ? purchaseShare : annualShare(e,year,basis,asOf);
    const fx = conversions.get(e) ?? null;
    const eur = fx?.eur ?? null;
    const points = e.type === 'expense' ? e.payback_points : undefined;
    const credit = (points ?? 0)/100*share;
    if (fx?.status !== 'missing') {
      payback += credit;
      if (e.type === 'expense' && e.category !== 'purchase' && !acquisitionCategories.includes(e.category)) operatingPayback += credit;
    }
    ledger.push({cardProvider:e.type === 'expense' && e.category === 'charging_subscriptions' ? e.card_provider : undefined,paybackPoints:points,paybackEUR:fx?.status === 'missing' ? undefined : credit,date:e.date,label:e.category,note:e.note,coverage:e.coverage,original:e.amount,currency:e.currency,eur,fx,session:e.type === 'expense' && e.category === 'charging' ? {time_fee:e.time_fee,billable_minutes:e.billable_minutes,date:e.occurred_on ?? e.date,energy_kwh:e.energy_kwh,duration_minutes:e.duration_minutes,card_provider:e.card_provider,charger_provider:e.charger_provider,charging_type:e.charging_type} : undefined,allocated:eur === null ? null : eur*share});
    if (eur === null) { if (e.amount === null) unknownPrices++; continue; }
    const amount = eur*share;
    if (e.type === 'expense' && e.category === 'charging_subscriptions') {
      chargingSubscriptions += amount-credit;
      if (e.card_provider) subscriptionByCard.set(e.card_provider,(subscriptionByCard.get(e.card_provider) ?? 0)+amount-credit);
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
  const sale = saleEvent ? conversions.get(saleEvent)?.eur ?? null : null;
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
  const pricedCost = pricedEnergy.reduce((s,e) => s+(conversions.get(e)?.eur ?? 0)-(e.payback_points ?? 0)/100,0);
  // Allocate before grouping so a shared operator never spreads one card's fees to another.
  const pricedByCard = new Map<string,number>();
  for (const {card_provider:card,energy_kwh} of pricedEnergy) {
    if (card) pricedByCard.set(card,(pricedByCard.get(card) ?? 0)+(energy_kwh ?? 0));
  }
  const feeShare = (e:typeof charging[number]) => {
    const card = e.card_provider;
    if (!card || e.amount === null || !e.energy_kwh) return 0;
    const total = pricedByCard.get(card);
    return total ? (subscriptionByCard.get(card) ?? 0)*e.energy_kwh/total : 0;
  };
  const summarizeTypes = (charges: typeof charging, includeFees = false) => (['AC','DC','unknown'] as const).map(type => {
    const sessions = charges.filter(e => (e.charging_type ?? 'unknown') === type);
    const measured = sessions.filter(e => e.energy_kwh !== undefined);
    const priced = measured.filter(e => e.amount !== null);
    const subscriptionShare = includeFees ? priced.reduce((sum,e)=>sum+feeShare(e),0) : 0;
    return {
      type, sessions:sessions.length,
      kwh:measured.reduce((sum,e)=>sum+(e.energy_kwh ?? 0),0),
      averagePrice:ratio(priced.reduce((sum,e)=>sum+(conversions.get(e)?.eur ?? 0)-(e.payback_points ?? 0)/100,subscriptionShare),priced.reduce((sum,e)=>sum+(e.energy_kwh ?? 0),0)),
    };
  });
  const byType = summarizeTypes(charging);
  function groupPrices(mode:'card'|'operator'|'both') {
    type Group = {provider:string; kind:'card'|'operator'|'unknown'; operator?:string; cardFee?:number; sessions:typeof charging};
    const groups = new Map<string,Group>();
    function groupFor(card?:string, charger?:string) {
      const kind = card ? 'card' : charger ? 'operator' : 'unknown';
      const provider = card ?? charger ?? 'Unspecified provider';
      const operator = mode==='both' && card ? charger ?? 'Unspecified provider' : undefined;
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
      for (const [card,fee] of subscriptionByCard) {
        if (mode==='card' || !pricedByCard.get(card)) groupFor(card).cardFee = fee;
      }
    }
    return [...groups.values()]
      .sort((a,b)=>a.provider.localeCompare(b.provider) || a.kind.localeCompare(b.kind) || (a.operator ?? '').localeCompare(b.operator ?? ''))
      .map(({provider,kind,operator,cardFee,sessions})=>{
        const subscriptionCost = cardFee ?? sessions.reduce((sum,e)=>sum+feeShare(e),0);
        return {provider,kind,operator,subscriptionCost,byType:summarizeTypes(sessions,true)};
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
  return {v,year,basis,asOf,fxIssues,missingFX,hasPurchase:!!purchaseEvent,hasSale:!!saleEvent,soldOn,operating,grossOperating,operatingPayback,acquisition,purchasedOn,purchase,purchaseInPeriod,sale,saleInPeriod,gross,netVehicle,netPersonal,thg,reimbursements,payback,realized,realizedPersonal: realized === null ? null : realized-reimbursements,unknownPrices,breakdown,ledger:ledger.sort((a,b)=>b.date.localeCompare(a.date)),distance,
    operatingPerTotal:ratio(operating,distance.total),operatingPerUseful:ratio(operating,distance.useful),netOperatingPerUseful:ratio(operating-reimbursements,distance.useful),
    energy:{byProvider,byOperator,byCardAndOperator,byType,excludedCharging,kwh:energy,sessions:charging.length,missingEnergy,missingPrices:charging.filter(e=>e.amount===null).length,measurements,averagePrice:ratio(pricedCost+chargingSubscriptions,pricedKwh),per100:ratio(energy*100,distance.total),kmPerKwh:distance.total === null ? null : ratio(distance.total,energy),opening,closing,adjusted,adjustedPer100:adjusted===null?null:ratio(adjusted*100,distance.total)}};
}
export function preliminaryTCO(data: Dataset, vehicle: string, resale: number, basis: Basis = 'accrual', asOf = localToday()) {
  if (!Number.isFinite(resale) || resale < 0) throw new Error('Resale value must be nonnegative');
  const r = report(data,vehicle,null,basis,asOf);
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
