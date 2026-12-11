// Slide-in right drawer that shows the full transcript of an AI call placed
// during a campaign, plus the analyzer's 6-dimension intent breakdown and a
// summary. Driven by /api/ai-dialer/campaigns/[id]/leads/[leadId]/transcript.
//
// Layout is tabbed (Overview / Transcription / Details) so the transcript
// always has full vertical space — that's the primary thing reviewers come
// here to read. Chat bubbles render any language (Hindi included) without
// per-language hacks because we just render the raw turn text.

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  X,
  Phone,
  MapPin,
  Clock,
  PlayCircle,
  Play,
  Pause,
  Sparkles,
  AlertCircle,
  Loader2,
  Bot,
  User as UserIcon,
  History,
  RotateCcw,
  CheckCircle2,
  ChevronDown,
} from "lucide-react";
// Import the thresholds module directly (not the scoring barrel) so the client
// bundle doesn't pull in zod / the scoring engine.
import { INTENT_THRESHOLDS } from "@/lib/ai/scoring/thresholds";
import { CorrectIntentForm } from "@/components/leads/intent-review/CorrectIntentForm";
// Pure (no db, no zod) — safe for the client bundle.
// Type-only — erased at build, so no db code reaches the client bundle.
import type { LeadCallDetail } from "@/lib/ai-dialer/leadCallAttempts";
import {
  campaignLeadStatusLabel,
  isCampaignLeadStatus,
  type CampaignLeadStatus,
} from "@/lib/ai-dialer/campaignLeadStatus";

import { onFreshFileClick } from "@/lib/storage/freshFileLink";
import { InfoTip } from "@/components/ui/info-tip";
import { conversationTurnText } from "@/lib/leads/conversationTurnText";
// Legacy 6-dimension analysis (pre-band rows). Kept only so old
// follow_up_history rows still render their bars.
type SubScores = {
  next_step_commitment: number;
  urgency_signals: number;
  product_curiosity: number;
  need_acknowledgment: number;
  objection_quality: number;
  engagement_depth: number;
};

// Old per-point breakdown (pre-band rows): contributions summed to the score.
type ScoreBreakdownItem = {
  signal: string;
  label: string;
  contribution: number;
  evidence: string;
};

// Band model (E-168): one yes/no checklist row per decision-relevant signal.
// `present` is the fact; `info` flags the five that feed info_signals_count.
type BandSignalLine = {
  signal: string;
  label: string;
  present: boolean;
  info: boolean;
  evidence: string;
};

// True when a stored score_breakdown is the new band shape (vs the old
// additive {contribution} shape).
function isBandBreakdown(
  rows: ScoreBreakdownItem[] | BandSignalLine[] | null,
): rows is BandSignalLine[] {
  return Array.isArray(rows) && rows.length > 0 && "present" in rows[0];
}

// Raw extracted signals behind the band (ai_call_logs.signals) — the yes/no
// facts a reviewer can correct in deep mode. Declared locally (no zod import on
// the client); mirrors signals.ts QualificationSignals.
type ClientSignals = {
  relevant_dealer?: string;
  dealer_segment?: string;
  dealer_role?: string;
  battery_spec_shared?: string;
  volume_shared?: string;
  existing_financier_shared?: string;
  financing_need_expressed?: string;
  financing_value_acknowledged?: string;
  pitch_heard?: string;
  callback_agreed?: string;
  emi_finance_interest?: string;
  disqualifier?: string;
  evidence?: Record<string, string>;
  [k: string]: unknown;
};

// Raw conversation turn shapes vary by provider. Bolna stores objects with
// `role` + `content` (or `transcript`/`message`); ElevenLabs uses `role` +
// `message`. We coerce to a single internal shape downstream.
type RawTurn = {
  role?: string;
  speaker?: string;
  from?: string;
  content?: string;
  message?: string;
  text?: string;
  transcript?: string;
  // Sarvam: English and Indic text of the same turn.
  en_text?: string;
  indic_text?: string;
  time_in_call_secs?: number;
  timestamp?: string | number;
  start_time?: number;
};

// One dialer attempt for this lead, across the original + every recall
// campaign. Ordered chronologically by the transcript route.
export type Attempt = {
  attempt: number;
  // null for a one-off call placed outside any campaign (lead page only).
  campaignId: string | null;
  campaignName: string | null;
  isRecall: boolean;
  status: string;
  callOutcome: string | null;
  intentScore: number | null;
  startedAt: string | null;
  completedAt: string | null;
  converted: boolean;
  isCurrent: boolean;
  // Provider call id + a playable recording URL for THIS attempt (stored Supabase
  // link, or the self-healing /api/ai-dialer/recording proxy). null when the
  // attempt has no call id (no-answer/failed) and thus no recording.
  callId: string | null;
  recordingUrl: string | null;
  // What the AI made of this call (transcript, summary, band…) — sent by the
  // lead page and campaign drawer routes (includeDetail). Absent on old callers.
  detail?: LeadCallDetail | null;
};

type TranscriptPayload = {
  leadName: string | null;
  phone: string | null;
  state: string | null;
  city: string | null;
  campaignLeadStatus: string;
  callOutcome: string | null;
  startedAt: string | null;
  completedAt: string | null;
  bolnaCallId: string | null;
  callId: string | null;
  signals: ClientSignals | null;
  intentScore: number | null;
  intentReason: string | null;
  callDuration: number | null;
  recordingUrl: string | null;
  summary: string | null;
  transcript: string | null;
  conversation: RawTurn[] | null;
  provider: string | null;
  callStatus: string | null;
  nextAction: string | null;
  // Band model (E-168). band is null on pre-band rows or a dropped_empty call.
  band: string | null;
  bandCallStatus: string | null;
  infoSignalsCount: number | null;
  analysis: SubScores | null;
  scoreBreakdown: ScoreBreakdownItem[] | BandSignalLine[] | null;
  scoringVersion: string | null;
  attempts: Attempt[] | null;
  convertedOnAttempt: number | null;
  // Latest human correction for this lead (E-159), or null. Drives the
  // "Corrected" flag in the header.
  lastCorrection: {
    correctedStatus: string;
    correctedScore: number | null;
    createdAt: string;
  } | null;
};

type ChatTurn = {
  role: "assistant" | "user";
  text: string;
  // seconds-into-call (for the small caption under each bubble)
  tSec: number | null;
};

const SUBSCORE_LABELS: Array<{ key: keyof SubScores; label: string; hint: string }> = [
  { key: "urgency_signals", label: "Urgency", hint: "How quickly the dealer wants to act" },
  { key: "next_step_commitment", label: "Commitment", hint: "Concrete next step agreed by dealer" },
  { key: "product_curiosity", label: "Curiosity", hint: "Questions about the product" },
  { key: "need_acknowledgment", label: "Need", hint: "Acknowledgment of a relevant need" },
  { key: "objection_quality", label: "Objection", hint: "Depth of pushback (low = blanket no, high = specific concern)" },
  { key: "engagement_depth", label: "Engagement", hint: "Overall conversation engagement" },
];

// Coerces a turn's "speaker" field across providers into our two-bucket
// model. Anything that isn't clearly the human side is treated as the AI.
function normalizeRole(raw: string | undefined): "assistant" | "user" {
  if (!raw) return "assistant";
  const r = raw.toLowerCase();
  if (
    r === "user" ||
    r === "human" ||
    r === "dealer" ||
    r === "customer" ||
    r === "caller"
  ) {
    return "user";
  }
  return "assistant";
}

function pickTime(t: RawTurn): number | null {
  if (typeof t.time_in_call_secs === "number") return t.time_in_call_secs;
  if (typeof t.start_time === "number") return t.start_time;
  if (typeof t.timestamp === "number") return t.timestamp;
  return null;
}

function pickText(t: RawTurn): string {
  // Covers Sarvam's en_text / indic_text too — without it every Sarvam turn
  // read as "" and the drawer showed no transcript.
  return conversationTurnText(t);
}

// Build the chat turns. The structured `conversation` array is the source of
// truth when present (gives us timestamps + cleaner alignment). Fallback is
// the plain transcript string with `Role:` line prefixes.
function buildTurns(
  conversation: RawTurn[] | null,
  transcript: string | null,
): ChatTurn[] {
  if (Array.isArray(conversation) && conversation.length > 0) {
    return conversation
      .map((t) => ({
        role: normalizeRole(t.role || t.speaker || t.from),
        text: pickText(t),
        tSec: pickTime(t),
      }))
      .filter((t) => t.text);
  }

  if (!transcript) return [];
  const turns: ChatTurn[] = [];
  for (const line of transcript.split("\n")) {
    const match = line.match(
      /^(assistant|user|ai|human|agent|dealer|customer|caller|bot):\s*(.*)/i,
    );
    if (match) {
      const text = match[2].trim();
      if (!text) continue;
      turns.push({
        role: normalizeRole(match[1]),
        text,
        tSec: null,
      });
      continue;
    }
    const stripped = line.trim();
    if (!stripped) continue;
    // Untagged line — fold into the previous bubble if there is one, else
    // attribute to the assistant.
    if (turns.length > 0) {
      turns[turns.length - 1] = {
        ...turns[turns.length - 1],
        text: `${turns[turns.length - 1].text}\n${stripped}`,
      };
    } else {
      turns.push({ role: "assistant", text: stripped, tSec: null });
    }
  }
  return turns;
}

function fmtDuration(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "—";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

function fmtClock(seconds: number | null): string | null {
  if (seconds == null || seconds < 0) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function scoreToneClass(score: number | null): {
  ring: string;
  text: string;
  bar: string;
  bg: string;
} {
  if (score == null)
    return { ring: "border-gray-200", text: "text-gray-500", bar: "bg-gray-400", bg: "bg-gray-50" };
  if (score >= INTENT_THRESHOLDS.QUALIFIED)
    return { ring: "border-emerald-300", text: "text-emerald-700", bar: "bg-emerald-500", bg: "bg-emerald-50" };
  if (score >= INTENT_THRESHOLDS.WARM)
    return { ring: "border-amber-300", text: "text-amber-700", bar: "bg-amber-500", bg: "bg-amber-50" };
  return { ring: "border-rose-300", text: "text-rose-700", bar: "bg-rose-500", bg: "bg-rose-50" };
}

// One row of the truthful breakdown: label, signed point contribution, a bar
// sized by magnitude (out of the 100-point scale), and the supporting evidence.
function BreakdownRow({ item }: { item: ScoreBreakdownItem }) {
  const positive = item.contribution >= 0;
  const pct = Math.min(100, Math.abs(item.contribution));
  const barTone = positive ? "bg-emerald-500" : "bg-rose-400";
  const valTone = positive ? "text-emerald-700" : "text-rose-700";
  const showEvidence = item.evidence && item.evidence !== "unknown";
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-gray-700">{item.label}</span>
        <span className={`text-[11px] tabular-nums font-mono ${valTone}`}>
          {positive ? "+" : "−"}
          {Math.abs(item.contribution)}
        </span>
      </div>
      <div className="h-1.5 w-full bg-gray-100 rounded-full overflow-hidden">
        <div className={`h-full ${barTone} transition-all`} style={{ width: `${pct}%` }} />
      </div>
      {showEvidence && (
        <p className="text-[10px] text-gray-400 leading-snug truncate" title={item.evidence}>
          {item.evidence}
        </p>
      )}
    </div>
  );
}

// Band chip + N/5 disclosed-facts gauge, shown above the signal checklist.
function BandHeader({
  band,
  infoCount,
  callStatus,
}: {
  band: string | null;
  infoCount: number | null;
  callStatus: string | null;
}) {
  const tone: Record<string, string> = {
    Qualified: "bg-emerald-100 text-emerald-700 border-emerald-300",
    Warm: "bg-amber-100 text-amber-700 border-amber-300",
    Cold: "bg-sky-100 text-sky-700 border-sky-300",
    Disqualified: "bg-rose-100 text-rose-700 border-rose-300",
  };
  const cls = (band && tone[band]) || "bg-gray-100 text-gray-600 border-gray-300";
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className={`inline-flex items-center text-xs font-bold px-2.5 py-1 rounded-full border ${cls}`}>
        {band ?? "No band"}
      </span>
      {infoCount != null && (
        <span className="text-[11px] font-mono tabular-nums text-gray-500">
          {infoCount}/5 facts disclosed
        </span>
      )}
      {callStatus && callStatus !== "complete" && (
        <span className="inline-flex items-center text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
          {callStatus === "dropped_partial" ? "resume — call cut off" : callStatus.replace(/_/g, " ")}
        </span>
      )}
    </div>
  );
}

// One yes/no checklist row of the band breakdown.
function BandSignalRow({ item }: { item: BandSignalLine }) {
  const showEvidence = item.evidence && item.evidence !== "unknown";
  return (
    <div className="flex items-start gap-2">
      {item.present ? (
        <CheckCircle2 className="w-4 h-4 text-emerald-500 mt-0.5 flex-shrink-0" />
      ) : (
        <X className="w-4 h-4 text-gray-300 mt-0.5 flex-shrink-0" />
      )}
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className={`text-xs font-medium ${item.present ? "text-gray-800" : "text-gray-400"}`}>
            {item.label}
          </span>
          {item.info && (
            <span className="text-[9px] uppercase tracking-wide text-gray-400 bg-gray-100 rounded px-1 py-px">
              info
            </span>
          )}
        </div>
        {showEvidence && (
          <p className="text-[10px] text-gray-400 leading-snug truncate" title={item.evidence}>
            {item.evidence}
          </p>
        )}
      </div>
    </div>
  );
}

// Labels from the shared vocabulary (lib/ai-dialer/campaignLeadStatus.ts), so
// the drawer, the table badge and the export all name a status the same way.
const STATUS_PILL_CLS: Partial<Record<CampaignLeadStatus, string>> = {
  pending: "bg-gray-100 text-gray-700",
  calling: "bg-blue-100 text-blue-700",
  completed: "bg-emerald-100 text-emerald-700",
  no_response: "bg-amber-100 text-amber-800",
  busy: "bg-orange-100 text-orange-800",
  rejected: "bg-fuchsia-100 text-fuchsia-800",
  voicemail: "bg-violet-100 text-violet-800",
  switchboard: "bg-slate-200 text-slate-800",
  silent: "bg-indigo-100 text-indigo-700",
  hung_up: "bg-sky-100 text-sky-800",
  no_conversation: "bg-indigo-100 text-indigo-700",
  failed: "bg-rose-100 text-rose-700",
};

function StatusPill({ status }: { status: string }) {
  const label = campaignLeadStatusLabel(status);
  const cls =
    (isCampaignLeadStatus(status) && STATUS_PILL_CLS[status]) || "bg-gray-100 text-gray-700";
  return (
    <span
      className={`inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-full ${cls}`}
    >
      {label}
    </span>
  );
}

function SubScoreBar({ label, hint, value }: { label: string; hint: string; value: number }) {
  const pct = Math.max(0, Math.min(10, value)) * 10;
  const tone = value >= 7 ? "bg-emerald-500" : value >= 4 ? "bg-amber-500" : "bg-rose-400";
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-medium text-gray-700" title={hint}>
          {label}
        </span>
        <span className="text-[11px] tabular-nums font-mono text-gray-500">{value}/10</span>
      </div>
      <div className="h-1.5 w-full bg-gray-100 rounded-full overflow-hidden">
        <div className={`h-full ${tone} transition-all`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

type TabKey = "overview" | "attempts" | "transcript" | "details";

export function CampaignLeadTranscriptDrawer({
  campaignId,
  leadId,
  onClose,
}: {
  campaignId: string;
  leadId: string | null;
  onClose: () => void;
}) {
  const open = leadId != null;
  const [tab, setTab] = useState<TabKey>("transcript");

  // Reset to Transcription tab whenever a new lead is opened so reviewers
  // land on the most-asked-for content immediately.
  useEffect(() => {
    if (open) setTab("transcript");
  }, [open, leadId]);

  // ESC closes the drawer.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const { data, isLoading, isError, error } = useQuery<TranscriptPayload>({
    enabled: open,
    queryKey: ["campaign-lead-transcript", campaignId, leadId],
    queryFn: async () => {
      const res = await fetch(
        `/api/ai-dialer/campaigns/${campaignId}/leads/${leadId}/transcript`,
      );
      const json = await res.json();
      if (!json.success) throw new Error(json.error?.message ?? "Failed to load");
      return json.data as TranscriptPayload;
    },
    refetchInterval: (q) => {
      const d = q.state.data as TranscriptPayload | undefined;
      return d?.campaignLeadStatus === "calling" || d?.campaignLeadStatus === "pending"
        ? 4000
        : false;
    },
  });

  const turns = useMemo(
    () => buildTurns(data?.conversation ?? null, data?.transcript ?? null),
    [data?.conversation, data?.transcript],
  );

  if (!open) return null;

  const status = data?.campaignLeadStatus ?? "pending";
  const hasContent = turns.length > 0;
  const attemptCount = data?.attempts?.length ?? 0;

  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Close drawer"
        onClick={onClose}
        className="absolute inset-0 bg-gray-900/40 backdrop-blur-[2px] cursor-default"
      />

      <aside
        className="absolute right-0 top-0 h-full w-full max-w-[760px] bg-white shadow-2xl flex flex-col"
        style={{ animation: "slideIn 200ms ease-out" }}
      >
        {/* Header */}
        <div className="border-b border-gray-100 px-6 py-4 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-bold text-gray-900 truncate">
                {data?.leadName ?? "Lead"}
              </h2>
              <StatusPill status={status} />
              {data?.lastCorrection && (
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700"
                  title={`Corrected to ${data.lastCorrection.correctedStatus}`}
                >
                  <CheckCircle2 className="w-3 h-3" /> Corrected
                </span>
              )}
            </div>
            <div className="mt-1 flex items-center gap-3 text-xs text-gray-500 flex-wrap">
              {data?.phone && (
                <span className="inline-flex items-center gap-1">
                  <Phone className="w-3 h-3" />
                  {data.phone}
                </span>
              )}
              {(data?.city || data?.state) && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3 h-3" />
                  {[data?.city, data?.state].filter(Boolean).join(", ")}
                </span>
              )}
              {data?.callDuration != null && data.callDuration > 0 && (
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  {fmtDuration(data.callDuration)}
                </span>
              )}
              {data?.provider && (
                <span className="inline-flex items-center gap-1 uppercase tracking-wide">
                  <Bot className="w-3 h-3" />
                  {data.provider}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 p-1"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="border-b border-gray-100 px-6 flex items-center gap-6 text-sm">
          <TabBtn active={tab === "overview"} onClick={() => setTab("overview")}>
            Overview
          </TabBtn>
          <TabBtn active={tab === "attempts"} onClick={() => setTab("attempts")}>
            Attempts
            {attemptCount > 0 && (
              <span className="ml-1.5 inline-flex items-center justify-center text-[10px] tabular-nums font-mono bg-gray-100 text-gray-600 rounded-full px-1.5 py-px">
                {attemptCount}
              </span>
            )}
          </TabBtn>
          <TabBtn active={tab === "transcript"} onClick={() => setTab("transcript")}>
            Transcription
            {hasContent && (
              <span className="ml-1.5 inline-flex items-center justify-center text-[10px] tabular-nums font-mono bg-gray-100 text-gray-600 rounded-full px-1.5 py-px">
                {turns.length}
              </span>
            )}
          </TabBtn>
          <TabBtn active={tab === "details"} onClick={() => setTab("details")}>
            Details
          </TabBtn>
        </div>

        {/* Inline recording player — visible on every tab once a call has a
            recording. recordingUrl is the lead's latest call across campaigns. */}
        {data?.recordingUrl && (
          <RecordingPlayer key={data.recordingUrl} url={data.recordingUrl} />
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto bg-gray-50/50">
          {isLoading ? (
            <div className="py-24 flex items-center justify-center text-gray-500 text-sm">
              <Loader2 className="w-4 h-4 animate-spin mr-2" />
              Loading transcript…
            </div>
          ) : isError ? (
            <div className="px-6 py-12 text-center text-sm text-rose-600">
              <AlertCircle className="w-5 h-5 mx-auto mb-2" />
              {(error as Error)?.message ?? "Failed to load transcript"}
            </div>
          ) : !data ? null : tab === "attempts" ? (
            // Attempts always renders its own timeline — even for a lead that's
            // pending/calling in THIS campaign but was dialed in earlier ones.
            <AttemptsTab data={data} />
          ) : status === "pending" ? (
            <EmptyState
              icon={<Clock className="w-8 h-8 text-gray-300" />}
              title="Call not yet placed"
              body="Waiting in the call queue. This updates when the call starts."
            />
          ) : status === "calling" ? (
            <EmptyState
              icon={
                <span className="relative flex h-8 w-8 items-center justify-center">
                  <span className="absolute inline-flex h-8 w-8 rounded-full bg-blue-200 opacity-75 animate-ping" />
                  <Phone className="relative w-5 h-5 text-blue-600" />
                </span>
              }
              title="Call in progress…"
              body="We'll show the transcript and intent breakdown the moment the call ends."
            />
          ) : tab === "transcript" ? (
            <TranscriptTab turns={turns} data={data} />
          ) : tab === "overview" ? (
            <OverviewTab data={data} campaignId={campaignId} leadId={leadId} />
          ) : (
            <DetailsTab data={data} />
          )}
        </div>
      </aside>

      <style jsx>{`
        @keyframes slideIn {
          from {
            transform: translateX(100%);
            opacity: 0.6;
          }
          to {
            transform: translateX(0);
            opacity: 1;
          }
        }
      `}</style>
    </div>
  );
}

// Slim audio player for a call recording. `url` is either a public Supabase
// Storage link (already re-hosted) or the self-healing
// /api/ai-dialer/recording/[callId] proxy, which 302-redirects to that same
// public link after re-hosting an ElevenLabs call's audio on first hit. Either
// way it plays in-page with a plain <audio> element.
// Two layouts: the default full-width top strip (latest call, on every tab) and
// `compact` — an in-card variant rendered per attempt in the Attempts timeline.
// Rendered with key={url} by the parent, so a new lead/recording remounts this
// fresh — no reset effect needed, all transport state starts clean. Each instance
// owns its own <audio>, so per-attempt players play independently.
function RecordingPlayer({
  url,
  compact = false,
}: {
  url: string;
  compact?: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);
  const [ready, setReady] = useState(false);
  const [errored, setErrored] = useState(false);

  function toggle() {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => setErrored(true));
    } else {
      el.pause();
    }
  }

  function onSeek(e: React.ChangeEvent<HTMLInputElement>) {
    const el = audioRef.current;
    const t = Number(e.target.value);
    if (el) el.currentTime = t;
    setCur(t);
  }

  if (errored) {
    return (
      <div
        className={
          compact
            ? "mt-2 rounded-lg border border-gray-200 bg-gray-50/80 px-3 py-2 flex items-center gap-2 text-xs text-gray-400"
            : "border-b border-gray-100 px-6 py-2.5 flex items-center gap-2 text-xs text-gray-400 bg-gray-50/60"
        }
      >
        <AlertCircle className="w-3.5 h-3.5" />
        Recording unavailable
      </div>
    );
  }

  return (
    <div
      className={
        compact
          ? "mt-2 rounded-lg border border-emerald-100 bg-emerald-50/40 px-3 py-2 flex items-center gap-3"
          : "border-b border-gray-100 px-6 py-2.5 flex items-center gap-3 bg-gradient-to-r from-emerald-50/70 to-white"
      }
    >
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          setDur(Number.isFinite(d) ? d : 0);
          setReady(true);
        }}
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime || 0)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCur(0);
        }}
        onError={() => setErrored(true)}
      />
      <button
        type="button"
        onClick={toggle}
        disabled={!ready}
        aria-label={playing ? "Pause recording" : "Play recording"}
        className={`flex-shrink-0 rounded-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white flex items-center justify-center shadow-sm transition-colors ${
          compact ? "w-8 h-8" : "w-9 h-9"
        }`}
      >
        {playing ? (
          <Pause className="w-4 h-4" />
        ) : (
          <Play className="w-4 h-4 ml-0.5" />
        )}
      </button>
      {!compact && (
        <span className="hidden sm:inline text-[10px] uppercase tracking-wider text-emerald-700 font-semibold">
          Recording
        </span>
      )}
      <input
        type="range"
        min={0}
        max={dur || 0}
        step={0.1}
        value={cur}
        onChange={onSeek}
        disabled={!ready}
        aria-label="Seek recording"
        className="flex-1 h-1 accent-emerald-600 cursor-pointer disabled:cursor-default"
      />
      <span className="flex-shrink-0 text-[11px] tabular-nums font-mono text-gray-500 min-w-[78px] text-right">
        {fmtClock(cur) ?? "0:00"} / {ready ? fmtClock(dur) ?? "0:00" : "–:––"}
      </span>
    </div>
  );
}

// Cross-campaign attempt timeline. Answers "how many times was this lead
// dialed, and which attempt converted it?" — including attempts made in earlier
// (original / prior recall) campaigns, not just the one this drawer opened from.
/**
 * The per-attempt timeline. Exported because the inside-sales and ASM lead
 * detail pages show the same history in an "AI Call History" tab — a second
 * implementation of these cards would drift from this one within a release.
 *
 * Props are narrowed to the two fields it actually reads, so a caller that has
 * only the attempts (and not a whole TranscriptPayload) can render it.
 */
export function AttemptsTab({
  data,
}: {
  data: Pick<TranscriptPayload, "attempts" | "convertedOnAttempt">;
}) {
  const attempts = data.attempts ?? [];
  if (attempts.length === 0) {
    return (
      <EmptyState
        icon={<History className="w-8 h-8 text-gray-300" />}
        title="No attempts yet"
        body="No AI calls on this lead yet."
        tip="Calls show here as they happen."
      />
    );
  }

  const total = attempts.length;
  const convertedOn = data.convertedOnAttempt ?? null;

  return (
    <div className="px-6 py-5">
      <div
        className={`rounded-xl border px-4 py-3 mb-5 flex items-center gap-3 ${
          convertedOn
            ? "border-emerald-200 bg-emerald-50"
            : "border-gray-200 bg-gray-50"
        }`}
      >
        {convertedOn ? (
          <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
        ) : (
          <RotateCcw className="w-5 h-5 text-gray-400 flex-shrink-0" />
        )}
        <p className="text-sm">
          {convertedOn ? (
            <span className="font-semibold text-emerald-800">
              Converted on attempt {convertedOn} of {total}
            </span>
          ) : (
            <span className="font-medium text-gray-700">
              Not yet converted · {total} attempt{total === 1 ? "" : "s"}
            </span>
          )}
        </p>
      </div>

      <ol className="relative ml-2 space-y-4 border-l border-gray-200">
        {attempts.map((a) => {
          const tone = scoreToneClass(a.intentScore ?? null);
          const isConvertPoint = convertedOn === a.attempt;
          return (
            <li key={`${a.campaignId}-${a.attempt}`} className="ml-5">
              <span
                className={`absolute -left-[7px] mt-1.5 w-3.5 h-3.5 rounded-full border-2 border-white ${
                  isConvertPoint
                    ? "bg-emerald-500"
                    : a.converted
                      ? "bg-emerald-400"
                      : "bg-gray-300"
                }`}
              />
              <div
                className={`rounded-xl border px-4 py-3 ${
                  isConvertPoint
                    ? "border-emerald-300 bg-emerald-50/60 shadow-sm"
                    : "border-gray-200 bg-white"
                }`}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-semibold text-gray-900">
                    Attempt {a.attempt}
                  </span>
                  {a.isRecall && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-amber-700 bg-amber-100 rounded-full px-2 py-0.5">
                      <RotateCcw className="w-3 h-3" /> Recall
                    </span>
                  )}
                  {a.isCurrent && (
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-blue-700 bg-blue-100 rounded-full px-2 py-0.5">
                      This campaign
                    </span>
                  )}
                  {isConvertPoint && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-700 bg-emerald-100 rounded-full px-2 py-0.5">
                      <CheckCircle2 className="w-3 h-3" /> Converted
                    </span>
                  )}
                  {a.intentScore != null && (
                    <span
                      className={`ml-auto text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-full ${tone.bg} ${tone.text}`}
                    >
                      {a.intentScore}/100
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex items-center gap-x-3 gap-y-1 text-xs text-gray-500 flex-wrap">
                  {a.campaignName && (
                    <span
                      className="truncate max-w-[240px]"
                      title={a.campaignName}
                    >
                      {a.campaignName}
                    </span>
                  )}
                  <StatusPill status={a.status} />
                  {a.callOutcome && <span>{formatOutcome(a.callOutcome)}</span>}
                  {a.startedAt && (
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {new Date(a.startedAt).toLocaleString("en-IN", {
                        day: "2-digit",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  )}
                </div>
                {/* This attempt's own recording — Bolna (stored URL) or
                    ElevenLabs (via the self-healing proxy). Each player owns its
                    own <audio>, so they play independently. */}
                {a.recordingUrl && (
                  <RecordingPlayer key={a.recordingUrl} url={a.recordingUrl} compact />
                )}
                {a.detail && <AttemptDetails detail={a.detail} />}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const BAND_CHIP: Record<string, string> = {
  Qualified: "bg-emerald-100 text-emerald-700",
  Warm: "bg-amber-100 text-amber-700",
  Cold: "bg-sky-100 text-sky-700",
  Disqualified: "bg-gray-200 text-gray-700",
};

const CALL_STATUS_LABEL: Record<string, string> = {
  complete: "Complete call",
  dropped_partial: "Dropped mid-call",
  dropped_empty: "Dropped before talking",
};

// One attempt's call, read in place: band + intent reason, summary, next
// action, length, and the transcript behind a toggle (it can run to dozens of
// turns, and a lead with several attempts would otherwise be a wall of text).
function AttemptDetails({ detail }: { detail: LeadCallDetail }) {
  const [open, setOpen] = useState(false);
  const turns = useMemo(
    () => buildTurns((detail.conversation as RawTurn[] | null) ?? null, detail.transcript),
    [detail.conversation, detail.transcript],
  );
  const hasAnything =
    detail.band || detail.intentReason || detail.summary || detail.nextAction ||
    detail.durationSec || turns.length > 0;
  if (!hasAnything) return null;

  return (
    <div className="mt-2 space-y-2">
      <div className="flex items-center gap-2 flex-wrap text-[11px]">
        {detail.band && (
          <span
            className={`font-semibold px-2 py-0.5 rounded-full ${BAND_CHIP[detail.band] ?? "bg-gray-100 text-gray-700"}`}
          >
            Intent: {detail.band}
          </span>
        )}
        {detail.callStatus && (
          <span className="text-gray-500">
            {CALL_STATUS_LABEL[detail.callStatus] ?? formatOutcome(detail.callStatus)}
          </span>
        )}
        {detail.durationSec != null && detail.durationSec > 0 && (
          <span className="text-gray-500">· {fmtDuration(detail.durationSec)}</span>
        )}
        {detail.nextAction && (
          <span className="text-gray-500">· Next: {formatOutcome(detail.nextAction)}</span>
        )}
      </div>
      {detail.intentReason && (
        <p className="text-xs text-gray-600 leading-relaxed">
          <span className="font-medium text-gray-700">Why this intent: </span>
          {detail.intentReason}
        </p>
      )}
      {detail.summary && (
        <p className="text-xs text-gray-700 leading-relaxed rounded-lg bg-gray-50 border border-gray-100 px-3 py-2">
          <Sparkles className="inline w-3 h-3 mr-1 text-emerald-600 -mt-0.5" />
          {detail.summary}
        </p>
      )}
      {turns.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:text-emerald-800"
          >
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
            {open ? "Hide transcript" : `Show transcript · ${turns.length} turns`}
          </button>
          {open && (
            <div className="mt-2 space-y-3 max-h-[420px] overflow-y-auto rounded-lg border border-gray-100 bg-gray-50/50 px-3 py-3">
              <TranscriptBubbles turns={turns} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TabBtn({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative py-3 font-medium transition-colors ${
        active ? "text-gray-900" : "text-gray-500 hover:text-gray-700"
      }`}
    >
      {children}
      {active && (
        <span className="absolute left-0 right-0 -bottom-px h-0.5 bg-emerald-500 rounded-full" />
      )}
    </button>
  );
}

// The chat bubbles, shared by the drawer's Transcription tab and each
// attempt's expanded details in the AI Call History timeline.
function TranscriptBubbles({ turns }: { turns: ChatTurn[] }) {
  return (
    <>
      {turns.map((msg, i) => {
        const isUser = msg.role === "user";
        const clock = fmtClock(msg.tSec);
        return (
          <div
            key={i}
            className={`flex items-end gap-2 ${isUser ? "justify-end" : "justify-start"}`}
          >
            {!isUser && (
              <div className="flex-shrink-0 w-7 h-7 rounded-full bg-emerald-100 flex items-center justify-center mb-1">
                <Bot className="w-3.5 h-3.5 text-emerald-700" />
              </div>
            )}
            <div className={`flex flex-col ${isUser ? "items-end" : "items-start"} max-w-[78%]`}>
              <div
                className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap shadow-sm ${
                  isUser
                    ? "bg-white text-gray-900 border border-gray-200 rounded-br-md"
                    : "bg-emerald-50 text-gray-900 border border-emerald-100 rounded-bl-md"
                }`}
              >
                {msg.text}
              </div>
              {clock && (
                <span className="mt-1 text-[10px] tabular-nums font-mono text-gray-400 px-1">
                  {clock}
                </span>
              )}
            </div>
            {isUser && (
              <div className="flex-shrink-0 w-7 h-7 rounded-full bg-gray-200 flex items-center justify-center mb-1">
                <UserIcon className="w-3.5 h-3.5 text-gray-600" />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}

function TranscriptTab({
  turns,
  data,
}: {
  turns: ChatTurn[];
  data: TranscriptPayload;
}) {
  if (turns.length === 0) {
    return (
      <EmptyState
        icon={<AlertCircle className="w-8 h-8 text-rose-300" />}
        title={
          data.callOutcome
            ? `Call ended: ${formatOutcome(data.callOutcome)}`
            : "Transcript unavailable"
        }
        body={data.summary ?? "The call ended before anyone spoke."}
        tip={
          data.summary
            ? undefined
            : "This happens on no answer, busy, or when the dealer hangs up at once."
        }
      />
    );
  }

  return (
    <div className="px-5 py-5 space-y-3">
      <TranscriptBubbles turns={turns} />
      {data.bolnaCallId && (
        <p className="pt-4 text-center text-[10px] text-gray-400 font-mono">
          Call ID: {data.bolnaCallId}
        </p>
      )}
    </div>
  );
}

function OverviewTab({
  data,
  campaignId,
  leadId,
}: {
  data: TranscriptPayload;
  campaignId: string;
  leadId: string | null;
}) {
  const qc = useQueryClient();
  const scoreTone = scoreToneClass(data.intentScore ?? null);
  return (
    <div className="px-6 py-5 space-y-6">
      <div className="grid grid-cols-[auto_1fr] gap-4 items-stretch">
        <div
          className={`rounded-2xl border-2 ${scoreTone.ring} ${scoreTone.bg} px-5 py-4 flex flex-col items-center justify-center min-w-[120px]`}
        >
          <div className={`text-4xl font-bold tabular-nums ${scoreTone.text}`}>
            {data.intentScore ?? "—"}
          </div>
          <div className="text-[10px] uppercase tracking-wider text-gray-500 mt-1">
            Intent / 100
          </div>
        </div>
        <div className="rounded-2xl border border-gray-200 bg-white px-4 py-3 flex flex-col justify-center text-sm space-y-1.5">
          <MetaRow
            label="Outcome"
            value={data.callOutcome ? formatOutcome(data.callOutcome) : "—"}
          />
          <MetaRow label="Duration" value={fmtDuration(data.callDuration)} />
          <MetaRow
            label="Next action"
            value={data.nextAction ? formatOutcome(data.nextAction) : "—"}
          />
        </div>
      </div>

      {isBandBreakdown(data.scoreBreakdown) ? (
        // Band model: a yes/no checklist of the signals that drove the band.
        <section className="rounded-2xl border border-gray-200 bg-white p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-3 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
            Qualification signals
          </h3>
          <div className="mb-3">
            <BandHeader
              band={data.band}
              infoCount={data.infoSignalsCount}
              callStatus={data.bandCallStatus}
            />
          </div>
          <div className="space-y-2.5">
            {data.scoreBreakdown.map((item, i) => (
              <BandSignalRow key={`${item.signal}-${i}`} item={item} />
            ))}
          </div>
          {data.intentReason && (
            <p className="mt-3 text-xs text-gray-600 italic border-l-2 border-emerald-200 pl-3">
              {data.intentReason}
            </p>
          )}
        </section>
      ) : data.scoreBreakdown && data.scoreBreakdown.length > 0 ? (
        // Legacy additive breakdown (pre-band rows) — contributions sum to score.
        <section className="rounded-2xl border border-gray-200 bg-white p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-3 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
            Score breakdown
          </h3>
          <div className="space-y-3">
            {(data.scoreBreakdown as ScoreBreakdownItem[]).map((item, i) => (
              <BreakdownRow key={`${item.signal}-${i}`} item={item} />
            ))}
          </div>
          <div className="mt-3 flex items-baseline justify-between border-t border-gray-100 pt-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
              Total intent
            </span>
            <span className="text-xs font-mono font-bold tabular-nums text-gray-800">
              {data.intentScore ?? 0}/100
            </span>
          </div>
          {data.intentReason && (
            <p className="mt-3 text-xs text-gray-600 italic border-l-2 border-emerald-200 pl-3">
              {data.intentReason}
            </p>
          )}
        </section>
      ) : data.analysis ? (
        // Legacy fallback for pre-refactor rows (no stored breakdown).
        <section className="rounded-2xl border border-gray-200 bg-white p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-3 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
            Score breakdown
          </h3>
          <div className="grid grid-cols-2 gap-x-6 gap-y-3">
            {SUBSCORE_LABELS.map(({ key, label, hint }) => (
              <SubScoreBar key={key} label={label} hint={hint} value={data.analysis![key]} />
            ))}
          </div>
          {data.intentReason && (
            <p className="mt-4 text-xs text-gray-600 italic border-l-2 border-emerald-200 pl-3">
              {data.intentReason}
            </p>
          )}
        </section>
      ) : null}

      {/* Human-in-the-loop correction — only when we have a call to attribute it
          to. This is the entry point of the learning loop: corrections become
          the golden set the eval + calibration levers learn from, AND (since
          E-250) the lead's live band.

          Shared with the lead-detail panel rather than reimplemented here. The
          local copy that used to live in this file was ~280 lines; keeping two
          would mean a guard added to one and not the other, and a lead behaving
          differently depending on which screen corrected it. */}
      {(data.callId || data.bolnaCallId) && leadId && (
        <CorrectIntentForm
          leadId={leadId}
          callId={data.callId ?? data.bolnaCallId!}
          intentScore={data.intentScore ?? null}
          aiBand={data.band ?? null}
          signals={data.signals ?? null}
          onSaved={() => {
            // The drawer header's "Corrected" pill and the campaign table's row
            // pill both read server state, so they need a nudge. These keys are
            // campaign-specific and the shared form cannot know them.
            qc.invalidateQueries({
              queryKey: ["campaign-lead-transcript", campaignId, leadId],
            });
            qc.invalidateQueries({ queryKey: ["dialer-campaign-leads", campaignId] });
          }}
        />
      )}

      {data.summary && (
        <section>
          <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-2 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
            Call summary
          </h3>
          <div className="rounded-xl border border-emerald-100 bg-emerald-50/40 px-4 py-3 text-sm text-gray-800 leading-relaxed">
            {data.summary}
          </div>
        </section>
      )}
    </div>
  );
}

function DetailsTab({ data }: { data: TranscriptPayload }) {
  return (
    <div className="px-6 py-5 space-y-4 text-sm">
      <div className="rounded-xl border border-gray-200 bg-white p-4 space-y-2">
        <DetailRow label="Lead" value={data.leadName ?? "—"} />
        <DetailRow label="Phone" value={data.phone ?? "—"} />
        <DetailRow
          label="Location"
          value={[data.city, data.state].filter(Boolean).join(", ") || "—"}
        />
        <DetailRow label="Provider" value={data.provider?.toUpperCase() ?? "—"} />
        <DetailRow label="Campaign status" value={data.campaignLeadStatus} />
        <DetailRow label="Call status" value={data.callStatus ?? "—"} />
        <DetailRow
          label="Started"
          value={data.startedAt ? new Date(data.startedAt).toLocaleString() : "—"}
        />
        <DetailRow
          label="Ended"
          value={data.completedAt ? new Date(data.completedAt).toLocaleString() : "—"}
        />
        <DetailRow
          label="Recording"
          value={
            data.recordingUrl ? (
              <a
                href={data.recordingUrl}
                onClick={(e) => onFreshFileClick(e, data.recordingUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-800 font-medium"
              >
                <PlayCircle className="w-3.5 h-3.5" /> Open
              </a>
            ) : (
              "—"
            )
          }
        />
        <DetailRow
          label="Call ID"
          value={
            data.bolnaCallId ? (
              <span className="font-mono text-[11px] text-gray-500">{data.bolnaCallId}</span>
            ) : (
              "—"
            )
          }
        />
      </div>
    </div>
  );
}

function MetaRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-[11px] uppercase tracking-wider text-gray-400 font-medium">
        {label}
      </span>
      <span className="text-sm text-gray-800 font-medium">{value}</span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[140px_1fr] gap-3 items-baseline">
      <span className="text-[11px] uppercase tracking-wider text-gray-400 font-medium">
        {label}
      </span>
      <span className="text-sm text-gray-800">{value}</span>
    </div>
  );
}

function EmptyState({
  icon,
  title,
  body,
  tip,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  /** Longer explanation behind the "i" (writing standard rule 4). */
  tip?: string;
}) {
  return (
    <div className="px-8 py-20 flex flex-col items-center justify-center text-center">
      <div className="mb-4">{icon}</div>
      <h4 className="text-sm font-semibold text-gray-900">{title}</h4>
      <p className="mt-1.5 text-xs text-gray-500 max-w-sm leading-relaxed">
        {body}
        {tip ? (
          <>
            {" "}
            <InfoTip>{tip}</InfoTip>
          </>
        ) : null}
      </p>
    </div>
  );
}

function formatOutcome(o: string): string {
  return o
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join(" ");
}
