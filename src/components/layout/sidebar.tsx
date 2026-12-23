"use client";

import React, { useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CalendarCheck,
  LayoutDashboard,
  Store,
  Building2,
  UserPlus,
  ShoppingCart,
  Users,
  UserCheck,
  Route,
  FileText,
  Download,
  Mail,
  Calculator,
  Phone,
  PieChart,
  Package,
  FileCheck,
  Landmark,
  Briefcase,
  Building,
  Receipt,
  ClipboardCheck,
  Car,
  Battery,
  Wrench,
  GraduationCap,
  Megaphone,
  Shield,
  Target,
  TrendingUp,
  ListChecks,
  MapPinned,
  AlertTriangle,
  Upload,
  BarChart3,
  GitMerge,
  MessageSquare,
  Languages,
  UserMinus,
  History,
  X,
  Recycle,
  Coins,
  Truck,
  BookOpen,
  HandCoins,
  Handshake,
  FolderOpen,
  Wallet,
  Bell,
  ShieldAlert,
  Radar,
  ChevronDown,
  Gavel,
  ShieldCheck,
  MailCheck,
  Timer,
  CloudUpload,
  Server,
  Database,
  Activity,
  AudioLines,
  Sun,
  Newspaper,
  Sparkles,
  Inbox,
  SlidersHorizontal,
  PhoneOff,
  Image as ImageIcon,
  Lightbulb,
  Linkedin,
    ArrowRightLeft,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/components/auth/AuthProvider";
import { useUIStore } from "@/store/uiStore";
import { useBuybackNotificationSummary } from "@/hooks/useBuybackNotificationSummary";
import { useNavCounts } from "@/hooks/useNavCounts";
import {
  normalizeDealerType,
  type DealerTypeValue,
} from "@/lib/dealer/dealer-type";
import { capabilitiesFor } from "@/lib/dealer/dealer-capabilities";
import { readSnapshot, writeSnapshot } from "@/lib/session-snapshot";
import {
  NAV_LAYOUTS,
  RedesignedSidebarNav,
  applyNavLayout,
} from "@/components/layout/SidebarRedesign";

/**
 * Session snapshot of the two flags that decide which dealer menu items exist.
 * Non-sensitive (a boolean and an enum), and cleared on sign-out by
 * clearSnapshots() so one user's menu gating can't leak into the next
 * user's session in the same tab.
 */
const DEALER_GATE_SNAPSHOT_KEY = "itarang:sidebar:dealer-gate:v1";

/** Loan entries, hidden when the dealer's finance enablement is off. */
const FINANCE_GATED_ITEM_IDS = new Set(["loans", "loan-mgmt"]);
/** Section headings gated by dealer type (E-202). */
const BUYBACK_SECTION = "BATTERY BUYBACK";
const NEW_BATTERY_SECTIONS = new Set(["SALES", "OPERATIONS"]);
/**
 * A scrap dealer's /dealer-portal IS the buyback dashboard, so the "Buyback
 * Dashboard" item would be a second link to the page "Dashboard" already
 * points at.
 */
const REDUNDANT_FOR_SCRAP_ITEM_IDS = new Set(["buyback"]);
/**
 * ID 182 / 183: dealer-menu items for the iTarang house logins only. Whether
 * this login is a house login comes from the push-eligibility probe
 * (/api/leads/dealer-lookup answers 200 only for the house among dealers).
 */
const HOUSE_ONLY_ITEM_IDS = new Set(["pushed-files", "house-dealer-checks"]);

/**
 * peakAmp Battery Buyback — the iTarang-staff side.
 *
 * Shown to exactly the roles that BUYBACK_ADMIN_ROLES allows
 * (src/lib/buyback/roles.ts: admin, ceo, business_head, sales_head). Kept as one
 * shared const rather than copy-pasted into the role arrays below, so the menu
 * cannot drift out of step with who the API actually lets in — a link a role can
 * see but not open is worse than no link.
 */
const BUYBACK_ADMIN_SECTION = {
  section: "BATTERY BUYBACK",
  items: [
    {
      id: "buyback-dashboard",
      label: "Buyback dashboard",
      icon: LayoutDashboard,
      href: "/admin/buyback/dashboard",
    },
    {
      id: "buyback-notifications",
      label: "Notifications",
      icon: Bell,
      href: "/admin/buyback/notifications",
    },
    {
      id: "buyback-queue",
      label: "Buyback requests",
      icon: Recycle,
      href: "/admin/buyback",
    },
    {
      id: "buyback-negotiations",
      label: "Negotiations",
      icon: Handshake,
      href: "/admin/buyback/negotiations",
    },
    {
      id: "buyback-vendors",
      label: "Scrap vendors",
      icon: Truck,
      href: "/admin/buyback/vendors",
    },
    {
      id: "buyback-catalog",
      label: "Battery catalogue",
      icon: BookOpen,
      href: "/admin/buyback/catalog",
    },
    {
      id: "buyback-documents",
      label: "Documents",
      icon: FolderOpen,
      href: "/admin/buyback/documents",
    },
    {
      id: "buyback-payments",
      label: "Payments & settlement",
      icon: Wallet,
      href: "/admin/buyback/payments",
    },
    {
      id: "buyback-ledger",
      label: "Transaction history",
      icon: Coins,
      href: "/admin/buyback/ledger",
    },
    {
      id: "buyback-statements",
      label: "Bank reconciliation",
      icon: Receipt,
      href: "/admin/buyback/statements",
    },
  ],
};

/**
 * E-224 — NeoDove, the external telecalling vendor the business runs its
 * calling in. Shown to exactly the roles NEODOVE_ADMIN_ROLES lets through
 * (src/lib/neodove/roles.ts: admin, sales_head, business_head, ceo,
 * sales_manager) — pushing the prospect pool to an outside vendor consumes
 * their plan quota, so it is not an individual-rep capability.
 *
 * One shared const rather than five copies, for the same reason
 * BUYBACK_ADMIN_SECTION is: a link a role can see but not open is worse than
 * no link, and five hand-maintained copies guarantee that drift eventually.
 *
 * Its own section rather than items inside LEAD MANAGEMENT because this
 * integration has a failure mode nothing else there has — NeoDove cannot be
 * queried, so a dropped webhook is silent and unrecoverable. Sync Activity and
 * Reconcile exist only to make that visible, and they are useless if you have
 * to go hunting for them.
 */
const NEODOVE_SECTION = {
  section: "NEODOVE",
  items: [
    {
      id: "neodove-campaigns",
      label: "Campaigns",
      icon: Megaphone,
      href: "/leads/neodove-campaigns",
      // Deliberately NOT `exact`. getActiveItemId is longest-match-wins, so
      // /activity and /reconcile already beat this item on their own pages
      // (their paths are longer), while campaign DETAIL routes —
      // /leads/neodove-campaigns/NDC-… — match only this one and correctly keep
      // Campaigns lit. Marking it exact would black the sidebar out on every
      // detail page, which is precisely the U5 bug documented further down.
    },
    {
      id: "neodove-agents",
      label: "Agents",
      icon: UserCheck,
      href: "/leads/neodove-campaigns/agents",
    },
    {
      id: "neodove-activity",
      label: "Sync activity",
      icon: History,
      href: "/leads/neodove-campaigns/activity",
    },
    {
      id: "neodove-reconcile",
      label: "Reconcile",
      icon: Upload,
      href: "/leads/neodove-campaigns/reconcile",
    },
  ],
};

// Admin and Sales Head also manage the team logins NeoDove leads go to
// (26 Oct) — the page and /api/neodove/team-logins admit only those two, so
// the link is not shown to the other NeoDove roles.
const NEODOVE_MANAGE_SECTION = {
  ...NEODOVE_SECTION,
  items: [
    ...NEODOVE_SECTION.items.slice(0, 2),
    {
      id: "neodove-team",
      label: "Team logins",
      icon: UserPlus,
      href: "/leads/neodove-campaigns/team",
    },
    ...NEODOVE_SECTION.items.slice(2),
  ],
};

// Items appended to every role's sidebar — universal actions any logged-in
// user can take (currently: submit a business expense → CEO approves).
const COMMON_ITEMS = [
  {
    section: "EXPENSES",
    items: [
      {
        id: "submit-expense",
        label: "Submit expense",
        icon: Receipt,
        href: "/expenses/submit",
      },
    ],
  },
];


/**
 * [E-259] Settings → NBFC, a sub-navigation node rather than four more
 * top-level entries.
 *
 * Settings had grown a flat list in which "NBFC Request SLA" sat between "KYC
 * Automation" and "Drive Backup" with nothing marking it as being about a
 * different counterparty. Grouping the NBFC-facing settings under one node
 * makes room for Payments without the list becoming a wall.
 *
 * Ids and hrefs of the moved entries are unchanged — `getActiveItemId` is
 * longest-href-wins over a flattened list, the badge mapping keys on item.id,
 * and `data-testid="nav-…"` is unchanged for both.
 */
// E-307 — Sales Head › Ecofy. Children, not flat items: six screens of one
// pipeline read better folded under one entry. getActiveItemId() is
// longest-href-wins over the flattened children, so /sales-head/ecofy/queue
// beats the /sales-head/ecofy Dashboard, and the lead detail route
// /sales-head/ecofy/leads/[id] keeps "All Leads" lit.
function ecofySubnav() {
  return {
    id: "sh-ecofy",
    label: "Ecofy",
    icon: Sun,
    // A node, not a route (see nbfcSettingsSubnav).
    href: "/sales-head/ecofy",
    children: [
      { id: "sh-ecofy-dashboard", label: "Dashboard", icon: LayoutDashboard, href: "/sales-head/ecofy" },
      { id: "sh-ecofy-queue", label: "Pickup queue", icon: Inbox, href: "/sales-head/ecofy/queue" },
      { id: "sh-ecofy-leads", label: "All leads", icon: Users, href: "/sales-head/ecofy/leads" },
      // Tracker ID 51 gap 11 — single lead + bulk import into Ecofy (M03).
      { id: "sh-ecofy-upload", label: "Import leads", icon: Upload, href: "/sales-head/ecofy/upload" },
      { id: "sh-ecofy-eligibility", label: "Eligibility queue", icon: ClipboardCheck, href: "/sales-head/ecofy/eligibility" },
      { id: "sh-ecofy-financing", label: "Financing queue", icon: Landmark, href: "/sales-head/ecofy/financing" },
      { id: "sh-ecofy-assets", label: "Assets", icon: Battery, href: "/sales-head/ecofy/assets" },
      { id: "sh-ecofy-calculator", label: "Calculator", icon: Calculator, href: "/sales-head/ecofy/calculator" },
      // Ecofy CONFLICTS #31 — the release designer moved here from Ecofy's own
      // Admin menu. Longest-href-wins keeps "Calculator" unlit on this route.
      { id: "sh-ecofy-calculator-designer", label: "Calculator designer", icon: SlidersHorizontal, href: "/sales-head/ecofy/calculator/designer" },
      { id: "sh-ecofy-epc-agents", label: "EPC agents", icon: Wrench, href: "/sales-head/ecofy/epc-agents" },
    ],
  };
}

// E-307 — ASM / ISR › Ecofy. A node like the Sales Head's: the leads the
// Sales Head assigned to me plus Ecofy's energy calculator. The leads child
// keeps its historical id ("asm-ecofy-leads" / "is-ecofy-leads") because the
// follow-up badge and the dashboard card point at it.
function ecofyWorkerSubnav(idPrefix: "asm" | "is", base: string) {
  return {
    id: `${idPrefix}-ecofy`,
    label: "Ecofy",
    icon: Sun,
    // A node, not a route (see nbfcSettingsSubnav).
    href: `${base}/ecofy-leads`,
    children: [
      { id: `${idPrefix}-ecofy-leads`, label: "My leads", icon: Users, href: `${base}/ecofy-leads` },
      { id: `${idPrefix}-ecofy-calculator`, label: "Calculator", icon: Calculator, href: `${base}/ecofy-calculator` },
      { id: `${idPrefix}-ecofy-epc-agents`, label: "EPC agents", icon: Wrench, href: `${base}/ecofy-epc-agents` },
    ],
  };
}

function nbfcSettingsSubnav(idPrefix: string) {
  return {
    id: `${idPrefix}-nbfc-settings`,
    label: "NBFC",
    icon: Landmark,
    // A node, not a route. Never used for matching; present because every
    // other item in the tree has one.
    href: "/admin/settings",
    children: [
      {
        // E-259 — when iTarang pays each NBFC for the scrap batteries it buys.
        id: `${idPrefix}-nbfc-payments`,
        label: "Payments",
        icon: Wallet,
        href: "/admin/settings/payments",
      },
      {
        // E-254 — NBFC request SLA (auto-forward to dealer / auto-push to
        // NBFC). Moved under NBFC; same id, same route.
        id: `${idPrefix}-nbfc-request-sla`,
        label: "Request SLA",
        icon: Timer,
        href: "/admin/settings/nbfc-request-sla",
      },
      {
        // ID 204 — EMI follow-up / "EMI received" messages to customers.
        id: `${idPrefix}-nbfc-emi-messages`,
        label: "EMI messages",
        icon: MessageSquare,
        href: "/admin/settings/emi-messages",
      },
    ],
  };
}

// Settings → Loan Product (E-282). Same one-factory-per-role convention as
// nbfcSettingsSubnav below it: the admin and sales_head Settings groups have to
// stay in step, and a second hand-written copy is how they drift.
//
// A flat item rather than a sub-navigation node — there is one screen, and
// getActiveItemId() is longest-href-wins, so /admin/settings/loan-products
// beats /admin/settings (which beats /admin) when it is active.
//
// NOTE: distinct from the top-level /admin/loan-products screen, which is the
// NBFC product CATALOGUE. This one pins which of those products a city is
// offered by default. Different routes, no prefix collision.
function loanProductSettingsItem(idPrefix: string) {
  return {
    id: `${idPrefix}-loan-product-defaults`,
    label: "Loan product",
    icon: Coins,
    href: "/admin/settings/loan-products",
  };
}

// E-391 — Settings → NBFC routing rules (Battery Pool diagram 1 part 2): rules
// that send a file straight to one NBFC when Step 4 opens. Same factory
// convention as loanProductSettingsItem so the admin and sales_head groups match.
function nbfcRoutingSettingsItem(idPrefix: string) {
  return {
    id: `${idPrefix}-nbfc-routing`,
    label: "NBFC routing rules",
    icon: Route,
    href: "/admin/settings/nbfc-routing",
  };
}

// Settings → the digest screens (E-287/E-288). One factory per screen, same
// one-factory-per-role convention as loanProductSettingsItem above — the admin
// and sales_head Settings groups have to stay in step, and a second hand-written
// copy is how they drift.
//
// Flat items, not a sub-navigation node: there is one screen each, and
// getActiveItemId() is longest-href-wins, so /admin/settings/kyc-review beats
// /admin/settings (which beats /admin) when it is active.
//
// NOTE: each is distinct from the QUEUE it reports on — /admin/dealer-verification
// and /admin/kyc-review are the screens these digests summarise and link to.
// Different routes, no prefix collision.
//
// digest-registry.contract.test.ts asserts every registered digest kind has an
// entry here, so adding a kind without a way to configure it fails the build.
function dealerValidationDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-dealer-validation-digest`,
    label: "Dealer validation",
    icon: MailCheck,
    href: "/admin/settings/dealer-validation",
  };
}

function kycReviewDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-kyc-review-digest`,
    label: "KYC review",
    icon: MailCheck,
    href: "/admin/settings/kyc-review",
  };
}

function scrapBuybackDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-scrap-buyback-digest`,
    label: "Scrap / buyback report",
    icon: MailCheck,
    href: "/admin/settings/scrap-buyback",
  };
}

// B8 — the per-SPOC morning mail.
function salesDailyDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-sales-daily-digest`,
    label: "Sales daily report",
    icon: MailCheck,
    href: "/admin/settings/sales-daily",
  };
}

// R-17 — daily list of sales targets not accepted within 48 hours.
function targetsPendingDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-targets-pending-digest`,
    label: "Targets pending report",
    icon: MailCheck,
    href: "/admin/settings/targets-pending",
  };
}

// ID 204 — the daily line per lender for the EMI messages to customers.
function emiMessagesDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-emi-messages-digest`,
    label: "EMI messages report",
    icon: MailCheck,
    href: "/admin/settings/emi-messages-daily",
  };
}

// ID 194 — each ISR / ASM's own morning mail (switched on per role).
function myDayDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-my-day-digest`,
    label: "My day emails (ISR / ASM)",
    icon: MailCheck,
    href: "/admin/settings/my-day",
  };
}

// ID 212 — the morning list of callbacks missed the day before.
function missedCallbacksDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-missed-callbacks-digest`,
    label: "Missed callbacks report",
    icon: MailCheck,
    href: "/admin/settings/missed-callbacks",
  };
}

// 23 Nov 2026 — Battery Pool: the 9 PM NBFC files report.
function nbfcDailyDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-nbfc-daily-digest`,
    label: "NBFC daily report (9 PM)",
    icon: MailCheck,
    href: "/admin/settings/nbfc-daily",
  };
}

// 7 Dec 2026 — who used the WhatsApp numbers today, per employee (9 PM).
function waAdoptionDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-wa-adoption-digest`,
    label: "WhatsApp adoption report (9 PM)",
    icon: MailCheck,
    href: "/admin/settings/wa-adoption",
  };
}

// 251 item 9 — Monday's AI Analyst thumbs-down review mail.
function analystFeedbackDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-analyst-feedback-digest`,
    label: "AI Analyst review report",
    icon: MailCheck,
    href: "/admin/settings/analyst-feedback",
  };
}

// 251 item 23 — each person's AI Analyst morning questions, answered fresh at 09:00.
function analystDailyDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-analyst-daily-digest`,
    label: "AI Analyst morning questions",
    icon: MailCheck,
    href: "/admin/settings/analyst-daily",
  };
}

// R-15 — Monday's count of leads idle over 7 working days, per holder.
function idleWeeklyDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-idle-weekly-digest`,
    label: "Weekly idle leads report",
    icon: MailCheck,
    href: "/admin/settings/idle-weekly",
  };
}

// ID 85 — every lead time limit, dated, its change log and the office calendar.
// Admin edits; the CEO reads the same page.
function timeLimitsItem(idPrefix: string) {
  return {
    id: `${idPrefix}-time-limits`,
    label: "Time limits",
    icon: Timer,
    href: "/admin/settings/time-limits",
  };
}

// ID 166 — who opened which customer KYC file, and when (E-339). Admin and CEO.
function kycFileOpensItem(idPrefix: string) {
  return {
    id: `${idPrefix}-kyc-file-opens`,
    label: "KYC file opens",
    icon: ShieldCheck,
    href: "/admin/settings/file-access-log",
  };
}

// B9 — the buyback team's per-SPOC morning mail.
function buybackDailyDigestItem(idPrefix: string) {
  return {
    id: `${idPrefix}-buyback-daily-digest`,
    label: "Buyback daily report",
    icon: MailCheck,
    href: "/admin/settings/buyback-daily",
  };
}

// Settings → WhatsApp. Same shape as nbfcSettingsSubnav: one factory, called
// once per role that shows the settings group, so both roles stay in step.
function whatsappSettingsSubnav(idPrefix: string) {
  return {
    id: `${idPrefix}-whatsapp-settings`,
    label: "WhatsApp",
    icon: MessageSquare,
    // A node, not a route (see nbfcSettingsSubnav).
    href: "/admin/settings",
    children: [
      {
        // Bot reply language: English / Hindi / Hinglish. Global for every flow.
        id: `${idPrefix}-whatsapp-language`,
        label: "Language",
        icon: Languages,
        href: "/admin/settings/whatsapp/language",
      },
    ],
  };
}

// Per-role sections pinned BELOW COMMON_ITEMS.
//
// COMMON_ITEMS is appended to every role at the end of the build (see
// `menuItems` below), so anything inside a role's own array can only ever
// render ABOVE "EXPENSES / Submit Expense". A role whose last item must
// genuinely BE last goes here instead.
//
// Only sales_head uses this today; every other role's rendered nav is unchanged.
// The item keeps the id `sh-settings` on purpose — getActiveItemId() is
// longest-href-wins so /admin/settings still beats /admin, and the badge mapping
// further down keys on item.id.
const ROLE_TRAILING_SECTIONS: Record<string, any[]> = {
  sales_head: [
    {
      section: "Settings",
      items: [
        {
          // id and href keep their old "settings" spelling on purpose — the id
          // backs `data-testid="nav-sh-settings"` and the badge mapping below,
          // and the route is unchanged. Only the label the user reads differs.
          id: "sh-settings",
          label: "Notifications",
          icon: Bell,
          href: "/admin/settings",
        },
        {
          // E-246 — its own entry rather than a tab inside Notifications.
          // getActiveItemId() is longest-href-wins, so this beats
          // /admin/settings (which in turn beats /admin) when it is active.
          id: "sh-kyc-automation",
          label: "KYC automation",
          icon: ShieldCheck,
          href: "/admin/settings/kyc-automation",
        },
        {
          // E-392 — Battery Pool diagram 1 part 3: which customer KYC documents are asked.
          id: "sh-customer-kyc-docs",
          label: "Customer KYC documents",
          icon: FileCheck,
          href: "/admin/settings/customer-kyc-docs",
        },
        {
          // 23 Nov — who gets the act-on-it email / WhatsApp at the dealer check.
          id: "sh-dealer-check-alerts",
          label: "Dealer check alerts",
          icon: Bell,
          href: "/admin/settings/dealer-check",
        },
        {
          // 27 Nov — who hears about each file action, by bell / email / WhatsApp.
          id: "sh-file-action-alerts",
          label: "File action alerts",
          icon: Bell,
          href: "/admin/settings/file-action-alerts",
        },
        {
          // E-404 — Other Finance prices and rules (processing / disbursal charge, N days…).
          id: "sh-other-finance-settings",
          label: "Other/Self Finance settings",
          icon: HandCoins,
          href: "/admin/settings/other-finance",
        },
        dealerValidationDigestItem("sh"),
        kycReviewDigestItem("sh"),
        scrapBuybackDigestItem("sh"),
        salesDailyDigestItem("sh"),
        idleWeeklyDigestItem("sh"),
        missedCallbacksDigestItem("sh"),
        nbfcDailyDigestItem("sh"),
        waAdoptionDigestItem("sh"),
        analystFeedbackDigestItem("sh"),
        analystDailyDigestItem("sh"),
        targetsPendingDigestItem("sh"),
        emiMessagesDigestItem("sh"),
        myDayDigestItem("sh"),
        buybackDailyDigestItem("sh"),
        loanProductSettingsItem("sh"),
        nbfcRoutingSettingsItem("sh"),
        nbfcSettingsSubnav("sh"),
        whatsappSettingsSubnav("sh"),
        {
          // E-255 — Google Drive backup of every stored document. Own entry
          // beside the NBFC group, same reasoning.
          id: "sh-gdrive-mirror",
          label: "Drive backup",
          icon: CloudUpload,
          href: "/admin/settings/gdrive-mirror",
        },
        {
          // ID 182 (16 Oct, user): the Sales Head manages the iTarang house
          // team logins too. Same id as Admin's, so the redesigned menu puts
          // it in the same Settings slot.
          id: "house-team-logins",
          label: "House team logins",
          icon: UserPlus,
          href: "/admin/house-team-logins",
        },
        // E-410 — Trontek's managers, executives and master-data upload.
        { id: "admin-trontek", label: "Trontek team", icon: UserPlus, href: "/admin/trontek" },
        { id: "admin-trontek-performance", label: "Trontek performance", icon: TrendingUp, href: "/trontek/performance" },
        { id: "admin-trontek-targets", label: "Trontek targets", icon: Target, href: "/trontek/targets" },
        {
          // E-390 — Battery Pool diagram 1: the iTarang Admin dealer-assignment check.
          id: "dealer-checks",
          label: "Dealer checks",
          icon: UserCheck,
          href: "/admin/dealer-checks",
        },
        {
          // E-404 — Other Finance: dealer wallets, switches, EMI book.
          id: "other-finance-admin",
          label: "Other/Self Finance",
          icon: HandCoins,
          href: "/admin/other-finance",
        },
      ],
    },
  ],
};

// ID 91 — Reports for the CEO, Admin and Sales Head, as the redesign board's
// REPORTS group: Analyses (Lead sources, AI score accuracy, Meetings), Data
// downloads and Scheduled email reports, all on the shared /reports page. The
// older catalogue (daily activity, funnel, lost, handoff) stays one row below.
function reportsNav(idPrefix: "ceo" | "admin" | "sh") {
  return [
    {
      id: `${idPrefix}-reports`,
      label: "Analyses",
      icon: BarChart3,
      // A node, not a route (see nbfcSettingsSubnav).
      href: "/reports",
      children: [
        { id: `${idPrefix}-analysis-lead-sources`, label: "Lead sources", icon: BarChart3, href: "/reports?analysis=lead_sources" },
        { id: `${idPrefix}-analysis-ai-score`, label: "AI score accuracy", icon: BarChart3, href: "/reports?analysis=ai_score" },
        { id: `${idPrefix}-analysis-meetings`, label: "Meetings", icon: BarChart3, href: "/reports?analysis=meetings" },
        // 8 Dec 2026 (Kartik): the two plain sales-team reports.
        { id: `${idPrefix}-analysis-daily-activity`, label: "Daily activity", icon: BarChart3, href: "/reports?analysis=daily_activity" },
        { id: `${idPrefix}-analysis-target-achievement`, label: "Target achievement", icon: BarChart3, href: "/reports?analysis=target_achievement" },
      ],
    },
    { id: `${idPrefix}-data-downloads`, label: "Data downloads", icon: Download, href: "/reports?section=downloads" },
    { id: `${idPrefix}-scheduled-emails`, label: "Scheduled email reports", icon: Mail, href: "/reports?section=emails" },
    { id: `${idPrefix}-report-catalogue`, label: "Report catalogue", icon: FileText, href: "/admin/reports" },
    // 7 Dec 2026 — every product gets an adoption report; the WhatsApp numbers are the first.
    { id: `${idPrefix}-adoption-reports`, label: "Adoption reports", icon: Activity, href: "/admin/adoption" },
  ];
}

// The AI Analyst (the Data Analyst agent, a separate Python service proxied via
// /api/analyst/*). A `direct` group: one destination, rendered as a link in the
// section-header row rather than a collapsible heading, so it is one click from
// anywhere instead of hiding inside a closed section. It keeps `items` so
// getActiveItemId / activeSection / the badge passes treat it like any group.
const aiAnalystSection = (id: string, href: string) => ({
  section: "AI ANALYST",
  direct: true,
  items: [{ id, label: "AI analyst", icon: Sparkles, href }],
});

// E-316 — the Feature Request module is the whole workspace for the product
// head, tech head and developer logins.
const FEATURE_REQUESTS_SECTION = {
  section: "FEATURE REQUESTS",
  items: [{ id: "feature-requests", label: "Feature requests", icon: Lightbulb, href: "/feature-requests" }],
};

// E-410 — Trontek managers and management share one small menu.
const TRONTEK_MENU = [
  {
    section: "TRONTEK",
    items: [
      { id: "trontek-team", label: "My team", icon: UserPlus, href: "/trontek", exact: true },
      { id: "trontek-performance", label: "Performance", icon: TrendingUp, href: "/trontek/performance" },
      { id: "trontek-targets", label: "Targets", icon: Target, href: "/trontek/targets" },
      // 22 Dec 2026: view only. iTarang's Sales Head and CEO verify and decide.
      { id: "trontek-verification", label: "Dealer validation", icon: ShieldCheck, href: "/trontek/verification" },
      { id: "trontek-customer-kyc", label: "Customer KYC", icon: ShieldCheck, href: "/trontek/customer-kyc" },
      { id: "trontek-whatsapp", label: "WhatsApp", icon: MessageSquare, href: "/trontek/whatsapp" },
    ],
  },
];

const roleNavigation: Record<string, any[]> = {
  trontek_management: TRONTEK_MENU,
  trontek_manager: TRONTEK_MENU,
  product_head: [FEATURE_REQUESTS_SECTION],
  tech_head: [FEATURE_REQUESTS_SECTION],
  developer: [
    FEATURE_REQUESTS_SECTION,
    // 20 Dec 2026 (user): the partner directory, view and download only —
    // PARTNER_DIRECTORY_ROLES admits developer on the pages and their APIs.
    {
      section: "DIRECTORY",
      items: [
        { id: "dev-dealer-directory", label: "Dealer directory", icon: Building2, href: "/partner/dealers" },
        { id: "dev-customer-kyc", label: "Customer KYC", icon: ShieldCheck, href: "/partner/customer-kyc" },
      ],
    },
  ],
  ceo: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/ceo",
        },
        // E-358 — every dealer account, each with its account quotations.
        { id: "ceo-my-dealers", label: "My dealers", icon: Store, href: "/my-dealers" },
      ],
    },
    aiAnalystSection("ceo-ai-analyst", "/ceo/analyst"),
    {
      // E-307 — the CEO may open every /sales-head page and works the Ecofy
      // workspace with Sales Head rights (src/lib/ecofy/access.ts).
      section: "ECOFY",
      items: [ecofySubnav()],
    },
    {
      section: "PART 0 OVERSIGHT",
      items: [
        {
          id: "ceo-admin-dashboard",
          label: "Ops dashboard",
          icon: LayoutDashboard,
          href: "/admin",
        },
        {
          id: "ceo-escalations",
          label: "Escalations",
          icon: AlertTriangle,
          href: "/admin/escalations",
        },
        {
          // E-221 — quotes waiting for the CEO's decision (off the overview).
          id: "ceo-quotations",
          label: "Quote approvals",
          icon: FileCheck,
          href: "/ceo/quotations",
        },
        ...reportsNav("ceo"),
        {
          id: "ceo-sales-dashboard",
          label: "Sales dashboard",
          icon: TrendingUp,
          href: "/admin/reports/sales-dashboard",
        },
        {
          // R-17 — monthly targets: set, approve, push, track.
          id: "ceo-targets",
          label: "Targets",
          icon: TrendingUp,
          href: "/admin/targets",
        },
        // 23 Dec: Trontek's targets and performance report (view, and give incentives).
        { id: "ceo-trontek-targets", label: "Trontek targets", icon: Target, href: "/trontek/targets" },
        // The other Trontek pages, as in the Sales Head's and Admin's menus.
        { id: "ceo-trontek-team", label: "Trontek team", icon: UserPlus, href: "/admin/trontek" },
        { id: "ceo-trontek-performance", label: "Trontek performance", icon: TrendingUp, href: "/trontek/performance" },
        {
          // ID 82 — sales-ready leads nobody owns, longest wait first.
          id: "ceo-ready-to-assign",
          label: "Ready to assign",
          icon: UserPlus,
          href: "/admin/ready-to-assign",
        },
        {
          // ID 81 — the event / ad / list a lead came in on.
          id: "ceo-acquisition-campaigns",
          label: "Acquisition campaigns",
          icon: Radar,
          href: "/admin/acquisition-campaigns",
        },
        {
          // R-15 — idle leads, oldest first, reassign from the row.
          id: "ceo-needs-attention",
          label: "Needs attention",
          icon: AlertTriangle,
          href: "/admin/reports/needs-attention",
        },
        {
          // ID 36 — dead / non-responsive numbers; owner kept, repair puts the
          // lead back to work.
          id: "ceo-number-repair",
          label: "Number repair",
          icon: PhoneOff,
          href: "/admin/number-repair",
        },
        {
          // ID 79 — WhatsApp chat screenshots reps logged; reused images flagged.
          id: "ceo-whatsapp-screenshots",
          label: "WhatsApp screenshots",
          icon: ImageIcon,
          href: "/admin/whatsapp-screenshots",
        },
        {
          // R-18 — converted dealers' re-order health.
          id: "ceo-dealer-health",
          label: "Dealer health",
          icon: TrendingUp,
          href: "/admin/reports/dealer-health",
        },
        {
          // P1-1 / P1-2 — dealer accounts: owner, onboarded by, GSTIN.
          id: "ceo-accounts",
          label: "Accounts",
          icon: Building,
          href: "/admin/accounts",
        },
        {
          // E-322 (IDs 39, 71) — Vyapar / GSTR-1 import, SKUs, reconciliation.
          id: "ceo-invoice-ledger",
          label: "Invoice ledger",
          icon: Receipt,
          href: "/admin/reports/invoice-ledger",
        },
      ],
    },
    {
      section: "BUSINESS",
      items: [
        {
          id: "product-catalog",
          label: "Product catalog",
          icon: Package,
          href: "/product-catalog",
        },
        // E-230 — OEM Onboarding came off this slot and OEM Inventory Pricing
        // took its place, as asked on the 2026-08-06 call. The onboarding form
        // is not deleted: it still lives at /oem-onboarding and is still linked
        // from the sales_order_manager sidebar, which is who actually uses it.
        {
          id: "oem-pricing",
          label: "OEM inventory pricing",
          icon: Landmark,
          href: "/oem-pricing",
        },
        {
          id: "inventory-reports",
          label: "Inventory",
          icon: PieChart,
          href: "/inventory",
        },
        { id: "leads", label: "Leads", icon: Users, href: "/leads" },
        // 24 Nov (CRM items 5 + 7) — team leads with latest action/comment; Team visits tab.
        { id: "leads-team", label: "Team leads", icon: Users, href: "/leads/team" },
        { id: "transfer-requests", label: "Transfer requests", icon: ArrowRightLeft, href: "/leads/transfer-requests" },
        // 5 Dec — every PJP change across ASMs, by date / dealer / type, with CSV.
        // E-403 (7 Dec) — the manager's PJP summary: review, planned vs target, new vs repeat, outcomes.
        { id: "pjp-team", label: "Team PJP", icon: CalendarCheck, href: "/leads/team/pjp/summary" },
        { id: "pjp-tracking", label: "PJP tracking", icon: CalendarCheck, href: "/leads/team/pjp" },
        // E-399 — installation photos + invoice on sanctioned files.
        { id: "post-sanction-docs", label: "Post-sanction docs", icon: FileCheck, href: "/leads/post-sanction-docs" },
        { id: "deals", label: "Deals", icon: FileCheck, href: "/deals" },
        {
          id: "sales-invoices",
          label: "Sales invoices",
          icon: Receipt,
          href: "/ceo/invoices",
        },
        // ID 72 — revenue and gross margin by month and business type.
        {
          id: "revenue-costs",
          label: "Revenue & costs",
          icon: TrendingUp,
          href: "/ceo/finance",
        },
      ],
    },
    {
      section: "INTELLIGENCE",
      items: [
        {
          id: "intellicar",
          label: "IoT dashboard",
          icon: Battery,
          href: "/ceo/intellicar",
        },
        {
          id: "ceo-news",
          label: "Green energy news",
          icon: Newspaper,
          href: "/ceo/news",
        },
        timeLimitsItem("ceo"),
        kycFileOpensItem("ceo"),
      ],
    },
    {
      section: "NBFC APPROVALS",
      items: [
        {
          id: "nbfc-approvals",
          label: "Pending NBFC approvals",
          icon: ClipboardCheck,
          href: "/admin/nbfc/approvals",
        },
        {
          id: "financing-offer-approvals",
          label: "Financing approvals",
          icon: ClipboardCheck,
          href: "/admin/nbfc/financing-offers/approvals",
        },
        {
          id: "nbfc-directory",
          label: "NBFC directory",
          icon: Building,
          href: "/admin/nbfc",
        },
        {
          id: "loan-products",
          label: "Loan products",
          icon: Package,
          href: "/admin/loan-products",
        },
        {
          id: "nbfc-ecosystem",
          label: "Ecosystem overview",
          icon: PieChart,
          href: "/admin/nbfc/ecosystem-overview",
        },
      ],
    },
    {
      section: "ADMIN",
      items: [
        {
          id: "kyc-review",
          label: "KYC review",
          icon: Shield,
          href: "/admin/kyc-review",
        },
        {
          id: "product-review",
          label: "Product review",
          icon: Package,
          href: "/admin/product-review",
        },
        // Same console the Ops/sales_head persona uses at
        // /admin/dealer-verification — CEO gets the identical entry rather than
        // a parallel /ceo copy, so there is one queue and one set of actions.
        {
          id: "dealer-validation",
          label: "Dealer validation",
          icon: ClipboardCheck,
          href: "/admin/dealer-verification",
        },
        {
          id: "expense-approvals",
          label: "Expense approvals",
          icon: ClipboardCheck,
          href: "/ceo/expenses",
        },
        // E-316's "Feature Requests" entry is gone: the module is parked
        // (tracker ID 140, 10 Oct) — code kept, CEO menu and logins off.
        // E-230 — E-226's "OEM Price List" entry pointed at /ceo/oem-prices,
        // which now redirects to /oem-pricing under BUSINESS above. Two sidebar
        // entries onto one table is exactly the "multiple gates to reach one
        // single place" the same call objected to, so this one is gone rather
        // than repointed.
      ],
    },
    NEODOVE_SECTION,
    BUYBACK_ADMIN_SECTION,
  ],

  sales_head: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Sales dashboard",
          icon: LayoutDashboard,
          href: "/sales-head",
        },
        // E-358 — every dealer account, each with its account quotations.
        { id: "sh-my-dealers", label: "My dealers", icon: Store, href: "/my-dealers" },
      ],
    },
    aiAnalystSection("sh-ai-analyst", "/sales-head/analyst"),
    {
      section: "LEAD MANAGEMENT",
      items: [
        {
          id: "sh-admin-dashboard",
          label: "Ops dashboard",
          icon: LayoutDashboard,
          href: "/admin",
        },
        // "Leads Info" merged into /leads — one screen, one lead, one row.
        // sales_head was the only role carrying both entries.
        {
          id: "sh-leads",
          label: "Leads",
          icon: Users,
          href: "/leads",
        },
        // 24 Nov (CRM items 5 + 7) — team leads with latest action/comment; Team visits tab.
        { id: "sh-leads-team", label: "Team leads", icon: Users, href: "/leads/team" },
        { id: "sh-transfer-requests", label: "Transfer requests", icon: ArrowRightLeft, href: "/leads/transfer-requests" },
        { id: "sh-pjp-team", label: "Team PJP", icon: CalendarCheck, href: "/leads/team/pjp/summary" },
        { id: "sh-pjp-tracking", label: "PJP tracking", icon: CalendarCheck, href: "/leads/team/pjp" },
        // E-399 — installation photos + invoice on sanctioned files.
        { id: "sh-post-sanction-docs", label: "Post-sanction docs", icon: FileCheck, href: "/leads/post-sanction-docs" },
        {
          id: "sh-ai-intent",
          label: "AI intent learning",
          icon: GraduationCap,
          href: "/admin/ai-intent",
        },
        {
          id: "sh-ai-campaigns",
          label: "AI campaigns",
          icon: Megaphone,
          href: "/sales-head/campaigns",
          // Not `exact` — the detail route /sales-head/campaigns/[id] must
          // keep this item lit, same as the ASM twin.
        },
        {
          // E-393 — LinkedIn Outreach: keyword search, approved paced
          // invites / messages, reply inbox (tasks/linkedin-outreach-dev-plan.md).
          id: "sh-linkedin",
          label: "LinkedIn Scraper",
          icon: Linkedin,
          href: "/sales-head/linkedin",
        },
        {
          id: "sh-escalations",
          label: "Escalations",
          icon: AlertTriangle,
          href: "/admin/escalations",
        },
        {
          id: "sh-merge-requests",
          label: "Merge requests",
          icon: GitMerge,
          href: "/admin/merge-requests",
        },
        {
          id: "sh-onboarding-dropouts",
          label: "Onboarding dropouts",
          icon: UserMinus,
          href: "/admin/onboarding-dropouts",
        },
        {
          id: "sh-whatsapp-onboarding",
          label: "WhatsApp onboarding",
          icon: MessageSquare,
          href: "/admin/whatsapp-onboarding",
        },
        {
          id: "sh-lead-upload",
          label: "Bulk lead upload",
          icon: Upload,
          href: "/admin/upload",
        },
        {
          // ID 81 — the event / ad / list a lead came in on.
          id: "sh-acquisition-campaigns",
          label: "Acquisition campaigns",
          icon: Radar,
          href: "/admin/acquisition-campaigns",
        },
        ...reportsNav("sh"),
        {
          id: "sh-sales-dashboard",
          label: "Sales dashboard",
          icon: TrendingUp,
          href: "/admin/reports/sales-dashboard",
        },
        {
          // R-17 — monthly targets: set, approve, push, track.
          id: "sh-targets",
          label: "Targets",
          icon: TrendingUp,
          href: "/admin/targets",
        },
        {
          // ID 82 — sales-ready leads nobody owns, longest wait first.
          id: "sh-ready-to-assign",
          label: "Ready to assign",
          icon: UserPlus,
          href: "/admin/ready-to-assign",
        },
        {
          // R-15 — idle leads, oldest first, reassign from the row.
          id: "sh-needs-attention",
          label: "Needs attention",
          icon: AlertTriangle,
          href: "/admin/reports/needs-attention",
        },
        {
          // ID 36 — dead / non-responsive numbers; owner kept, repair puts the
          // lead back to work.
          id: "sh-number-repair",
          label: "Number repair",
          icon: PhoneOff,
          href: "/admin/number-repair",
        },
        {
          // ID 79 — WhatsApp chat screenshots reps logged; reused images flagged.
          id: "sh-whatsapp-screenshots",
          label: "WhatsApp screenshots",
          icon: ImageIcon,
          href: "/admin/whatsapp-screenshots",
        },
        {
          // R-18 — converted dealers' re-order health.
          id: "sh-dealer-health",
          label: "Dealer health",
          icon: TrendingUp,
          href: "/admin/reports/dealer-health",
        },
        {
          // ID 65 — dealer accounts: owner, onboarded by, GSTIN.
          id: "sh-account-management",
          label: "Account management",
          icon: Briefcase,
          href: "/admin/accounts",
        },
        // "Notifications" (formerly "Settings") used to sit here, buried in
        // LEAD MANAGEMENT. It now lives in ROLE_TRAILING_SECTIONS so it renders
        // last — see the note there.
      ],
    },
    {
      // E-307 — the Ecofy workspace: what iTarang Admin does inside Ecofy
      // (sandbox-ecofy.itarang.com), done from the CRM through the signed
      // Ecofy API. One node with a sub-navigation (E-259 mechanism); ids keep
      // the sh- prefix like every other sales_head entry.
      section: "ECOFY",
      items: [ecofySubnav()],
    },
    {
      section: "SALES",
      items: [
        { id: "deals", label: "Deals", icon: FileCheck, href: "/deals" },
        {
          id: "approvals",
          label: "Approvals",
          icon: FileText,
          href: "/sales-head/approvals",
        },
      ],
    },
    {
      section: "NBFC",
      items: [
        {
          id: "nbfc-onboard",
          label: "Onboard NBFC",
          icon: Building,
          href: "/admin/nbfc/new",
        },
        {
          id: "nbfc-directory",
          label: "NBFC directory",
          icon: Landmark,
          href: "/admin/nbfc",
        },
        {
          id: "loan-products",
          label: "Loan products",
          icon: Package,
          href: "/admin/loan-products",
        },
        {
          id: "nbfc-risk-cards",
          label: "Risk cards",
          icon: AlertTriangle,
          href: "/admin/nbfc/risk-cards",
        },
        // [E-234] The Auction Control Centre. Its eight endpoints have existed
        // since E-069/E-070 with no screen and no nav entry, so pause / extend /
        // reduce / reserve-price / approve-winner / cancel were reachable only
        // by hand-written curl. This is the first way in.
        {
          id: "nbfc-auction-control",
          label: "Auction control",
          icon: Gavel,
          href: "/admin/nbfc/auction",
        },
        // BRD §19-adjacent: sell-through, realisation, and the scheduler health
        // card. That ticker is the only thing that closes an auction and it has
        // no other surface — if it stops, bidding runs past every deadline and
        // nothing says so.
        {
          id: "nbfc-auction-analytics",
          label: "Auction performance",
          icon: Gavel,
          href: "/admin/nbfc/auction/analytics",
        },
        // [E-258] The buying end of the NBFC scrap trade. A battery that fails
        // inspection is excluded from the auction by design, so the `scrap`
        // stage had no buyer at all until this desk existed.
        {
          id: "nbfc-scrap-desk",
          label: "Scrap purchase",
          icon: Recycle,
          href: "/admin/nbfc/scrap",
        },
        // [E-270] The workshop end of the NBFC refurbishment loop: batches
        // sent by NBFCs, the timeline/estimate proposal, both trucks, and the
        // per-battery work panel.
        {
          id: "nbfc-refurb-desk",
          label: "Refurbishment",
          icon: Wrench,
          href: "/admin/nbfc/refurbishment",
        },
        // [E-292] The refurbisher partner directory: who does the physical
        // work in the v3 flow, and their portal logins.
        {
          id: "nbfc-refurbishers",
          label: "Refurbishers",
          icon: Wrench,
          href: "/admin/nbfc/refurbishers",
        },
        {
          id: "nbfc-my-drafts",
          label: "My submitted drafts",
          icon: FileText,
          href: "/admin/nbfc?owner=me",
        },
      ],
    },
    // Dealer Scraper removed — now lives inside /leads as a tab
    {
      section: "ADMIN",
      items: [
        {
          id: "kyc-review",
          label: "KYC review",
          icon: Shield,
          href: "/admin/kyc-review",
        },
        {
          // ID 182 / 183: files the iTarang house pushed to dealers — open one
          // to act for its dealer.
          id: "pushed-files",
          label: "Moved files",
          icon: Handshake,
          href: "/admin/kyc-review/pushed-files",
        },
        {
          id: "product-review",
          label: "Product review",
          icon: Package,
          href: "/admin/product-review",
        },
        {
          id: "dealer-validation",
          label: "Dealer validation",
          icon: ClipboardCheck,
          href: "/admin/dealer-verification",
        },
      ],
    },
    {
      section: "INVENTORY",
      items: [
        {
          id: "admin-inventory",
          label: "Inventory",
          icon: PieChart,
          href: "/admin/inventory",
        },
        {
          id: "admin-product-master",
          label: "Product master",
          icon: Package,
          href: "/admin/product-master",
        },
        {
          id: "admin-inventory-upload",
          label: "Bulk upload",
          icon: ShoppingCart,
          href: "/admin/inventory/upload",
        },
        {
          id: "admin-inventory-add",
          label: "Add item",
          icon: Package,
          href: "/admin/inventory/add",
        },
        {
          id: "admin-inventory-ageing",
          label: "Ageing report",
          icon: Package,
          href: "/admin/inventory/ageing-report",
        },
        {
          id: "admin-inventory-transfer",
          label: "Transfer",
          icon: ShoppingCart,
          href: "/admin/inventory/transfer",
        },
      ],
    },
    // Store R-19 (27 Oct): the ECOMMERCE > Products entry is gone for every
    // role — the online store's catalogue is no longer edited from the CRM.
    // The /sales-head/ecommerce pages and /api/ecommerce routes stay until
    // nothing calls them.
    {
      section: "EXPENSES",
      items: [
        {
          id: "sh-ai-expense-tracker",
          label: "AI expense tracker",
          icon: Receipt,
          href: "/admin/expense-tracker",
        },
      ],
    },
    {
      section: "CALCULATOR",
      items: [
        {
          id: "sh-calculator",
          label: "Loan calculator",
          icon: Calculator,
          href: "/admin/calculator",
        },
        {
          id: "sh-calculator-history",
          label: "Search history",
          icon: History,
          href: "/admin/calculator/search-history",
        },
      ],
    },
    NEODOVE_MANAGE_SECTION,
    BUYBACK_ADMIN_SECTION,
  ],

  /**
   * Partner login (chirag) — three surfaces no other role holds together:
   * sales-head-level lead management + NeoDove, ASM-level PI (quotation)
   * raising with CEO approval, and the full Battery Buyback admin module.
   * Every href here has a matching grant: middleware sharedRouteAccess for the
   * /admin/* rows, the role arrays in src/lib/leads/access.ts and the
   * inside-sales API routes, BUYBACK_ADMIN_ROLES for the buyback section. A
   * link this role can see but not open is worse than no link, so nothing is
   * listed that the API would 403 — Ops Dashboard (/admin) is deliberately
   * absent.
   */
  partner: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/partner",
          exact: true,
        },
      ],
    },
    {
      section: "MY WORK",
      items: [
        {
          id: "partner-my-leads",
          label: "My leads",
          icon: ListChecks,
          href: "/partner/leads",
          // Not `exact` — /partner/lead/[id] must keep this lit (longest match).
        },
        {
          id: "partner-quotations",
          label: "My quotes (PI)",
          icon: Receipt,
          href: "/partner/quotations",
        },
        // E-358 — every dealer account, each with its account quotations.
        { id: "partner-my-dealers", label: "My dealers", icon: Store, href: "/my-dealers" },
        // 15 Dec — every dealer and every customer's KYC: view and download only.
        { id: "partner-dealer-directory", label: "Dealer directory", icon: Building2, href: "/partner/dealers" },
        { id: "partner-customer-kyc", label: "Customer KYC", icon: ShieldCheck, href: "/partner/customer-kyc" },
        // 5 Dec — every ASM's PJP changes, by date / dealer / type, with CSV.
        { id: "partner-pjp-team", label: "Team PJP", icon: CalendarCheck, href: "/leads/team/pjp/summary" },
        { id: "partner-pjp-tracking", label: "PJP tracking", icon: CalendarCheck, href: "/leads/team/pjp" },
      ],
    },
    {
      section: "LEAD MANAGEMENT",
      items: [
        {
          id: "partner-leads",
          label: "Leads",
          icon: Users,
          href: "/leads",
          exact: true,
        },
        {
          id: "partner-new-lead",
          label: "Create lead",
          icon: UserPlus,
          href: "/leads/new",
        },
        {
          id: "partner-ai-intent",
          label: "AI intent learning",
          icon: GraduationCap,
          href: "/admin/ai-intent",
        },
        {
          id: "partner-ai-campaigns",
          label: "AI campaigns",
          icon: Megaphone,
          href: "/partner/campaigns",
        },
        {
          id: "partner-escalations",
          label: "Escalations",
          icon: AlertTriangle,
          href: "/admin/escalations",
        },
        {
          id: "partner-merge-requests",
          label: "Merge requests",
          icon: GitMerge,
          href: "/admin/merge-requests",
        },
        {
          id: "partner-onboarding-dropouts",
          label: "Onboarding dropouts",
          icon: UserMinus,
          href: "/admin/onboarding-dropouts",
        },
        {
          id: "partner-whatsapp-onboarding",
          label: "WhatsApp onboarding",
          icon: MessageSquare,
          href: "/admin/whatsapp-onboarding",
        },
        {
          id: "partner-lead-upload",
          label: "Bulk lead upload",
          icon: Upload,
          href: "/admin/upload",
        },
        {
          // ID 81 — the event / ad / list a lead came in on.
          id: "partner-acquisition-campaigns",
          label: "Acquisition campaigns",
          icon: Radar,
          href: "/admin/acquisition-campaigns",
        },
        {
          id: "partner-reports",
          label: "Reports",
          icon: BarChart3,
          href: "/admin/reports",
        },
        {
          id: "partner-sales-dashboard",
          label: "Sales dashboard",
          icon: TrendingUp,
          href: "/admin/reports/sales-dashboard",
        },
        {
          // ID 82 — sales-ready leads nobody owns, longest wait first.
          id: "partner-ready-to-assign",
          label: "Ready to assign",
          icon: UserPlus,
          href: "/admin/ready-to-assign",
        },
        {
          // R-15 — idle leads, oldest first, reassign from the row.
          id: "partner-needs-attention",
          label: "Needs attention",
          icon: AlertTriangle,
          href: "/admin/reports/needs-attention",
        },
        {
          // R-18 — converted dealers' re-order health.
          id: "partner-dealer-health",
          label: "Dealer health",
          icon: TrendingUp,
          href: "/admin/reports/dealer-health",
        },
      ],
    },
    {
      // ID 174 decision 5 — partner (Chirag) gets inventory; adding stock
      // follows the ID 173 rule (any dealer).
      section: "INVENTORY",
      items: [
        {
          id: "partner-inventory",
          label: "Inventory",
          icon: PieChart,
          href: "/admin/inventory",
        },
        {
          id: "partner-product-master",
          label: "Product master",
          icon: Package,
          href: "/admin/product-master",
        },
        {
          id: "partner-inventory-upload",
          label: "Bulk upload",
          icon: ShoppingCart,
          href: "/admin/inventory/upload",
        },
        {
          // ID 174 — new battery invoices whose serials are not in stock yet.
          id: "partner-stock-tasks",
          label: "Stock to upload",
          icon: Package,
          href: "/admin/inventory/stock-tasks",
        },
      ],
    },
    NEODOVE_SECTION,
    BUYBACK_ADMIN_SECTION,
  ],

  sales_manager: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/sales-manager",
        },
      ],
    },
    {
      section: "SALES",
      items: [
        { id: "leads", label: "My leads", icon: Users, href: "/leads" },
        // 24 Nov (CRM items 5 + 7) — team leads with latest action/comment; Team visits tab.
        { id: "leads-team", label: "Team leads", icon: Users, href: "/leads/team" },
        { id: "transfer-requests", label: "Transfer requests", icon: ArrowRightLeft, href: "/leads/transfer-requests" },
        // E-399 — installation photos + invoice on sanctioned files.
        { id: "post-sanction-docs", label: "Post-sanction docs", icon: FileCheck, href: "/leads/post-sanction-docs" },
        // ID 5 — the dealers this user owns, with "Order placed".
        { id: "sm-my-dealers", label: "My dealers", icon: Store, href: "/my-dealers" },
        {
          // ID 82 — sales-ready leads nobody owns, longest wait first.
          id: "sm-ready-to-assign",
          label: "Ready to assign",
          icon: UserPlus,
          href: "/admin/ready-to-assign",
        },
        {
          // ID 81 — the event / ad / list a lead came in on.
          id: "sm-acquisition-campaigns",
          label: "Acquisition campaigns",
          icon: Radar,
          href: "/admin/acquisition-campaigns",
        },
        { id: "deals", label: "My deals", icon: FileCheck, href: "/deals" },
        {
          id: "ai-calls",
          label: "AI calls",
          icon: Phone,
          href: "/sales-manager/ai-calls",
        },
        {
          // ID 36 — dead / non-responsive numbers; owner kept, repair puts the
          // lead back to work.
          id: "sm-number-repair",
          label: "Number repair",
          icon: PhoneOff,
          href: "/admin/number-repair",
        },
        {
          // ID 79 — WhatsApp chat screenshots reps logged; reused images flagged.
          id: "sm-whatsapp-screenshots",
          label: "WhatsApp screenshots",
          icon: ImageIcon,
          href: "/admin/whatsapp-screenshots",
        },
      ],
    },
    // Dealer Prospecting section removed — scraped leads now live inside /leads as a tab
    NEODOVE_SECTION,
  ],

  inventory_manager: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/inventory-manager",
        },
        // ID 13 — Reports › Data downloads (the Inventory dataset).
        {
          id: "im-data-downloads",
          label: "Data downloads",
          icon: BarChart3,
          href: "/admin/reports",
        },
      ],
    },
    {
      section: "INVENTORY",
      items: [
        {
          id: "product-catalog",
          label: "Product catalog",
          icon: Package,
          href: "/product-catalog",
        },
        {
          id: "admin-inventory",
          label: "Inventory",
          icon: PieChart,
          href: "/admin/inventory",
        },
        {
          id: "admin-product-master",
          label: "Product master",
          icon: Package,
          href: "/admin/product-master",
        },
        {
          id: "admin-inventory-upload",
          label: "Bulk upload",
          icon: ShoppingCart,
          href: "/admin/inventory/upload",
        },
        {
          // ID 174 — new battery invoices whose serials are not in stock yet.
          id: "im-stock-tasks",
          label: "Stock to upload",
          icon: Package,
          href: "/admin/inventory/stock-tasks",
        },
        {
          id: "admin-inventory-ageing",
          label: "Ageing report",
          icon: Package,
          href: "/admin/inventory/ageing-report",
        },
        {
          id: "admin-inventory-transfer",
          label: "Transfer",
          icon: ShoppingCart,
          href: "/admin/inventory/transfer",
        },
      ],
    },
  ],

  admin: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Sales dashboard",
          icon: LayoutDashboard,
          href: "/admin",
        },
      ],
    },
    {
      section: "LEAD MANAGEMENT",
      items: [
        // Repointed, not deleted: this was admin's ONLY route into leads —
        // the admin nav had no /leads entry — so removing it would have taken
        // admin off the merged screen entirely.
        {
          id: "admin-leads",
          label: "Leads",
          icon: Users,
          href: "/leads",
        },
        // 24 Nov (CRM items 5 + 7) — team leads with latest action/comment; Team visits tab.
        { id: "admin-leads-team", label: "Team leads", icon: Users, href: "/leads/team" },
        { id: "admin-transfer-requests", label: "Transfer requests", icon: ArrowRightLeft, href: "/leads/transfer-requests" },
        { id: "admin-pjp-team", label: "Team PJP", icon: CalendarCheck, href: "/leads/team/pjp/summary" },
        { id: "admin-pjp-tracking", label: "PJP tracking", icon: CalendarCheck, href: "/leads/team/pjp" },
        // E-399 — installation photos + invoice on sanctioned files.
        { id: "admin-post-sanction-docs", label: "Post-sanction docs", icon: FileCheck, href: "/leads/post-sanction-docs" },
        {
          id: "admin-escalations",
          label: "Escalations",
          icon: AlertTriangle,
          href: "/admin/escalations",
        },
        {
          id: "admin-merge-requests",
          label: "Merge requests",
          icon: GitMerge,
          href: "/admin/merge-requests",
        },
        {
          id: "admin-onboarding-dropouts",
          label: "Onboarding dropouts",
          icon: UserMinus,
          href: "/admin/onboarding-dropouts",
        },
        {
          id: "admin-whatsapp-onboarding",
          label: "WhatsApp onboarding",
          icon: MessageSquare,
          href: "/admin/whatsapp-onboarding",
        },
        {
          id: "admin-lead-upload",
          label: "Bulk lead upload",
          icon: Upload,
          href: "/admin/upload",
        },
        {
          // ID 81 — the event / ad / list a lead came in on.
          id: "admin-acquisition-campaigns",
          label: "Acquisition campaigns",
          icon: Radar,
          href: "/admin/acquisition-campaigns",
        },
        ...reportsNav("admin"),
        {
          id: "admin-sales-dashboard",
          label: "Sales dashboard",
          icon: TrendingUp,
          href: "/admin/reports/sales-dashboard",
        },
        {
          // R-17 — monthly targets: set, approve, push, track.
          id: "admin-targets",
          label: "Targets",
          icon: TrendingUp,
          href: "/admin/targets",
        },
        {
          // ID 82 — sales-ready leads nobody owns, longest wait first.
          id: "admin-ready-to-assign",
          label: "Ready to assign",
          icon: UserPlus,
          href: "/admin/ready-to-assign",
        },
        {
          // R-15 — idle leads, oldest first, reassign from the row.
          id: "admin-needs-attention",
          label: "Needs attention",
          icon: AlertTriangle,
          href: "/admin/reports/needs-attention",
        },
        {
          // ID 36 — dead / non-responsive numbers; owner kept, repair puts the
          // lead back to work.
          id: "admin-number-repair",
          label: "Number repair",
          icon: PhoneOff,
          href: "/admin/number-repair",
        },
        {
          // ID 79 — WhatsApp chat screenshots reps logged; reused images flagged.
          id: "admin-whatsapp-screenshots",
          label: "WhatsApp screenshots",
          icon: ImageIcon,
          href: "/admin/whatsapp-screenshots",
        },
        {
          // R-18 — converted dealers' re-order health.
          id: "admin-dealer-health",
          label: "Dealer health",
          icon: TrendingUp,
          href: "/admin/reports/dealer-health",
        },
        {
          // P1-1 / P1-2 — dealer accounts: owner, onboarded by, GSTIN.
          id: "admin-accounts",
          label: "Accounts",
          icon: Building,
          href: "/admin/accounts",
        },
        {
          // E-322 (IDs 39, 71) — Vyapar / GSTR-1 import, SKUs, reconciliation.
          id: "admin-invoice-ledger",
          label: "Invoice ledger",
          icon: Receipt,
          href: "/admin/reports/invoice-ledger",
        },
        {
          id: "admin-settings",
          label: "Notifications",
          icon: Bell,
          href: "/admin/settings",
        },
        {
          // E-250 — where AI-call corrections become model instructions.
          // Curator-only (admin / ceo / sales_head), unlike the correcting
          // itself, which every reviewer role can do from a lead.
          id: "admin-ai-intent",
          label: "AI intent learning",
          icon: GraduationCap,
          href: "/admin/ai-intent",
        },
        {
          // E-246 — own entry, not a tab. See the sales_head block above.
          id: "admin-kyc-automation",
          label: "KYC automation",
          icon: ShieldCheck,
          href: "/admin/settings/kyc-automation",
        },
        {
          // E-392 — Battery Pool diagram 1 part 3: which customer KYC documents are asked.
          id: "admin-customer-kyc-docs",
          label: "Customer KYC documents",
          icon: FileCheck,
          href: "/admin/settings/customer-kyc-docs",
        },
        {
          // 23 Nov — who gets the act-on-it email / WhatsApp at the dealer check.
          id: "admin-dealer-check-alerts",
          label: "Dealer check alerts",
          icon: Bell,
          href: "/admin/settings/dealer-check",
        },
        {
          // 27 Nov — who hears about each file action, by bell / email / WhatsApp.
          id: "admin-file-action-alerts",
          label: "File action alerts",
          icon: Bell,
          href: "/admin/settings/file-action-alerts",
        },
        {
          // E-404 — Other Finance prices and rules.
          id: "admin-other-finance-settings",
          label: "Other/Self Finance settings",
          icon: HandCoins,
          href: "/admin/settings/other-finance",
        },
        dealerValidationDigestItem("admin"),
        kycReviewDigestItem("admin"),
        scrapBuybackDigestItem("admin"),
        salesDailyDigestItem("admin"),
        idleWeeklyDigestItem("admin"),
        missedCallbacksDigestItem("admin"),
        nbfcDailyDigestItem("admin"),
        waAdoptionDigestItem("admin"),
        analystFeedbackDigestItem("admin"),
        analystDailyDigestItem("admin"),
        targetsPendingDigestItem("admin"),
        emiMessagesDigestItem("admin"),
        myDayDigestItem("admin"),
        buybackDailyDigestItem("admin"),
        timeLimitsItem("admin"),
        kycFileOpensItem("admin"),
        loanProductSettingsItem("admin"),
        nbfcRoutingSettingsItem("admin"),
        nbfcSettingsSubnav("admin"),
        whatsappSettingsSubnav("admin"),
        {
          // E-255 — own entry, not a tab. See the sales_head block above.
          id: "admin-gdrive-mirror",
          label: "Drive backup",
          icon: CloudUpload,
          href: "/admin/settings/gdrive-mirror",
        },
      ],
    },
    NEODOVE_MANAGE_SECTION,
    {
      section: "REVIEW",
      items: [
        {
          id: "kyc-review",
          label: "KYC review",
          icon: Shield,
          href: "/admin/kyc-review",
        },
        {
          // ID 182 / 183: files the iTarang house pushed to dealers — open one
          // to act for its dealer.
          id: "pushed-files",
          label: "Moved files",
          icon: Handshake,
          href: "/admin/kyc-review/pushed-files",
        },
        {
          id: "product-review",
          label: "Product review",
          icon: Package,
          href: "/admin/product-review",
        },
        {
          // ID 182: one login per iTarang team member under the house dealer.
          id: "house-team-logins",
          label: "House team logins",
          icon: UserPlus,
          href: "/admin/house-team-logins",
        },
        // E-410 — Trontek's managers, executives and master-data upload.
        { id: "admin-trontek", label: "Trontek team", icon: UserPlus, href: "/admin/trontek" },
        { id: "admin-trontek-performance", label: "Trontek performance", icon: TrendingUp, href: "/trontek/performance" },
        { id: "admin-trontek-targets", label: "Trontek targets", icon: Target, href: "/trontek/targets" },
        {
          // E-390 — Battery Pool diagram 1: the iTarang Admin dealer-assignment check.
          id: "dealer-checks",
          label: "Dealer checks",
          icon: UserCheck,
          href: "/admin/dealer-checks",
        },
        {
          // E-404 — Other Finance: dealer wallets, switches, EMI book.
          id: "other-finance-admin",
          label: "Other/Self Finance",
          icon: HandCoins,
          href: "/admin/other-finance",
        },
      ],
    },
    {
      section: "INVENTORY",
      items: [
        {
          id: "admin-inventory",
          label: "Inventory",
          icon: PieChart,
          href: "/admin/inventory",
        },
        {
          id: "admin-product-master",
          label: "Product master",
          icon: Package,
          href: "/admin/product-master",
        },
        // E-230 — the same screen the CEO reaches under BUSINESS. Admin is
        // authorised for it everywhere else (the API allows ceo + admin, the
        // middleware gate allows ceo + admin, and both price notifications go
        // to PRICE_KEEPERS = admin + ceo with href "/oem-pricing"), so without
        // this entry an admin could follow a notification INTO the screen and
        // then have no way back to it.
        //
        // Next to Product Master rather than with the stock movements below:
        // both are reference data about what we sell, and this screen prices
        // exactly the models that one defines. Deliberately NOT added to the
        // sales_head or inventory_manager copies of this section — the route
        // gate admits ceo and admin only, so a link there would just bounce.
        {
          id: "admin-oem-pricing",
          label: "OEM inventory pricing",
          icon: Landmark,
          href: "/oem-pricing",
        },
        {
          id: "admin-inventory-upload",
          label: "Bulk upload",
          icon: ShoppingCart,
          href: "/admin/inventory/upload",
        },
        {
          // ID 174 — new battery invoices whose serials are not in stock yet.
          id: "admin-stock-tasks",
          label: "Stock to upload",
          icon: Package,
          href: "/admin/inventory/stock-tasks",
        },
        {
          id: "admin-inventory-add",
          label: "Add item",
          icon: Package,
          href: "/admin/inventory/add",
        },
        {
          id: "admin-inventory-ageing",
          label: "Ageing report",
          icon: Package,
          href: "/admin/inventory/ageing-report",
        },
        {
          id: "admin-inventory-transfer",
          label: "Transfer",
          icon: ShoppingCart,
          href: "/admin/inventory/transfer",
        },
      ],
    },
    {
      section: "EXPENSES",
      items: [
        {
          id: "admin-ai-expense-tracker",
          label: "AI expense tracker",
          icon: Receipt,
          href: "/admin/expense-tracker",
        },
      ],
    },
    {
      section: "CALCULATOR",
      items: [
        {
          id: "admin-calculator",
          label: "Loan calculator",
          icon: Calculator,
          href: "/admin/calculator",
        },
        {
          id: "admin-calculator-history",
          label: "Search history",
          icon: History,
          href: "/admin/calculator/search-history",
        },
      ],
    },
    BUYBACK_ADMIN_SECTION,
  ],

  /**
   * IT Dashboard — the security surface, split out of the admin and CEO navs so
   * the vulnerability detail (live exploit reproductions, unauthenticated PII
   * endpoints) sits behind its own login rather than every business one. The
   * `it` role has no other pages by design.
   */
  it: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "it-dashboard",
          label: "IT dashboard",
          icon: LayoutDashboard,
          href: "/it",
        },
      ],
    },
    {
      section: "SECURITY",
      items: [
        {
          id: "it-security",
          label: "Security risk",
          icon: ShieldAlert,
          href: "/it/security",
        },
        {
          id: "it-security-live",
          label: "Live attacks",
          icon: Radar,
          href: "/it/security/live",
        },
      ],
    },
  ],

  service_engineer: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/service-engineer",
        },
      ],
    },
    {
      section: "PDI",
      items: [
        {
          id: "pdi-queue",
          label: "PDI queue",
          icon: FileCheck,
          href: "/service-engineer/pdi-queue",
        },
      ],
    },
  ],

  business_head: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/business-head",
        },
      ],
    },
    {
      section: "MANAGEMENT",
      items: [
        {
          id: "approvals",
          label: "Approvals",
          icon: FileCheck,
          href: "/business-head/approvals",
        },
        {
          id: "credits",
          label: "Credit management",
          icon: Landmark,
          href: "/business-head/credits",
        },
      ],
    },
    {
      section: "ADMIN",
      items: [
        {
          id: "bh-sales-dashboard",
          label: "Sales dashboard",
          icon: TrendingUp,
          href: "/admin/reports/sales-dashboard",
        },
        {
          // 7 Dec 2026 — WhatsApp adoption per employee, and the other products' reports.
          id: "bh-adoption-reports",
          label: "Adoption reports",
          icon: Activity,
          href: "/admin/adoption",
        },
        {
          // ID 82 — sales-ready leads nobody owns, longest wait first.
          id: "bh-ready-to-assign",
          label: "Ready to assign",
          icon: UserPlus,
          href: "/admin/ready-to-assign",
        },
        {
          // ID 81 — the event / ad / list a lead came in on.
          id: "bh-acquisition-campaigns",
          label: "Acquisition campaigns",
          icon: Radar,
          href: "/admin/acquisition-campaigns",
        },
        {
          // ID 12 — the Funnel tab (onboarded / KYC / disbursed / rejected).
          id: "bh-reports",
          label: "Reports",
          icon: BarChart3,
          href: "/admin/reports",
        },
        {
          // R-18 — converted dealers' re-order health.
          id: "bh-dealer-health",
          label: "Dealer health",
          icon: TrendingUp,
          href: "/admin/reports/dealer-health",
        },
        {
          // R-17 — monthly targets: set, approve, push, track.
          id: "bh-targets",
          label: "Targets",
          icon: TrendingUp,
          href: "/admin/targets",
        },
        {
          // ID 36 — dead / non-responsive numbers; owner kept, repair puts the
          // lead back to work.
          id: "bh-number-repair",
          label: "Number repair",
          icon: PhoneOff,
          href: "/admin/number-repair",
        },
        {
          // ID 79 — WhatsApp chat screenshots reps logged; reused images flagged.
          id: "bh-whatsapp-screenshots",
          label: "WhatsApp screenshots",
          icon: ImageIcon,
          href: "/admin/whatsapp-screenshots",
        },
        {
          id: "kyc-review",
          label: "KYC review",
          icon: Shield,
          href: "/admin/kyc-review",
        },
        {
          id: "product-review",
          label: "Product review",
          icon: Package,
          href: "/admin/product-review",
        },
      ],
    },
    NEODOVE_SECTION,
    BUYBACK_ADMIN_SECTION,
  ],

  finance_controller: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/finance-controller",
        },
      ],
    },
    {
      section: "FINANCE",
      items: [
        {
          id: "invoices",
          label: "Invoices",
          icon: FileText,
          href: "/finance-controller/invoices",
        },
        {
          id: "payments",
          label: "Payments",
          icon: Landmark,
          href: "/finance-controller/payments",
        },
        {
          id: "credits",
          label: "Credits",
          icon: Briefcase,
          href: "/finance-controller/credits",
        },
        {
          // E-322 (IDs 39, 71) — Vyapar / GSTR-1 import, voids, reconciliation.
          id: "invoice-ledger",
          label: "Invoice ledger",
          icon: Receipt,
          href: "/admin/reports/invoice-ledger",
        },
        {
          // ID 166 (18 Oct): Finance opens every expense bill, so it gets the tracker.
          id: "fc-ai-expense-tracker",
          label: "AI expense tracker",
          icon: Receipt,
          href: "/admin/expense-tracker",
        },
      ],
    },
    {
      section: "REPORTS",
      items: [
        {
          // ID 12 — the Funnel tab; the only tab this role is shown there.
          id: "fc-funnel",
          label: "Funnel counts",
          icon: BarChart3,
          href: "/admin/reports",
        },
      ],
    },
  ],

  sales_order_manager: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/sales-order-manager",
        },
      ],
    },
    {
      section: "OPERATIONS",
      items: [
        {
          id: "oem-onboarding",
          label: "OEM onboarding",
          icon: Building,
          href: "/sales-order-manager/oem-onboarding",
        },
        {
          id: "provisions",
          label: "Provisions",
          icon: FileText,
          href: "/sales-order-manager/provisions",
        },
        {
          id: "orders",
          label: "Orders",
          icon: ShoppingCart,
          href: "/sales-order-manager/orders",
        },
        {
          id: "pi-invoices",
          label: "PI & invoices",
          icon: Receipt,
          href: "/sales-order-manager/pi-invoices",
        },
      ],
    },
  ],

  sales_executive: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/sales-executive",
        },
      ],
    },
    {
      section: "SALES",
      items: [
        { id: "leads", label: "My leads", icon: Users, href: "/leads" },
        // 24 Nov (CRM items 5 + 7) — team leads with latest action/comment; Team visits tab.
        { id: "leads-team", label: "Team leads", icon: Users, href: "/leads/team" },
        { id: "transfer-requests", label: "Transfer requests", icon: ArrowRightLeft, href: "/leads/transfer-requests" },
        // E-399 — installation photos + invoice on sanctioned files.
        { id: "post-sanction-docs", label: "Post-sanction docs", icon: FileCheck, href: "/leads/post-sanction-docs" },
        { id: "deals", label: "My deals", icon: FileCheck, href: "/deals" },
        // ID 5 — the dealers this user owns, with "Order placed".
        { id: "se-my-dealers", label: "My dealers", icon: Store, href: "/my-dealers" },
      ],
    },
  ],

  sales_insight: [
    {
      section: "INSIGHTS",
      items: [
        {
          id: "converted-leads",
          label: "Converted leads",
          icon: TrendingUp,
          href: "/sales-insight",
        },
      ],
    },
  ],

  inside_sales_rep: [
    {
      section: "INSIDE SALES",
      items: [
        {
          id: "my-queue",
          label: "My queue",
          icon: ListChecks,
          href: "/inside-sales",
        },
        // E-307 — Ecofy leads the Sales Head assigned to this ISR + the calculator.
        ecofyWorkerSubnav("is", "/inside-sales"),
        // ID 5 — the dealers this user owns, with "Order placed".
        { id: "is-my-dealers", label: "My dealers", icon: Store, href: "/my-dealers" },
        // 24 Nov (CRM items 5 + 7) — team leads with latest action/comment; Team visits tab.
        { id: "is-team-leads", label: "Team leads", icon: Users, href: "/leads/team" },
        { id: "is-transfer-requests", label: "Transfer requests", icon: ArrowRightLeft, href: "/leads/transfer-requests" },
        // E-399 — installation photos + invoice on sanctioned files.
        { id: "is-post-sanction-docs", label: "Post-sanction docs", icon: FileCheck, href: "/leads/post-sanction-docs" },
        {
          id: "is-performance",
          label: "My performance",
          icon: TrendingUp,
          href: "/inside-sales/performance",
        },
        // ID 13 — Reports › Data downloads, this rep's own rows only.
        {
          id: "is-data-downloads",
          label: "Data downloads",
          icon: BarChart3,
          href: "/admin/reports",
        },
        {
          id: "is-link-whatsapp",
          label: "Link WhatsApp",
          icon: MessageSquare,
          href: "/settings/whatsapp-link",
        },
      ],
    },
  ],

  asm: [
    {
      section: "FIELD WORK",
      items: [
        {
          id: "my-visits",
          label: "My visits",
          icon: MapPinned,
          href: "/asm",
        },
        // E-307 — Ecofy leads the Sales Head assigned to this ASM + the calculator.
        ecofyWorkerSubnav("asm", "/asm"),
        // E-401 — the week's dealer plan (PJP), day by day.
        { id: "asm-pjp", label: "PJP", icon: CalendarCheck, href: "/asm/pjp" },
        { id: "asm-pjp-tracking", label: "PJP tracking", icon: History, href: "/leads/team/pjp" },
        // ID 5 — the dealers this user owns, with "Order placed".
        { id: "asm-my-dealers", label: "My dealers", icon: Store, href: "/my-dealers" },
        // 24 Nov (CRM items 5 + 7) — team leads with latest action/comment; Team visits tab.
        { id: "asm-team-leads", label: "Team leads", icon: Users, href: "/leads/team" },
        { id: "asm-transfer-requests", label: "Transfer requests", icon: ArrowRightLeft, href: "/leads/transfer-requests" },
        // E-399 — installation photos + invoice on sanctioned files.
        { id: "asm-post-sanction-docs", label: "Post-sanction docs", icon: FileCheck, href: "/leads/post-sanction-docs" },
        {
          id: "asm-performance",
          label: "My performance",
          icon: TrendingUp,
          href: "/asm/performance",
        },
        // ID 13 — Reports › Data downloads, this ASM's own rows only.
        {
          id: "asm-data-downloads",
          label: "Data downloads",
          icon: BarChart3,
          href: "/admin/reports",
        },
        {
          id: "asm-link-whatsapp",
          label: "Link WhatsApp",
          icon: MessageSquare,
          href: "/settings/whatsapp-link",
        },
      ],
    },
  ],

  /**
   * Refurbisher portal — the refurbishment partner's side (E-292, refurbish
   * flow v3). As small as the vendor's: the lots iTarang assigned them, and
   * nothing else. No money, no NBFC identity beyond a name.
   */
  refurbisher: [
    {
      section: "WORKSHOP",
      items: [
        {
          id: "refurbisher-lots",
          label: "My lots",
          icon: Wrench,
          href: "/refurbisher-portal",
          exact: true,
        },
        {
          id: "refurbisher-lots-all",
          label: "All lots",
          icon: FileText,
          href: "/refurbisher-portal/lots",
        },
        {
          id: "refurbisher-notifications",
          label: "Notifications",
          icon: Bell,
          href: "/refurbisher-portal/notifications",
        },
      ],
    },
  ],

  /**
   * peakAmp Battery Buyback — the scrap vendor's side (E-195).
   *
   * Small on purpose. A vendor's whole relationship with iTarang is: here are
   * the lots we've quoted you, answer them. They are not staff and not a
   * dealer — nothing else in this application is any of their business, and
   * anything added here is a new surface that has to be checked for dealer
   * identity before it ships (see toVendorThread in lib/buyback/serialize.ts).
   */
  scrap_vendor: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "vendor-dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/vendor-portal",
          // exact: this is the prefix of every sibling below, so without it the
          // Dashboard item would stay lit on /vendor-portal/inbox etc.
          exact: true,
        },
        {
          id: "vendor-inbox",
          label: "Quote inbox",
          icon: FileText,
          href: "/vendor-portal/inbox",
        },
        {
          id: "vendor-bids",
          label: "My bids",
          icon: Handshake,
          href: "/vendor-portal/bids",
        },
        {
          id: "vendor-orders",
          label: "Orders & documents",
          icon: FolderOpen,
          href: "/vendor-portal/orders",
        },
        {
          id: "vendor-payments",
          label: "Payments",
          icon: Wallet,
          href: "/vendor-portal/payments",
        },
        {
          id: "vendor-notifications",
          label: "Notifications",
          icon: Bell,
          href: "/vendor-portal/notifications",
        },
      ],
    },
  ],

  dealer: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/dealer-portal",
        },
      ],
    },
    {
      section: "SALES",
      items: [
        {
          id: "leads",
          label: "Lead management",
          icon: Users,
          href: "/dealer-portal/leads",
        },
        {
          // E-277 — WhatsApp salespersons who create leads on the dealer's behalf.
          id: "team",
          label: "My team",
          icon: Users,
          href: "/dealer-portal/team",
        },
        {
          id: "drafts",
          label: "My drafts",
          icon: FileText,
          href: "/dealer-portal/leads/drafts",
        },
        {
          // ID 182 / 183: iTarang house logins only (HOUSE_ONLY_ITEM_IDS) —
          // the files the house pushed to dealers, to look at.
          id: "pushed-files",
          label: "Moved files",
          icon: Handshake,
          href: "/dealer-portal/pushed-files",
        },
        {
          // E-390, 20 Nov: iTarang house logins only — approve / change /
          // reject the dealer a sales person tagged a file to.
          id: "house-dealer-checks",
          label: "Dealer checks",
          icon: Handshake,
          href: "/dealer-portal/dealer-checks",
        },
        {
          id: "calculator",
          label: "Calculator",
          icon: Calculator,
          href: "/dealer-portal/calculator",
        },
        {
          id: "loans",
          label: "Loan processing",
          icon: Landmark,
          href: "/dealer-portal/loans",
        },
        {
          // E-404 (7 Dec 2026) — Other Finance: the dealer finances the customer,
          // iTarang verifies and keeps the EMI book. Dealer home (wallet + files).
          id: "other-finance",
          label: "Other/Self Finance",
          icon: HandCoins,
          href: "/dealer-portal/other-finance",
        },
        {
          id: "other-finance-collections",
          label: "Collections due",
          icon: CalendarCheck,
          href: "/dealer-portal/other-finance/collections",
        },
        {
          id: "other-finance-wallet",
          label: "Wallet & statement",
          icon: Wallet,
          href: "/dealer-portal/other-finance/wallet",
        },
        {
          // E-405 Phase 2; renamed + simplified (battery list → detail) 10 Dec 2026.
          id: "other-finance-batteries",
          label: "Battery Management",
          icon: Battery,
          href: "/dealer-portal/other-finance/batteries",
        },
        {
          id: "other-finance-device-requests",
          label: "Device requests",
          icon: Radar,
          href: "/dealer-portal/other-finance/device-requests",
        },
        // "Loan management" (/dealer-portal/loans/management) hidden 10 Dec 2026 —
        // its detail pages never existed; the route stays reachable.
        {
          id: "assets",
          label: "Asset management",
          icon: Car,
          href: "/dealer-portal/assets",
        },
        // Mock "Battery management" (/dealer-portal/batteries, placeholder data)
        // hidden 10 Dec 2026 — Other/Self Finance "Battery Management" replaces it.
      ],
    },
    {
      section: "OPERATIONS",
      items: [
        {
          id: "orders",
          label: "Orders from OEM",
          icon: ShoppingCart,
          href: "/dealer-portal/orders",
        },
        {
          id: "inventory",
          label: "Inventory",
          icon: Package,
          href: "/dealer-portal/inventory",
        },
        {
          // ID 173 — a dealer may add stock to its own account only (the
          // page and API take the account from the login; stockUploadRules.ts).
          id: "inventory-upload-stock",
          label: "Upload stock",
          icon: Upload,
          href: "/inventory/bulk-upload",
        },
        {
          id: "service",
          label: "Service management",
          icon: Wrench,
          href: "/dealer-portal/service",
        },
        {
          id: "campaigns",
          label: "Campaigns",
          icon: Megaphone,
          href: "/dealer-portal/campaigns/new",
        },
      ],
    },
    {
      // peakAmp — the dealer sells their end-of-life batteries back to iTarang.
      // Its own section rather than an item under OPERATIONS: this is the dealer
      // SELLING to iTarang, the opposite direction to everything above it, and
      // burying it in a list of buying tools is how it goes unnoticed.
      section: "BATTERY BUYBACK",
      items: [
        {
          id: "buyback",
          label: "Buyback dashboard",
          icon: Recycle,
          href: "/dealer-portal/buyback",
          // Task 6: /dealer-portal/buyback now has children (requests, new,
          // [id]) as well as siblings that share its prefix. Without `exact`,
          // the default startsWith match (see isActive below) highlights this
          // tile on every one of them too — most visibly alongside "My
          // Requests" on /dealer-portal/buyback/requests.
          exact: true,
        },
        {
          id: "buyback-requests",
          label: "My requests",
          icon: FileText,
          href: "/dealer-portal/buyback/requests",
        },
        {
          id: "buyback-new",
          label: "Sell batteries",
          icon: Coins,
          href: "/dealer-portal/buyback/new",
        },
        {
          id: "buyback-pickups",
          label: "Pickups",
          icon: Truck,
          href: "/dealer-portal/buyback/pickups",
        },
        {
          id: "buyback-dealer-payments",
          label: "Payments",
          icon: Landmark,
          href: "/dealer-portal/buyback/payments",
        },
        {
          id: "buyback-notifications",
          label: "Notifications",
          icon: Bell,
          href: "/dealer-portal/buyback/notifications",
        },
      ],
    },
    {
      // [E-234] The dealer BUYS recovered stock from an NBFC partner here.
      //
      // Its own section for the same reason BUYBACK got one: direction. Buyback
      // is the dealer selling dead batteries to iTarang; this is the dealer
      // buying recovered ones at auction. Filing them together would put two
      // opposite money flows under one heading.
      section: "BATTERY AUCTIONS",
      items: [
        {
          id: "auctions",
          label: "Live auctions",
          icon: Gavel,
          // Deliberately NOT `exact`. The detail route
          // /dealer-portal/auctions/[id] should highlight this item, and the
          // default startsWith match does that for free. `my-bids` sits below
          // and is longer, so getActiveItemId's longest-match rule picks it
          // correctly when the dealer is there.
        href: "/dealer-portal/auctions",
        },
        {
          id: "auction-my-bids",
          label: "My bids",
          icon: Gavel,
          href: "/dealer-portal/auctions/my-bids",
        },
        {
          // The buyer's half of a settlement. Winning a lot used to be a dead
          // end: "My Bids" said "won" and there was nowhere to pay.
          id: "auction-purchases",
          label: "Purchases",
          icon: Gavel,
          href: "/dealer-portal/auctions/purchases",
        },
      ],
    },
  ],

  // The Ops Console — one screen per question the tech team actually asks.
  // Order is deliberate: the one-slide board first (it is the standup
  // screenshot), then the layers you drill into when it goes red, then the
  // monitoring's own health last.
  operations: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "ops-slide",
          label: "One-slide board",
          icon: LayoutDashboard,
          href: "/operations",
        },
        {
          id: "ops-alerts",
          label: "Alerts",
          icon: AlertTriangle,
          href: "/operations/alerts",
        },
      ],
    },
    {
      section: "INFRASTRUCTURE",
      items: [
        {
          id: "ops-infrastructure",
          label: "Hosts & processes",
          icon: Server,
          href: "/operations/infrastructure",
        },
        {
          id: "ops-database",
          label: "Database health",
          icon: Database,
          href: "/operations/database",
        },
        {
          id: "ops-logs",
          label: "Logs & errors",
          icon: FileText,
          href: "/operations/logs",
        },
        {
          id: "ops-system",
          label: "System usage",
          icon: Activity,
          href: "/operations/system",
        },
      ],
    },
    {
      section: "COST & BUSINESS",
      items: [
        {
          id: "ops-spend",
          label: "Vendor spend",
          icon: Wallet,
          href: "/operations/spend",
        },
        {
          id: "ops-elevenlabs",
          label: "ElevenLabs usage",
          icon: AudioLines,
          href: "/operations/elevenlabs",
        },
        {
          id: "ops-business",
          label: "Business metrics",
          icon: TrendingUp,
          href: "/operations/business",
        },
        {
          id: "ops-team",
          label: "Team usage",
          icon: Users,
          href: "/operations/team",
        },
        {
          // Distinct from "Team Usage" above: that one is licence and capacity
          // from Supabase sign-in recency, this one is observed CRM usage from
          // our own tables (E-214) and is the only per-person surface here.
          id: "ops-usage",
          label: "CRM usage",
          icon: UserCheck,
          href: "/operations/usage",
        },
      ],
    },
    {
      section: "MONITORING ITSELF",
      items: [
        {
          id: "ops-jobs",
          label: "Jobs & collectors",
          icon: ListChecks,
          href: "/operations/jobs",
        },
      ],
    },
  ],

  user: [
    {
      section: "OVERVIEW",
      items: [
        {
          id: "dashboard",
          label: "Dashboard",
          icon: LayoutDashboard,
          href: "/",
        },
      ],
    },
  ],
};

/**
 * Which single nav item (by id) should render as active for the current
 * pathname.
 *
 * The old rule matched each item independently — exact match, or
 * `pathname.startsWith(itemPath + "/")` — so whenever one item's href was a
 * literal prefix of a sibling/child's, both matched and both lit up. That was
 * already patched once for the dealer buyback section via a per-item `exact`
 * flag (Task 6), but `exact` can't fix the admin buyback section: "Buyback
 * Requests" (/admin/buyback) must stay ACTIVE on `/admin/buyback/<id>` detail
 * pages (a real child route with no nav entry of its own), which rules out
 * marking it exact — yet it must NOT stay active on `/admin/buyback/dashboard`
 * now that that has its own nav entry.
 *
 * So instead of an independent boolean per item, every item that matches at
 * all is a candidate, and the longest (most specific) itemPath wins — the
 * `exact` flag still applies per-candidate (it just means "only ever a
 * candidate via exact match, never via prefix"). On /admin/buyback/dashboard,
 * both "/admin/buyback" and "/admin/buyback/dashboard" match by prefix/exact,
 * but the latter is longer and wins. On /admin/buyback/<id>, only
 * "/admin/buyback" matches at all, so it wins by default — unchanged from
 * before.
 */
/**
 * [E-259] A rendered sub-navigation child. The surrounding file types nav
 * entries as `any`; the sub-navigation block is new, so it does not.
 */
interface SubNavItem {
  id: string;
  label: string;
  href: string;
  icon: LucideIcon;
  /** E-307 — optional count, same pill as a top-level item. */
  badge?: number | string;
}

interface NavItemForActive {
  id: string;
  href: string;
  exact?: boolean;
  /**
   * [E-259] A nested sub-navigation node — an item that is a heading with its
   * own items under it (Settings → NBFC → Payments). The node itself has no
   * route; `href` on such an item is ignored by the matcher below, which
   * flattens children in so a child can still win longest-match.
   */
  children?: NavItemForActive[];
}
interface NavGroupForActive {
  items: NavItemForActive[];
}

// Universal nav items (e.g. Submit Expense) appended to every role except:
//  · "user" — the unauthenticated path-inferred fallback view;
//  · "scrap_vendor" — a vendor is a COUNTERPARTY, not staff. "Submit Expense"
//    files a business expense for a CEO to approve; offering that to the firm
//    we are selling scrap to is not a universal action, it is a wrong one.
//  · "it" — the IT console is a single-purpose security surface (scanner
//    findings + live attacks); expense filing is out of scope for it.
//  · "operations" — a shared monitoring login, not a person. Nobody files an
//    expense as operations@itarang.com, and the console is meant to be one
//    screen with nothing on it that isn't monitoring.
//  · "partner" — an external partner, not iTarang staff. Their expenses are
//    settled under the partner agreement, not filed for CEO approval here.
const NO_COMMON_ITEMS = new Set([
  "user",
  "scrap_vendor",
  "refurbisher",
  "it",
  "operations",
  "partner",
  // E-410 — Trontek's staff, not iTarang's.
  "trontek_management",
  "trontek_manager",
  // E-316 — feature-request-only logins; no expense submission.
  "product_head",
  "tech_head",
  "developer",
]);

/**
 * A role's menu before any badge pass: its own sections (`own`, already
 * filtered for a dealer), the shared COMMON_ITEMS and any trailing sections,
 * with duplicate EXPENSES groups merged. Exported so the menu tests (ID 90)
 * read the real menus instead of restating them.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the role menus (roleNavigation) are untyped
export function assembleRoleMenu(role: string, own: any[] = roleNavigation[role] ?? []): any[] {
  const all = [
    ...own,
    ...(NO_COMMON_ITEMS.has(role) ? [] : COMMON_ITEMS),
    // Anything that must render below the shared EXPENSES group. Empty for
    // every role but sales_head, so this is a no-op elsewhere.
    ...(ROLE_TRAILING_SECTIONS[role] ?? []),
  ];

  // Merge duplicate EXPENSES groups so a role with its own EXPENSES section
  // gets the shared "Submit Expense" item inside it instead of rendering two
  // separate headings.
  return all.reduce((acc: any[], group: any) => {
    if (group.section !== "EXPENSES") {
      acc.push(group);
      return acc;
    }

    const existingExpenses = acc.find((item) => item.section === "EXPENSES");
    if (!existingExpenses) {
      acc.push({
        section: "EXPENSES",
        items: [...group.items],
      });
      return acc;
    }

    existingExpenses.items.push(...group.items);
    return acc;
  }, []);
}

// U5 — /dealer-portal/buyback/<id> detail routes have no nav entry of their
// own. "Buyback Dashboard" is `exact` (Task 6), so it never matches by
// prefix here, and no sibling item's href (new/requests/pickups/payments) is
// a prefix of a detail route either — so the longest-match loop below finds
// nothing and the sidebar goes dark on a page the dealer reached FROM this
// section. Folded into "My Requests" (buyback-requests), which is where a
// detail page is conceptually reached from.
const DEALER_BUYBACK_PREFIX = "/dealer-portal/buyback/";
const DEALER_BUYBACK_STATIC_SIBLINGS = new Set(["new", "requests", "pickups", "payments", "notifications"]);

/**
 * 23 Dec 2026: a Trontek sales executive signs in as an ASM, but has no Ecofy leads and
 * has their own incentives page. iTarang's ASMs keep the menu as it is.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the role menus (roleNavigation) are untyped
export function trontekAsmMenu(own: any[] = roleNavigation.asm): any[] {
  const incentives = { id: "asm-incentives", label: "My incentives", icon: Wallet, href: "/asm/incentives" };
  return own.map((group) => ({
    ...group,
    items: group.items
      .filter((i: { id: string }) => i.id !== "asm-ecofy")
      .flatMap((i: { id: string }) => (i.id === "asm-performance" ? [i, incentives] : [i])),
  }));
}

function getActiveItemId(menuItems: NavGroupForActive[], pathname: string): string | null {
  let winnerId: string | null = null;
  let winnerLength = -1;
  for (const group of menuItems) {
    // Flatten one level of sub-navigation: a child route has to compete in the
    // same longest-match contest as everything else, or the sidebar goes dark
    // on it. Sub-navigation NODES are dropped rather than flattened — they
    // carry no route of their own.
    const flat: NavItemForActive[] = [];
    for (const item of group.items) {
      if (item.children?.length) flat.push(...item.children);
      else flat.push(item);
    }
    for (const item of flat) {
      // active = exact match OR active for `/admin/nbfc?owner=me` style hrefs
      const itemPath = item.href.split("?")[0];
      const matches = item.exact
        ? pathname === itemPath
        : pathname === itemPath ||
          (itemPath !== "/" && pathname.startsWith(itemPath + "/"));
      if (!matches) continue;
      if (itemPath.length > winnerLength) {
        winnerId = item.id;
        winnerLength = itemPath.length;
      }
    }
  }

  // Fallback only — never overrides a real match above, so the admin
  // longest-match logic (and every other section) is untouched.
  if (winnerId === null && pathname.startsWith(DEALER_BUYBACK_PREFIX)) {
    const firstSegment = pathname.slice(DEALER_BUYBACK_PREFIX.length).split("/")[0];
    if (firstSegment && !DEALER_BUYBACK_STATIC_SIBLINGS.has(firstSegment)) {
      winnerId = "buyback-requests";
    }
  }

  return winnerId;
}

// Section names are display strings ("BATTERY BUYBACK"); this makes them safe
// for the aria-controls id linking a group header to its panel.
function slugifySection(section: string) {
  return section.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

// Shared inner content rendered by BOTH the desktop sidebar and the mobile
// drawer. Receives the already-computed (role-aware, finance-gated, badged)
// menuItems so all that logic stays in Sidebar(). `onNavigate` lets the drawer
// close itself when a link is tapped.
function SidebarNav({
  menuItems,
  pathname,
  user,
  loading,
  inferredRole,
  onNavigate,
}: {
  menuItems: any[];
  pathname: string;
  user: ReturnType<typeof useAuth>["user"];
  loading: boolean;
  inferredRole: string;
  onNavigate?: () => void;
}) {
  // Computed once for the whole tree per pathname/menu change — see
  // getActiveItemId's doc comment for why this has to be a single
  // most-specific-match-wins pass rather than a per-item boolean.
  const activeItemId = useMemo(
    () => getActiveItemId(menuItems, pathname),
    [menuItems, pathname],
  );

  // The group holding the current route. Open by default, so landing on a page
  // always reveals where you are.
  const activeSection = useMemo(
    () =>
      menuItems.find((group) =>
        group.items.some((item: any) => item.id === activeItemId),
      )?.section ?? null,
    [menuItems, activeItemId],
  );

  // Explicit user toggles ONLY — a section absent from this map falls back to
  // `section === activeSection`. Storing the full open-set instead would need an
  // effect to re-open the active group after every navigation, and a setState in
  // an effect body is a cascading render (react-hooks/set-state-in-effect).
  // Deriving gets the same behaviour for free.
  const [toggled, setToggled] = useState<Map<string, boolean>>(new Map());

  const isSectionOpen = (section: string) =>
    toggled.has(section) ? (toggled.get(section) as boolean) : section === activeSection;

  const toggleSection = (section: string) => {
    const next = !isSectionOpen(section);
    setToggled((prev) => new Map(prev).set(section, next));
  };

  // Desktop sidebar and mobile drawer both render this component at the same
  // time, so the aria-controls ids have to be per-instance.
  const navId = useId();

  return (
    <>
      {/* Logo lockup */}
      <div className="px-5 h-[68px] flex items-center border-b border-white/[0.07]">
        <img
          src="/itarang-logo-white.png"
          alt="iTarang"
          className="h-7 w-auto object-contain select-none"
          draggable={false}
        />
      </div>

      <div className="sidebar-scroll flex-1 overflow-y-auto py-2">
        {menuItems.map((group: any) => {
          // A `direct` group is one destination, not a folder: a link in the
          // section-header row, nothing to expand (see aiAnalystSection).
          if (group.direct && group.items.length === 1) {
            const item = group.items[0];
            const isActive = item.id === activeItemId;
            return (
              <div key={group.section} className="sidebar-section">
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  data-testid={`nav-${item.id}`}
                  data-has-active={isActive ? "true" : undefined}
                  aria-current={isActive ? "page" : undefined}
                  className="sidebar-section-toggle sidebar-section-direct"
                >
                  <item.icon aria-hidden="true" className="w-4 h-4 shrink-0" strokeWidth={2} />
                  <span className="truncate">{group.section}</span>
                </Link>
              </div>
            );
          }

          const isOpen = isSectionOpen(group.section);
          const hasActive = group.items.some(
            (item: any) =>
              item.id === activeItemId ||
              item.children?.some((c: SubNavItem) => c.id === activeItemId),
          );
          const panelId = `${navId}-${slugifySection(group.section)}`;
          return (
            <div key={group.section} className="sidebar-section">
              <button
                type="button"
                onClick={() => toggleSection(group.section)}
                aria-expanded={isOpen}
                aria-controls={panelId}
                data-has-active={hasActive ? "true" : undefined}
                className="sidebar-section-toggle"
              >
                <span className="truncate">{group.section}</span>
                <ChevronDown
                  aria-hidden="true"
                  className={cn(
                    "w-4 h-4 ml-auto shrink-0 opacity-70 transition-transform duration-200",
                    isOpen ? "rotate-180" : "rotate-0",
                  )}
                  strokeWidth={2}
                />
              </button>
              {/* 0fr → 1fr grid row is the only way to transition to an
                  auto height without measuring the panel. */}
              <div
                id={panelId}
                className={cn(
                  "grid transition-[grid-template-rows] duration-200 ease-out",
                  isOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                )}
              >
                {/* Items stay mounted so the collapse can animate; `inert`
                    keeps the hidden ones out of the tab order. */}
                <div className="min-h-0 overflow-hidden" inert={!isOpen}>
                  <div className="pb-2">
                    {group.items.map((item: any) => {
                      const isActive = item.id === activeItemId;

                      // [E-259] A sub-navigation node: a heading with its own
                      // items under it, not a link. Rendered as a details/
                      // summary rather than more useState, so it needs no
                      // extra state to stay open across a navigation and is
                      // keyboard-operable for free. It starts open whenever
                      // one of its children is the active route — a collapsed
                      // group hiding the page you are on reads as the sidebar
                      // having lost you.
                      if (item.children?.length) {
                        const childActive = item.children.some(
                          (c: SubNavItem) => c.id === activeItemId,
                        );
                        return (
                          <details
                            key={item.id}
                            open={childActive || undefined}
                            className="sidebar-subnav"
                          >
                            <summary
                              data-testid={`nav-${item.id}`}
                              data-has-active={childActive ? "true" : undefined}
                              className="sidebar-nav-item cursor-pointer list-none [&::-webkit-details-marker]:hidden"
                            >
                              <item.icon
                                className="w-[18px] h-[18px] shrink-0 text-white/55"
                                strokeWidth={1.75}
                              />
                              <span className="truncate flex-1">{item.label}</span>
                              {item.badge ? (
                                <span
                                  className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-bold"
                                  style={{
                                    background: "var(--color-brand-sky)",
                                    color: "#fff",
                                  }}
                                >
                                  {item.badge}
                                </span>
                              ) : null}
                              <ChevronDown
                                aria-hidden="true"
                                className="w-3.5 h-3.5 ml-auto shrink-0 opacity-60 transition-transform duration-200 [details[open]_&]:rotate-180"
                                strokeWidth={2}
                              />
                            </summary>
                            <div className="pl-4">
                              {item.children.map((child: SubNavItem) => {
                                const childIsActive = child.id === activeItemId;
                                return (
                                  <Link
                                    key={child.id}
                                    href={child.href}
                                    onClick={onNavigate}
                                    data-testid={`nav-${child.id}`}
                                    className={cn(
                                      childIsActive
                                        ? "sidebar-nav-item-active"
                                        : "sidebar-nav-item",
                                    )}
                                  >
                                    <child.icon
                                      className={cn(
                                        "w-[18px] h-[18px] shrink-0",
                                        childIsActive
                                          ? "text-white"
                                          : "text-white/55",
                                      )}
                                      strokeWidth={1.75}
                                    />
                                    <span className="truncate flex-1">
                                      {child.label}
                                    </span>
                                    {child.badge ? (
                                      <span
                                        className="ml-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-bold"
                                        style={{
                                          background: "var(--color-brand-sky)",
                                          color: "#fff",
                                        }}
                                      >
                                        {child.badge}
                                      </span>
                                    ) : null}
                                  </Link>
                                );
                              })}
                            </div>
                          </details>
                        );
                      }

                      return (
                        <Link
                          key={item.id}
                          href={item.href}
                          onClick={onNavigate}
                          data-testid={`nav-${item.id}`}
                          className={cn(
                            isActive
                              ? "sidebar-nav-item-active"
                              : "sidebar-nav-item",
                          )}
                        >
                          <item.icon
                            className={cn(
                              "w-[18px] h-[18px] shrink-0",
                              isActive ? "text-white" : "text-white/55",
                            )}
                            strokeWidth={1.75}
                          />
                          <span className="truncate flex-1">{item.label}</span>
                          {item.badge ? (
                            <span
                              className="ml-auto inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[10px] font-bold"
                              style={{
                                background: "var(--color-brand-sky)",
                                color: "#fff",
                              }}
                            >
                              {item.badge}
                            </span>
                          ) : null}
                        </Link>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Profile mini-card — NOTE: `displayRole` is sourced from users.role
          via /api/user/profile. The known "dealer for sales_head" data
          glitch is upstream of the UI; see docs/nbfc/NOTES.md. */}
      <div className="px-4 py-4 border-t border-white/[0.07]">
        <div className="flex items-center gap-3">
          {loading && !user ? (
            <>
              <div className="w-9 h-9 bg-white/10 rounded-full animate-pulse" />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="h-3.5 w-24 bg-white/10 rounded animate-pulse" />
                <div className="h-3 w-16 bg-white/10 rounded animate-pulse" />
              </div>
            </>
          ) : (
            <>
              <div
                className="w-9 h-9 rounded-full flex items-center justify-center text-white font-semibold text-sm shadow-sm"
                style={{ background: "var(--gradient-primary)" }}
              >
                {(user?.name?.[0] || user?.email?.[0] || "U").toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[13px] font-semibold text-white truncate">
                  {user?.name || "User"}
                </p>
                <span
                  className="inline-block mt-1 px-2 py-0.5 rounded text-[9px] font-bold tracking-[0.14em] uppercase"
                  style={{
                    background: "rgba(19,143,198,0.18)",
                    color: "#9fcfe8",
                  }}
                >
                  {user?.role || inferredRole}
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  // Mobile drawer open/close (shared with the header hamburger). Only wired up
  // for the dealer portal — see the `isDealerPortal` gate in the render below.
  const sidebarOpen = useUIStore((s) => s.sidebarOpen);
  const closeSidebar = useUIStore((s) => s.closeSidebar);

  // Belt-and-suspenders: close the drawer on any route change (link taps already
  // call closeSidebar via onNavigate, but this also covers back/forward nav).
  useEffect(() => {
    closeSidebar();
  }, [pathname, closeSidebar]);

  // Derive role from the current pathname so the sidebar renders immediately
  // even before the auth context resolves. This eliminates the "blank sidebar
  // until refresh" SSR issue because we no longer gate on loading/user.
  const inferredRole = (() => {
    if (user?.role) return user.role.toLowerCase();
    if (pathname.startsWith("/dealer-portal")) return "dealer";
    if (pathname.startsWith("/vendor-portal")) return "scrap_vendor";
    if (pathname.startsWith("/refurbisher-portal")) return "refurbisher";
    if (pathname.startsWith("/trontek")) return "trontek_manager";
    if (pathname.startsWith("/admin")) return "admin";
    if (pathname.startsWith("/ceo")) return "ceo";
    if (pathname.startsWith("/sales-head")) return "sales_head";
    if (pathname.startsWith("/business-head")) return "business_head";
    if (pathname.startsWith("/finance-controller")) return "finance_controller";
    if (pathname.startsWith("/sales-order-manager")) return "sales_order_manager";
    if (pathname.startsWith("/inventory-manager")) return "inventory_manager";
    if (pathname.startsWith("/service-engineer")) return "service_engineer";
    if (pathname.startsWith("/sales-manager")) return "sales_manager";
    if (pathname.startsWith("/sales-executive")) return "sales_executive";
    if (pathname.startsWith("/sales-insight")) return "sales_insight";
    if (pathname.startsWith("/inside-sales")) return "inside_sales_rep";
    if (pathname.startsWith("/asm")) return "asm";
    if (pathname.startsWith("/it")) return "it";
    if (pathname.startsWith("/operations")) return "operations";
    if (pathname.startsWith("/partner")) return "partner";
    return "user";
  })();

  // For the dealer role, loan-related entries must hide when the dealer's
  // onboarding application has financeEnabled=false. Source the flag from
  // /api/dealer/stats (already the authoritative finance-enabled endpoint).
  // The SAME response carries dealerType (E-202), which gates whole sections
  // below — one request, two gates, so they can never disagree.
  const [dealerFinanceEnabled, setDealerFinanceEnabled] = useState<boolean | null>(null);
  const [dealerType, setDealerType] = useState<DealerTypeValue>("new");

  useEffect(() => {
    if (inferredRole !== "dealer") return;
    let cancelled = false;

    // These two flags gate WHICH menu items render, so until the fetch below
    // lands the dealer sees an incomplete menu — and this component remounts on
    // every hard navigation, so they see it every time. Seeding from the
    // session snapshot paints the last-known-good menu immediately while the
    // fetch revalidates behind it.
    //
    // Read here in the effect, NOT in a useState initialiser: this client
    // component is still server-rendered, where sessionStorage does not exist,
    // so seeding during render would make the client's first paint disagree
    // with the server HTML and trip a hydration mismatch. AuthProvider's
    // profile snapshot is read from an effect for exactly this reason.
    const snapshot = readSnapshot<{
      financeEnabled: boolean;
      dealerType: DealerTypeValue;
    }>(DEALER_GATE_SNAPSHOT_KEY);
    if (snapshot) {
      setDealerFinanceEnabled(snapshot.financeEnabled);
      setDealerType(snapshot.dealerType);
    }

    fetch("/api/dealer/stats", { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        const flag = json?.data?.dealer?.financeEnabled;
        const financeEnabled = typeof flag === "boolean" ? flag : false;
        // `dealer` is null when no onboarding application is found. Default to
        // 'new' — the safe direction: a dealer we can't classify keeps the
        // portal they have today rather than losing every menu.
        const resolvedType = normalizeDealerType(json?.data?.dealer?.dealerType) ?? "new";
        setDealerFinanceEnabled(financeEnabled);
        setDealerType(resolvedType);
        writeSnapshot(DEALER_GATE_SNAPSHOT_KEY, {
          financeEnabled,
          dealerType: resolvedType,
        });
      })
      .catch(() => {
        // Only fall back to the closed state if there was no snapshot to show.
        // A transient network blip must not blank out a menu we were already
        // rendering correctly from cache.
        if (!cancelled && !snapshot) setDealerFinanceEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inferredRole]);

  // ID 182 / 183: is this dealer login an iTarang house login? Gates
  // HOUSE_ONLY_ITEM_IDS. Hidden until the probe answers (the safe direction).
  const [isHouseLogin, setIsHouseLogin] = useState(false);
  useEffect(() => {
    if (inferredRole !== "dealer") return;
    let cancelled = false;
    fetch("/api/leads/dealer-lookup", { cache: "no-store" })
      .then((r) => {
        if (!cancelled) setIsHouseLogin(r.ok);
      })
      .catch(() => {
        /* not a house login as far as the menu knows */
      });
    return () => {
      cancelled = true;
    };
  }, [inferredRole]);

  // E-202 / E-225 — which modules this dealer type has at all.
  //  · new   → no buyback (they don't sell old batteries back to us)
  //  · scrap → ONLY buyback (no leads, loans, assets, orders, inventory…)
  //  · both  → everything, i.e. exactly today's menu
  const dealerCaps = capabilitiesFor(dealerType);

  const isTrontekExecutive = user?.trontek_executive === true;
  const filteredMenuItems = useMemo(() => {
    // Resolved inside the memo, not read from an outer `||` expression: that
    // would be a new array identity on every render and defeat the memo.
    const rawMenuItems = roleNavigation[inferredRole] || roleNavigation["user"] || [];
    if (inferredRole === "asm" && isTrontekExecutive) return trontekAsmMenu(rawMenuItems);
    if (inferredRole !== "dealer") return rawMenuItems;

    const caps = capabilitiesFor(dealerType);

    return rawMenuItems
      .filter((group: any) => {
        if (!caps.buyback && group.section === BUYBACK_SECTION) return false;
        if (!caps.newBattery && NEW_BATTERY_SECTIONS.has(group.section)) return false;
        return true;
      })
      .map((group: any) => ({
        ...group,
        items: group.items.filter((item: any) => {
          // Both filters apply together — a scrap dealer must not regain
          // "Loan Processing" just because the finance filter is the one that
          // would normally drop it.
          if (dealerFinanceEnabled === false && FINANCE_GATED_ITEM_IDS.has(item.id)) return false;
          if (!caps.newBattery && REDUNDANT_FOR_SCRAP_ITEM_IDS.has(item.id)) return false;
          if (!isHouseLogin && HOUSE_ONLY_ITEM_IDS.has(item.id)) return false;
          return true;
        }),
      }))
      // A section whose every item was filtered out would otherwise render as a
      // bare heading with nothing under it.
      .filter((group: any) => group.items.length > 0);
  }, [inferredRole, isTrontekExecutive, dealerFinanceEnabled, dealerType, isHouseLogin]);

  // Shared items, trailing sections and the EXPENSES merge: assembleRoleMenu.
  let menuItems = assembleRoleMenu(inferredRole, filteredMenuItems);

  // E-307 — Ecofy badges. Sales Head: leads waiting in the pickup queue (on
  // the Pickup Queue child AND the collapsed "Ecofy" node, so it shows while
  // folded). ASM / ISR: their follow-ups due, else their open Ecofy leads.
  // Polled every 60s; reads the local table only.
  const [ecofyBadge, setEcofyBadge] = useState<{ queue: number; open: number; followUpsDue: number } | null>(null);
  useEffect(() => {
    if (!["sales_head", "ceo", "asm", "inside_sales_rep"].includes(inferredRole) || isTrontekExecutive) return;
    let cancelled = false;
    const load = () =>
      fetch("/api/ecofy/counts", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((j) => {
          if (!cancelled && j?.data) setEcofyBadge(j.data);
        })
        .catch(() => {
          /* silent — badge stays absent on failure (e.g. DB without E-307) */
        });
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [inferredRole, isTrontekExecutive]);

  // NBFC Onboarding Plan §15.1 — count badge on the CEO "Pending NBFC
  // Approvals" link, fetched once on mount. Polling is overkill for a queue
  // that turns over a handful of times per week.
  const [pendingNbfcCount, setPendingNbfcCount] = useState<number | null>(null);
  useEffect(() => {
    if (inferredRole !== "ceo") return;
    let cancelled = false;
    fetch("/api/admin/nbfc/approvals/count", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((j) => {
        if (!cancelled) setPendingNbfcCount(Number(j.count ?? 0));
      })
      .catch(() => {
        /* silent — badge stays absent on failure */
      });
    return () => {
      cancelled = true;
    };
  }, [inferredRole]);

  // E-221 — count badge on the CEO "Quote approvals" link: quotes waiting for
  // the CEO's decision. A rep is blocked until each is acted on, so it polls.
  const [pendingQuoteCount, setPendingQuoteCount] = useState<number | null>(null);
  useEffect(() => {
    if (inferredRole !== "ceo") return;
    let cancelled = false;
    const load = () =>
      fetch("/api/dashboard/ceo/quotations", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((j) => {
          if (!cancelled) setPendingQuoteCount(Number(j?.data?.total ?? 0));
        })
        .catch(() => {
          /* silent — badge stays absent on failure */
        });
    void load();
    const t = setInterval(load, 60_000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [inferredRole]);

  // Live-attack badge (E-216) — count of NEW security events, polled so the
  // "Live Attacks" link lights up in near-real-time when the detector fires.
  const [securityEventCount, setSecurityEventCount] = useState<number | null>(null);
  useEffect(() => {
    if (inferredRole !== "it") return;
    let cancelled = false;
    const load = () =>
      fetch("/api/it/security/events/count", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((j) => {
          if (!cancelled) setSecurityEventCount(Number(j.count ?? 0));
        })
        .catch(() => {
          /* silent — badge stays absent on failure */
        });
    load();
    const id = setInterval(load, 20000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [inferredRole]);

  // Vendor inbox badge — the count of quotations awaiting this vendor's
  // response (status SENT), mirroring the CEO approvals badge above. One fetch
  // on mount; a queue that turns over a handful of times a week needs no poll.
  const [vendorInboxCount, setVendorInboxCount] = useState<number | null>(null);
  useEffect(() => {
    if (inferredRole !== "scrap_vendor") return;
    let cancelled = false;
    fetch("/api/vendor/threads", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((j) => {
        if (cancelled) return;
        const list = (j?.data?.threads ?? []) as Array<{ status?: string }>;
        setVendorInboxCount(list.filter((t) => t?.status === "SENT").length);
      })
      .catch(() => {
        /* silent — badge stays absent on failure */
      });
    return () => {
      cancelled = true;
    };
  }, [inferredRole]);

  // Buyback notification badges. Shares the summary query with the header bell
  // (same query key → one request) and updates live, so a mark-read anywhere
  // decrements these. Gated to roles that actually have a buyback surface so a
  // finance/service login never fires the request.
  const isBuybackRole =
    [
      "dealer",
      "scrap_vendor",
      "admin",
      "ceo",
      "business_head",
      "sales_head",
      "partner",
    ].includes(inferredRole) &&
    // A NEW-battery dealer has no buyback surface at all (E-202), so polling
    // their unread counts is a request whose answer can only ever be zero.
    (inferredRole !== "dealer" || dealerCaps.buyback);
  const notifSummary = useBuybackNotificationSummary(isBuybackRole);
  const totalUnread = notifSummary.unread.total;
  const negotiationUnread = notifSummary.unread.byCategory.Negotiation ?? 0;

  // ID 90 — how many items WAIT in each work queue for this role (Approvals,
  // Reviews, Escalations, Ready to assign, Lead clean-up, WhatsApp onboarding,
  // Expense / Financing approvals): one count route, polled every 60s. Put on
  // rows AND folder children, since several queues sit inside a folder.
  const navCounts = useNavCounts(["admin", "sales_head", "ceo", "business_head"].includes(inferredRole));

  if (Object.keys(navCounts).length > 0) {
    type CountNode = { id: string; badge?: number | string; children?: CountNode[] };
    const withCount = <T extends CountNode>(item: T): T => {
      const n = navCounts[item.id];
      const next = item.children ? { ...item, children: item.children.map(withCount) } : item;
      return n ? { ...next, badge: n > 99 ? "99+" : n } : next;
    };
    menuItems = menuItems.map((group: { items: CountNode[] }) => ({
      ...group,
      items: group.items.map(withCount),
    }));
  }

  if (ecofyBadge) {
    const cap = (n: number) => (n > 99 ? "99+" : n);
    const byId: Record<string, number> = {
      "sh-ecofy": ecofyBadge.queue,
      "sh-ecofy-queue": ecofyBadge.queue,
      "asm-ecofy": ecofyBadge.followUpsDue || ecofyBadge.open,
      "asm-ecofy-leads": ecofyBadge.followUpsDue || ecofyBadge.open,
      "is-ecofy": ecofyBadge.followUpsDue || ecofyBadge.open,
      "is-ecofy-leads": ecofyBadge.followUpsDue || ecofyBadge.open,
    };
    type BadgeNode = { id: string; badge?: number | string; children?: Array<{ id: string; badge?: number | string }> };
    menuItems = menuItems.map((group: { items: BadgeNode[] }) => ({
      ...group,
      items: group.items.map((item) => {
        const n = byId[item.id];
        const withChildren = item.children
          ? {
              ...item,
              children: item.children.map((c) => (byId[c.id] ? { ...c, badge: cap(byId[c.id]) } : c)),
            }
          : item;
        return n ? { ...withChildren, badge: cap(n) } : withChildren;
      }),
    }));
  }

  if (pendingNbfcCount && pendingNbfcCount > 0) {
    menuItems = menuItems.map((group: any) => ({
      ...group,
      items: group.items.map((item: any) =>
        item.id === "nbfc-approvals"
          ? { ...item, badge: pendingNbfcCount }
          : item,
      ),
    }));
  }

  if (pendingQuoteCount && pendingQuoteCount > 0) {
    menuItems = menuItems.map((group: any) => ({
      ...group,
      items: group.items.map((item: any) =>
        item.id === "ceo-quotations"
          ? { ...item, badge: pendingQuoteCount > 99 ? "99+" : pendingQuoteCount }
          : item,
      ),
    }));
  }

  if (vendorInboxCount && vendorInboxCount > 0) {
    menuItems = menuItems.map((group: any) => ({
      ...group,
      items: group.items.map((item: any) =>
        item.id === "vendor-inbox" ? { ...item, badge: vendorInboxCount } : item,
      ),
    }));
  }

  if (securityEventCount && securityEventCount > 0) {
    const badge = securityEventCount > 99 ? "99+" : securityEventCount;
    menuItems = menuItems.map((group) => ({
      ...group,
      items: group.items.map((item: { id: string }) =>
        item.id === "it-security-live" ? { ...item, badge } : item,
      ),
    }));
  }

  // Total unread on the "Notifications" link (dealer / admin / vendor), and
  // Negotiation-category unread on the admin "Negotiations" link.
  if (totalUnread > 0 || negotiationUnread > 0) {
    menuItems = menuItems.map((group: any) => ({
      ...group,
      items: group.items.map((item: any) => {
        if (
          (item.id === "buyback-notifications" || item.id === "vendor-notifications") &&
          totalUnread > 0
        ) {
          return { ...item, badge: totalUnread > 99 ? "99+" : totalUnread };
        }
        if (item.id === "buyback-negotiations" && negotiationUnread > 0) {
          return { ...item, badge: negotiationUnread > 99 ? "99+" : negotiationUnread };
        }
        return item;
      }),
    }));
  }

  // CRM Reporting & Dashboards redesign — the CEO, and Admin + Sales Head (one
  // shared layout, tracker ID 90), get the regrouped, text-only menu. Applied AFTER every badge pass above, so the
  // layout only moves finished items around (see SidebarRedesign.tsx).
  const navLayout = NAV_LAYOUTS[inferredRole];
  const redesignedGroups = navLayout ? applyNavLayout(navLayout, menuItems) : null;
  const redesignedActiveId = redesignedGroups ? getActiveItemId(redesignedGroups, pathname) : null;

  // BRD §6.B sidebar — solid #02314e navy, 9px ALL CAPS section labels at
  // rgba(255,255,255,0.30), 13px DM Sans Medium nav items, 3px transparent
  // left border, active = `rgba(19,143,198,0.15)` bg + `#138fc6` left border
  // + white text. Width pinned at w-64 to keep LayoutWrapper margin (md:ml-64).
  return (
    <>
      {/* Desktop sidebar — fixed 256px, visible from md up. Unchanged output. */}
      <div className="sidebar-shell w-64 h-screen flex-col fixed left-0 top-0 z-10 hidden md:flex">
        {redesignedGroups && navLayout ? (
          <RedesignedSidebarNav
            groups={redesignedGroups}
            activeItemId={redesignedActiveId}
            roleLabel={navLayout.roleLabel}
            user={user}
            loading={loading}
          />
        ) : (
          <SidebarNav
            menuItems={menuItems}
            pathname={pathname}
            user={user}
            loading={loading}
            inferredRole={inferredRole}
          />
        )}
      </div>

      {/* Mobile drawer — phone-only (md:hidden), rendered on EVERY route this
          sidebar serves. It was previously gated to /dealer-portal, /expenses
          and /it, which meant the header hamburger had nothing to open anywhere
          else (sales-head, admin, ceo, …) — the desktop sidebar is `hidden
          md:flex`, so those roles had no navigation at all on a phone. The
          drawer is already role-aware (it renders the same computed menuItems),
          so no per-role work is needed. Mirrors the NbfcPortalSidebar pattern:
          backdrop + left slide-in panel, driven by the shared uiStore. */}
      <div
        className={`md:hidden fixed inset-0 z-50 ${
          sidebarOpen ? "" : "pointer-events-none"
        }`}
        aria-hidden={!sidebarOpen}
      >
        {/* Backdrop */}
        <div
          onClick={closeSidebar}
          className={`absolute inset-0 bg-black/50 transition-opacity duration-200 ${
            sidebarOpen ? "opacity-100" : "opacity-0"
          }`}
        />
        {/* Panel */}
        <aside
          role="dialog"
          aria-modal="true"
          aria-label="Main navigation"
          className={`sidebar-shell absolute left-0 top-0 h-full w-72 max-w-[85vw] flex flex-col transition-transform duration-200 ${
            sidebarOpen ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <button
            type="button"
            onClick={closeSidebar}
            aria-label="Close navigation"
            className="absolute right-3 top-4 z-10 p-2 text-white/60 hover:text-white hover:bg-white/10 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
          {redesignedGroups && navLayout ? (
            <RedesignedSidebarNav
              groups={redesignedGroups}
              activeItemId={redesignedActiveId}
              roleLabel={navLayout.roleLabel}
              user={user}
              loading={loading}
              onNavigate={closeSidebar}
            />
          ) : (
            <SidebarNav
              menuItems={menuItems}
              pathname={pathname}
              user={user}
              loading={loading}
              inferredRole={inferredRole}
              onNavigate={closeSidebar}
            />
          )}
        </aside>
      </div>
    </>
  );
}
