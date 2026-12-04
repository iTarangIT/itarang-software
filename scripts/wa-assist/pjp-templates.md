# PJP utility templates — WhatsApp Sales Assistant number

Submit under the Assistant WABA (the same one the Assistant number +91 87962 78200
sends from), category **Utility**, language **en** (Hinglish body). Once approved,
set on the server:

```
WA_ASSIST_PJP_TEMPLATES=week_prompt=pjp_week_prompt:en,today=pjp_today:en,tomorrow=pjp_tomorrow:en,eod=pjp_eod:en
```

Until a kind has a template, its push is sent only when the ASM wrote to the
number in the last 24 hours (interactive message); otherwise it is skipped and
logged (`skipped_no_template`). The ASM can always type **PJP**.

Each template has **3 quick-reply buttons**. The button LABEL is fixed in the
template; the PAYLOAD is set per send by `src/lib/pjp/pjpJobs.ts` and is one of the
`ast:pjp:…` tokens `src/lib/wa-assistant/pjpTaps.ts` answers. A quick-reply tap
arrives in the webhook as `type: "button"` with `button.payload`
(`src/lib/wa-assistant/parse.ts` maps it to an interactive reply).

Body parameters never contain newlines (Meta rejects them); the sender strips them.

## pjp_week_prompt — Monday 09:00 (submitted 4 Dec 2026, in review)

Meta's classifier flagged the greeting + question version as Marketing. The
Utility wording is a reminder about the ASM's own pending item:

Body:
```
Reminder: aapka PJP {{1}} ke liye abhi bana nahi hai. Pichle hafte ke pending stops: {{2}}. Follow-up due: {{3}}. Plan banane ke liye neeche option chuno.
```
Params: 1 = week label ("7–12 Dec") · 2 = pending count · 3 = due count

Buttons (quick reply): `Suggest karo` · `Khud likhunga` · `Is hafte leave`
Payloads: `ast:pjp:suggest` · `ast:pjp:write` · `ast:pjp:leave`

## pjp_today — 07:00

Body:
```
🕖 Aaj {{1}} – {{2}} stops: {{3}}. Shop par pahunch ke Check-in dabao (live location + photo). Aaj ka plan lock hai – sirf cancel (reason ke saath).
```
Params: 1 = day label ("Thu 10 Dec") · 2 = stop count · 3 = dealer names, comma-separated

Buttons: `Check-in 1` · `Check-in 2` · `Check-in 3`
Payloads: `ast:pjp:ci:<stop_id>` for the first three planned stops (or `ast:pjp:today` when there are more — the list is shown on tap)

## pjp_tomorrow — 19:00

Body:
```
Kal {{1}} ka plan: {{2}} ({{3}} stops). Theek hai? Kal subah se lock ho jayega – phir sirf cancel.
```
Params: 1 = day label · 2 = dealer names · 3 = stop count

Buttons: `Theek hai 👍` · `+ Add stop` · `Change`
Payloads: `ast:pjp:ok:<date>` · `ast:pjp:add:<date>` · `ast:pjp:dm:<date>`

## pjp_eod — 19:00, per stop still planned

Body:
```
Aaj {{1}} ({{2}}) ka check-in nahi aaya – kya hua?
```
Params: 1 = dealer name · 2 = purpose label

Buttons: `Dukaan band` · `Kal jaunga` · `Visit kiya tha`
Payloads: `ast:pjp:eod:<stop_id>:dukaan_band` · `ast:pjp:eod:<stop_id>:kal_jaunga` · `ast:pjp:eod:<stop_id>:visit_kiya_tha`
