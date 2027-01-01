import { describe, expect, it } from 'vitest';
import { annualShare, convertToEUR, availableYears, mileage, preliminaryTCO, report, toEUR } from '../src/accounting/calculate';
import { eventSchema, validateDataset, vehicleSchema, type Dataset, type Event, type Vehicle } from '../src/accounting/schema';
import { missingCostEvent, reconcileSessions, type ImportedSession } from '../src/accounting/imports';

const vehicle: Vehicle = {id:'test',manufacturer:'Synthetic',model:'Test fixture',first_registration:null,registration:null,handover:'2024-01-01',initial_state:{odometer_km:1000,soc_percent:80},battery:{usable_capacity_kwh:80}};
const expense = (overrides:Partial<Extract<Event,{type:'expense'}>>={}): Extract<Event,{type:'expense'}> => ({vehicle:'test',type:'expense',date:'2024-06-01',category:'charging',amount:100,currency:'EUR',energy_kwh:200,measurement:'charger',...overrides});
const purchase: Event = {vehicle:'test',type:'expense',category:'purchase',date:'2024-01-01',purchase_date:'2023-12-20',amount:30000,currency:'EUR'};
const sale: Event = {vehicle:'test',type:'income',category:'sale',date:'2025-01-01',amount:20000,currency:'EUR'};
const dataset = (events:Event[]=[], v:Vehicle=structuredClone(vehicle), includePurchase=true):Dataset => ({vehicles:[v],events:includePurchase?[purchase,...events]:events,rates:{'2024-06':{CZK:25}}});

describe('FX',()=>{
  it('converts foreign units per EUR and permits EUR without a rate',()=>{expect(toEUR(250,'CZK','2024-06-01',{'2024-06':{CZK:25}})).toBe(10);expect(toEUR(17,'EUR','2024-01-01',{})).toBe(17)});
  it('uses an earlier month when needed and supports free charging without FX',()=>{expect(toEUR(100,'CZK','2024-07-01',{'2024-06':{CZK:25}})).toBe(4);expect(toEUR(0,'CZK','2024-07-01',{})).toBe(0)});
});
describe('CZK reporting',()=>{
  it('uses each payment month for purchase, income, credits, and charging prices',()=>{
    const d=dataset([
      expense({amount:10,energy_kwh:20,payback_points:100,card_provider:'Audi',charger_provider:'CEZ',charging_type:'AC'}),
      expense({amount:100,currency:'CZK',energy_kwh:10}),
      expense({amount:4,currency:'USD',energy_kwh:10}),
      {...sale,date:'2024-07-01'},
    ]);
    d.rates={'2024-01':{CZK:24},'2024-06':{CZK:25,USD:2}};
    const r=report(d,'test',null,'cash','2024-08-01','CZK');
    expect(r.purchase).toBe(720000);
    expect(r.sale).toBe(500000);
    expect(r.realized).toBe(220375);
    expect(r.energy.averagePrice).toBeCloseTo(375/40);
    expect(r.energy.byOperator.find(p=>p.provider==='CEZ')?.byType[0].averagePrice).toBe(225/20);
    expect(r.ledger.find(l=>l.paybackPoints)).toMatchObject({original:10,currency:'EUR',converted:250,credit:25});
    expect(r.fxIssues).toMatchObject([{currency:'CZK',rateMonth:'2024-06',requestedMonth:'2024-07'}]);
  });
  it('keeps native payments and free sessions without rates and flags unavailable conversions',()=>{
    const d=dataset([expense({currency:'CZK'}),expense({amount:0}),expense({amount:10})],vehicle,false);
    d.rates={};
    const r=report(d,'test',null,'cash','2024-07-01','CZK');
    expect(r.operating).toBe(100);
    expect(r.energy.sessions).toBe(2);
    expect(r.fxIssues).toMatchObject([{currency:'CZK',status:'missing'}]);
  });
  it('takes resale assumptions in the selected currency',()=>{
    const d=dataset();
    d.rates={'2024-01':{CZK:24}};
    expect(preliminaryTCO(d,'test',500000,'cash','2024-07-01','CZK')).toBe(220000);
  });
});
describe('annual allocation',()=>{
  const e={date:'2023-12-01',coverage:{start:'2023-07-01',end:'2024-06-30'}};
  it('uses inclusive coverage days, including leap day',()=>{expect(annualShare(e,2023,'accrual')).toBe(184/366);expect(annualShare(e,2024,'accrual')).toBe(182/366);expect(annualShare(e,2023,'accrual')+annualShare(e,2024,'accrual')).toBe(1)});
  it('cash follows payment date and lifetime never duplicates',()=>{expect(annualShare(e,2023,'cash')).toBe(1);expect(annualShare(e,2024,'cash')).toBe(0);expect(annualShare(e,null,'accrual')).toBe(1)});
  it('supports a one-day coverage period',()=>expect(annualShare({date:'2023-12-01',coverage:{start:'2024-02-29',end:'2024-02-29'}},2024,'accrual')).toBe(1));
  it('converts before allocating and retains payment-month FX',()=>{const r=report(dataset([expense({amount:250,currency:'CZK',coverage:{start:'2024-12-31',end:'2025-01-01'}})]),'test',2025);expect(r.operating).toBe(5)});
  it('finds every coverage year and purchase payment year',()=>expect(availableYears(dataset([expense({coverage:{start:'2024-01-01',end:'2026-12-31'}})]),'2025-01-01')).toEqual([2026,2025,2024]));
});
describe('financial separation and TCO',()=>{
  const events:Event[]=[expense(),expense({category:'registration',amount:50,energy_kwh:undefined,measurement:undefined}),{vehicle:'test',type:'income',category:'thg',date:'2024-06-01',amount:30,currency:'EUR'},{vehicle:'test',type:'income',category:'employer_reimbursement',date:'2024-06-01',amount:20,currency:'EUR'}];
  it('separates operating, acquisition, THG and employer money',()=>{const r=report(dataset(events),'test');expect(r.grossOperating).toBe(100);expect(r.operating).toBe(70);expect(r.acquisition).toBe(50);expect(r.gross).toBe(30150);expect(r.netVehicle).toBe(30120);expect(r.netPersonal).toBe(30100);expect(r.realized).toBeNull()});
  it('uses purchase payment date in cash reporting',()=>{expect(report(dataset(events),'test',2023).purchaseInPeriod).toBe(0);expect(report(dataset(events),'test',2024,'cash').purchaseInPeriod).toBe(30000)});
  it('only recognizes realized lifetime TCO after sale',()=>{const v={...vehicle,closing_state:{odometer_km:11000,soc_percent:30}};const r=report(dataset([...events,sale],v),'test');expect(r.realized).toBe(10120);expect(r.realizedPersonal).toBe(10100);expect(report(dataset([...events,sale],v),'test',2024).realized).toBeNull()});
  it('keeps hypothetical resale out of actual totals',()=>{const d=dataset(events);expect(preliminaryTCO(d,'test',20000)).toBe(10120);expect(report(d,'test').netVehicle).toBe(30120);expect(()=>preliminaryTCO(d,'test',-1)).toThrow()});
  it('does not fabricate unknown purchase or charging amounts',()=>{const d=dataset([expense({amount:null})],vehicle,false);const r=report(d,'test');expect(r.purchase).toBeNull();expect(r.unknownPrices).toBe(1);expect(r.ledger[0].eur).toBeNull();expect(preliminaryTCO(d,'test',0)).toBeNull()});
  it('isolates vehicles',()=>{const d=dataset(events);d.vehicles.push({...vehicle,id:'second'});expect(report(d,'second').operating).toBe(0)});
});
describe('mileage',()=>{
  const events:Event[]=[{vehicle:'test',type:'odometer',date:'2025-01-01',odometer_km:11000},{vehicle:'test',type:'non_useful_mileage',date:'2024-01-01',reason:'collection',km:100}];
  it('subtracts non-useful mileage without assigning trips',()=>{const d=mileage(vehicle,events,2024);expect(d.total).toBe(10000);expect(d.useful).toBe(9900)});
  it('counts January 1 driving in the new year when December 31 was recorded',()=>{
    const readings:Event[]=[
      {vehicle:'test',type:'odometer',date:'2024-12-31',odometer_km:19999},
      {vehicle:'test',type:'odometer',date:'2025-01-01',odometer_km:20010},
    ];
    const previous=mileage(vehicle,readings,2024);
    const current=mileage(vehicle,readings,2025);
    expect(previous).toMatchObject({total:18999,end:'2024-12-31'});
    expect(current).toMatchObject({total:11,useful:11,start:'2024-12-31',end:'2025-01-01'});
    expect(previous.total!+current.total!).toBe(mileage(vehicle,readings,null).total);
    expect(mileage(vehicle,readings.slice(0,1),2025).total).toBeNull();
  });
  it('uses the year-end reading for later trips and excludes only this year’s non-useful km',()=>{
    const readings:Event[]=[
      {vehicle:'test',type:'odometer',date:'2024-12-31',odometer_km:2000},
      {vehicle:'test',type:'non_useful_mileage',date:'2024-12-31',reason:'service',km:10},
      {vehicle:'test',type:'non_useful_mileage',date:'2025-01-01',reason:'service',km:3},
      {vehicle:'test',type:'odometer',date:'2025-01-03',odometer_km:2050},
    ];
    expect(mileage(vehicle,readings,2025)).toMatchObject({total:50,excluded:3,useful:47});
  });
  it('requires exact annual opening readings',()=>expect(mileage(vehicle,[{vehicle:'test',type:'odometer',date:'2026-01-01',odometer_km:21000}],2025).total).toBeNull());
  it('zero distance cannot cause Infinity',()=>{const r=report(dataset(),'test');expect(r.operatingPerUseful).toBeNull();expect(r.energy.per100).toBeNull()});
  it('invalid excluded mileage is flagged',()=>expect(mileage(vehicle,[{vehicle:'test',type:'non_useful_mileage',date:'2024-01-01',reason:'service',km:2}],null).invalid).toBe(true));
});
describe('energy',()=>{
  it('includes free energy and uses a matched price/kWh subset',()=>{const r=report(dataset([expense(),expense({amount:0,energy_kwh:100}),expense({amount:50,energy_kwh:undefined})]),'test');expect(r.energy.kwh).toBe(300);expect(r.energy.averagePrice).toBeCloseTo(100/300);expect(r.energy.missingEnergy).toBe(1)});
  it('uses session date independently of payment and coverage',()=>{const r=report(dataset([expense({occurred_on:'2023-12-31'})]),'test',2023);expect(r.energy.kwh).toBe(200);expect(r.operating).toBe(0)});
  it('adjusts lifetime opening and closing energy without changing costs',()=>{const v={...vehicle,closing_state:{odometer_km:11000,soc_percent:30}};const r=report(dataset([expense(),sale],v),'test');expect(r.energy.adjusted).toBe(240);expect(r.energy.adjustedPer100).toBe(2.4);expect(r.realized).toBe(10100);expect(report(dataset([expense(),sale],v),'test',2024).energy.adjusted).toBeNull()});
  it('withholds inventory estimate with missing kWh or closing SoC',()=>{expect(report(dataset([expense()]),'test').energy.adjusted).toBeNull();const v={...vehicle,closing_state:{odometer_km:11000,soc_percent:30}};expect(report(dataset([expense({energy_kwh:undefined}),sale],v),'test').energy.adjusted).toBeNull()});
});
describe('validation',()=>{
  it('counts collection mileage after handover on the same day',()=>{
    const events: Event[] = [
      {vehicle:'test',type:'odometer',date:'2024-01-01',odometer_km:1292},
      {vehicle:'test',type:'non_useful_mileage',date:'2024-01-01',reason:'collection',km:292},
    ];
    const data = validateDataset(dataset(events));
    for (const year of [null, 2024]) {
      expect(mileage(data.vehicles[0],data.events,year)).toMatchObject({total:292,excluded:292,useful:0,invalid:false});
    }
    events.push({vehicle:'test',type:'odometer',date:'2024-01-02',odometer_km:1400});
    expect(mileage(vehicle,events,null).total).toBe(400);
  });
  it('rejects readings below handover or earlier readings, including on the same day',()=>{
    const reading = (date:string, odometer_km:number): Event => ({vehicle:'test',type:'odometer',date,odometer_km});
    for (const events of [
      [reading('2024-01-01',999)],
      [reading('2024-01-01',1300),reading('2024-01-01',1200)],
      [reading('2024-01-02',1300),reading('2024-01-02',1200)],
      [reading('2024-01-01',1300),reading('2024-01-02',1200)],
    ]) expect(()=>validateDataset(dataset(events))).toThrow('Inconsistent odometer');
  });
  it('accepts vehicle details and reports an unrecorded purchase as unknown',()=>{expect(vehicleSchema.parse(vehicle)).toEqual(vehicle);expect(report(dataset([],vehicle,false),'test').purchase).toBeNull()});
  it('rejects categories, impossible dates, negative prices and bad SoC',()=>{expect(()=>eventSchema.parse({...expense(),category:'misc'})).toThrow();expect(()=>eventSchema.parse({...expense(),date:'2024-02-30'})).toThrow();expect(()=>eventSchema.parse({...expense(),amount:-1})).toThrow();expect(()=>vehicleSchema.parse({...vehicle,initial_state:{odometer_km:0,soc_percent:101}})).toThrow()});
  it('rejects manual transaction IDs and invalid coverage',()=>{expect(()=>eventSchema.parse({...expense(),id:'manual'})).toThrow();expect(()=>eventSchema.parse({...expense(),coverage:{start:'2024-03-01',end:'2024-02-01'}})).toThrow()});
  it('rejects unknown vehicles and duplicate vehicle IDs',()=>{expect(()=>validateDataset(dataset([{...expense(),vehicle:'missing'}]))).toThrow('Unknown vehicle');const d=dataset();d.vehicles.push(vehicle);expect(()=>validateDataset(d)).toThrow('Duplicate')});
  it('rejects inconsistent odometer and mileage outside ownership',()=>{expect(()=>validateDataset(dataset([{vehicle:'test',type:'odometer',date:'2024-06-01',odometer_km:500}]))).toThrow('Inconsistent');expect(()=>validateDataset(dataset([{vehicle:'test',type:'non_useful_mileage',date:'2023-06-01',reason:'collection',km:50}]))).toThrow('outside ownership')});
  it('permits unknown charging prices but no other null expenses',()=>{expect(eventSchema.parse(expense({amount:null})).type).toBe('expense');expect(()=>eventSchema.parse(expense({amount:null,category:'insurance',energy_kwh:undefined,measurement:undefined}))).toThrow()});
});
describe('future import boundary',()=>{
  const s:ImportedSession={vehicle:'test',source:'audi-export',source_record:'external-1',date:'2024-06-01',energy_kwh:200,measurement:'battery'};
  it('never auto-merges plausible same-day charges',()=>expect(reconcileSessions([s],[expense()])[0].status).toBe('review'));
  it('detects imported duplicates and exact source matches',()=>{expect(reconcileSessions([s,s],[]).map(r=>r.status)).toEqual(['missing_cost','duplicate_import']);expect(reconcileSessions([s],[{...expense(),source:s.source,source_record:s.source_record}])[0].status).toBe('linked')});
  it('unknown costs are not confused with free charging',()=>expect(missingCostEvent(s).amount).toBeNull());
});

describe('purchase transactions',()=>{
  it('counts purchase once in totals and includes it in the ledger and breakdown',()=>{
    const r=report(dataset([expense()]),'test');
    expect(r.purchase).toBe(30000);
    expect(r.gross).toBe(30100);
    expect(r.breakdown.purchase).toBe(30000);
    expect(r.ledger.filter(e=>e.label==='purchase')).toHaveLength(1);
    expect(r.operating).toBe(100);
    expect(r.acquisition).toBe(0);
    expect(r.energy.sessions).toBe(1);
    expect(r.purchasedOn).toBe('2023-12-20');
  });
  it('converts purchases using payment-month FX for both bases',()=>{
    const d=dataset([{...purchase,date:'2024-06-01',amount:750000,currency:'CZK'}],vehicle,false);
    for (const basis of ['cash','accrual'] as const) {
      expect(report(d,'test',2024,basis,'2024-12-31').purchaseInPeriod).toBe(30000);
      expect(report(d,'test',2023,basis).gross).toBe(0);
    }
    expect(availableYears(d,'2024-12-31')).toEqual([2024]);
  });
  it('keeps an explicitly zero-priced acquisition distinct from a missing purchase',()=>{
    expect(report(dataset([{...purchase,amount:0}],vehicle,false),'test').purchase).toBe(0);
    expect(report(dataset([],vehicle,false),'test').purchase).toBeNull();
  });
  it('does not share purchase prices between vehicles',()=>{
    const d=dataset(); d.vehicles.push({...vehicle,id:'second'});
    expect(report(d,'second').purchase).toBeNull();
    expect(report(d,'second').gross).toBe(0);
  });
  it('rejects duplicate purchases',()=>{
    expect(()=>validateDataset(dataset([purchase]))).toThrow('Duplicate purchase');
  });
  it('rejects purchase coverage and unknown amounts',()=>{
    expect(()=>eventSchema.parse({...purchase,coverage:{start:'2024-01-01',end:'2025-01-01'}})).toThrow('coverage');
    expect(()=>eventSchema.parse({...purchase,amount:null})).toThrow();
    expect(()=>eventSchema.parse({...expense(),purchase_date:'2024-01-01'})).toThrow();
  });
  it('rejects a sale preceding the purchase contract',()=>{
    const v={...vehicle,handover:null};
    expect(()=>validateDataset(dataset([{...sale,date:'2023-12-01'}],v))).toThrow('Sale precedes purchase');
  });
});

describe('transaction overview',()=>{
  it('preserves notes on expense and income rows without changing totals',()=>{
    const note='Collection journey\nReceipt <123> & taxi';
    const events:Event[]=[expense({note}),{vehicle:'test',type:'income',category:'thg',date:'2024-06-02',amount:20,currency:'EUR',note:'Annual payment'}];
    const r=report(dataset(events),'test');
    expect(r.ledger.find(e=>e.label==='charging')?.note).toBe(note);
    expect(r.ledger.find(e=>e.label==='thg')?.note).toBe('Annual payment');
    expect(r.ledger.find(e=>e.label==='purchase')?.note).toBeUndefined();
    expect(r.netVehicle).toBe(30080);
  });
  it('groups acquisition expenses outside operating costs',()=>{
    const events=[expense({category:'acquisition',amount:40,energy_kwh:undefined,measurement:undefined}),expense({category:'acquisition',amount:10,energy_kwh:undefined,measurement:undefined})];
    const r=report(validateDataset(dataset(events)),'test');
    expect(r.acquisition).toBe(50);
    expect(r.operating).toBe(0);
    expect(r.gross).toBe(30050);
    expect(r.breakdown.acquisition).toBe(50);
    expect(r.ledger.filter(e=>e.label==='acquisition')).toHaveLength(2);
  });
});

describe('non-blocking FX',()=>{
  it('prefers the exact month, otherwise the nearest earlier rate for that currency',()=>{
    const rates={'2024-07':{CZK:30},'2023-12':{CZK:20},'2024-05':{USD:2},'2024-03':{CZK:25}};
    expect(convertToEUR(100,'CZK','2024-07-02',rates)).toMatchObject({eur:100/30,status:'exact',rateMonth:'2024-07'});
    expect(convertToEUR(100,'CZK','2024-06-02',rates)).toMatchObject({eur:4,status:'fallback',requestedMonth:'2024-06',rateMonth:'2024-03'});
    expect(convertToEUR(100,'CZK','2024-01-02',rates)).toMatchObject({eur:5,status:'fallback',rateMonth:'2023-12'});
  });
  it('never uses future months or another currency and does not throw',()=>{
    expect(convertToEUR(100,'CZK','2024-06-01',{'2024-07':{CZK:25},'2024-05':{USD:1}})).toMatchObject({eur:null,status:'missing',rateMonth:null});
    expect(toEUR(100,'GBP','2024-06-01',{})).toBeNull();
    expect(convertToEUR(0,'GBP','2024-06-01',{}).status).toBe('exact');
  });
  it('allocates fallback EUR using coverage but resolves FX from payment date',()=>{
    const d=dataset([expense({amount:250,currency:'CZK',coverage:{start:'2024-12-31',end:'2025-01-01'}})]);
    d.rates={'2024-05':{CZK:25},'2025-01':{CZK:50}};
    const r=report(d,'test',2025);
    expect(r.operating).toBe(5);
    expect(r.fxIssues).toHaveLength(1);
    expect(r.ledger[0].fx).toMatchObject({status:'fallback',rateMonth:'2024-05'});
    expect(report(d,'test',2025,'cash').fxIssues).toEqual([]);
  });
  it('excludes unavailable FX from expenses, income and energy but retains ledger rows',()=>{
    const d=dataset([expense({currency:'GBP',energy_kwh:500}),expense({amount:20,energy_kwh:100}),{vehicle:'test',type:'income',category:'thg',date:'2024-06-01',currency:'GBP',amount:30},{vehicle:'test',type:'income',category:'employer_reimbursement',date:'2024-06-01',currency:'GBP',amount:40}]);
    const r=report(d,'test');
    expect(r.missingFX).toBe(3);expect(r.unknownPrices).toBe(0);
    expect(r.operating).toBe(20);expect(r.thg).toBe(0);expect(r.reimbursements).toBe(0);expect(r.gross).toBe(30020);
    expect(r.energy.kwh).toBe(100);expect(r.energy.sessions).toBe(1);expect(r.energy.averagePrice).toBe(.2);expect(r.energy.excludedCharging).toBe(1);
    expect(r.ledger.filter(e=>e.fx?.status==='missing')).toHaveLength(3);
    expect(r.ledger.filter(e=>e.fx?.status==='missing').every(e=>e.eur===null && e.allocated===null)).toBe(true);
    expect(preliminaryTCO(d,'test',20000)).toBeNull();
  });
  it('keeps unknown-price energy and free charging separate from FX errors',()=>{
    const r=report(dataset([expense({amount:null,currency:'GBP',energy_kwh:10}),expense({amount:0,currency:'GBP',energy_kwh:15})]),'test');
    expect(r.missingFX).toBe(0);expect(r.unknownPrices).toBe(1);expect(r.energy.kwh).toBe(25);expect(r.energy.averagePrice).toBe(0);
  });
  it('handles missing purchase and sale FX without losing recorded lifecycle data',()=>{
    const d=dataset([{...purchase,currency:'GBP'}],vehicle,false);
    const r=report(d,'test');expect(r.hasPurchase).toBe(true);expect(r.purchase).toBeNull();expect(r.gross).toBe(0);expect(r.missingFX).toBe(1);
    d.vehicles[0]={...vehicle,closing_state:{odometer_km:11000,soc_percent:30}};
    d.events.push({...sale,currency:'USD'});
    const sold=report(d,'test');expect(sold.sale).toBeNull();expect(sold.realized).toBeNull();expect(sold.missingFX).toBe(2);
    d.rates={'2023-12':{GBP:1,USD:1}};
    const converted=report(d,'test');expect(converted.realized).toBe(10000);expect(converted.fxIssues.every(i=>i.status==='fallback')).toBe(true);
  });
  it('reports energy-date exclusions even when payment is in another year',()=>{
    const r=report(dataset([expense({currency:'GBP',occurred_on:'2023-12-31'})]),'test',2023);
    expect(r.ledger).toEqual([]);expect(r.fxIssues).toHaveLength(1);expect(r.energy.kwh).toBe(0);
  });
  it('restores excluded records and replaces fallback rates after rates are added',()=>{
    const d=dataset([expense({amount:100,currency:'GBP'})]);
    expect(report(d,'test').operating).toBe(0);
    d.rates={'2024-05':{GBP:2}};expect(report(d,'test').operating).toBe(50);expect(report(d,'test').fxIssues[0].status).toBe('fallback');
    d.rates['2024-06']={GBP:4};expect(report(d,'test').operating).toBe(25);expect(report(d,'test').fxIssues).toEqual([]);
  });
});

it('includes accessories in acquisition and TCO, excluding them from operating cost/km',()=>{
  const events:Event[]=[
    expense({category:'accessories',amount:200,energy_kwh:undefined,measurement:undefined}),
    expense({amount:100}),
    {vehicle:'test',type:'odometer',date:'2025-01-01',odometer_km:2000},
    {vehicle:'test',type:'non_useful_mileage',date:'2024-06-01',reason:'service',km:200},
  ];
  const sold={...vehicle,closing_state:{odometer_km:2000,soc_percent:30}};
  const d=dataset([...events,sale],sold);
  for (const basis of ['cash','accrual'] as const) {
    for (const year of [null,2024]) {
      const r=report(d,'test',year,basis);
      expect(r.acquisition).toBe(200);
      expect(r.operating).toBe(100);
      expect(r.breakdown.accessories).toBe(200);
      expect(r.gross).toBeCloseTo(basis === 'accrual' && year === 2024 ? 300+30000*366/367 : 30300);
      expect(r.operatingPerTotal).toBe(.1);
      expect(r.operatingPerUseful).toBe(.125);
      expect(r.netOperatingPerUseful).toBe(.125);
    }
  }
  expect(report(d,'test').realized).toBe(10300);
  expect(preliminaryTCO(dataset(events),'test',20000)).toBe(10300);
});

describe('charging before monthly billing',()=>{
  it('keeps precise energy and optional duration while costs are pending, then reconciles once',()=>{
    const pending = expense({date:'2024-12-31',occurred_on:'2024-12-31',amount:null,energy_kwh:23.47,duration_minutes:42.5});
    const d = validateDataset(dataset([pending]));
    const r = report(d,'test',2024);
    expect(r.energy.kwh).toBe(23.47);
    expect(r.energy.averagePrice).toBeNull();
    expect(r.unknownPrices).toBe(1);
    expect(r.operating).toBe(0);
    expect(r.ledger.find(l=>l.label==='charging')).toMatchObject({original:null,session:{date:'2024-12-31',energy_kwh:23.47,duration_minutes:42.5}});
    const billed = validateDataset(dataset([{...pending,date:'2025-01-05',amount:7.04}]));
    expect(report(billed,'test',2024).energy.kwh).toBe(23.47);
    expect(report(billed,'test',2024).operating).toBe(0);
    expect(report(billed,'test',2025).operating).toBe(7.04);
    expect(report(billed,'test',2025).energy.sessions).toBe(0);
    expect(report(billed,'test').energy.sessions).toBe(1);
    expect(report(billed,'test').unknownPrices).toBe(0);
    expect(report(billed,'test').energy.averagePrice).toBeCloseTo(7.04/23.47);
  });
  it('allows omitted or fractional duration but rejects invalid and non-charging durations',()=>{
    expect(eventSchema.safeParse(expense()).success).toBe(true);
    expect(eventSchema.safeParse(expense({duration_minutes:0})).success).toBe(true);
    for (const duration_minutes of [-1, Infinity, NaN, '42:30', null]) {
      expect(eventSchema.safeParse({...expense(),duration_minutes}).success).toBe(false);
    }
    expect(eventSchema.safeParse(expense({category:'insurance',energy_kwh:undefined,measurement:undefined,duration_minutes:42.5})).success).toBe(false);
  });
  it('preserves energy and duration when importing a pending session',()=>{
    expect(missingCostEvent({vehicle:'test',source:'audi-export',source_record:'duration-test',date:'2024-06-01',energy_kwh:23.47,duration_minutes:42.5,measurement:'charger'})).toMatchObject({amount:null,energy_kwh:23.47,duration_minutes:42.5});
  });
});

describe('charging providers and type',()=>{
  const details = {card_provider:'Example Mobility',charger_provider:'Example Charging',charging_type:'DC' as const};
  it('retains separate providers and charging type for pending and priced records',()=>{
    for (const amount of [null, 12]) {
      const d = validateDataset(dataset([expense({...details,amount})]));
      expect(report(d,'test').ledger.find(l=>l.label==='charging')?.session).toMatchObject(details);
      expect(report(d,'test').energy.kwh).toBe(200);
      expect(report(d,'test').operating).toBe(amount ?? 0);
    }
    expect(eventSchema.safeParse(expense({charging_type:'AC'})).success).toBe(true);
    expect(eventSchema.safeParse(expense()).success).toBe(true);
  });
  it('validates provider names and AC/DC values and restricts them to charging',()=>{
    for (const fields of [{card_provider:' '},{charger_provider:''},{charging_type:'rapid'},{charging_type:'dc'}]) {
      expect(eventSchema.safeParse({...expense(),...fields}).success).toBe(false);
    }
    for (const fields of [{card_provider:'Card'},{charger_provider:'Operator'},{charging_type:'AC'}]) {
      expect(eventSchema.safeParse({...expense({category:'insurance',energy_kwh:undefined,measurement:undefined}),...fields}).success).toBe(false);
    }
  });
  it('preserves provider and charging type details through import conversion',()=>{
    expect(missingCostEvent({vehicle:'test',source:'export',source_record:'providers',date:'2024-06-01',energy_kwh:23.47,measurement:'charger',...details})).toMatchObject({...details,amount:null});
  });
});

describe('elapsed coverage accrual',()=>{
  const insurance = expense({category:'insurance',amount:366,energy_kwh:undefined,measurement:undefined,coverage:{start:'2024-01-01',end:'2024-12-31'}});
  it('counts only elapsed inclusive days, with zero before coverage and full cost after it',()=>{
    for (const [asOf, days] of [['2023-12-31',0],['2024-01-01',1],['2024-02-29',60],['2024-12-31',366],['2025-01-01',366]] as const) {
      expect(annualShare(insurance,null,'accrual',asOf)).toBe(days/366);
      expect(annualShare(insurance,2024,'accrual',asOf)).toBe(days/366);
    }
    const single = {...insurance,coverage:{start:'2024-02-29',end:'2024-02-29'}};
    expect(annualShare(single,null,'accrual','2024-02-28')).toBe(0);
    expect(annualShare(single,null,'accrual','2024-02-29')).toBe(1);
  });
  it('splits cross-year coverage without accruing future days or changing cash',()=>{
    const e = {...insurance,coverage:{start:'2023-12-31',end:'2024-01-02'}};
    expect(annualShare(e,2023,'accrual','2024-01-01')).toBe(1/3);
    expect(annualShare(e,2024,'accrual','2024-01-01')).toBe(1/3);
    expect(annualShare(e,null,'accrual','2024-01-01')).toBe(2/3);
    expect(annualShare(e,2025,'accrual','2024-01-01')).toBe(0);
    expect(annualShare(e,null,'cash','2024-01-01')).toBe(1);
    expect(annualShare(e,2024,'cash','2024-01-01')).toBe(1);
  });
  it('propagates accrued costs to the ledger, totals, per-km costs and resale scenario',()=>{
    const d = dataset([insurance,{vehicle:'test',type:'odometer',date:'2024-02-29',odometer_km:1100}]);
    const r = report(d,'test',null,'accrual','2024-02-29');
    expect(r.operating).toBeCloseTo(60);
    expect(r.gross).toBe(30060);
    expect(r.breakdown.insurance).toBeCloseTo(60);
    expect(r.operatingPerTotal).toBeCloseTo(.6);
    expect(r.ledger.find(l=>l.label==='insurance')).toMatchObject({original:366,eur:366,allocated:expect.closeTo(60)});
    expect(preliminaryTCO(d,'test',20000,'accrual','2024-02-29')).toBe(10060);
    expect(preliminaryTCO(d,'test',20000,'cash','2024-02-29')).toBe(10366);
    expect(report(d,'test',null,'cash','2024-02-29').operating).toBe(366);
  });
  it('keeps future prepaid entries and missing FX errors visible',()=>{
    const d = dataset([{...insurance,coverage:{start:'2025-01-01',end:'2025-12-31'}}]);
    const r = report(d,'test',null,'accrual','2024-12-31');
    expect(r.operating).toBe(0);
    expect(r.ledger.find(l=>l.label==='insurance')).toMatchObject({original:366,allocated:0});
    const missing = report(dataset([{...insurance,currency:'GBP'}]),'test',null,'accrual','2023-12-31');
    expect(missing.missingFX).toBe(1);
    expect(missing.ledger.find(l=>l.label==='insurance')?.allocated).toBeNull();
  });
  it('prorates covered income consistently and uses payment-month FX before allocation',()=>{
    const d = dataset([{...insurance,amount:9150,currency:'CZK'},{vehicle:'test',type:'income',category:'employer_reimbursement',date:'2024-06-01',amount:183,currency:'EUR',coverage:insurance.coverage}]);
    const r = report(d,'test',null,'accrual','2024-02-29');
    expect(r.operating).toBeCloseTo(60);
    expect(r.reimbursements).toBeCloseTo(30);
    expect(r.netPersonal).toBe(30030);
  });
});


describe('purchase allocation over elapsed ownership',()=>{
  it('reallocates prior years daily and reconciles annual shares to Lifetime',()=>{
    const d = dataset();
    const first = report(d,'test',2024,'accrual','2024-12-31');
    const later = report(d,'test',2024,'accrual','2025-12-31');
    const second = report(d,'test',2025,'accrual','2025-12-31');
    expect(first.purchaseInPeriod).toBe(30000);
    expect(later.purchaseInPeriod).toBeCloseTo(30000*366/731);
    expect(second.purchaseInPeriod).toBeCloseTo(30000*365/731);
    expect(later.purchaseInPeriod!+second.purchaseInPeriod!).toBeCloseTo(report(d,'test',null,'accrual','2025-12-31').purchase!);
    expect(second.breakdown.purchase).toBe(second.purchaseInPeriod);
    expect(second.ledger.find(l=>l.label==='purchase')).toMatchObject({original:30000,eur:30000,allocated:second.purchaseInPeriod});
    expect(report(d,'test',2025,'cash','2025-12-31').purchaseInPeriod).toBe(0);
    expect(report(d,'test',2024,'cash','2025-12-31').purchaseInPeriod).toBe(30000);
    expect(availableYears(d,'2026-01-01')).toEqual([2026,2025,2024]);
  });
  it('uses handover rather than payment and handles one-day ownership and future years',()=>{
    const d = dataset([], {...vehicle,handover:'2024-12-31'});
    expect(report(d,'test',2024,'accrual','2024-12-31').purchaseInPeriod).toBe(30000);
    expect(report(d,'test',2024,'accrual','2025-01-01').purchaseInPeriod).toBe(15000);
    expect(report(d,'test',2025,'accrual','2025-01-01').purchaseInPeriod).toBe(15000);
    expect(report(d,'test',2026,'accrual','2025-01-01').purchaseInPeriod).toBe(0);
    expect(report(d,'test',2024,'accrual','2024-12-30').purchaseInPeriod).toBe(0);
    expect(report(dataset([], {...vehicle,handover:null}),'test',2024,'accrual','2025-01-01').purchaseInPeriod).toBe(30000);
  });
  it('freezes allocations at sale without changing realized lifetime TCO',()=>{
    const d = dataset([sale]);
    expect(report(d,'test',2024,'accrual','2025-01-01').purchaseInPeriod).toBeCloseTo(30000*366/367);
    expect(report(d,'test',2024,'accrual','2030-01-01').purchaseInPeriod).toBeCloseTo(30000*366/367);
    expect(report(d,'test',null,'accrual','2030-01-01').realized).toBe(10000);
    expect(availableYears(d,'2030-01-01')).toEqual([2025,2024]);
  });
  it('retains missing FX errors in allocated years and converts at payment before allocation',()=>{
    const d = dataset([{...purchase,currency:'GBP',amount:60000}],vehicle,false);
    expect(report(d,'test',2025,'accrual','2025-12-31').purchaseInPeriod).toBeNull();
    expect(report(d,'test',2025,'accrual','2025-12-31').missingFX).toBe(1);
    d.rates={'2024-01':{GBP:2},'2025-12':{GBP:4}};
    expect(report(d,'test',2025,'accrual','2025-12-31').purchaseInPeriod).toBeCloseTo(30000*365/731);
  });
});


describe('same-day odometer validation',()=>{
  const reading = (date:string, odometer_km:number): Event => ({vehicle:'test',type:'odometer',date,odometer_km});
  it('rejects different same-day readings with the date and both values',()=>{
    for (const values of [[17060,17442],[17442,17060]]) {
      expect(()=>validateDataset(dataset(values.map(km=>reading('2024-11-25',km))))).toThrow(`multiple different readings on 2024-11-25: ${values[0]} km and ${values[1]} km`);
    }
  });
  it('preserves identical duplicates and the handover-day exception',()=>{
    const d = validateDataset(dataset([reading('2024-01-01',1100),reading('2024-01-02',1200),reading('2024-01-02',1200)]));
    expect(report(d,'test').distance.total).toBe(200);
  });
  it('identifies the dates and values for decreasing readings across days',()=>{
    expect(()=>validateDataset(dataset([reading('2024-11-25',17060),reading('2024-11-26',16900)]))).toThrow('2024-11-26 (16900 km) is below 2024-11-25 (17060 km)');
  });
});

describe('Payback credits on expenses',()=>{
  it('reduces net costs and charging price without changing gross cost',()=>{
    const d = dataset([expense({payback_points:123}),{vehicle:'test',type:'odometer',date:'2024-06-01',odometer_km:1100}]);
    const r = report(d,'test');
    expect(r.payback).toBe(1.23);
    expect(r.gross).toBe(30100);
    expect(r.netVehicle).toBe(30098.77);
    expect(r.netPersonal).toBe(30098.77);
    expect(r.energy.averagePrice).toBeCloseTo((100-1.23)/200);
    expect(r.netOperatingPerUseful).toBeCloseTo(.9877);
    expect(r.ledger.find(l=>l.label==='charging')).toMatchObject({paybackPoints:123,paybackEUR:1.23,allocated:100});
    expect(preliminaryTCO(d,'test',20000)).toBeCloseTo(10098.77);
    expect(report(dataset([expense({payback_points:123}),sale]),'test').realized).toBeCloseTo(10098.77);
  });
  it('values points in EUR and follows coverage allocation',()=>{
    const d = dataset([expense({amount:250,currency:'CZK',payback_points:200,coverage:{start:'2024-12-31',end:'2025-01-01'}})]);
    expect(report(d,'test',2024,'accrual','2024-12-31').payback).toBe(1);
    expect(report(d,'test',2025,'accrual','2025-01-01').payback).toBe(1);
    expect(report(d,'test',2024,'cash').payback).toBe(2);
    expect(report(d,'test',2025,'cash').payback).toBe(0);
    expect(report(d,'test',null,'cash').netVehicle).toBe(30008);
  });
  it('keeps pending prices incomplete and excludes credits on missing-FX expenses',()=>{
    const pending = report(dataset([expense({amount:null,payback_points:100})]),'test');
    expect(pending.payback).toBe(1);
    expect(pending.unknownPrices).toBe(1);
    expect(report(dataset([expense({currency:'GBP',payback_points:100})]),'test').payback).toBe(0);
  });
  it('allows only nonnegative whole points on expenses',()=>{
    expect(eventSchema.safeParse(expense({payback_points:0})).success).toBe(true);
    for (const payback_points of [-1,1.5,NaN,Infinity,'100',null]) expect(eventSchema.safeParse({...expense(),payback_points}).success).toBe(false);
    expect(eventSchema.safeParse({...sale,payback_points:100}).success).toBe(false);
  });
});


describe('operating costs after credits',()=>{
  it('deducts THG and operating Payback once, keeping acquisition credits and reimbursements separate',()=>{
    const d = dataset([
      expense({payback_points:200}),
      expense({category:'accessories',amount:50,energy_kwh:undefined,measurement:undefined,payback_points:300}),
      {vehicle:'test',type:'income',category:'thg',date:'2024-06-01',amount:30,currency:'EUR'},
      {vehicle:'test',type:'income',category:'employer_reimbursement',date:'2024-06-01',amount:10,currency:'EUR'},
      {vehicle:'test',type:'odometer',date:'2024-06-01',odometer_km:1100},
      {vehicle:'test',type:'non_useful_mileage',date:'2024-06-01',reason:'service',km:20},
    ]);
    for (const basis of ['cash','accrual'] as const) {
      const r=report(d,'test',null,basis,'2024-06-01');
      expect(r.grossOperating).toBe(100);
      expect(r.operating).toBe(68);
      expect(r.operatingPerTotal).toBe(.68);
      expect(r.operatingPerUseful).toBe(.85);
      expect(r.netOperatingPerUseful).toBe(.725);
      expect(r.gross).toBe(30150);
      expect(r.netVehicle).toBe(30115);
      expect(r.netPersonal).toBe(30105);
      expect(r.breakdown.charging).toBe(100);
      expect(r.energy.averagePrice).toBe(.49);
      expect(preliminaryTCO(d,'test',20000,basis,'2024-06-01')).toBe(10115);
      expect(report({...d,events:[...d.events,sale]},'test',null,basis).realized).toBe(10115);
    }
  });
  it('allows negative operating costs and applies credits only in their reporting period',()=>{
    const d=dataset([expense({amount:1,payback_points:200}),{vehicle:'test',type:'income',category:'thg',date:'2025-01-01',amount:30,currency:'EUR'}]);
    expect(report(d,'test',2024,'cash').operating).toBe(-1);
    expect(report(d,'test',2025,'cash').operating).toBe(-30);
    expect(report(d,'test').operatingPerTotal).toBeNull();
  });
});

describe('AC and DC charging breakdown',()=>{
  it('splits energy and weights known costs after Payback by energy, including free sessions',()=>{
    const r=report(dataset([
      expense({charging_type:'AC',amount:10,energy_kwh:20,payback_points:100}),
      expense({charging_type:'AC',amount:10,energy_kwh:80}),
      expense({charging_type:'AC',amount:null,energy_kwh:50}),
      expense({charging_type:'AC',amount:5,energy_kwh:undefined}),
      expense({charging_type:'DC',amount:250,currency:'CZK',energy_kwh:10}),
      expense({charging_type:'DC',amount:0,energy_kwh:10}),
      expense({amount:3,energy_kwh:10}),
      expense({charging_type:'DC',currency:'GBP',energy_kwh:100}),
    ]),'test');
    expect(r.energy.byType).toEqual([
      {type:'AC',sessions:4,kwh:150,averagePrice:.19},
      {type:'DC',sessions:2,kwh:20,averagePrice:.5},
      {type:'unknown',sessions:1,kwh:10,averagePrice:.3},
    ]);
    expect(r.energy.byType.reduce((sum,g)=>sum+g.kwh,0)).toBe(r.energy.kwh);
  });
  it('uses session year and returns no price for empty, unpriced or zero-energy groups',()=>{
    const d=dataset([expense({charging_type:'AC',amount:null,energy_kwh:23.47,occurred_on:'2023-12-31'}),expense({charging_type:'DC',energy_kwh:0,occurred_on:'2023-12-31'})]);
    for (const basis of ['cash','accrual'] as const) {
      expect(report(d,'test',2023,basis).energy.byType).toEqual([
        {type:'AC',sessions:1,kwh:23.47,averagePrice:null},
        {type:'DC',sessions:1,kwh:0,averagePrice:null},
        {type:'unknown',sessions:0,kwh:0,averagePrice:null},
      ]);
      expect(report(d,'test',2024,basis).energy.byType.every(g=>g.sessions===0 && g.averagePrice===null)).toBe(true);
    }
  });
});


it('matches charging Payback credits to priced energy and converts foreign bills before deduction',()=>{
  const r=report(dataset([
    expense({charging_type:'DC',amount:250,currency:'CZK',energy_kwh:20,payback_points:200}),
    expense({charging_type:'DC',amount:null,energy_kwh:30,payback_points:1000}),
    expense({charging_type:'DC',amount:5,energy_kwh:undefined,payback_points:500}),
    expense({charging_type:'DC',amount:0,energy_kwh:20,payback_points:100}),
    expense({charging_type:'AC',amount:1,energy_kwh:10,payback_points:200}),
  ]),'test');
  expect(r.energy.byType.find(g=>g.type==='DC')?.averagePrice).toBeCloseTo(7/40);
  expect(r.energy.byType.find(g=>g.type==='AC')?.averagePrice).toBeCloseTo(-1/10);
  expect(r.energy.averagePrice).toBeCloseTo(6/50);
});

describe('charging time fees',()=>{
  it('retains the invoice split without double-counting fees or changing effective price/kWh',()=>{
    const e = expense({amount:170,currency:'CZK',energy_kwh:20,time_fee:20,billable_minutes:10.5});
    const r = report(validateDataset(dataset([e])),'test');
    expect(r.operating).toBeCloseTo(6.8);
    expect(r.energy.averagePrice).toBeCloseTo(6.8/20);
    expect(r.ledger.find(l=>l.label==='charging')).toMatchObject({original:170,currency:'CZK',session:{time_fee:20,billable_minutes:10.5}});
  });
  it('accepts independent, zero, fractional and pending details',()=>{
    for (const fields of [{time_fee:0},{billable_minutes:0},{time_fee:1.25},{billable_minutes:10.5},{amount:null,time_fee:20},{amount:100,time_fee:100},{duration_minutes:5,billable_minutes:10}]) {
      expect(eventSchema.safeParse(expense(fields)).success).toBe(true);
    }
  });
  it('rejects invalid details, fees above the total and details on other expenses',()=>{
    for (const field of ['time_fee','billable_minutes']) {
      for (const value of [-1,Infinity,NaN,null,'10']) {
        expect(eventSchema.safeParse({...expense(),[field]:value}).success).toBe(false);
      }
      expect(eventSchema.safeParse({...expense({category:'insurance',energy_kwh:undefined,measurement:undefined}),[field]:0}).success).toBe(false);
    }
    expect(eventSchema.safeParse(expense({amount:10,time_fee:11})).success).toBe(false);
    expect(eventSchema.safeParse(expense({amount:0,time_fee:1})).success).toBe(false);
  });
  it('preserves billed minutes through pending session imports',()=>{
    expect(missingCostEvent({vehicle:'test',source:'export',source_record:'billed-time',date:'2024-06-01',energy_kwh:20,measurement:'charger',billable_minutes:10.5})).toMatchObject({amount:null,billable_minutes:10.5});
  });
});

describe('subscriptions in the charging average',()=>{
  const subscription = (fields:Partial<Extract<Event,{type:'expense'}>>={}) => expense({category:'charging_subscriptions',amount:20,energy_kwh:undefined,measurement:undefined,...fields});
  it('includes converted subscription costs after cashback once, without adding sessions or changing type averages',()=>{
    const r=report(dataset([expense({amount:100,energy_kwh:200,charging_type:'AC',payback_points:100}),subscription({amount:250,currency:'CZK',payback_points:200})]),'test');
    expect(r.energy.averagePrice).toBeCloseTo((99+10-2)/200);
    expect(r.energy.byType.find(g=>g.type==='AC')?.averagePrice).toBeCloseTo(99/200);
    expect(r.energy.sessions).toBe(1);
    expect(r.energy.kwh).toBe(200);
    expect(r.operating).toBe(107);
  });
  it('allocates subscriptions by coverage in accrual and payment in cash',()=>{
    const d=dataset([expense({date:'2025-01-01'}),subscription({coverage:{start:'2024-12-31',end:'2025-01-01'}})]);
    expect(report(d,'test',2025,'accrual','2025-01-02').energy.averagePrice).toBeCloseTo(110/200);
    expect(report(d,'test',2025,'cash','2025-01-02').energy.averagePrice).toBeCloseTo(100/200);
    expect(report(d,'test',null,'accrual','2024-12-31').energy.averagePrice).toBeCloseTo(110/200);
  });
  it('uses matched priced energy and excludes subscriptions with missing FX',()=>{
    const d=dataset([expense(),expense({amount:null,energy_kwh:50}),subscription(),subscription({currency:'USD'})]);
    const r=report(d,'test');
    expect(r.energy.averagePrice).toBeCloseTo(120/200);
    expect(r.missingFX).toBe(1);
    expect(report(dataset([subscription()]),'test').energy.averagePrice).toBeNull();
    expect(report(dataset([subscription(),expense({amount:null})]),'test').energy.averagePrice).toBeNull();
  });
});

describe('charging prices by card or vendor',()=>{
  it('weights costs after cashback by kWh and prefers the billing card over the operator',()=>{
    const r=report(dataset([
      expense({card_provider:'Card',charger_provider:'Operator A',charging_type:'AC',amount:250,currency:'CZK',energy_kwh:20,payback_points:100,time_fee:20}),
      expense({card_provider:'Card',charger_provider:'Operator B',charging_type:'AC',amount:30,energy_kwh:100}),
      expense({card_provider:'Card',charging_type:'DC',amount:20,energy_kwh:40}),
      expense({charger_provider:'Card',charging_type:'AC',amount:5,energy_kwh:10}),
      expense({category:'subscriptions',amount:50,energy_kwh:undefined,measurement:undefined}),
    ]),'test');
    expect(r.energy.byProvider).toHaveLength(2);
    const card=r.energy.byProvider.find(p=>p.kind==='card')!;
    expect(card.provider).toBe('Card');
    expect(card.byType[0]).toMatchObject({sessions:2,kwh:120,averagePrice:39/120});
    expect(card.byType[1].averagePrice).toBe(.5);
    expect(r.energy.byProvider.find(p=>p.kind==='operator')?.byType[0].averagePrice).toBe(.5);
  });
  it('handles unknown details, pending and free sessions, missing FX and period/vehicle isolation',()=>{
    const d=dataset([
      expense({amount:null,energy_kwh:50}),
      expense({amount:0,energy_kwh:10}),
      expense({amount:10,energy_kwh:undefined}),
      expense({card_provider:'No FX',currency:'USD'}),
      expense({card_provider:'Other year',occurred_on:'2023-12-31'}),
      expense({card_provider:'Other vehicle',vehicle:'second'}),
    ]);
    const r=report(d,'test',2024);
    expect(r.energy.byProvider).toHaveLength(1);
    expect(r.energy.byProvider[0]).toMatchObject({provider:'Unspecified provider',kind:'unknown'});
    expect(r.energy.byProvider[0].byType).toEqual([
      {type:'AC',sessions:0,kwh:0,averagePrice:null},
      {type:'DC',sessions:0,kwh:0,averagePrice:null},
      {type:'unknown',sessions:3,kwh:60,averagePrice:0},
    ]);
    expect(report(dataset([]),'test').energy.byProvider).toEqual([]);
  });
});

describe('linked charging subscriptions and other plans',()=>{
  const sub = (fields:Partial<Extract<Event,{type:'expense'}>>={}) => expense({category:'charging_subscriptions',card_provider:'Card',amount:30,energy_kwh:undefined,measurement:undefined,...fields});
  it('splits cards across operators and combines payment methods without redistributing fees',()=>{
    const {byProvider,byOperator,byCardAndOperator}=report(dataset([
      expense({card_provider:'Audi',charger_provider:'CEZ',charging_type:'AC',amount:10,energy_kwh:20}),
      expense({card_provider:'Audi',charger_provider:'Ionity',charging_type:'DC',amount:40,energy_kwh:80}),
      expense({card_provider:'Audi',charger_provider:'CEZ',charging_type:'AC',amount:null,energy_kwh:50}),
      expense({card_provider:'Other',charger_provider:'CEZ',charging_type:'DC',amount:5,energy_kwh:10}),
      expense({charger_provider:'CEZ',charging_type:'AC',amount:2,energy_kwh:10}),
      sub({card_provider:'Audi',amount:20}), sub({card_provider:'Unused'}),
    ]),'test').energy;
    expect(byProvider.find(p=>p.provider==='Audi')?.subscriptionCost).toBe(20);
    expect(byOperator.map(p=>p.provider)).toEqual(['CEZ','Ionity']);
    expect(byOperator[0].byType[0]).toMatchObject({sessions:3,kwh:80,averagePrice:16/30});
    expect(byOperator[0].byType[1].averagePrice).toBe(.5);
    expect(byCardAndOperator.filter(p=>p.provider==='Audi')).toMatchObject([
      {operator:'CEZ',subscriptionCost:4},{operator:'Ionity',subscriptionCost:16},
    ]);
    expect(byCardAndOperator.find(p=>p.kind==='operator')?.byType[0].averagePrice).toBe(.2);
    expect(byCardAndOperator.find(p=>p.provider==='Unused')?.subscriptionCost).toBe(30);
  });
  it('allocates linked fees after cashback by priced energy only and keeps other plans out',()=>{
    const d=validateDataset(dataset([
      expense({card_provider:'Card',charging_type:'AC',amount:10,energy_kwh:20}),
      expense({card_provider:'Card',charging_type:'DC',amount:40,energy_kwh:80}),
      expense({card_provider:'Card',charging_type:'DC',amount:null,energy_kwh:100}),
      expense({charger_provider:'Card',charging_type:'AC',amount:5,energy_kwh:10}),
      sub({payback_points:1000}),sub({category:'subscriptions',card_provider:undefined,amount:500}),
    ]));
    const r=report(d,'test');
    const card=r.energy.byProvider.find(p=>p.kind==='card')!;
    expect(card.subscriptionCost).toBe(20);
    expect(card.byType[0].averagePrice).toBeCloseTo(.7);
    expect(card.byType[1].averagePrice).toBeCloseTo(.7);
    expect(r.energy.byProvider.find(p=>p.kind==='operator')?.byType[0].averagePrice).toBe(.5);
    expect(r.energy.averagePrice).toBeCloseTo(75/110);
    expect(r.breakdown.subscriptions).toBe(500);
    expect(r.ledger.find(l=>l.label==='charging_subscriptions')?.cardProvider).toBe('Card');
  });
  it.each(['cash','accrual'] as const)('keeps December PRE fees off November sessions in %s reports',basis=>{
    const november = [
      expense({date:'2024-12-07',occurred_on:'2024-11-30',card_provider:'PRE',charger_provider:'CEZ',charging_type:'DC',amount:20,energy_kwh:10}),
      expense({date:'2024-11-01',card_provider:'PRE',charger_provider:'PRE',charging_type:'AC',amount:10,energy_kwh:20}),
      sub({date:'2024-12-07',card_provider:'PRE',coverage:{start:'2024-11-01',end:'2024-11-30'}}),
    ];
    const december = sub({date:'2025-01-07',card_provider:'PRE',amount:31,coverage:{start:'2024-12-01',end:'2024-12-31'}});
    const prices = (amount:number|null)=>report(dataset([...november,december,
      expense({date:'2024-12-01',card_provider:'PRE',charger_provider:'PRE',charging_type:'AC',amount,energy_kwh:10}),
    ]),'test',null,basis,'2024-12-30').energy;
    const decemberFee = basis==='cash' ? 31 : 30;
    const pending = prices(null);
    const priced = prices(5);
    for (const energy of [pending,priced]) {
      const cez=energy.byCardAndOperator.find(p=>p.operator==='CEZ')!;
      expect(cez.subscriptionCost).toBe(10);
      expect(cez.byType[1].averagePrice).toBe(3);
      expect(energy.byOperator.find(p=>p.provider==='CEZ')?.subscriptionCost).toBe(10);
      expect(energy.byProvider.find(p=>p.provider==='PRE')?.byType[1].averagePrice).toBe(3);
    }
    expect(pending.byCardAndOperator.find(p=>p.operator==='PRE')?.subscriptionCost).toBe(20);
    expect(pending.byCardAndOperator.find(p=>!p.operator)?.unmatchedFee).toBe(decemberFee);
    expect(priced.byCardAndOperator.find(p=>p.operator==='PRE')?.subscriptionCost).toBe(20+decemberFee);
    expect(priced.byCardAndOperator).toHaveLength(2);
  });
  it('uses allocated FX-converted fees, includes unused cards and ignores missing FX',()=>{
    const d=dataset([expense({date:'2024-12-31',card_provider:'Card',charging_type:'AC',amount:10,energy_kwh:20}),sub({amount:1000,currency:'CZK',coverage:{start:'2024-12-31',end:'2025-01-01'}}),sub({card_provider:'Unused'}),sub({card_provider:'Missing FX',currency:'USD'})]);
    const r=report(d,'test',2024,'accrual','2025-01-02');
    expect(r.energy.byProvider.find(p=>p.provider==='Card')?.byType[0].averagePrice).toBe(1.5);
    expect(r.energy.byProvider.find(p=>p.provider==='Unused')).toMatchObject({subscriptionCost:30});
    expect(r.energy.byProvider.find(p=>p.provider==='Unused')?.byType.every(g=>g.averagePrice===null)).toBe(true);
    expect(r.energy.byProvider.some(p=>p.provider==='Missing FX')).toBe(false);
    expect(report(d,'test',2024,'cash','2025-01-02').energy.byProvider.find(p=>p.provider==='Card')?.subscriptionCost).toBe(40);
  });
  it('allows card links only on charging and charging subscriptions, without session fields on fees',()=>{
    expect(eventSchema.safeParse(sub()).success).toBe(true);
    expect(eventSchema.safeParse(sub({category:'subscriptions'})).success).toBe(false);
    expect(eventSchema.safeParse(sub({energy_kwh:20})).success).toBe(false);
    expect(eventSchema.safeParse(sub({amount:null})).success).toBe(false);
  });
});
