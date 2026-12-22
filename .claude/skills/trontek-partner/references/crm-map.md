# Codebase map

Checked on 2026-12-22, after the change to "Trontek is a sales team inside iTarang's flow".
Confirm a name still exists before relying on it.

## Where Trontek hooks into iTarang's flow

| What | Where |
|---|---|
| Executive's login-less users row (same id as partner_members) | `src/lib/trontek/executiveUser.ts`, called from `team.ts` and `editTeam.ts` |
| Backfill of those rows for executives already in a database | `scripts/_trontek-executive-users.mjs` (dry run; `--apply` only with the user's yes) |
| Owner list at dealer validation | `src/lib/onboarding/salesperson.ts` (`TRONTEK_EXECUTIVE_ROLE` added to `eligible`, not to `SALESPERSON_ROLES`) |
| Lead step "who gets the credit" | `src/lib/onboarding/leadMatch.ts` `people` list includes `trontek_executive` |
| Owner on approval | `src/lib/accounts/onApproval.ts` `ownerToTrontekExecutive` |
| Assignable owners on Accounts | `src/app/api/admin/accounts/_lib.ts` `ASSIGNABLE_OWNER_ROLES` |
| Kept out of iTarang staff pickers | `src/lib/users/staff-options.ts` `isStaffRole` excludes `trontek*` |
| Executive's WhatsApp number | `whatsappTeam.ts allowWhatsapp` sets `whatsapp_operators.user_id` = executive id |
| Customer file credit from WhatsApp | `operator-orchestrator.ts creditTrontekLead` -> `direct.ts creditLeadToExecutive` |
| Credit rules | `applications.ts creditedDealerExecutive`, `leads.ts creditedExecutive` |
| "Trontek KYC" tab and badge in iTarang's KYC queue | `src/app/api/admin/kyc-reviews/route.ts` (`trontekCreditedLeads`), a filter only |

Everything else (web wizard, save/submit, approval, duplicate check, agreement, lenders,
notifications, WhatsApp wording) is main's iTarang code. Keep it that way.

## Trontek logins (view only)

| Page | Data |
|---|---|
| `/trontek` | team: managers, executives, WhatsApp numbers (management edits; managers add to their own team) |
| `/trontek/performance` | `performance.ts` + pure `performanceRollup.ts`; CSV at `/api/trontek/performance/export` |
| `/trontek/verification` (+ `[dealerId]`), "Dealer validation" | iTarang's own dealer validation pages, view only when the path starts with `/trontek` (actions hidden, inputs locked, no lead panel or approve card); APIs narrowed by `requireDealerValidationReader` scope `"trontek"` |
| `/trontek/customer-kyc` (+ `[leadId]`) | `leads.ts trontekCustomerKycRows`; filters/CSV in `customerKycList.ts`; case shown with `CaseReview readOnly` |
| `/trontek/whatsapp` | iTarang's console reads, narrowed by `whatsappConsole.ts` and `inTrontekScope` |

- `accessRules.ts` is the allow-list the middleware enforces for pages and APIs. Never give
  Trontek users the `partner` role (it opens every dealer and customer).
- `/api/admin/kyc` is allowed for reads: `requireAdminAppUserForLead` lets a Trontek login
  in only for its team's files; `requireKycReviewerForLead` (every action) refuses Trontek
  roles. `src/lib/trontek/__tests__/kycGates.contract.test.ts` checks every handler.
- `requireLeadAccess` / `fullIdsForLead` give Trontek masked IDs; `fileRules.ts` lets them
  open their team's onboarding and customer papers, nothing else.
- Dealer validation: only the reads are on the allow-list (the queue, one dealer,
  agreement tracking/documents, duplicate check, audit trail, signed agreement).
  Every action is `requireSalesHead()` and refuses them; the lead-match panel is refused
  too (iTarang's leads).

## Metrics

Same definitions as `src/lib/admin/funnelCounts.ts`, IST days (`istRangeTz`, and
`istRangeNaive` for the onboarding table's naive timestamps):

| Count | Source |
|---|---|
| Dealers sent in | `dealer_onboarding_applications.submitted_at` |
| Dealers approved | `dealer_onboarding_applications.approved_at` |
| Customer KYC files sent | first `admin_verification_queue` row per lead |
| Loans disbursed | `loan_sanctions.disbursed_at`, distinct `lead_id` |
| Disbursement Value (later) | `COALESCE(disbursement_amount, loan_amount)` |

## Tests

- Unit (Vitest, no DB): `src/lib/trontek/__tests__/`.
- Sample database (PGlite harness, kept outside the repo in the session scratchpad): the
  22 Dec end-to-end test covers executive users, owner list, Sales Head approval and owner,
  lead credit, customer credit, view-only gates, other-team refusal and counts.

## Other constraints

- Follow the migration rules in `CLAUDE.md`: `npm run migration:next`, additive and
  idempotent SQL, a checklist row, never `db:push` on a shared database. The 22 Dec change
  needed no migration.
- "Trontek" also appears as a component vendor and a competitor label (expenses, lost
  reasons, call scoring). Those are unrelated; do not rename or reuse them.
