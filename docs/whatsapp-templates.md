# WhatsApp dealer status updates — message texts

B14 (2026-09-18). The texts a dealer receives on WhatsApp as a financed customer
lead moves through field investigation, the loan agreement and sanction. Business
submits the *template* rows to the WhatsApp provider (question A5); the *session*
rows are free-form and need no approval.

## How a message reaches the dealer

Every one of these events is a notification (`src/lib/notifications/events.ts`).
`emit()` writes the bell rows, then — when the lead's dealer is an addressee and the
type is mapped in `src/lib/notifications/whatsapp-dealer.ts` — pushes the dealer's
WhatsApp chat via `pushToLead` (`src/lib/whatsapp/lead-push.ts`):

| Situation | What is sent | Approval needed |
|---|---|---|
| Dealer messaged us within the last 24 h (service window open) | The free-form **session body** below | No |
| Window closed | The approved **`lead_action`** template, with the body parked until the dealer replies | Yes — one template covers every stage |

The push is fire-and-forget: a WhatsApp failure is logged and never fails the
NBFC's action. Every send is written to `whatsapp_messages` (outbound) and every
stage to `lead_flow_events`, which is what the dealer's *History* card lists.

Nothing below carries the customer's Aadhaar, PAN, address or loan amount — stage,
customer name, reference id, agent / signer name and a reason only.

## The nudge template (`lead_action`)

One template, three parameters. Sent whenever the service window is closed.

| Param | Value |
|---|---|
| {{1}} | The **customer's** name (`greetName` / `customerName` — see `src/lib/whatsapp/templates.ts`, `params: ["customerName", "referenceId", "whatIsNeeded"]`). It is NOT the dealer's name. |
| {{2}} | Lead reference id |
| {{3}} | The stage's one-line "what is needed" from the table below |

Before adding `lead_action` to `WA_TEMPLATES_APPROVED` (tracker live step L15), check
the approved template in Meta WhatsApp Manager:

- language **English (`en`)**, not English (US) — the code sends `en` and every send fails otherwise;
- category **Utility**, not Marketing;
- the wording fits {{1}} = customer name. A body starting "Hi {{1}}" greets the dealer
  with his customer's name. Proposed body if it must be (re)submitted:
  `iTarang update on {{1}} (ref {{2}}): {{3}}. Reply to this message to see the details.`

`WA_TEMPLATES_APPROVED` must be set in the live server settings AND in the saved copy
each deploy writes back (GitHub secret `PROD_ENV_FILE_B64`), or the next release
switches the doorbell off again.

## Stage messages

`{name}` = customer name, `{ref}` = lead reference, `{agent}` = field agent,
`{signer}` = who signed, `{reason}` = the lender's reason when given.

| Stage | Notification type | Fires from | Session body | `lead_action` {{3}} |
|---|---|---|---|---|
| FI scheduled | `fi.assigned` | NBFC assigns an agent (`POST /api/nbfc/fi/[leadId]/action`, action=assign) | 🧭 *Field visit scheduled*<br><br>Customer: {name} · {ref}<br><br>The lender has assigned a field investigation to {agent}. Please make sure your customer is available at the address on file. | a field visit is scheduled for {name} |
| FI done | `fi.submitted` | Agent submits the field form (`POST /api/nbfc/fi/field-form/[token]/submit`) | 📋 *Field visit completed*<br><br>Customer: {name} · {ref}<br><br>The field agent ({agent}) has completed the visit and submitted the report. The lender is reviewing it — you will hear the outcome here. | the field visit for {name} is done and under review |
| FI passed | `fi.reviewed` (outcome pass) | NBFC decides (action=decide) | ✅ *Field investigation passed*<br><br>Customer: {name} · {ref}<br><br>The lender has cleared the field visit. No action needed from you. | the field investigation for {name} passed |
| FI failed | `fi.reviewed` (outcome fail) | NBFC decides (action=decide) | ❌ *Field investigation failed*<br><br>Customer: {name} · {ref}<br>Reason: {reason}<br><br>The lender did not pass the field visit. iTarang will guide the next step. | the field investigation for {name} failed |
| Re-inspection | `fi.reinspection` | NBFC orders another visit (action=reinspect) | 🔁 *Re-inspection ordered*<br><br>Customer: {name} · {ref}<br>Reason: {reason}<br><br>The lender wants another field visit. Please make sure your customer is available again. | a re-inspection was ordered for {name} |
| Agreement sent | `agreement.initiated` | NBFC sends the DigiO agreement (`POST /api/nbfc/agreement/[leadId]/initiate`) | ✍️ *Loan agreement sent for signing*<br><br>Customer: {name} · {ref}<br><br>The loan agreement was sent to {signer}. Please ask your customer to sign it. | {name} needs to sign the loan agreement |
| Agreement signed | `agreement.signed` | DigiO webhook (`/api/nbfc/agreement/callback`), DigiO poll (`sync-loan-agreement-status`), or manual record (`record-manual`) | ✅ *Loan agreement signed*<br><br>Customer: {name} · {ref}<br><br>All signatures are in. | the loan agreement for {name} was signed |
| Loan sanctioned | `loan.sanctioned` | NBFC sanction route, pushed directly by `pushSanctionedToWhatsApp` (offer-flow.ts) — uses its own `sanctioned` template | 🎉 *Loan approved for {name}!*<br><br>{dealer}, application {ref} has been sanctioned. Next: send the approved order to the customer and confirm delivery. | (template `sanctioned`) |

## What B14 changed

- `fi.submitted` now reaches the dealer (it was NBFC ⇄ admin only) and has a WhatsApp body.
- `agreement.signed` now also fires from the manual-record route and the DigiO poll, not only the webhook. The hook dedupes a webhook and a poll reporting the same signature within ten minutes.
- Every stage push is also written to `lead_flow_events` (action `notify`), so the dealer's *History* card shows it.

## FI agent link template (`fi_visit_link`)

Sends the single-use Field Investigation form link to the NBFC's FI agent
(`src/lib/nbfc/fi-whatsapp.ts`, used by `dispatchFiLink` when the channel is WhatsApp).
It goes from the same Meta number as every other iTarang WhatsApp message (not Gupshup).
An agent has almost never messaged our number, so this template is what actually reaches them.

Submit in Meta WhatsApp Manager:

- name **`itarang_fi_visit_link`**, category **Utility**, language **English (`en`)**
- body:
  `Hello {{1}}, you have a field verification visit for {{2}}. Open this link on your phone at the customer's address: {{3}} The link expires on {{4}} IST. - iTarang`
- samples: {{1}} `Akhilesh`, {{2}} `Ramesh Kumar`, {{3}} `https://crm.itarang.com/fi/abc123`, {{4}} `11 Dec, 12:00 pm`

| Param | Value |
|---|---|
| {{1}} | FI agent's name |
| {{2}} | Customer's name |
| {{3}} | The field-form link |
| {{4}} | Link expiry (IST) |

Once approved, add `fi_visit_link` to `WA_TEMPLATES_APPROVED` (live settings AND `PROD_ENV_FILE_B64`).

Until then the send falls back to `lead_action` (link carried in {{3}}) if that one is approved,
and otherwise to plain text, which only lands if the agent messaged us in the last 24 hours;
the FI panel then shows an amber warning telling the coordinator to also use Email / Copy link.

## Co-borrower and document requests (22 Dec 2026)

When the Sales Head (KYC review → **Request co-borrower** or **Request more documents**)
asks for more on a customer file, WhatsApp now goes to:

- the dealer, the dealer's salesperson or the customer, as before (`pushToLead`); and
- **the salesperson who sent the file in**, whether an iTarang operator or a Trontek
  sales executive (`resolveInitiatorTarget`). A Trontek executive's file sent with no
  dealer is found through `partner_leads`.

Their chat takes the buttons **➕ Add now** (co-borrower questions and photos) and
**📎 Send here** (the requested documents, one by one). The web upload link in the
message still works for 7 days.

| Situation | What the salesperson gets |
|---|---|
| They messaged our number in the last 24 h | The full message, with its buttons |
| More than 24 h | The template below, with its own buttons: a tap starts the step at once. A typed reply instead brings the full message back with its buttons |
| Template not approved yet | The generic `lead_action` template instead (`preferTemplate`) |

### The two templates to submit

Submit both in **Meta WhatsApp Manager → Message templates → Create template**:

| | Co-borrower | Documents |
|---|---|---|
| Name | `itarang_coborrower_request` | `itarang_documents_request` |
| Category | Utility | Utility |
| Language | English (`en`), not English (US) | English (`en`), not English (US) |
| Body | `Hi {{1}}, iTarang needs a co-borrower for the loan application of {{2}} (ref {{3}}). Reason: {{4}}. Reply to this message to add the co-borrower's details and documents here.` | `Hi {{1}}, iTarang needs more documents for the loan application of {{2}} (ref {{3}}): {{4}}. Reply to this message to send them here.` |
| Sample {{1}} | `Ravi` | `Ravi` |
| Sample {{2}} | `Sita Devi` | `Sita Devi` |
| Sample {{3}} | `#IT-2026-0087562` | `#IT-2026-0087562` |
| Sample {{4}} | `Income is not enough for the loan amount` | `Bank statement, Salary slip` |
| Header, footer | None | None |
| Buttons (type **Quick reply**, in this order) | 1. `Add co-borrower`  2. `Later` | 1. `Send documents` |
| Registry key (`templates.ts`) | `coborrower_request` | `docs_request` |

In Meta's form choose **Buttons → Custom (Quick reply)** and type the labels exactly.
The CRM sets each button's reply on every send (`cb_start:<lead id>`,
`cb_later:<lead id>`, `dr_send:<lead id>`), so a tap opens that file's step:
**Add co-borrower** asks the 4 co-borrower questions and then the Aadhaar, PAN and
photo one by one; **Send documents** asks for each requested document in turn. Do not
add a URL or phone button: the send carries exactly these quick replies, and Meta
refuses a send whose buttons do not match the template.

{{1}} is the reader (salesperson, dealer or customer), {{2}} the customer, {{4}} the
Sales Head's reason (or "the lender needs one for this loan") / the document names
(the first four, then "and N more").

### After Meta approves them

1. Add the keys to `WA_TEMPLATES_APPROVED` in the live server settings, e.g.
   `lead_action,kyc_update,coborrower_request,docs_request` (keep the keys already there).
2. Add the same to the saved copy each deploy writes back (GitHub secret
   `PROD_ENV_FILE_B64`), or the next release switches them off again.
3. Restart the app. A sandbox number with different names can use
   `WA_COBORROWER_REQUEST_TEMPLATE` / `WA_DOCS_REQUEST_TEMPLATE` instead.

## The customer's Aadhaar and PAN links (`aadhaar_link`, `pan_link`, Other/Self Finance)

Sent to the **customer** when the dealer submits the KYC, and each time the dealer sends
a new link. Until a template is approved its link goes out inside `lead_action`.

- A link that asks for Aadhaar **and** PAN (the usual one) goes in `aadhaar_link`: it works
  once, so it is sent in one message only. `pan_link` is for a link that asks for the PAN alone.
- Names `itarang_aadhaar_link` and `itarang_pan_link`, category **Utility**, languages
  **English (`en`)** and **Hindi (`hi`)**. No header, footer `iTarang`, no buttons.
- {{1}} customer name, {{2}} link, {{3}} valid until.
- No "OTP" or "verification" in the text: Meta may file that under Authentication.
- After **both** languages of a template are approved add its key to `WA_TEMPLATES_APPROVED`
  (both places, see above).

### itarang_aadhaar_link, English

```
Hello {{1}},

For your battery purchase, please share your Aadhaar with iTarang through DigiLocker, the Government of India app.

What to do:
1. Open this link: {{2}}
2. Enter your Aadhaar number and log in to DigiLocker.
3. Keep Aadhaar selected. If PAN card is also shown, keep it selected too.
4. Tap Allow.

That is all. You do not need to send any photo.

The link works until {{3}}. If it does not open, ask your dealer for a new link.
```

### itarang_aadhaar_link, Hindi

```
नमस्ते {{1}},

आपकी बैटरी खरीद के लिए, कृपया भारत सरकार के DigiLocker से अपना आधार iTarang के साथ शेयर करें।

क्या करना है:
1. यह लिंक खोलें: {{2}}
2. अपना आधार नंबर डालकर DigiLocker में लॉगिन करें।
3. आधार को चुना हुआ रहने दें। अगर पैन कार्ड भी दिखे, तो उसे भी चुना हुआ रहने दें।
4. Allow दबाएं।

बस इतना ही। कोई फोटो भेजने की जरूरत नहीं है।

यह लिंक {{3}} तक चलेगा। अगर लिंक न खुले, तो अपने डीलर से नया लिंक मांगें।
```

### itarang_pan_link, English

```
Hello {{1}},

For your battery purchase, please share your PAN card with iTarang through DigiLocker, the Government of India app.

What to do:
1. Open this link: {{2}}
2. Press Continue.
3. Enter your Aadhaar number and log in to DigiLocker.
4. Keep PAN card selected and tap Allow.

That is all. You do not need to send any photo.

The link works until {{3}}. If it does not open, ask your dealer for a new link.
```

### itarang_pan_link, Hindi

```
नमस्ते {{1}},

आपकी बैटरी खरीद के लिए, कृपया भारत सरकार के DigiLocker से अपना पैन कार्ड iTarang के साथ शेयर करें।

क्या करना है:
1. यह लिंक खोलें: {{2}}
2. Continue दबाएं।
3. अपना आधार नंबर डालकर DigiLocker में लॉगिन करें।
4. पैन कार्ड को चुना हुआ रहने दें और Allow दबाएं।

बस इतना ही। कोई फोटो भेजने की जरूरत नहीं है।

यह लिंक {{3}} तक चलेगा। अगर लिंक न खुले, तो अपने डीलर से नया लिंक मांगें।
```

Sample values: `Ramesh Kumar` · `https://crm.itarang.com/kyc/pan/sample` · `2 Jan, 3:00 pm`
