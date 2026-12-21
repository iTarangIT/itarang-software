# Business brief

Source: the Trontek partnership brief addressed to Kartik, plus
`Trontek-partner-module-flow.html` (a reuse-versus-build flow). Added to this skill on 2026-12-21.

## Workflow

1. A Trontek executive starts dealer onboarding on a market visit by sharing a personal link or code.
2. The dealer submits documents through the existing WhatsApp tool.
3. iTarang inside sales handles documentation, verification and onboarding.
4. The dealer is tagged to the executive and, through them, the manager.
5. All later financing from that dealer shows against that manager and team.

Example hierarchy: Hansen D'Souza -> Sales Executives 1, 2, 3. Negi -> Sales Executives 4, 5, 6.

## Master data to collect (Excel template, one sheet each)

**Managers:** full name, employee ID, designation, official email ID, mobile number,
assigned states and territories, base location.

**Sales Executives:** full name, employee ID, mobile number, assigned territory, districts
and cities, reporting manager, associated distributors (where applicable).

**Dealers:** dealership name, proprietor name, mobile number, location and PIN code,
associated distributor, mapped sales executive, existing iTarang dealer code (if applicable).

Template advice: link sheets by **employee ID**, not name, since names repeat and get
misspelt. Store mobile, PIN and employee ID as text so Excel keeps leading zeros. Include an
instructions sheet and mark required columns. Use fictional sample rows that the import ignores.

## Dashboard

One row per manager, expandable to executives, then dealers, then files.

| Column | Meaning in the brief |
|---|---|
| Manager Name | Reporting manager |
| Territory | Assigned geography |
| Team Size | Number of mapped executives |
| Dealers Referred | Total dealer leads generated |
| Dealers Onboarded | Successfully onboarded dealers |
| Onboarding Pending | Dealers under onboarding |
| Dealers Activated | Dealers submitting at least one valid file |
| Files Submitted | Total financing applications |
| Files Approved | Approved applications |
| Files Disbursed | Successfully financed applications |
| Disbursement Value | Total financed amount |
| Incentive Earned | Amazon voucher entitlement |
| Incentive Released | Vouchers distributed |
| Incentive Pending | Outstanding entitlement (earned minus released) |

Filters: date, manager, executive, territory. Excel export must match the filtered screen.

## Incentives

- Amazon voucher programme for the Trontek sales team. Slabs will be sent separately.
- Executive-wise ledger that rolls up to the manager's dashboard.
- First release: vouchers sent by hand; calculation and payout status kept in the CRM.

## Deliverables

1. Master-data collection template.
2. Manager credentials and role-based access.
3. Executive and territory mapping.
4. Integration with the existing WhatsApp onboarding.
5. Manager dashboard with executive and dealer drill-down.
6. Incentive calculation and tracking.
7. A list of any further data needs or technical dependencies.
