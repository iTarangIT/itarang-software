# Codebase map

Checked on 2026-12-21. Confirm a name still exists before relying on it.

## Onboarding

| What | Where |
|---|---|
| WhatsApp turn routing | `src/lib/whatsapp/orchestrator.ts`: `runTurn`, `getOrCreateSession` |
| WhatsApp "what do you need?" step | same file: `onGreeting`, `onChooseFlow`, `askCompanyType` |
| Operator-created WhatsApp drafts | `src/lib/whatsapp/operator-orchestrator.ts` |
| Known-dealer lookup by phone | `src/lib/whatsapp/dealer-identity.ts` |
| Web wizard | `src/app/dealer-onboarding/page.tsx`, `src/components/onboarding/` |
| Web save / submit | `src/app/api/dealer-onboarding/save/route.ts`, `src/app/api/dealer/onboarding/submit/route.ts` |
| Admin approval | `src/app/api/admin/dealer-verifications/[dealerId]/approve/route.ts` |
| After approval | `src/lib/accounts/onApproval.ts`: natural place to carry attribution to the account |
| Duplicate check | `src/lib/dealer/duplicate-check.ts` |

Applications are created in **four** places: web save, web submit, `orchestrator.ts` and
`operator-orchestrator.ts`. Tag through one shared helper or some dealers will be missed.

**Reading the WhatsApp code:** a new sender gets a draft application in
`getOrCreateSession`, before their text is interpreted. Detect the code in `runTurn` after the
operator, salesperson and approved-dealer gates, so an existing dealer who sends a code still
gets their menu. A new dealer with a valid code can skip "How can I help you?" and go
straight to dealer onboarding.

## Access

- **Never give Trontek users the existing `partner` role.** It opens the directory of every
  dealer and every customer's KYC (`src/lib/partner/directoryRules.ts`) and many admin pages.
  `sales_manager` and `asm` are iTarang roles too. Add new ones, e.g. `trontek_management`
  and `trontek_manager`.
- `src/middleware.ts` ends in a **permissive default**: a page not listed there opens for any
  signed-in role. Trontek roles need an allow-list, not a set of blocks.
- Middleware does not role-check `/api/*`. Many API routes call `requireAuth()`, which proves
  only that someone is signed in. Review them before a Trontek login exists.
- A new role needs its home page in `roleDashboards` (`src/middleware.ts`) and in the login redirect
  (`src/app/(auth)/login/actions.ts` and `login/page.tsx`).
- ID masking: `src/lib/kyc/dealerIdMask.ts`.
- `src/lib/users/team.ts` and `reportingLines.ts` hold manager/report links between **users**.
  Executives have no login, so these cannot hold them. Copy the dated-history idea instead.

## Metrics

Start from `src/lib/admin/funnelCounts.ts`, so Trontek and admin screens agree. It keys
dealers on `accounts.id` = `leads.dealer_id` and uses IST calendar days (`istRangeTz`,
`istRangeNaive`). `approved_at` on applications has no time zone; loan columns do.

| Column | Source |
|---|---|
| Dealers Onboarded | `dealer_onboarding_applications.approved_at` (as in `funnelCounts.ts`) |
| Files Submitted | distinct `lead_id` in `admin_verification_queue`, first entry (as in `funnelCounts.ts`, "KYC files shared") |
| Files Disbursed | `loan_sanctions.disbursed_at` (as in `funnelCounts.ts`); count distinct `lead_id` |
| Files Approved | proposal: distinct `lead_id` in `loan_sanctions`, not rejected, dated by `sanctioned_at` |
| Disbursement Value | open decision 4: `loan_amount` or `disbursement_amount` |

`loan_sanctions` also holds off-platform loans (`external_lender` set, `nbfc_id` NULL). Whether
they count is settled: only files with a Trontek lender count. Check `status` values against real data before finalising "approved".

## Duplicates

The current check compares **GSTIN only**, at admin review and approval, and a dealer may
onboard without a GSTIN. Trontek credit also needs normalised mobile and PAN, checked when the
dealer is tagged. The same GSTIN at a different address is treated as a **branch**, so decide
how a branch is credited rather than calling it a duplicate.

## Other constraints

- The web submit route **requires an iTarang salesperson** (active ISR, ASM or Sales Head).
  A Trontek dealer still needs one, so set a default.
- Follow the migration rules in `CLAUDE.md`: `npm run migration:next`, additive and
  idempotent SQL, a checklist row, never `db:push` on a shared database.
- Prefer new tables over new columns on shared tables. Drizzle names every column, so an
  unapplied column breaks existing queries. `src/lib/accounts/tables.ts` shows the probe that
  lets code run before a migration is applied.
- Excel: `exceljs` is already a dependency.
- "Trontek" already appears elsewhere as a component vendor and a competitor label
  (expenses, lost reasons, call scoring). Those are unrelated, so do not rename or reuse them.
