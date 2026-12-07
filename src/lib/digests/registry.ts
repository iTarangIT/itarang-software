/**
 * Every registered digest (E-288).
 *
 * Adding one is two steps: write a descriptor in ./kinds, list it here. The
 * ticker, the cron route, the settings API, the settings form and the verifier
 * all iterate this list, so a new kind arrives complete — including its own
 * ledger rows, its own claim, and its own settings blob.
 *
 * The one thing a new kind still needs by hand is a SIDEBAR ENTRY and a page
 * route at its `settingsHref`. `digest-registry.contract.test.ts` asserts both
 * exist, so a kind added here without them fails the build rather than shipping a
 * settings screen nobody can reach.
 */

import { analystDailyDigest } from "./kinds/analyst-daily";
import { analystFeedbackDigest } from "./kinds/analyst-feedback";
import { buybackDailyDigest } from "./kinds/buyback-daily";
import { emiMessagesDigest } from "./kinds/emi-messages";
import { dealerValidationDigest } from "./kinds/dealer-validation";
import { idleWeeklyDigest } from "./kinds/idle-weekly";
import { targetsPendingDigest } from "./kinds/targets-pending";
import { kycReviewDigest } from "./kinds/kyc-review";
import { missedCallbacksDigest } from "./kinds/missed-callbacks";
import { nbfcDailyDigest } from "./kinds/nbfc-daily";
import { myDayDigest } from "./kinds/my-day";
import { myTeamDigest } from "./kinds/my-team";
import { salesDailyDigest } from "./kinds/sales-daily";
import { scrapBuybackDigest } from "./kinds/scrap-buyback";
import { waAdoptionDailyDigest } from "./kinds/wa-adoption-daily";
import type { DigestKindDescriptor, DigestKindId } from "./types";

export const DIGEST_KINDS: DigestKindDescriptor[] = [
  dealerValidationDigest,
  kycReviewDigest,
  scrapBuybackDigest,
  salesDailyDigest,
  buybackDailyDigest,
  idleWeeklyDigest,
  targetsPendingDigest,
  myDayDigest,
  myTeamDigest,
  emiMessagesDigest,
  // ID 212 — yesterday's missed callbacks, its own morning mail.
  missedCallbacksDigest,
  // 251 item 9 — Monday's AI Analyst thumbs-down review mail.
  analystFeedbackDigest,
  // 251 item 23 — each person's AI Analyst morning questions, answered fresh.
  analystDailyDigest,
  // 23 Nov 2026 — Battery Pool: the 9 PM NBFC files report (city-wise).
  nbfcDailyDigest,
  // 7 Dec 2026 — who used the WhatsApp numbers today, per employee (9 PM).
  waAdoptionDailyDigest,
];

export function digestKind(id: string): DigestKindDescriptor | null {
  return DIGEST_KINDS.find((k) => k.id === id) ?? null;
}

export function isDigestKindId(id: string): id is DigestKindId {
  return DIGEST_KINDS.some((k) => k.id === id);
}

export const DIGEST_KIND_IDS = DIGEST_KINDS.map((k) => k.id);
