import { costPerKm, groupBreakdown } from './accounting/breakdown';
import { fxNotices } from './accounting/fx-notices';
import { availableYears, preliminaryTCO, ratio, report, type Basis, type ReportCurrency } from './accounting/calculate';
import type { Dataset } from './accounting/schema';
const data: Dataset = JSON.parse(document.querySelector('#dataset')!.textContent!);
const $ = <T extends Element = HTMLElement>(q:string) => document.querySelector<T>(q)!;
function moneyFormatter(currency:ReportCurrency) {
  const formats = [0,1,2,3].map(digits=>new Intl.NumberFormat(currency==='CZK'?'cs-CZ':'en-IE',{
    style:'currency',currency,minimumFractionDigits:digits,maximumFractionDigits:digits,
  }));
  return (n:number|null,digits=0)=>n===null?'—':formats[digits].format(n);
}
const number = (n:number|null, digits=0) => n===null?'—':new Intl.NumberFormat('en-IE',{maximumFractionDigits:digits}).format(n);
const escape = (s:string) => s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const title = (s:string) => s.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());
const years = availableYears(data);
for (const y of years) $('#period').insertAdjacentHTML('beforeend',`<option value="${y}">${y}</option>`);
if (!years.length) $('#period').insertAdjacentHTML('beforeend','<option disabled>Annual views appear with dated records</option>');
const priceModes = ['Card','Provider','Both'] as const;
let priceMode:typeof priceModes[number] = 'Provider';

const distanceModes = ['useful','total'] as const;
let distanceMode:typeof distanceModes[number] = 'useful';

function kilometreTable(r:ReturnType<typeof report>,money:ReturnType<typeof moneyFormatter>) {
  const {km,operating,ownership,operatingTotal,netTotal} = costPerKm(r,distanceMode);
  if (km===null || km<=0) return `<p class="muted">Cost per km is unavailable because the selected period has no positive ${distanceMode} distance recorded.</p>`;
  const row = (item:typeof netTotal,style='')=>`<tr class="${style}"><th scope="row">${escape(item.label)}</th>
    <td>${money(item.amount,2)}</td><td>${money(item.perKm,style ? 2 : 3)}</td></tr>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th scope="col">Category</th><th scope="col">Period cost</th><th scope="col">${r.currency} / ${distanceMode} km</th></tr></thead>
    <tbody>${operating.map(item=>row(item)).join('')}${row(operatingTotal,'subtotal')}
      ${ownership.map(item=>row(item)).join('')}</tbody>
    <tfoot>${row(netTotal,'net-total')}</tfoot>
  </table></div>
  <p class="muted">Based on ${number(km,2)} ${distanceMode} km. Net vehicle cost includes purchase and acquisition expenses before sale proceeds and employer reimbursements. Totals use unrounded amounts.</p>`;
}

function chargingPrices(energy:ReturnType<typeof report>['energy'],money:ReturnType<typeof moneyFormatter>) {
  const rows = {Card:energy.byProvider,Provider:energy.byOperator,Both:energy.byCardAndOperator}[priceMode];
  if (!rows.length) return '<p class="muted">No charging sessions recorded for this period.</p>';
  const showUnknown = rows.some(row=>row.byType.some(g=>g.type==='unknown' && g.sessions>0));
  const heading = {Card:'Charging card',Provider:'Charging provider',Both:'Card on provider'}[priceMode];
  const description = priceMode==='Provider'
    ? 'Each provider includes all cards and direct payments. Fees without priced energy cannot be assigned to a provider.'
    : 'Direct payments are listed by provider. Fees without matching priced sessions are shown separately.';
  return `<div class="table-wrap"><table><thead><tr><th scope="col">${heading}</th><th scope="col">AC</th><th scope="col">DC</th>${showUnknown?'<th scope="col">Unspecified type</th>':''}</tr></thead>
    <tbody>${rows.map(row=>{
      const matchedFee = row.subscriptionCost-(row.unmatchedFee ?? 0);
      const note = priceMode==='Provider' || row.kind==='unknown' ? '' : row.kind==='card' ? 'Card / app' : 'Direct payment';
      return `<tr><th scope="row">${escape(row.provider)}${row.operator?' on '+escape(row.operator):''}
        ${note?`<span class="transaction-note">${note}</span>`:''}
        ${matchedFee?`<span class="transaction-note">Subscription after cashback · ${money(matchedFee,2)}</span>`:''}
        ${row.unmatchedFee?`<span class="transaction-note">No matching priced sessions · ${money(row.unmatchedFee,2)}</span>`:''}</th>
        ${row.byType.filter(g=>g.type!=='unknown' || showUnknown).map(group=>`<td>${money(group.averagePrice,3)}${group.sessions?`<span class="transaction-note">${number(group.kwh,2)} kWh · ${group.sessions} session${group.sessions===1?'':'s'}</span>`:''}</td>`).join('')}</tr>`;
    }).join('')}</tbody></table></div>
    <p class="muted">${description} Weighted prices include time fees and cashback. Each subscription follows the selected accounting basis and is split by priced kWh on that card within its coverage dates. Without coverage dates, all priced sessions on the card in this view qualify. Unlinked charging subscriptions enter only the overall average. Sessions follow their charging date. Counts and energy include pending prices. Averages require known cost and kWh. Missing-FX sessions are excluded. — means no priced energy is available.</p>`;
}

function render() {
  const id = $<HTMLSelectElement>('#vehicle').value;
  const period = $<HTMLSelectElement>('#period').value;
  const basis = $<HTMLInputElement>('input[name=basis]:checked').value as Basis;
  const currency = $<HTMLInputElement>('input[name=currency]:checked').value as ReportCurrency;
  const money = moneyFormatter(currency);
  $('#report-currency').textContent = currency;
  $('#dashboard').dataset.currency = currency;
  const r = report(data,id,period==='lifetime'?null:Number(period),basis,undefined,currency);
  const resaleStep = currency==='CZK' ? 2500 : 100;
  const scenarioBase = r.hasSale ? null : preliminaryTCO(data,id,0,basis,r.asOf,currency);
  const d=r.distance, e=r.energy;
  const groups=groupBreakdown(r.breakdown);
  const largestGroup=Math.max(...groups.map(group=>group.total),1);
  const warnings:string[]=[];
  if(!r.hasPurchase) warnings.push('No purchase transaction is recorded. Add an expense with category purchase to the payment year’s event file. Expense totals include known records only.');
  if(!r.v.handover || r.v.initial_state.odometer_km===null) warnings.push('Add the handover date and initial odometer to begin ownership mileage.');
  if(basis==='accrual' && r.hasPurchase && !r.v.handover) warnings.push('Purchase allocation needs a handover date. Until then, the purchase remains in its payment year.');
  if(r.unknownPrices) warnings.push(`${r.unknownPrices} charging record(s) have unknown prices. Financial totals are incomplete.`);
  if(d.total===null) warnings.push('Mileage is unavailable: record exact readings at the period boundaries.');
  if(d.invalid) warnings.push('Non-useful mileage exceeds total mileage. Correct the source data before using per-km costs.');
  if(e.missingEnergy) warnings.push(`${e.missingEnergy} recorded charge(s) have no kWh. Energy totals are partial.`);
  if(e.missingPrices && !r.unknownPrices) warnings.push(`${e.missingPrices} charging session(s) in this period have unknown prices.`);
  const notices = fxNotices(r.fxIssues);
  const fxWarnings = notices.filter(notice=>notice.severity==='warning');
  const fxErrors = notices.filter(notice=>notice.severity==='error');
  const metric=(label:string,value:string,detail:string,accent=false)=>`<article class="metric ${accent?'accent':''}"><p>${label}</p><strong>${value}</strong><small>${detail}</small></article>`;
  const line=(label:string,value:string)=>`<div class="detail-line"><span>${label}</span><b>${value}</b></div>`;
  const empty='<div class="empty"><span>＋</span><h3>Your ledger starts here</h3><p>Add actual entries to <code>data/events/YYYY.yaml</code>.<br/>No example expenses are included in your totals.</p></div>';
  $('#dashboard').innerHTML=`
    <section class="vehicle-strip"><div><span class="pill">${r.hasSale?'SOLD':'OWNERSHIP'}</span><h2>${escape(r.v.manufacturer)} ${escape(r.v.model)}</h2><p>${r.year??'Lifetime'} overview <span>·</span> ${basis==='accrual'?`Accrued through ${r.asOf}`:'Payments by date'}</p></div><div class="vehicle-stats"><span>HANDOVER<strong>${r.v.handover??'Not recorded'}</strong></span><span>MEASURED DISTANCE<strong>${number(d.total)} <small>km</small></strong></span></div></section>
    ${warnings.length?`<details class="notice" open><summary>Data to complete <span>${warnings.length}</span></summary><ul>${warnings.map(w=>`<li>${w}</li>`).join('')}</ul></details>`:''}
    ${fxWarnings.length?`<details class="notice" open><summary>FX warnings · earlier rates used</summary><ul>${fxWarnings.map(issue=>`<li>${escape(issue.message)}</li>`).join('')}</ul></details>`:''}
    ${fxErrors.length?`<section class="notice fx-error" role="alert"><strong>FX errors · totals are incomplete</strong><ul>${fxErrors.map(issue=>`<li>${escape(issue.message)}</li>`).join('')}</ul><p>Add a usable rate in exchange-rates.yaml and rebuild to include these records.</p></section>`:''}
    <section class="metrics" aria-label="Cost summary">
      ${metric('Operating / useful km',money(r.operatingPerUseful,2),'After THG & operating Payback ÷ useful distance',true)}
      ${metric('Operating / total km',money(r.operatingPerTotal,2),'After THG & operating Payback ÷ total distance',true)}
      ${metric('Net cost / useful km',money(ratio(r.netVehicle,d.useful),2),'Net vehicle expenses ÷ useful distance · before sale',true)}
      ${metric('Net cost / total km',money(ratio(r.netVehicle,d.total),2),'Net vehicle expenses ÷ total distance · before sale',true)}
      ${metric(basis==='accrual'?'Gross accrued expenses':'Gross recorded expenses',money(r.gross),'Purchase + acquisition + gross operating')}
      ${metric('Net vehicle expenses',money(r.netVehicle),'After THG & Payback · before sale')}
      ${metric('Personal net expenses',money(r.netPersonal),'After employer reimbursements · before sale')}
      ${metric('Charged energy / 100 km',number(e.per100,1)+' kWh','Recorded charged energy ÷ total distance × 100')}
    </section>
    <section class="two-columns" id="costs"><article class="panel"><div class="section-heading"><div><p class="eyebrow">WHERE IT GOES</p><h2>Cost breakdown</h2></div><span class="tag">${currency}</span></div>
    ${groups.length?`<div class="bars">${groups.map(group=>{
      const bar=`<span class="bar-track"><span style="width:${group.total/largestGroup*100}%"></span></span>`;
      return group.expandable
        ? `<details class="bar-row cost-group"><summary><span class="bar-heading"><span class="group-label">${escape(group.label)}</span><strong>${money(group.total,2)}</strong></span>${bar}</summary><dl>${group.categories.map(item=>`<div><dt>${title(item.category)}</dt><dd>${money(item.amount,2)}</dd></div>`).join('')}</dl></details>`
        : `<div class="bar-row"><div><span>${escape(group.label)}</span><strong>${money(group.total,2)}</strong></div>${bar}</div>`;
    }).join('')}</div>`:empty}
    <div class="panel-foot">${line(basis==='accrual'?'Vehicle purchase · ownership-day share':'Vehicle purchase (in period)',money(r.purchaseInPeriod,2))}${line('Acquisition & Improvements (in period)',money(r.acquisition,2))}${line('Gross operating expenses',money(r.grossOperating,2))}${line('THG income',money(-r.thg,2))}${line('Operating Payback credits',money(-r.operatingPayback,2))}${line('Operating cost after credits',money(r.operating,2))}</div></article>
    <article class="panel"><div class="section-heading"><div><p class="eyebrow">THE FULL PICTURE</p><h2>Income & ownership</h2></div></div>
    ${line('THG income',money(r.thg,2))}${line('Payback credit',money(r.payback,2))}${line('Employer reimbursements',money(r.reimbursements,2))}${line('Sale receipts (in period)',money(r.saleInPeriod,2))}
    <div class="tco-box"><span>Realized lifetime TCO</span><strong>${money(r.realized)}</strong><p>${r.realized!==null?'Gross expenses − THG − Payback − actual sale proceeds. Based on recorded costs.':r.year!==null?'Select Lifetime to view realized TCO.':r.hasSale?'Complete purchase, sale, missing prices and FX rates to calculate realized TCO.':'Available after an actual sale. No depreciation or assumed resale value is included.'}</p>${r.realized!==null?`<small>After employer reimbursements: ${money(r.realizedPersonal,2)} · per useful km: ${money(d.useful&&d.useful>0?r.realized/d.useful:null,2)}</small>`:''}</div>
    ${!r.hasSale?`<details class="simulation"><summary>Explore a preliminary resale scenario</summary><p>Hypothetical lifetime TCO using recorded costs and an assumed sale price. This does not change your accounts or forecast future costs.</p><label for="resale">Assumed resale value <output id="resale-value">${money(0)}</output></label><input id="resale" type="range" min="0" max="${Math.max(resaleStep*1000,(r.purchase??0)*1.2)}" step="${resaleStep}" value="0" ${scenarioBase===null?'disabled':''}/><div class="detail-line"><span>Preliminary TCO</span><b id="preliminary">${money(scenarioBase)}</b></div>${r.purchase===null?'<small>Record the purchase transaction and a usable FX rate to enable this scenario.</small>':''}</details>`:''}</article></section>
    <section class="panel km-costs" id="cost-per-km" aria-labelledby="km-title">
      <div class="section-heading"><div><p class="eyebrow">COST BY CATEGORY</p><h2 id="km-title">Cost per km</h2></div>
        <div class="segmented" role="radiogroup" aria-label="Distance for cost per km">
          ${distanceModes.map(mode=>`<label><input type="radio" name="km-mode" value="${mode}" ${mode===distanceMode?'checked':''}><span>${title(mode)} km</span></label>`).join('')}
        </div>
      </div>
      <div id="km-breakdown">${kilometreTable(r,money)}</div>
    </section>
    <section class="two-columns" id="energy"><article class="panel"><div class="section-heading"><div><p class="eyebrow">DISTANCE THAT COUNTS</p><h2>Mileage</h2></div></div><div class="distance-hero">${number(d.useful)} <span>useful km</span></div>${line('Total measured distance',number(d.total)+' km')}${line('Collection, inspection & service',number(d.excluded)+' km')}${line('Operating / total km',money(r.operatingPerTotal,2))}${line('Operating / useful km',money(r.operatingPerUseful,2))}${line('Operating after reimbursement / useful km',money(r.netOperatingPerUseful,2))}<p class="muted">Reading window: ${d.start??'not recorded'} → ${d.end??'not recorded'}. No trip attribution or estimated odometer readings. Costs cover the selected reporting period; read per-km figures alongside this mileage window.</p></article>
    <article class="panel"><div class="section-heading"><div><p class="eyebrow">ENERGY, WITHOUT GUESSWORK</p><h2>Charging</h2></div><span class="tag">${e.sessions?`${e.sessions-e.missingEnergy}/${e.sessions} with kWh`:'Awaiting data'}</span></div><div class="distance-hero">${number(e.kwh,2)} <span>recorded kWh</span></div>${line('Average price after cashback',money(e.averagePrice,3)+'/kWh')}${e.byType.filter(group=>group.type !== 'unknown' || group.sessions > 0).map(group=>line(group.type === 'unknown'?'Unspecified charging type':`${group.type} charging`,`${number(group.kwh,2)} kWh · ${money(group.averagePrice,3)}/kWh`)).join('')}${line('Charged energy / 100 total km',number(e.per100,1)+' kWh')}${line('Total km / charged kWh',number(e.kmPerKwh,2)+' km/kWh')}${line('Opening / closing battery inventory',number(e.opening,1)+' / '+number(e.closing,1)+' kWh')}${line('Inventory-adjusted lifetime energy',number(e.adjusted,1)+' kWh')}${line('Adjusted lifetime energy / 100 km',number(e.adjustedPer100,1)+' kWh')}
    <p class="muted">${e.sessions?`Measurement: ${e.measurements.join(', ')||'unknown'}. `:''}${e.excludedCharging?`${e.excludedCharging} charge(s) excluded from all energy calculations because FX is unavailable. `:''}The overall average includes charging subscriptions after cashback, allocated using the selected cash/accrual view. AC/DC rows exclude subscriptions and show recorded energy and session price per kWh after cashback, using only sessions with both known price and energy for each average (including free charges). Session costs deduct only the matched sessions’ cashback (currently Payback at €0.01 per point). Energy uses charging date (payment date if omitted), independently of accrual. Charger-side readings include losses; mixed or unknown sources are not exact battery consumption. Coverage of unrecorded sessions is unverified. SoC inventory has no monetary value.</p></article></section>
    <section class="panel provider-prices" aria-labelledby="provider-prices-title"><div class="section-heading"><div><p class="eyebrow">COMPARE YOUR CHARGING</p><h2 id="provider-prices-title">Price by charging card or vendor</h2></div><span class="tag">${currency}/kWh · after cashback</span></div>
    <div class="segmented" role="radiogroup" aria-label="Group charging prices by">
      ${priceModes.map(mode=>`<label><input type="radio" name="price-mode" value="${mode}" ${mode===priceMode?'checked':''}><span>${mode}</span></label>`).join('')}
    </div>
    <div id="charging-prices">${chargingPrices(e,money)}</div></section>
    <section class="panel" id="records"><div class="section-heading"><div><p class="eyebrow">THE SOURCE OF EVERY NUMBER</p><h2>Financial records</h2></div><span class="tag">${r.ledger.length} entries</span></div>${r.ledger.length?`<div class="table-wrap"><table><thead><tr><th>Payment / pending date</th><th>Category</th><th>Original amount</th><th>${currency} converted</th><th>In this view</th></tr></thead><tbody>${r.ledger.map(l=>`<tr><td>${l.date}${l.coverage?`<span class="transaction-note">Coverage: ${escape(l.coverage.start)} → ${escape(l.coverage.end)}</span>`:''}</td><td>${title(l.label)}${l.cardProvider?`<span class="transaction-note">Card: ${escape(l.cardProvider)}</span>`:''}${l.session?`<span class="transaction-note">Charged ${l.session.date}${l.session.energy_kwh !== undefined?` · ${number(l.session.energy_kwh,2)} kWh`:""}${l.session.charging_type?` · ${escape(l.session.charging_type)}`:""}${l.session.card_provider?` · Card: ${escape(l.session.card_provider)}`:""}${l.session.charger_provider?` · Charger: ${escape(l.session.charger_provider)}`:""}${l.session.duration_minutes !== undefined?` · ${number(l.session.duration_minutes,2)} min`:""}${l.session.billable_minutes !== undefined?` · Billable time: ${number(l.session.billable_minutes,2)} min`:""}${l.session.time_fee !== undefined?` · Time fee (included): ${number(l.session.time_fee,2)} ${escape(l.currency)}`:""}</span>`:""}${l.paybackPoints !== undefined?`<span class="transaction-note">Payback: ${number(l.paybackPoints)} points · credit in this view: ${money(l.credit ?? null,2)}</span>`:""}${l.note?`<span class="transaction-note">${escape(l.note)}</span>`:''}</td><td>${l.original === null?"Pending":number(l.original,2)+" "+l.currency}</td><td>${money(l.converted,2)}</td><td>${money(l.allocated,2)}</td></tr>`).join('')}</tbody></table></div>`:empty}<p class="muted">${basis==='accrual'?`The purchase price is spread across elapsed ownership days from handover through today (or sale), so past annual allocations change as ownership continues. Lifetime retains the full purchase price. Coverage-based amounts in this view include only days through ${r.asOf}, including today. Unused coverage is excluded on the assumption it is refundable; original and converted amounts show the full payment. `:''}Purchase and sale are included in these transactions. Pending charging costs are unknown, never free; their dates are provisional until payment. Missing ${currency} amounts appear as —. FX notices above list the affected currencies and payment months.</p></section>
    <details class="panel lifecycle"><summary>Vehicle dates & baseline</summary><div class="lifecycle-grid">${line('First registration',r.v.first_registration??'Not recorded')}${line('Registered to you',r.v.registration??'Not recorded')}${line('Handover',r.v.handover??'Not recorded')}${line('Purchase date',r.purchasedOn??'Not recorded')}${line('Initial odometer',number(r.v.initial_state.odometer_km)+' km')}${line('Initial battery SoC',number(r.v.initial_state.soc_percent)+'%')}${line('Usable battery capacity',number(r.v.battery?.usable_capacity_kwh??null,1)+' kWh')}${line('Sale date',r.soldOn??'Not sold')}</div></details>`;
  const slider=$<HTMLInputElement>('#resale');
  document.querySelectorAll<HTMLInputElement>('input[name=km-mode]').forEach(input=>input.addEventListener('change',()=>{
    distanceMode = input.value as typeof distanceModes[number];
    $('#km-breakdown').innerHTML = kilometreTable(r,money);
  }));
  document.querySelectorAll<HTMLInputElement>('input[name=price-mode]').forEach(input=>input.addEventListener('change',()=>{
    priceMode = input.value as typeof priceModes[number];
    $('#charging-prices').innerHTML = chargingPrices(e,money);
  }));
  slider?.addEventListener('input',()=>{ $('#resale-value').textContent=money(Number(slider.value)); $('#preliminary').textContent=money(scenarioBase===null ? null : scenarioBase-Number(slider.value)); });
}
$('#vehicle').addEventListener('change',render);
$('#period').addEventListener('change',render);
document.querySelectorAll('input[name=basis], input[name=currency]').forEach(input=>input.addEventListener('change',render));
render();
