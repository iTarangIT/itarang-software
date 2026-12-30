# The plan in full

Source: "One WhatsApp Number - Plan v2" (29 December 2026). Counts and names were read from
the live CRM on that day; re-check them before acting on them.

Contents: today, who sees what, staff chat, work items, number clean-up, risks.

## Today

| | Onboarding number | AI Assistant number |
|---|---|---|
| Who uses it | Dealers, dealers' salespersons, customers, onboarding team | ISR and ASM only |
| What it does | Dealer onboarding, customer KYC, loan steps, dealer menu, wallet, reminders | Answers questions, shows leads, logs calls and visits, makes quotations, weekly visit plan (PJP) |
| Knows the person by | Phone number | Phone number, after linking once with a CRM code |
| Messages received, last 30 days | 1,448 | 221 |

7 staff have linked the AI, and all 7 are also on the Onboarding number. The Onboarding number
is kept because dealers and customers already have it, it already recognises every kind of
person, and it carries most of the messages.

## Who sees what

| Person | Sees | Never sees |
|---|---|---|
| Dealer | New Lead, Save Drafts, Inventory, Active batteries, My Team, Team Leads, History, Other/Self Finance, Help | Other dealers' data, AI Assistant, staff menu |
| Dealer's salesperson | New Lead, My Leads (only those they created), Help | The dealer's wallet, team, stock, other people's leads |
| ISR | Staff menu + AI: own leads and queue, calls and follow-ups, create/update a lead, transfer to ASM, quotations | Leads outside their own access |
| ASM | Staff menu + AI: own leads and queue, calls and follow-ups, visits with photo, weekly visit plan, quotations | Leads outside their own access |
| Other staff (Sales Head, partner) | Staff menu only | AI Assistant |
| Customer or new dealer | "Are you a customer or a dealer?", then the right steps | Any staff or dealer menu |

Staff menu: New Dealer, Open Files, Customer KYC, My Leads, Help, and AI Assistant (new) for a
linked ISR or ASM.

## Staff chat

1. The ISR or ASM sends Hi.
2. The number recognises them and shows the one staff menu.
3. They tap an option for onboarding or KYC, or type a question such as "show my hot leads".
4. The AI answers. To save something it shows a card, and saves only after Confirm.
5. `menu` brings them back at any time.

## Work items

### Reused as is (10)

1. Dealer onboarding steps and document checks
2. Customer KYC, co-borrower, document and loan steps
3. Dealer menu, including Other/Self Finance
4. Dealer's salesperson menu and its limits
5. The check that recognises dealers, salespersons and staff by phone number
6. AI Assistant and its actions (27 for ISR, 40 for ASM)
7. The rule that the AI saves only after Confirm
8. AI voice notes, photos and visit location
9. The one-time code that links a staff member's number
10. Existing database records of both chats; no data is moved

### Updated (10)

| # | Item | Change |
|---|---|---|
| U1 | Message entry point | Pass staff AI messages to the Assistant |
| U2 | Staff menu | Add the AI Assistant option |
| U3 | Staff recognition | Use the onboarding team list and the AI link list together |
| U4 | AI replies | Send from the one number |
| U5 | Visit plan (PJP) reminders | Send from the one number |
| U6 | WhatsApp 24-hour check | Count the person's last message in either part |
| U7 | Delivery ticks | Save sent, delivered and read to the right record |
| U8 | WhatsApp usage report | Report by feature; today it reports by number |
| U9 | CRM page "Link WhatsApp" and fixed replies | Show the one number and new wording |
| U10 | Safety tests | They force the two bots apart today; allow only the planned connection |

### New (6)

| # | Item | Why |
|---|---|---|
| N1 | Message sorter for staff | Applies the main rule |
| N2 | AI mode, with a clear way back to the menu | Staff always know where they are |
| N3 | "Which account?" choice | For a phone that is both staff and dealer |
| N4 | On/off switch per person | Trial with a few people; go back quickly |
| N5 | Message on the old AI number | "We have moved. Please use this number." |
| N6 | New automated tests | Prove no one can see another person's data |

## Number clean-up (step 1)

The list names staff, so it is not committed. It is in `number-cleanup.local.md` beside this file on
the machine where the skill was written, and in the original plan document. These items touch live
staff records: confirm each with the user before changing it.

## Risks

| Risk | How it is handled |
|---|---|
| Everything depends on one number; if WhatsApp blocks it, all work stops | Keep the old AI number as a backup; send reminders only when needed |
| A message goes to the wrong place | Clear rule, on/off switch, small trial first |
| Staff get confused | One simple menu, a "We have moved" message, a short demo |
| Old AI chats do not move | The old chat stays on their phone; records stay in the CRM |
| WhatsApp's AI rule (since 15 Jan 2026) bans general chatbots | Ours is a business tool; press reports say those are allowed. Confirm with Meta before launch |
