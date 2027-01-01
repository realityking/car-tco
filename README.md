# Car TCO

A static Astro + TypeScript dashboard for actual car ownership costs. YAML is the only source of truth. No database, backend, authentication, runtime API calls, or transaction IDs to maintain. Multiple vehicles share annual event files. The Q6 starts with unknown lifecycle values and **no invented expenses**.

## Run

Requires Node.js 22.23.4+, 24+, or 26+ and npm (verified with Node 26.10.0).

```sh
npm install
npm run dev
npm test
npm run build
npm run preview
```

`astro dev stop` stops the local development server when using Astro’s daemon mode.

`npm run build` type-checks the application, validates all YAML and the format of supplied FX rates, then produces a static `dist/`. Serve that folder with any static host. `npm ci` uses the committed lockfile for subsequent installs. The dashboard recalculates in the browser when you change vehicle, period, basis, currency or the resale slider. Edit YAML and rebuild to update a deployed copy. Financial data is embedded in the static output; use a private hosting location if needed.

## Files and entry workflow

- `data/vehicles.yaml`: vehicle identifiers, lifecycle dates, initial readings and optional closing readings. Purchase and sale belong in annual event files.
- `data/events/YYYY.yaml`: one file per event/payment calendar year, containing an `events` list. Multiple cars use the same annual file; every entry requires `vehicle`.
- `data/exchange-rates.yaml`: monthly rates for automatic currency conversion.
- `src/accounting/`: pure calculations, validation and future import interface, with no filesystem or network calls.
- `src/data/load.ts`: build-time YAML loading and cross-file validation.
- `examples/`: isolated, explicitly synthetic examples, never loaded into the real dashboard.
- `tests/`: synthetic fixtures and accounting tests.

Start by filling in the vehicle's known facts; leave unknown values `null`. Add actual financial events and odometer measurements. For a second car, add another vehicle with a unique ID and reference it in its events. Record the purchase once as an expense with category `purchase` in the payment year’s event file. Record the sale once as income with category `sale` in the receipt year’s event file.

## Vehicle lifecycle

`first_registration` is the first registration anywhere; `registration` is registration to you; `handover` is physical delivery and the start of measured ownership mileage.

`initial_state.odometer_km` and `soc_percent` describe handover. `battery.usable_capacity_kwh` is optional and must be actual known usable capacity. After sale, optional `closing_state` records `odometer_km` and `soc_percent` at the end of ownership. Unknown readings can remain null. A closing state requires a sale transaction, whose `sale_date` (or receipt `date`) determines the mileage boundary. Dates use YYYY-MM-DD; amounts are nonnegative. Without a purchase transaction, the purchase price remains unknown, not zero. The example vehicle shows the full schema.

## Purchase transaction

No transaction IDs are needed.

Store the full actual purchase once in `data/events/YYYY.yaml`, using the payment year:

```yaml
# Schema example: replace placeholders with actual values before use.
events:
  - vehicle: your-vehicle-id
    date: YYYY-MM-DD # payment date
    type: expense
    category: purchase
    amount: ACTUAL_PRICE
    currency: EUR
    # purchase_date: YYYY-MM-DD # optional contract date if different
```

The purchase appears in the financial ledger and category breakdown and contributes exactly once to gross/net expenses and TCO. It is excluded from operating costs and energy metrics. Payment date determines the cash year and FX month; annual accrual spreads the full purchase price across elapsed ownership days from handover through today (both inclusive), capped at the sale date. Each year receives its fraction of those days, so prior-year allocations decrease as ownership continues. Lifetime retains the full purchase price. Missing handover falls back to the payment year with a dashboard warning; optional `purchase_date` is informational. The MVP accepts at most one full-price purchase per vehicle and rejects duplicate purchases, coverage periods and missing amounts. Partial purchase payments are not yet modeled.


## Sale transaction

Store the full actual proceeds once in `data/events/YYYY.yaml`, using the receipt year:

```yaml
# Schema example: replace placeholders with actual values before use.
events:
  - vehicle: your-vehicle-id
    date: YYYY-MM-DD # payment received
    type: income
    category: sale
    amount: ACTUAL_PROCEEDS
    currency: EUR
    # sale_date: YYYY-MM-DD # ownership end date, if different from receipt date
```

The sale appears in the transaction list. Its receipt date controls annual cash/accrual reporting and FX conversion; `sale_date` controls the sold status and closing mileage boundary and defaults to receipt date. A sale is separate from THG income and employer reimbursements, is excluded from operating costs/km, and is subtracted exactly once in realized lifetime TCO. The resale slider is hidden once a sale is recorded. At most one full-proceeds sale per vehicle is accepted; coverage periods, partial proceeds and unknown sale amounts are not supported. Closing readings are optional for financial TCO, but required for complete mileage and battery inventory metrics. See `examples/2025.yaml` and `examples/vehicles.yaml` for a complete synthetic example.

## Financial events

For expenses use `type: expense`, a fixed `category`, `amount`, `currency`, and `date` (payment date). Optional `note` is displayed beneath the category in the transaction overview; it does not affect calculations. All expense categories are validated:

| Group | Categories |
| --- | --- |
| Purchase | `purchase` |
| Acquisition & Improvements | `registration`, `acquisition`, `accessories` |
| Operating | `charging`, `fuel`, `insurance`, `vehicle_tax`, `maintenance`, `repairs`, `inspection`, `tyres`, `parking`, `tolls`, `cleaning`, `charging_subscriptions`, `subscriptions` |

`acquisition` covers incidental costs of acquiring the vehicle, such as collection travel or purchase-related fees; the vehicle price itself belongs in `purchase`. Accessories remain a separate category in the breakdown and count toward acquisition costs and TCO, even when bought after handover. Acquisition & Improvements are excluded from operating costs/km. `registration` means initial acquisition registration costs. Put recurring vehicle tax in `vehicle_tax`. Gross amounts should include taxes you actually paid. The MVP does not model refundable deposits, financing principal/interest, refunds or partial purchase payments; do not force those into unrelated categories.

Income uses `type: income` with `category: sale` (vehicle proceeds), `thg` (vehicle-related), or `employer_reimbursement` (personal offset, always shown separately). No trip-level reimbursement attribution is needed.

Optional `coverage: { start: YYYY-MM-DD, end: YYYY-MM-DD }` allocates an expense or income evenly over **inclusive calendar days**. Accrual reports count only coverage days through today (including today, using the browser’s local date). Annual reports also limit those days to the selected calendar year; Lifetime uses all elapsed coverage days. The denominator remains the full coverage period, including leap days. Coverage that has not started accrues zero; completed coverage accrues in full. This applies to covered expenses and income. Unused coverage is excluded on the assumption it is refundable, without creating an actual refund transaction. Cash reports still count the full amount by payment date. Without coverage, both use payment date. The ledger retains full original/converted amounts alongside the accrued amount in this view, including zero for future coverage. Cost breakdowns, per-km costs and TCO use the selected basis; the resale scenario uses Lifetime with that same basis. Accrual amounts update on dashboard render. Purchase uses the ownership-day allocation described above in annual accrual views; this is retrospective cost allocation, not a resale estimate or depreciation schedule. Sale receipts still follow their receipt date, and realized lifetime TCO still subtracts actual proceeds once. Coverage is not allowed on purchase or sale transactions.

### FX

The **Currency** toggle selects EUR (default) or CZK for the entire report, including charging prices and the resale scenario. The ledger keeps each original payment alongside its converted value. Each transaction is converted before allocation using its payment month. CZK payments stay at face value in CZK reports. Other currencies convert through EUR. Payback credits are denominated in EUR and use the same payment month for conversion to CZK.

Rates are **foreign currency units per 1 EUR**. An amount of 250 CZK with rate 25 becomes EUR 10. Use the event's **payment month**, even if its coverage belongs to another year. Purchase and sale use their transaction’s `date` (payment or receipt date). EUR is implicitly 1; a zero-priced charge needs no exchange rate. If the payment month has no rate for the currency, the latest earlier available month is used and the dashboard shows one notice per currency listing affected payment months and the earlier rate month used for each. Fallback warnings are suppressed for the ongoing calendar month (using the browser’s local date), since its final rate may not yet be available; they appear once that month ends on the next dashboard render. Errors for conversions with no usable rate remain visible, including in the ongoing month. Future rates are never used. If no usable rate exists, the build still succeeds: the transaction remains visible, a currency-level error lists the affected months, and the transaction is excluded from all calculations, including charging energy and price/kWh metrics. Expense and income totals then describe only included records. Realized and preliminary TCO are withheld while any required FX rate is unavailable. Missing FX is distinct from an unknown charging price. Adding the monthly rate and rebuilding automatically replaces the fallback or restores excluded transactions. Currency codes must be uppercase three-letter codes.

Maintain monthly source rates, not converted transaction amounts. Select a consistent monthly rate source/convention and document it in YAML comments. There is no automatic exchange-rate download in the MVP. Calculations preserve precision until display rounding to avoid cumulative rounding drift.

## Reports and definitions

The cost breakdown groups accessories, acquisition and registration under **Acquisition & Improvements**, and charging plus charging subscriptions under **Charging & subscriptions**. Select either group’s name to expand it to see its individual categories and amounts. This presentation grouping does not change accounting or charging-session metrics.

The **Cost per km** section divides each expense and credit by **Useful km** (default) or **Total km**. The operating subtotal excludes purchase and acquisition expenses and their credits. The net vehicle total includes them. Both use the selected period, currency and accounting basis. Rates are unavailable for missing or zero distance.

- **Gross recorded expenses** = purchase in period + acquisition fees + gross operating expenses.
- **Net vehicle expenses** = gross − THG income − Payback credit, before sale.
- **Personal net expenses** = net vehicle expenses − employer reimbursements, before sale.
- **Realized lifetime TCO** = actual purchase + acquisition + gross operating expenses − THG − Payback credit − actual sale proceeds. Available only in Lifetime after sale with known purchase/sale prices and no recorded unknown charging prices or missing usable FX rates. A separate figure includes employer reimbursements.
- Operating costs = gross operating expenses − THG income − Payback credits attached to operating expenses. Both operating cost/km figures use this amount. Purchase and acquisition expenses, and their Payback credits, are excluded from operating costs. The separate personal operating rate additionally subtracts employer reimbursements. Credits are deducted only once in net vehicle/personal totals and TCO; gross expenses and category breakdowns retain the full expense amounts. Operating costs can be negative when credits exceed recorded expenses.
- The optional resale slider estimates lifetime TCO using recorded-to-date costs and an assumed resale value. It is clearly hypothetical, does not write YAML or change actual totals, and does not forecast future operating costs. It is disabled without a known purchase price or with unknown charging prices or missing usable FX rates.

Totals are always based on recorded entries. The application cannot certify that every receipt, charge or reimbursement has been entered. Zero means no known amount in the selected view; missing prices and readings are explicitly marked. Annual views appear from dated source records and coverage periods, not the machine's current date.

## Mileage

Use `type: odometer` with `date` and `odometer_km`. Use `type: non_useful_mileage`, `reason: collection | inspection | service`, and `km` for distance that does not provide useful transport. Costs are not assigned to individual journeys.

Total km = closing − opening odometer. Useful km = total − non-useful km. Lifecycle handover/sale readings are included automatically. For annual reports record the odometer at the **end of December 31**. This reading closes the year and opens the next, so driving on January 1 belongs to the new year. If December 31 is missing, the January 1 reading serves as the shared boundary. For the first/last ownership year the handover/sale is the boundary. An ongoing period uses the latest available reading, and the UI shows its measurement window. There is no interpolation. If a boundary is missing, per-km metrics remain unavailable. Update readings through the costs' reporting horizon for meaningful comparisons. A zero denominator gives no ratio; excessive excluded mileage is flagged. Different odometer readings on the same day fail validation with the date and both values in the error. Keep one reading for that date or correct a misplaced date. Identical duplicates are allowed, as is a higher reading after the initial handover reading on the handover day. Decreasing readings across dates also fail with both dates and values.

## Charging and energy

Use `category: charging_subscriptions` for charging-card membership or monthly tariff fees. These count toward operating costs and TCO, but are not charging sessions, require no kWh, and are included in the overall average price/kWh after cashback. Subscription costs and their cashback follow the selected cash/accrual period, coverage allocation and payment-month FX conversion; missing-FX subscriptions remain excluded with the usual warning. AC/DC session averages exclude subscriptions. Use `category: charging` for actual charging sessions. Add a coverage period to subscription fees when its dates are known.

Charging expenses optionally include `energy_kwh`, `duration_minutes` (nonnegative minutes; fractions allowed), `measurement: charger | battery | unknown`, and `occurred_on` (session date). Financial allocation uses payment/coverage; energy aggregation uses session date, falling back to payment date. Record free charging with `amount: 0`. `amount: null` is permitted only for charging and means **unknown price**, never free. Such entries contribute known energy but are flagged as missing financial costs.

Link a charging subscription with `card_provider`, using exactly the same name as its charging sessions. Use `category: subscriptions` for other plans, such as a maintenance subscription; these count toward operating costs and TCO and appear separately in the breakdown. Existing charging membership records using `subscriptions` must be changed to `charging_subscriptions` (the recorded PRE monthly fee has been migrated).

```yaml
- vehicle: example-car
  date: 2026-12-07
  type: expense
  category: charging_subscriptions
  card_provider: PRE
  amount: 300
  currency: CZK
  coverage:
    start: 2026-11-01
    end: 2026-11-30
```

### Record now, complete after the monthly bill

Use one entry per charge with `amount: null` until its cost is known. For example (illustrative values only):

```yaml
- vehicle: example-car # replace with your vehicle ID
  date: 2026-11-17 # provisional session date until payment is known
  occurred_on: 2026-11-17 # keep this actual charging date
  type: expense
  category: charging
  amount: null # pending bill, not free
  currency: EUR # use the billing currency
  energy_kwh: 23.47
  duration_minutes: 42.5 # optional; 42 minutes 30 seconds
  card_provider: Example Mobility # optional; card/app provider billing you
  charger_provider: Example Charging # optional; actual charger operator
  charging_type: DC # optional; AC or DC
  measurement: charger # or battery / unknown, according to the reading
```

YAML numbers use a decimal point: enter `23.47` for a reading of 23,47 kWh. Energy is stored without rounding; the dashboard shows recorded kWh to two decimal places. Omit `duration_minutes` if unknown. Optional `card_provider` and `charger_provider` distinguish the card/app provider from the actual charger operator; they can be the same company. `charging_type` accepts `AC` or `DC`. Omit any unknown field (and the card provider for direct payment without a card/app provider). These fields are supported only on charging records and are preserved by the import interface. Providers, charging type and duration are shown with the session in the financial records and does not affect costs or energy calculations.

Charging records also support optional `time_fee` and `billable_minutes` fields for time charged after the free allowance. `time_fee` is the invoiced fee in the record’s `currency`, **already included in `amount`**, not an additional expense. `billable_minutes` is the invoiced paid time, separate from `duration_minutes`; it need not match charging duration. Both accept nonnegative numbers (including fractions). Omit unknown values; use zero for a confirmed zero fee or zero billed minutes. A known time fee cannot exceed a known total amount. You can record either field independently, including while the total price is pending. Billable minutes are preserved by the session import interface; enter monetary fees on the expense in its billing currency.

For example, an illustrative invoice with 150 CZK of electricity and 20 CZK for 10 paid minutes becomes:

```yaml
  amount: 170 # total session cost, including the time fee
  currency: CZK
  time_fee: 20
  billable_minutes: 10
```

The ledger shows the time fee in the original currency and the billable minutes. TCO and effective price/kWh still use the full `amount`, so the fee counts exactly once. These optional details do not change existing calculations.

When the bill arrives, update each existing entry's `amount` with that session's actual cost and `date` with the payment date. Preserve `occurred_on`, kWh and duration. If payment falls in another year, move the entry to that year's file. Do not add the full invoice again as another charging expense, which would double-count costs and sessions. Record any separate charging membership fee as `charging_subscriptions`. Until costs are filled in, energy still counts, average price/kWh uses only priced sessions, and financial totals are flagged as incomplete. If the bill provides only a combined amount, keep the session costs pending until you can reconcile them; do not invent per-session prices.

The **Price by charging card or vendor** tile compares weighted prices after cashback. **Provider** (default) combines all payment methods by `charger_provider`. **Card** groups by `card_provider` and lists direct payments separately by operator. **Both** splits each card by operator, so Audi on CEZ and Audi on Ionity appear separately. Each linked fee is split across priced kWh on the same card within its inclusive coverage dates, using the charging date (`occurred_on` or `date`). Without coverage dates, all priced sessions on that card in the selected report qualify. Fees with no matching priced kWh appear separately in Card and Both and remain in the overall charging cost. They do not affect any card or provider price until matching sessions are priced. Each row splits AC and DC, with an unspecified-type column when needed; missing providers get an explicit unspecified row. These prices include time fees and linked charging subscriptions after cashback. Subscription costs follow the selected cash/accrual allocation and are spread across the card’s AC/DC/unspecified types in proportion to priced kWh. Fees never spill over to another card or a direct-operator row with the same name. Cards with fees but no priced energy remain visible with unavailable averages. Unlinked charging subscriptions enter only the overall average; other subscriptions never enter charging averages. Energy and session counts include pending prices, while averages use only sessions with known cost and kWh; missing-FX sessions are excluded. Rows follow session dates and the selected vehicle/year.

Energy completeness shows how many **recorded** sessions have kWh; it cannot establish coverage of absent sessions. Average price/kWh uses only records with both a known price and kWh, including free energy. The Charging panel also splits recorded kWh and weighted session average price per kWh after cashback into AC and DC rows, with an unspecified-type row when needed. The overall average divides matched sessions’ total billed cost minus their cashback, plus allocated subscription costs minus subscription cashback, by the matched sessions’ total kWh. AC/DC averages use only matched session costs and cashback, without assigning subscriptions to a charging type. Cashback currently comes from Payback credits (€0.01 per point). With no matched kWh, averages remain unavailable. Credits on sessions with unknown cost or missing energy do not enter these averages. Unknown-price energy counts toward the energy split but not price averages; missing-FX sessions remain excluded. Energy/100 km and km/kWh use total distance and all recorded kWh, and are labeled as charging-based metrics. Partial energy records are flagged.

After sale, lifetime inventory-adjusted energy = recorded charged energy + usable capacity × opening SoC − usable capacity × closing SoC. Both SoCs and capacity must be known, all recorded charges must have kWh, and the result must be nonnegative. Annual inventory adjustment is not calculated without annual SoC boundaries. Opening/closing battery energy never creates a financial transaction: it is already included in the actual purchase/sale. Charger-side data includes charging losses; mixed measurement sources cannot be presented as precise battery consumption.

## Future Audi imports

`src/accounting/imports.ts` defines a validated normalized session interface, conservative reconciliation and an unknown-cost event converter. A future parser can translate real Audi exports into this interface while retaining source, external source-record key, date, kWh and measurement type. Source-record keys come from the importer, not from the user. Exact source links can match; same-day candidates always require review, avoiding automatic merges and double counting. Repeated source records are flagged. Unmatched sessions can become charging records with a null price, then be completed from invoices. Do not add both the imported session and an existing expense for the same charge.

No Audi API connector or format-specific importer is included: a real export is needed to implement and verify the parser. No login credentials are needed by the dashboard.

## Verification

`npm test` covers FX, leap-year coverage allocation, payment timing, multi-vehicle isolation, mileage boundaries and denominators, free and unknown-price charging, battery inventory, realized versus hypothetical TCO, schema rejection and import reconciliation. `npm run build` includes Astro/TypeScript checks and source-data validation. The project uses Astro's [static output](https://docs.astro.build/en/reference/configuration-reference/) and [bundled TypeScript browser scripts](https://docs.astro.build/en/guides/client-side-scripts/); no UI framework is needed.


## Payback points

Add optional `payback_points: 100` directly to an expense for 100 confirmed points (€1 credit). Use a nonnegative whole number; omit the field when no points are recorded. Keep `amount` as the full billed expense. Under the chosen valuation, each point is worth €0.01 regardless of the expense currency. Record confirmed points only; do not count redemption again.

Credits on operating expenses reduce operating costs and both operating cost/km figures. All credits reduce net vehicle/personal costs and TCO once, while gross expenses and category breakdowns remain unchanged. Charging price/kWh averages deduct the matched sessions’ credits. Credits follow the attached expense’s allocation in cash and accrual views (including coverage and purchase ownership-day allocation). The ledger shows the recorded points and the credit allocated to the selected view. Known points on a pending charge count, but its unknown price still flags financial totals as incomplete. When an expense is excluded for missing FX, its credit is also excluded until conversion is possible. This is effective cashback tracking, not a separate cash receipt or points balance.
