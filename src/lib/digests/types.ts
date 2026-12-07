/**
 * The contract every scheduled digest satisfies (E-288).
 *
 * A digest is: some numbers about an IST day, some numbers about right now, and
 * a button onto the screen where you act on them. Everything else — the twice-
 * daily schedule, the (kind, date, slot) claim that stops a double send, the
 * retry ceiling, the settings screen, the email chrome, the spreadsheet — is
 * shared and lives in this folder.
 *
 * So adding a third digest is a descriptor and a sidebar entry. It is NOT a
 * table, a ticker, a cron route or an email template.
 *
 * WHY THE COUNTS ARE A LIST AND NOT A RECORD
 *   E-287 modelled its figures as a fixed `{approved, rejected, …}` object, which
 *   worked while there was one digest. A second kind with different figures would
 *   have forced either a union type the template must switch on, or a second
 *   template. A list of {label, value} lines renders the same way whatever is in
 *   it — and it is what makes an indented sub-line ("of which automatic") a
 *   property of the data rather than a special case in the renderer.
 */

/** Registered digests. Adding one here is the first of two steps; see registry.ts. */
export type DigestKindId =
  | "dealer_validation"
  | "kyc_review"
  | "scrap_buyback_daily"
  | "sales_daily"
  | "buyback_daily"
  | "idle_weekly"
  | "targets_pending"
  | "my_day"
  | "my_team"
  | "emi_messages"
  | "missed_callbacks"
  | "analyst_feedback"
  | "analyst_daily"
  // 23 Nov 2026 — Battery Pool: files received / accepted / disbursed, 9 PM.
  | "nbfc_daily"
  // 7 Dec 2026 — WhatsApp Assistant / Onboarding number adoption, per employee, 9 PM.
  | "wa_adoption_daily";

/** One figure about the covered day. */
export type ActivityLine = {
  /** Stable key — what the settings screen's section tick-box switches. */
  key: string;
  label: string;
  value: number;
  /**
   * Render as a sub-line of the row above ("of which automatic"). Purely
   * presentational; an indented line is still governed by its own section key,
   * so it can be switched off without hiding its parent.
   */
  indent?: boolean;
  /** Which detail bucket expands under this line in the `detailed` format. */
  bucket?: string;
  /**
   * Shown instead of the number when set — for rupee amounts ("₹1,25,000").
   * The value still drives the Excel export and the stored `counts` blob.
   */
  display?: string;
  /**
   * Workbook sheet this line (and its detail bucket) belongs to. When ANY line
   * of a digest names a sheet, the attachment is written one worksheet per
   * sheet instead of the shared Figures/Detail pair — so a digest covering two
   * separate flows (scrap_buyback_daily) never mixes them in one grid.
   */
  sheet?: string;
};

/** One figure about the present moment. */
export type BacklogLine = {
  key: string;
  label: string;
  value: number;
  /**
   * Shown instead of the number when set — for figures that are not counts
   * ("oldest case waiting: 129 days"). The value still drives the Excel export
   * and the stored `counts` blob, so nothing is lost by formatting it.
   */
  display?: string;
  /** Workbook sheet, as on ActivityLine. */
  sheet?: string;
};

/** One row in a detailed list, and one row in the spreadsheet. */
export type DigestDetailRow = {
  id: string;
  /** The headline: a company, a customer — whatever names this thing. */
  title: string;
  /** Owner / contact, where there is one. */
  subtitle: string | null;
  city: string | null;
  state: string | null;
  /** 'web' | 'whatsapp' | a dealer name — whatever the kind finds useful. */
  source: string | null;
  /** When the bucket's defining event happened, ISO. */
  at: string | null;
};

/** Detail rows per bucket. Keys match the `bucket` on an ActivityLine. */
export type DigestDetail = Record<string, DigestDetailRow[]>;

/**
 * A grid block (B8). The activity / backlog lists are label→value pairs; a
 * per-SPOC report needs columns. Rendered as a plain HTML table with no fixed
 * widths so it reflows on a phone. Governed by the section `key` like a line.
 */
export type DigestTable = {
  key: string;
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  /** Shown in place of the grid when `rows` is empty. */
  empty?: string;
  /** How many leading columns are text (left-aligned). Default 2. */
  textColumns?: number;
  /**
   * A row whose cells after the first are all empty is a GROUP HEADER
   * ("INTAKE", "EFFORT" ...): rendered spanning the table.
   */
  groupHeaders?: boolean;
  /** One muted line under the title (e.g. how targets are pro-rated). */
  note?: string;
  /**
   * A shaded box right AFTER the grid (Sales Daily "Right now"). Governed by
   * its own section key, so it can be switched off without hiding the table.
   */
  footer?: {
    key: string;
    label: string;
    items: Array<{ label: string; value: string; hint?: string; /** Hint in red — e.g. an overdue wait. */ alert?: boolean }>;
  };
  /**
   * One small line under each row's first cell, aligned with `rows` (null =
   * none) — what the metric counts. Rendered only by the masthead layout.
   */
  rowNotes?: Array<string | null>;
  /** Short key lines after the block ("% of target: green 100% or more …"). */
  legend?: string[];
  /** Masthead layout: the column indexes kept on a phone (all, when absent). */
  phoneColumns?: number[];
  /** Masthead layout: "+18%" / "−9%" columns, coloured green / red. */
  deltaColumns?: number[];
  /** Masthead layout: the column printed bold (MTD). */
  strongColumn?: number;
  /** Masthead layout: on a phone, show column [0]'s value small under column [1]. */
  phoneDeltaUnder?: [number, number];
  /**
   * Masthead layout (188 #3): on a phone, print these hidden columns as one
   * small line under column `under` — "Fri 16 Oct 12 · Last wk 9". `labels`
   * name each value (default: its header).
   */
  phoneCompareUnder?: { under: number; columns: number[]; labels?: string[] };
  /**
   * Column indexes whose "NN%" cells are coloured red / amber / green by
   * ragToneOfCell (src/lib/digests/rag.ts) — the "% of target" columns.
   */
  toneColumns?: number[];
  /**
   * One absolute URL per row, aligned with `rows` (null = none): the row's
   * first cell becomes a link (ID 194 — My day's work list opens each lead).
   * The plain-text part prints the URL after the row.
   */
  rowLinks?: Array<string | null>;
};

/** What a kind reports for one IST day. */
export type DigestFigures = {
  activity: ActivityLine[];
  backlog: BacklogLine[];
  /** Optional grid blocks, rendered after the activity lines. Absent = none. */
  tables?: DigestTable[];
  /**
   * Optional sentences shown in a shaded box at the top (Sales Daily v1.1
   * headline). Governed by the section key "summary".
   */
  headline?: string[];
  /** Render the mail wide (880 px) for many-column tables. */
  wide?: boolean;
  /**
   * The business-designed layout (Sales Daily, "Daily Sales email · Block A"):
   * a header card, then the tables as bordered grids with row notes, % pills
   * and coloured Δ. Present = that layout; absent = the plain digest layout.
   */
  masthead?: DigestMasthead;
  /**
   * ID 194 — a personal kind's per-recipient button target (an app path, e.g.
   * "/asm" for an ASM's My day). Absent = the kind's own ctaHref.
   */
  ctaHref?: string;
  /**
   * IDs 194 #2 / 188 #4 — the IST day the numbers actually cover, when it is
   * not the engine's calendar-previous day (on a Monday the covered day is
   * Sunday, but "Yesterday" is Saturday). The subject names this day.
   */
  coveredDay?: string;
};

export type DigestMasthead = {
  /** "Daily Sales · Sun 4 Oct 2026" */
  title: string;
  /** "iTarang CRM to Sales leadership" */
  audience: string;
  /**
   * When the figures were computed, IST — "5 Oct 2026, 9:02 AM". Shown at the
   * top as "Data updated till …": the snapshot blocks (Right now, D, E, F) are
   * as of this moment, and nothing recorded after it is in the email.
   */
  dataAsOf: string;
  /** "ITARANG · DAILY SALES" */
  eyebrow: string;
  /** "Sunday 4 October" */
  dayHeading: string;
  /** "Covers yesterday. Month to date is 1–4 Oct: 3 of 27 working days, …" */
  intro: string;
  /** Right of the first block's title ("Full lead lists in the Sales Dashboard"). */
  firstBlockHint?: string;
  /** Last line of the card ("Sent by the iTarang CRM every morning at 09:00 IST. …"). */
  footer: string;
};

/** A section the admin can tick off on the settings screen. */
export type DigestSection = {
  key: string;
  label: string;
  hint: string;
  /**
   * `activity` sections are rows in the day's table; `backlog` sections are rows
   * in "Still outstanding". The group decides which block a key belongs to, so
   * the renderer never has to guess from the key name.
   */
  group: "activity" | "backlog";
};

export type DigestKindDescriptor = {
  id: DigestKindId;
  /** Sidebar entry, page heading, and the email's H1. */
  label: string;
  /** One line under the heading on the settings screen. */
  description: string;
  /** `app_settings` key holding this kind's settings blob. */
  settingsKey: string;
  /**
   * ID 198 — this kind has no settings of its own: it reads (never writes) the
   * named kind's blob under the same `settingsKey` — its switch, time, days and
   * roles. Its `sections` are a subset of that kind's, so a tick-box there
   * switches this mail. The settings API refuses to save through it.
   */
  settingsOf?: DigestKindId;
  /** Route the settings screen lives at, for the sidebar and the contract test. */
  settingsHref: string;
  /** Where the email's button goes (a per-recipient DigestFigures.ctaHref overrides it). */
  ctaHref: string;
  ctaLabel: string;
  /** The tick-boxes, in render order. */
  sections: DigestSection[];
  /**
   * Which daily slots this kind sends in. Absent = both. A morning-only kind
   * (sales_daily) never takes the evening claim and its settings screen hides
   * the evening time.
   */
  slots?: Array<"morning" | "evening">;
  /**
   * IST weekdays this kind sends on (0 = Sunday … 6 = Saturday). Absent = every
   * day. A weekly kind (idle_weekly, R-15) sets one day; on the others the
   * ticker simply finds nothing due. A test send ignores it.
   */
  weekdays?: number[];
  /**
   * Out-of-the-box overrides for this kind's settings. Absent = the shared
   * defaults in schedule.ts (enabled, the default recipient). A kind that must
   * not mail anyone until an admin says so sets `{ enabled: false, recipients: [] }`.
   */
  defaults?: {
    enabled?: boolean;
    recipients?: string[];
    roles?: Record<string, boolean>;
    eveningHour?: number;
    eveningMinute?: number;
  };
  /**
   * ID 194 — role switches shown on the settings screen ("ISRs", "ASMs"). Keys
   * are user roles; the stored `roles` setting turns each on or off. Only a
   * personal kind (`perRecipient`) reads them.
   */
  roleSwitches?: Array<{ key: string; label: string }>;
  /**
   * ID 194 — a PERSONAL digest: one mail per person, each with their own
   * figures. Each person is claimed on their own (digest_person_runs, E-353),
   * so a failure for one is retried for that one only and nobody is mailed
   * twice. `collect` above is then only used for the settings screen's preview
   * and is never sent. The stored recipients are not mailed by a real send.
   */
  perRecipient?: {
    /** Who is owed a mail, with the settings' role switches applied. */
    resolve(settings: { roles: Record<string, boolean> }): Promise<DigestPerson[]>;
    /** That person's figures. Must never throw — ok:false skips (and retries) them. */
    collect(istDay: string, person: DigestPerson): Promise<{ ok: boolean; figures: DigestFigures; error?: string }>;
    /**
     * 23 Nov 2026 — runs after that person's mail went out (e.g. a WhatsApp
     * copy). Best-effort: a failure here never marks the send failed.
     */
    afterSend?(person: DigestPerson, figures: DigestFigures, settings: { sections: Record<string, boolean> }): Promise<void>;
  };
  /**
   * Recipients worked out at send time and added to the stored list — people
   * picked by role or activity ("the buyback team and the CEO"), so a new joiner
   * is included without anyone editing the settings. Shown on the settings
   * screen; a failure to resolve it sends to the stored list alone.
   */
  audience?: { label: string; resolve(): Promise<string[]> };
  /**
   * Custom subject line. Absent = the shared "[iTarang] <label> — yesterday (…)" form.
   * `dayLabel` names the figures' coveredDay when the kind sets one.
   */
  subject?: (args: { istDay: string; dayLabel: string; slot: "morning" | "evening" | "test" }) => string;
  /** The figures. Must never throw — return ok:false and the send is cancelled. */
  collect(
    istDay: string,
  ): Promise<{ ok: boolean; figures: DigestFigures; error?: string }>;
  /** The rows behind the figures. May fail; the mail downgrades to a summary. */
  collectDetail(
    istDay: string,
  ): Promise<{ ok: boolean; detail: DigestDetail; error?: string }>;
};

/** One person a personal digest (`perRecipient`) is written for and sent to. */
export type DigestPerson = { id: string; name: string; email: string; role: string };

/** Empty figures, for a failed collect. */
export const EMPTY_FIGURES: DigestFigures = { activity: [], backlog: [] };
