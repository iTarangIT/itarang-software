---
name: trontek-partner
description: Business rules, data model, access rules, metrics and build order for the Trontek partner module in the iTarang CRM. Use whenever work touches Trontek as a sales partner - Trontek manager or management logins, crediting dealers or customer KYC files to Trontek sales executives, the Trontek team page, the Trontek performance counts, their WhatsApp numbers, Amazon voucher incentives, the Trontek master-data Excel template or bulk upload - even if the user only says "the partner dashboard", "manager wise dealers", "executive code" or "Trontek salesperson". Not for Trontek as a battery vendor, expense or lost-to-competitor label.
---

# Trontek partner module

Trontek's field sales executives bring dealers and customer files into iTarang's CRM and
earn Amazon vouchers for it. Since 22 Dec 2026 **Trontek is a sales team inside iTarang's
flow, not a second company**: dealer onboarding, dealer verification, customer KYC, lenders
and wording are iTarang's, unchanged. The module answers one question reliably: **which
Trontek executive, and so which manager, gets credit for this dealer and every customer
file that follows?**

Attribution chain: Trontek -> Manager -> Sales Executive -> Dealer -> Financing files.

## Read next

- `references/requirements.md` - the business brief in full: master-data columns,
  dashboard columns, incentives, deliverables. Read before building any of those.
- `references/crm-map.md` - what exists in this codebase, where it hooks in, and traps.
  Read before writing code; re-check the names, since code moves.

## Settled (the user's decisions; 22 Dec 2026 replaces the 21 Dec "separate company" model)

1. **An executive's `users` row has the same id** as their `partner_members` row. Without a
   login it is role `trontek_executive`, placeholder email
   `exec-<id>@no-login.trontek.invalid`, no Supabase auth user (`executiveUser.ts`). Since
   22 Dec they may get an **ASM login** (`logins.ts`): the same row becomes role `asm` with
   their real email, and the Supabase user is created with that id, so all credit stays.
   Their manager, Trontek management, or iTarang Sales Head/CEO/admin creates it. They are
   still Trontek because of `partner_members` (check that, never the role). The database
   refuses `partner_members.user_id` on an executive; do not try.
2. **Logins are for Trontek managers and management only, and they only view.** A manager
   sees their own team; management sees every manager. They act on nothing: no approve,
   verify, KYC decision or lender step. (Their own team, voucher records and targets are
   the exceptions: see 8 and 10.)
3. **iTarang's Sales Head (and CEO) do everything**, for Trontek's dealers and files too:
   dealer validation, approval, customer KYC review and sending to the lender.
4. **One owner list.** At dealer validation the Sales Head picks the salesperson from one
   list that includes active Trontek executives (`listSalespeople`, label "Trontek"). That
   writes `salesperson_user_id`; on approval the account owner becomes that executive
   (`onApproval.ts ownerToTrontekExecutive`). The lead step can credit an executive too.
5. **Executives work on WhatsApp only.** Their number is an iTarang operator whose
   `whatsapp_operators.user_id` is their executive id, so they get iTarang's salesperson
   menu unchanged: onboard dealers, customer KYC for the dealers they own, "Other dealer",
   iTarang House when there is no dealer.
6. **A customer file an executive's number sends is credited to them** (`partner_leads`,
   first credit stands, `creditLeadToExecutive`). Otherwise a file is credited through its
   dealer's owner when that owner is an executive.
7. **Disbursement Value** is the CRM's existing `COALESCE(disbursement_amount, loan_amount)`.
8. **Only target incentives are used** (user, 23 Dec 2026: point 11). The automatic slab
   system below is OFF: `AUTO_INCENTIVES = false` in `incentiveRules.ts` stops earning, refuses
   vouchers and slabs, and hides its page, menu items and Performance columns. Its rows are kept.
   What it does when on: phase 1 (`incentiveRules.ts`, `incentives.ts`, `/trontek/incentives`):
   earned rows are written automatically (dealer onboarded, dealer activated, file disbursed;
   one per event key, at the slab in force on the IST day, tiered by count in the IST month);
   iTarang Sales Head/CEO/admin and Trontek management record vouchers sent (never above
   pending), with an optional coupon code or link in `voucher_reference` (user, 22 Dec 2026).
   The executive sees it on their ASM login at `/asm/incentives`; a Trontek sales manager sees
   only that it was sent (`voucherForViewer`). Signed adjustments with a reason: iTarang only.
   Trontek logins view their team. Rows are
   never edited. A credit changed later does not move an earned row: adjust instead.
   Revenue: later phase.
9. **No company choice, no referral code in onboarding, no Trontek lenders, no "Trontek
   Finance" / "Submit to Trontek" wording, no Trontek KYC automation.** All removed on 22 Dec.
10. **Targets** (user, 23 Dec 2026; `/trontek/targets`, table `sales_targets`,
   `targetRules.ts`): Trontek management sets them and sends them straight to the executive
   (`postTrontekTargets`); the executive's manager is told and only views (user, later on 23 Dec).
   Sending accepts them (`autoAccept`): the executive needs a login and only views them on
   `/asm/performance` (no accept, no correction request, no edit).
   iTarang's CEO, Sales Head and admin **view only**; Trontek executives are left out of
   `/admin/targets` and refused there. KYC submitted / disbursed actuals use Trontek credit
   (`trontekKycActuals`), as on the Performance page.
11. **Target report and incentives** (user, 23 Dec 2026; `/trontek/targets/report`,
   `targetReport.ts`, E-413 `partner_target_rewards`): met = actual reaches the whole month's
   number. Once at least one target is met, iTarang's CEO / Sales Head / admin and Trontek
   management give an amount with an optional code, link and details. One per executive and
   month; a change adds a row, the newest is in force. Separate from the slab ledger (8). A
   Trontek manager sees the amount, never the code, link or details.

## Credit, in one place

- Dealer onboarding -> `applications.ts creditedDealerExecutive()`: `salesperson_user_id`,
  else the executive whose number started it (`onboarding_operator_id` ->
  `whatsapp_operators.user_id`), else a 21 Dec-era `partner_applications.executive_id`.
- Customer file -> `leads.ts creditedExecutive()`: `partner_leads`, else the dealer
  account's owner if that owner is an executive, else a 21 Dec-era tagged account.
- A manager's view = credit IN their current executives (`trontekScopeFor`). Never take a
  manager or executive id from the request as the scope.

## Design rules

- **Keep iTarang's flow untouched.** A change that makes an iTarang dealer or file behave
  differently is a bug. Trontek only adds credit and view-only pages.
- **View only is enforced on the server.** Trontek roles are held to the allow-list in
  `accessRules.ts` (middleware); KYC actions use `requireKycReviewerForLead`, which refuses
  them (a contract test checks every `/api/admin/kyc/[leadId]` handler). A new Trontek page
  or API must be added to the allow-list and narrow with `trontekScopeFor()`.
- **IDs are masked for Trontek logins** (they do not verify); dealer and customer
  mobiles may show.
- **Keep change history** on reporting lines (`partner_member_managers`) and owners
  (`account_owner_history`). Past results stay with the old manager.
- **Make the partner a row, not a hard-coded word**, so a second partner needs no rebuild.
- **Additive only.** The 21 Dec tables (`partner_applications`, `partner_lenders`,
  `partner_dealer_hints`) stay; they are read only for old credit.

Tables: `drizzle/E-410_trontek_partner.sql`, `E-411` (WhatsApp), `E-412` (`partner_leads`);
schema in `src/lib/db/schema-trontek.ts`. Code: `src/lib/trontek/`. Read the tables only
behind `hasTrontekTables()` / `hasTrontekWhatsapp()` / `hasTrontekDirect()`.

## Open decisions

| Question | Status |
|---|---|
| Incentive slabs: how much, for which event? | Closed 23 Dec: slabs are off, only target incentives (point 8) |
| "Dealers Activated" | Assumed: at least one customer file sent for KYC |
| Executive changes manager | Assumed: past results stay with the old manager |
| Who adds sales managers? | Decided 21 Dec: Trontek management (or iTarang) on `/trontek`; the login is created in the same step (`logins.ts`) |
| Existing executives in production | `scripts/_trontek-executive-users.mjs` creates their users rows; dry run by default, needs the user's yes to `--apply` |
| Distributor | Assumed: a label, not a reporting level |
| Does an incentive reverse if a file is later cancelled? | Open |

## Build order

1. Tables, roles, access lock - built.
2. Team setup, Excel template, upload, logins, WhatsApp numbers - built.
3. Same flow as iTarang, credit, view-only pages (22 Dec) - built.
4. Performance counts per executive and manager, date filter, CSV (`/trontek/performance`) - built.
5. Incentive ledger phase 1 and the slabs screen (Slabs on /trontek/incentives: add, end, delete
   if unused; overlaps refused; a back-dated slab pays past events at once) and incentive
   columns on Performance + its CSV (earned by the event's own date, released by the day
   recorded, pending as of today; money kept in paise) - built.
6. Targets, target report and target incentives (23 Dec) - built.

## Before calling a step done

- An iTarang dealer and customer file go through exactly as before, on web and WhatsApp.
- A Trontek manager's login gets 403/404 on every action and on another team's data.
- Manager totals equal the sum of their executives, and management totals the sum of managers.
- `npm run type-check`, `npm run lint` and `npm test` results are reported as they are.
