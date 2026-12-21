---
name: trontek-partner
description: Business rules, data model, access rules, metrics and build order for the Trontek partner module in the iTarang CRM. Use whenever work touches Trontek as a sales partner - Trontek manager or management logins, tagging dealers to Trontek sales executives, referral codes / WhatsApp links / QR (e.g. TRN-HD01), the Trontek dashboard, Amazon voucher incentives, the Trontek master-data Excel template or bulk upload, or the iTarang/Trontek company choice in dealer onboarding - even if the user only says "the partner dashboard", "manager wise dealers" or "executive code". Not for Trontek as a battery vendor, expense or lost-to-competitor label.
---

# Trontek partner module

Trontek's field sales team brings dealers into the CRM and earns Amazon vouchers for it.
Trontek's own sales managers verify those dealers, using iTarang's process. The module
answers one question reliably: **which Trontek executive, and so which manager, gets credit
for this dealer and every financing file that follows?** The iTarang flow must not change.

Attribution chain: Trontek -> Manager -> Sales Executive -> Dealer -> Financing files.

## Read next

- `references/requirements.md` - the business brief in full: master-data columns,
  dashboard columns, incentives, deliverables. Read before building any of those.
- `references/crm-map.md` - what already exists in this codebase, where to hook in, and
  traps. Read before writing code; re-check the names, since code moves.

## Settled (brief, then the user's decisions of 21 Dec 2026, which win)

1. **Logins are for Trontek managers and management only.** Executives are records under a
   manager; the database refuses to give one a login.
2. **A manager sees only their own team; management sees every manager.**
3. **The Trontek sales manager verifies and approves their own team's dealers**, with the same
   screens and steps as iTarang's verification. iTarang dealers stay with iTarang.
4. **Dealers onboard through the existing WhatsApp tool and web wizard**, not a second flow.
   Web step 1 asks iTarang or Trontek, with iTarang preselected.
5. **Each executive has a unique code and personal links** that set the chain.
6. **Inside sales can assign or correct the mapping**, with a reason.
7. **A dealer already with iTarang may also join Trontek**, as a separate account with a
   different login ID. A file belongs to the company of the account that created it.
8. **Trontek has its own lenders.** Neither company's dealers see the other's lenders.
9. **Disbursement Value** is the CRM's existing `COALESCE(disbursement_amount, loan_amount)`.
10. **Dealer and customer mobiles are shown in full** to Trontek managers.
11. **Vouchers are sent by hand at first**; the CRM calculates entitlement and tracks payout.
12. **Customer KYC of a Trontek dealer's customer goes to that dealer's Trontek manager and to
    management**, who review it with iTarang's screens at `/trontek/customer-kyc`. Loan steps after
    KYC stay with iTarang.
13. **A Trontek manager gives an executive WhatsApp access by phone number** (no login). They get
    iTarang's salesperson menu, limited to Trontek: onboard dealers, and do customer KYC for
    their own approved dealers, or any other approved Trontek dealer by mobile ("Other dealer"; the
    file stays with that dealer's executive and manager). Never iTarang House, its dealer check, or
    an iTarang dealer.
14. **An executive may also send a customer with no dealer** (E-412). The file belongs to the one
    "Trontek (Direct)" account (`ACC-TRONTEK-HOUSE`), and `partner_leads` says who sent it, which
    decides the reviewing manager. To find a file's executive use `leadExecutive()` in
    `src/lib/trontek/direct.ts`, never `partner_applications.executive_id` alone.

## Design rules (recommendations, not in the brief)

- **No tag means iTarang.** Existing dealers then need no backfill.
- **First valid code wins.** A later code is logged but does not move the dealer.
  Otherwise two executives can claim the same dealer.
- **Resolve codes on the server** and ignore unknown or inactive ones without blocking the
  dealer. Flag them for inside sales. Never trust a company or executive id from the browser.
- **Keep change history** on mappings and reporting lines (old, new, who, when, why).
  Incentives are money, so past credit must be explainable after an executive moves.
- **Keep attribution separate from the iTarang salesperson.** The Trontek executive goes in
  the partner tables, never in `salesperson_user_id`, which means an iTarang user.
- **Scope every query on the server from the logged-in user's own partner record.** A
  manager id in the URL is a filter within that scope, never the scope itself.
- **Identity papers:** a manager sees them for their own team's dealers only, because they verify
  them, and for those dealers' customers, because they review their KYC. Never anyone else's.
- **Make the partner a row, not a hard-coded word**, so a second partner needs no rebuild.

Tables: `drizzle/E-410_trontek_partner.sql` (`src/lib/db/schema-trontek.ts`). Code:
`src/lib/trontek/`. Read the tables only behind `hasTrontekTables()`, and `partner_operators` (E-411,
WhatsApp salespersons) behind `hasTrontekWhatsapp()`, and `partner_leads` (E-412) behind
`hasTrontekDirect()`. Trontek logins are held to an
allow-list in `accessRules.ts`, enforced by middleware for pages and APIs: a new Trontek page or API
must be added there, and must still narrow to the caller's team with `trontekScopeFor()`.

## Open decisions

Assumptions are in use now but unconfirmed. Update this list when one is answered.

| Question | Status |
|---|---|
| Incentive slabs: how much, for which event? | Waiting. Do not invent amounts |
| Which lenders are Trontek's? | Waiting |
| Which agreement do Trontek dealers sign? | Decided 2026-12-21: the same one as iTarang dealers, counter-signed by Trontek signatories. A Trontek manager or management may skip it with Direct Approve on the dealer review |
| "Dealers Activated" | Assumed: at least one file entered KYC review |
| Executive changes manager | Assumed: past results stay with the old manager |
| Who adds sales managers? | Decided 2026-12-21: Trontek management (or iTarang) on `/trontek`, as many as needed; the login is created in the same step (`src/lib/trontek/logins.ts`). Management logins stay with iTarang |
| Can iTarang staff still review Trontek customers' KYC? | Decided 2026-12-21: view only. Action routes under `/api/admin/kyc/[leadId]` use `requireKycReviewerForLead` (a contract test checks it). Assumed: the CEO keeps the actions, as for dealers; loan-stage and Other/Self Finance decisions stay with iTarang |
| Does iTarang's KYC auto-approval timer apply to Trontek customers? | Decided 2026-12-21: no. Trontek has its own (`src/lib/trontek/kycAutomation.ts`, `/trontek/kyc-automation`): management sets the default, each manager may set their own team's. Off until switched on |
| Distributor | Assumed: a label, not a reporting level |
| Does an incentive reverse if a file is later cancelled? | Open |

## Build order

1. **Tables, roles, access lock** - built.
2. **Team setup, Excel template, upload, logins** (`/admin/trontek`) - built.
3. **Onboarding (web, WhatsApp) and verification by the Trontek manager.**
4. **Trontek lenders**, filtered both ways.
5. **Dashboard and incentive ledger.** Until slabs arrive show "slabs pending", not zero.

## Before calling a step done

- An iTarang dealer onboards exactly as before, on web and WhatsApp.
- A dealer who sends the code twice, uses two codes, or starts on both web and WhatsApp
  still ends as one dealer with one attribution.
- Manager totals equal the sum of their executives plus "executive not known", and
  management totals equal the sum of managers.
- Changing a manager, executive or dealer id in a request returns no other team's data.
- `npm run type-check`, `npm run lint` and `npm test` results are reported as they are.
