# Code map and traps

Checked against the code on 30 December 2026 (commit 8af38aa8). Item numbers (U1, N1...) are
from `plan.md`. Background on the Assistant: `docs/wa-assistant/RUNBOOK.md` and `PLAN.md`.

## The two halves

| | Onboarding number | AI Assistant |
|---|---|---|
| Webhook | `src/app/api/whatsapp/webhook/route.ts` | `src/app/api/assistant/wa/webhook/route.ts` |
| Code | `src/lib/whatsapp/` | `src/lib/wa-assistant/` (WhatsApp channel), `src/lib/assistant/` (core, no channel code) |
| Turn | `orchestrator.ts` `runTurn()` -> `operator-orchestrator.ts` `runOperatorTurn()` for staff | `router.ts` `routeMessage(msg, rowId, deps)` |
| Who is it | `operator-identity.ts` `resolveOperator`, `salesperson-identity.ts`, `dealer-identity.ts` | `identity.ts` `resolveSender` (link + active login + role) |
| Staff list | `whatsapp_operators` | `assistant_wa_bindings` (status `active`) |
| Message log | `whatsapp_messages` | `assistant_wa_messages` |
| State | `whatsapp_onboarding_sessions` (`operator_hub`, `operator_file`) | `assistant_conversations`, `assistant_actions` |
| Send | `getAdapter()` (translates) | `WaAssistClient` through `sendTracked` in `runtime.ts` |
| Settings | `META_WA_*` | `WA_ASSIST_*` (`env.ts`) |

## What was built (30 December 2026)

`src/lib/staff-ai/` is the only place that knows both halves; a test lists who may import it.

- `rules.ts`: the sorter, `routeStaffMessage` (pure). `access.ts`: who may use the AI
  (`staffAiAccess`: on / needs_link / off; any error means off). `run.ts`: runs the Assistant's
  router with the Onboarding number's id and token.
- Switch (N4): table `whatsapp_operator_ai` (E-415), set on the WhatsApp onboarding team page.
  Trontek salespersons are always off, even if a row says on.
- `OP_AI` is the hub state while chatting with the AI. A free question at the menu enters it.
- `WA_ASSIST_MOVED=true` turns on "We have moved" on the old number (N5), for switched-on people.
- The usage report counts a message the AI took as the Assistant's only.

The table and traps below describe the code before this; use them as the reason for each choice.

## Where each item goes

| Item | Place |
|---|---|
| U1 entry, N1 sorter | The staff path: the `if (operator)` gate in `runTurn()` and `runOperatorTurnInner()` |
| U2 menu, N2 AI mode | `OP_MENU_ROWS`, `showOperatorMenu`, `onMenuChoice`, `helpText` in `operator-orchestrator.ts` |
| U3 recognition | `resolveOperator` + `resolveSender`, both on every message |
| U4 replies | `defaultRouterDeps(env)` builds the client; it needs a sender for the Onboarding number |
| U5 PJP reminders | `src/lib/pjp/pjpPush.ts` `defaultPushDeps` -> `sendFromAssistant` |
| U6 24-hour check | `hasInboundWithin24h` (`wa-assistant/messages.ts`) and `inServiceWindow` (`whatsapp/window.ts`) |
| U7 ticks | `updateDeliveryStatus` (`orchestrator.ts`) and `applyStatus` (`wa-assistant/messages.ts`) |
| U8 usage report | `src/lib/adoption/waAdoptionRules.ts`, `waAdoptionStore.ts`, page `/admin/adoption/whatsapp` |
| U9 link page, wording | `/settings/whatsapp-link`, `src/app/api/assistant/link/route.ts`, `wa-assistant/replies.ts` |
| U10 separation tests | `wa-assistant/__tests__/isolation.contract.test.ts`, `whatsapp/__tests__/phone-number-guard.test.ts` |
| N3 "Which account?" | Partly there: a staff phone that is also a dealer already gets "My Dealer Console" (`DEALER_CONSOLE_ROW`, `ctx.op.inDealerConsole`). Extend it, do not start again |
| N4 switch | New additive column or table, off by default |
| N5 "We have moved" | The old number's webhook or router, for switched-on people only until step 4 |

## Traps

**Recognition**

- **Phone formats differ.** Onboarding uses `919876543210`; the Assistant uses
  `+919876543210` (`toE164`), and its table enforces the `+`. Comparing them raw finds nobody.
- **`LINK 123456` must be caught before a session is created.** On the Onboarding number an
  unknown sender's first message opens a dealer draft, so a staff member linking from a new
  phone would become a junk application. The code hash uses `WA_ASSIST_APP_SECRET`; keep one
  secret for both numbers.
- **Trontek executives can hold role `asm`** and be operators, so a role check alone lets
  them link the AI. The plan's diagram shows the partner without the AI. Ask the user; see
  the `trontek-partner` skill.

**Sorting**

- **The Onboarding parser loses what the AI needs.** `InboundEvent` turns a location into
  `unsupported`, and a camera-form reply (visit photo) into an empty tap. Build the
  Assistant's `InboundMessage` from the original payload with `wa-assistant/parse.ts`.
- **AI buttons start with `ast:`.** Check them, and the camera-form reply, before the operator
  state, so a Confirm still works while a file is open. Onboarding ids (`op_`, `opf_`,
  `cb_start:`, `quote_approve:` ...) keep going where they go now.
- **"File open" is more than one state.** It covers `OP_FILE_ACTIVE`, and a customer KYC
  (`ctx.flow === "customer"` with a state not starting `OP_`). `OP_NEW_PHONE`, `OP_NEW_NAME`,
  `OP_CUST_DEALER` and similar are waiting for an answer.
- **Unknown text at the menu shows the menu again today** (the end of `onMenuChoice`). That
  is where free questions should go to the AI. `OP_ESCAPE` words (hi, menu, stop...) stay ahead.
- **A parked message can swallow a question.** `replayParked` answers the next typed message
  or tap with the waiting prompt. Decide what happens to the question they typed.

**Sending and records**

- **Do not translate AI replies.** `getAdapter()` translates to the chosen language; the
  Assistant deliberately does not. Keep its own client with the Onboarding number's id and token.
- **Reply from the number they wrote to.** `WaAssistClient` takes its number from `env`, and
  each webhook drops events for any other number.
- **`routeMessage` needs a row in `assistant_wa_messages`** (`insertInbound`). The Onboarding
  webhook has already logged the same message in `whatsapp_messages`, so the usage report
  would count it twice unless it reports by feature.
- **Ticks arrive at the Onboarding webhook** for AI messages sent from that number, and today
  they only look in onboarding records.
- **Three alerts already use the Onboarding number** (`getAdapter()`), though they look up the
  AI-linked phone: `ai-dialer/callbackMissedAlert.ts`, `kyc/kycEventLog.ts`,
  `leads/quoteRejectedNotice.ts` (all under `src/lib/`). They need no move; do not break the lookup.
- **Approved templates and the visit camera form belong to a WhatsApp account** (`WA_ASSIST_PJP_TEMPLATES`,
  `WA_ASSIST_VISIT_FLOW_ID`). A code comment says both numbers share one account; confirm it in Meta.

**Tests**

- `isolation.contract.test.ts` scans the Assistant's files: no `@/lib/whatsapp` imports, no
  onboarding tables, no `META_WA_`. If the onboarding side imports the Assistant and passes
  in the sender, most of it can stay as it is.
- Import the Assistant lazily (`await import`) from the staff path, as `runTurn` does for the
  operator console, so a fault there cannot stop dealer onboarding.
- `WA_DRY_RUN=1` makes the onboarding side send nothing. It does not cover `WaAssistClient`,
  so add the same protection before running AI turns in a dry run.
