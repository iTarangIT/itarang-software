// Write tool → its applier. The executor looks the stored action's tool up here;
// a tool with no applier cannot be executed at all.

import type { WriteToolName } from "./types";
import type { Applier } from "./applierSpec";
import { logCallApplier } from "./tools/write/logCall";
import { setFollowUpApplier } from "./tools/write/setFollowUp";
import { logVisitApplier } from "./tools/write/logVisit";
import { markLostApplier } from "./tools/write/markLost";
import { claimLeadApplier } from "./tools/write/claimLead";
import { transferToAsmApplier } from "./tools/write/transferToAsm";
import { reassignLeadApplier } from "./tools/write/reassignLead";
import { escalateLeadApplier } from "./tools/write/escalateLead";
import { markConvertedApplier } from "./tools/write/markConverted";
import { inviteDealerOnboardingApplier } from "./tools/write/inviteDealerOnboarding";
import { createLeadApplier } from "./tools/write/createLead";
import { createQuoteApplier } from "./tools/write/createQuote";
import { sendQuoteApplier } from "./tools/write/sendQuote";
import { withdrawQuoteApplier } from "./tools/write/withdrawQuote";
import { attachDocumentApplier } from "./tools/write/attachDocument";
import { updateLeadApplier } from "./tools/write/updateLead";
import { recordReinquiryApplier } from "./tools/write/recordReinquiry";

import { createAccountQuoteApplier } from "./tools/write/createAccountQuote";
import {
    addPjpStopApplier,
    dropPjpStopApplier,
    movePjpStopApplier,
    recordPjpOutcomeApplier,
    recordPjpVisitReportApplier,
    savePjpWeekApplier,
    setPjpDayOffApplier,
    setPjpPurposeApplier,
} from "./tools/pjp/write";

export const APPLIERS: Readonly<Record<WriteToolName, Applier<unknown>>> = Object.freeze({
    log_call: logCallApplier,
    set_follow_up: setFollowUpApplier,
    log_visit: logVisitApplier,
    mark_lost: markLostApplier,
    claim_lead: claimLeadApplier,
    transfer_to_asm: transferToAsmApplier,
    reassign_lead: reassignLeadApplier,
    escalate_lead: escalateLeadApplier,
    mark_converted: markConvertedApplier,
    invite_dealer_onboarding: inviteDealerOnboardingApplier,
    create_lead: createLeadApplier,
    create_quote: createQuoteApplier,
    send_quote: sendQuoteApplier,
    withdraw_quote: withdrawQuoteApplier,
    attach_document: attachDocumentApplier,
    update_lead: updateLeadApplier,
    record_reinquiry: recordReinquiryApplier,
    create_account_quote: createAccountQuoteApplier,
    // E-401 — PJP.
    save_pjp_week: savePjpWeekApplier,
    add_pjp_stop: addPjpStopApplier,
    drop_pjp_stop: dropPjpStopApplier,
    move_pjp_stop: movePjpStopApplier,
    set_pjp_purpose: setPjpPurposeApplier,
    set_pjp_day_off: setPjpDayOffApplier,
    record_pjp_outcome: recordPjpOutcomeApplier,
    record_pjp_visit_report: recordPjpVisitReportApplier,
});
