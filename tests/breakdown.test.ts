import { expect, it } from 'vitest';
import { costPerKm, groupBreakdown } from '../src/accounting/breakdown';

it('groups the requested categories without duplicating costs or including purchase in acquisition',()=>{
  const source={purchase:30000,accessories:1000,acquisition:100,registration:50,charging:80,charging_subscriptions:20,insurance:500};
  const groups=groupBreakdown(source);
  expect(groups.map(g=>[g.label,g.total])).toEqual([['Purchase',30000],['Acquisition & Improvements',1150],['Insurance',500],['Charging & subscriptions',100]]);
  expect(groups[1].categories).toEqual([{category:'accessories',amount:1000},{category:'acquisition',amount:100},{category:'registration',amount:50}]);
  expect(groups.reduce((sum,g)=>sum+g.total,0)).toBe(Object.values(source).reduce((sum,n)=>sum+n,0));
  expect(groups[0].expandable).toBe(false);
  expect(groups[1].expandable).toBe(true);
  expect(groups[3].categories).toHaveLength(2);
});
it('supports empty reports, a single recorded member and free charging',()=>{
  expect(groupBreakdown({})).toEqual([]);
  expect(groupBreakdown({charging_subscriptions:20,charging:0})[0]).toMatchObject({label:'Charging & subscriptions',total:20,expandable:true});
  expect(groupBreakdown({acquisition:5})[0]).toMatchObject({label:'Acquisition & Improvements',total:5,expandable:true,categories:[{category:'acquisition',amount:5}]});
});
it('keeps general subscriptions separate from charging costs',()=>{
  expect(groupBreakdown({charging:80,charging_subscriptions:20,subscriptions:50}).map(g=>[g.label,g.total])).toEqual([['Charging & subscriptions',100],['Subscriptions',50]]);
});

const kmReport = {
  breakdown:{purchase:1000,registration:45,charging:80,charging_subscriptions:20,insurance:50},
  distance:{total:200,useful:100,excluded:100,start:'2024-01-01',end:'2024-12-31',invalid:false},
  thg:15,payback:15,operatingPayback:10,operating:125,netVehicle:1165,
};
it.each(['useful','total'] as const)('reconciles expenses and credits per %s km',mode=>{
  const {operating,ownership,operatingTotal,netTotal}=costPerKm(kmReport,mode);
  const km=kmReport.distance[mode];
  expect(operating.map(item=>item.label)).toEqual(['Charging','Insurance','Charging subscriptions','THG income','Operating Payback']);
  expect(ownership.map(item=>item.amount)).toEqual([1000,45,-5]);
  expect(operatingTotal.perKm).toBe(125/km);
  expect(netTotal.perKm).toBe(1165/km);
  expect(operating.reduce((sum,item)=>sum+item.perKm!,0)).toBeCloseTo(operatingTotal.perKm!);
  expect([...operating,...ownership].reduce((sum,item)=>sum+item.perKm!,0)).toBeCloseTo(netTotal.perKm!);
});
it.each([null,0])('does not calculate a rate for %s useful km',useful=>{
  const r={...kmReport,distance:{...kmReport.distance,useful}};
  expect(costPerKm(r,'useful').netTotal.perKm).toBeNull();
  expect(costPerKm(r,'total').netTotal.perKm).toBe(1165/200);
});
