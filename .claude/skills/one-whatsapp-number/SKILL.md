---
name: one-whatsapp-number
description: Plan, routing rules, privacy rules, code map and rollout steps for joining iTarang's two WhatsApp numbers (the staff AI Assistant and the dealer Onboarding number) into one. Use whenever work touches merging the WhatsApp numbers, adding the AI Assistant to the staff/operator menu, deciding whether a staff message goes to the AI or to an open dealer/KYC file, the "Which account?" choice, the per-person on/off switch, the "We have moved" reply, sending PJP reminders or AI replies from the Onboarding number, or cleaning the staff number list for it - even if the user only says "one number", "single WhatsApp", "merge the bots", "AI in the onboarding chat" or "number merge step 2". Not for ordinary work on one bot alone, such as a new KYC step, a new AI tool or a message template.
---

# One WhatsApp number

iTarang runs two WhatsApp numbers: the **Onboarding number** (dealers, their salespersons,
customers, onboarding team) and the **AI Assistant number** (ISR and ASM only). The plan of
29 Dec 2026 keeps the Onboarding number and moves the AI Assistant into it. WhatsApp cannot
merge numbers, so this joins two parts that already exist; it does not rebuild either.
Dealers and customers should notice nothing.

## Read next

- `references/plan.md` - the full plan: who sees what, the 10 reused / 10 updated / 6 new
  items, number clean-up, risks, steps. Read before building or reporting on any item.
- `references/code-map.md` - where each item lives in this codebase, and the traps. Read
  before writing code; re-check names, since code moves.

## Status: built, not live

Built on 30 December 2026 behind a per-person switch that is off for everyone. Migration E-415 is applied to sandbox and production. Not yet done: steps 1, 3, 4 and 5 below. If the user has not said a
point in this table is decided, ask before building on it, then update the table.

| Decision | Plan recommends | Status |
|---|---|---|
| Go ahead with one number? | Yes | Decided: yes (30 Dec 2026) |
| Keep the Onboarding number as the one? | Yes | Decided: yes (30 Dec 2026) |
| Keep the old AI number as a backup? | Yes, at least at first | Open |
| AI on WhatsApp for Sales Head and CEO? | Later, as separate work | Open; out of scope for now |

## The main rule: AI or onboarding?

For a staff member with the AI switched on, first match wins:

| What they do | Where it goes |
|---|---|
| Tap any button | The feature that sent that button, even if a file is open |
| Send a location | AI Assistant (visits) |
| Type or send a photo while a dealer file or customer KYC is open | That file |
| Type a question, or send a voice note or photo, with no file open | AI Assistant |
| Want the AI while a file is open | They send `menu`, then tap AI Assistant; the file stays saved |

`hi` and `menu` always show the staff menu: New Dealer, Open Files, Customer KYC, My Leads,
AI Assistant (new), Help.

Example: an ASM is uploading a dealer's PAN card, so the photo goes to the dealer's file.
After closing the file they type "aaj ka plan" and get today's visits.

The plan does not cover these cases. Built this way; the user has not confirmed them:

- **The bot has just asked a question** (new dealer's number or name, which dealer the KYC is
  for): the typed answer goes to that question, although no file is open yet.
- **Voice note while a file is open:** treat it like typing, so it goes to the file.
- **Typed menu shortcuts** (`1`, `new`, `kyc`, `leads`): keep them working at the menu.
- **Staff member has not linked, or the switch is off:** today's onboarding behaviour, unchanged.

## Privacy rules

A message reaching the wrong person's data is the worst failure here, so check on the server,
on every message, not once per chat.

1. **Only a linked ISR or ASM reaches the AI.** Being on the onboarding team list is not
   enough: the number must also be linked with the CRM code, and the CRM login must be active.
2. **Dealers, dealers' salespersons, customers and unknown numbers never reach the AI**, by
   menu, typed text or a copied button id.
3. **The AI uses that person's own CRM access.** Keep the existing scope checks; never take a
   user id from the message.
4. **The AI saves only after a Confirm tap.** Typing "yes" never saves.
5. **Leavers:** switching off the CRM login stops the AI, but removing them from the
   onboarding team list is a separate step. Do both.

## Building it

- **Join at one point.** One sorter in the staff path decides, then calls the existing
  Assistant router or the existing operator flow. Do not copy logic between the two.
- **Keep both numbers working during the trial.** Replies go out from the number the person
  wrote to. Repointing the `WA_ASSIST_*` settings at the Onboarding number would break the old
  number for everyone at once.
- **The switch is per person and defaults to off.** Switched off must mean exactly today's
  behaviour; that is the rollback.
- **Loosen the separation tests, do not delete them.** Allow only the planned connection and
  keep every other check.
- **No data moves.** Both sets of message tables stay. Migrations are additive, numbered with
  `npm run migration:next`, and never applied with `db:push`.
- **Ask first** before changing live staff numbers, sending WhatsApp messages to real people,
  or changing Meta settings.

## Steps

| Step | Move on when |
|---|---|
| 1. Prepare: clean the number list; confirm in Meta that both numbers share one WhatsApp account | Every ISR and ASM has one number |
| 2. Build and test on the sandbox | All tests pass |
| 3. Trial with 1 ISR and 1 ASM; the old number keeps working | No message goes to the wrong place |
| 4. All staff; the old number replies "We have moved. Please use this number." | Staff have stopped using the old number |
| 5. Close: keep the old number as a backup, or stop it | The manager decides |

Before step 4, confirm Meta's wording on AI chatbots (rule since 15 Jan 2026). The plan relies
on press reports, not on Meta's own terms.

## Before calling the build done

- Automated tests cover every row of the main rule, and every kind of person against the AI:
  dealer, dealer's salesperson, customer, unknown number, unlinked staff, switched-off login.
- With the switch off, staff, dealer, salesperson and customer chats behave as before.
- One ISR cannot see another ISR's private leads through the one number.
- Delivery ticks, the 24-hour check and the usage report count each message once, in the
  right place.
- `npm run type-check`, `npm run lint` and `npm test` results are reported as they are.
