// PJP read tools (ASM only): the week / a day, suggestions for an empty week,
// dealer search (accounts, own leads, unowned leads in the territory), the
// last-visit card, and the Check-in link for a stop planned today.

import { z } from "zod";
import { MAX_TOOL_ROWS, type ToolResult } from "../../types";
import { defineTool, NOT_FOUND, type ToolFactory } from "../spec";
import { findLeadInScope } from "../../scope";
import { findDealers, lastVisitCard, listWeek, suggestions } from "@/lib/pjp/pjpStore";
import { checkinPath } from "@/lib/pjp/pjpLinks";
import { istToday, lockedDay, shortDate, weekLabel, weekOf } from "@/lib/pjp/pjpRules";
import { crmBaseUrl } from "../../config";
import { ownStopOr, pjpReadGate, pjpUrl, purposeLabel, resolveDay, toDaySummary, toStopSummary, weekStartFor } from "./common";

const Week = z.enum(["this", "next", "last"]).optional().describe("Which week: this (default), next or last");

export const getPjp: ToolFactory = () =>
    defineTool({
        name: "get_pjp",
        kind: "read",
        description:
            "The ASM's PJP — the weekly dealer visit plan, Monday to Saturday, with every stop's dealer, purpose, status and the day's lock " +
            "(today is locked: cancel only). Use for 'mera plan', 'aaj ka plan', 'kal kahan jaana hai', 'is hafte'. " +
            "Pass day to narrow to one day (today / tomorrow / YYYY-MM-DD). Stops carry stop_id for the other pjp tools.",
        schema: z.object({
            week: Week,
            day: z.string().trim().max(12).optional().describe("today, tomorrow, or YYYY-MM-DD"),
        }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpReadGate();
            if (off) return off;
            const focus = resolveDay(input.day, ctx.now);
            const weekStart = focus ? weekOf(focus).start : weekStartFor(input.week, ctx.now);
            const w = await listWeek(ctx.user.id, weekStart, ctx.now);
            return {
                kind: "pjp_week",
                week_start: w.week_start,
                week_end: w.week_end,
                label: weekLabel(w.week_start),
                today: w.today,
                plan_status: w.plan ? (w.plan.status === "completed" ? "closed" : "active") : null,
                days: w.days.map(toDaySummary),
                summary: w.summary,
                focus_day: focus,
                crm_url: `${pjpUrl()}?week=${w.week_start}`,
            };
        },
    });

export const getPjpSuggestions: ToolFactory = () =>
    defineTool({
        name: "get_pjp_suggestions",
        kind: "read",
        description:
            "Dealers worth putting on the PJP for a week: last week's not-visited / rescheduled stops, visits already booked, " +
            "and dealers not seen in 30 days. Use when the ASM asks 'suggest karo' or has no plan yet.",
        schema: z.object({ week: Week }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpReadGate();
            if (off) return off;
            const weekStart = weekStartFor(input.week, ctx.now);
            const rows = await suggestions(ctx.user, weekStart);
            return {
                kind: "pjp_suggestions",
                week_start: weekStart,
                label: weekLabel(weekStart),
                total: rows.length,
                rows: rows.slice(0, MAX_TOOL_ROWS).map((s) => ({
                    kind: s.kind,
                    account_id: s.account_id,
                    lead_id: s.dealer_lead_id,
                    dealer_name: s.dealer_name,
                    purpose: s.purpose,
                    purpose_label: s.purpose ? purposeLabel(s.purpose) : null,
                    date: s.date,
                    note: s.note,
                })),
                crm_url: `${pjpUrl()}?week=${weekStart}`,
            };
        },
    });

export const findDealer: ToolFactory = () =>
    defineTool({
        name: "find_dealer",
        kind: "read",
        description:
            "Find a dealer to put on the PJP by name (or phone): the ASM's dealer accounts, the ASM's own leads, and UNOWNED leads " +
            "in the ASM's territory (adding one of those claims it — ask first). Returns ids for add_pjp_stop / save_pjp_week. " +
            "Nothing found = ask whether it is a new dealer (create_lead).",
        schema: z.object({ query: z.string().trim().min(2).max(80).describe("Dealer / shop name as the user wrote it") }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpReadGate();
            if (off) return off;
            const r = await findDealers(ctx.user, input.query, 5);
            const hit = (h: (typeof r.accounts)[number]) => ({ id: h.id, name: h.name, city: h.city, last_visit: h.last_visit });
            return {
                kind: "dealer_matches",
                query: input.query,
                accounts: r.accounts.map(hit),
                leads: r.leads.map(hit),
                unowned: r.unowned.map(hit),
                total: r.accounts.length + r.leads.length + r.unowned.length,
            };
        },
    });

export const getLastVisit: ToolFactory = () =>
    defineTool({
        name: "get_last_visit",
        kind: "read",
        description:
            "The last visit on a dealer (account_id from my_dealers / find_dealer, or lead_id) and what was left pending — " +
            "the revisit card shown before a stop is added. Pass exactly one id.",
        schema: z
            .object({
                account_id: z.string().trim().min(1).max(64).optional(),
                lead_id: z.string().trim().min(1).max(64).optional(),
            })
            .refine((v) => !!v.account_id !== !!v.lead_id, { message: "pass account_id or lead_id, not both" }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpReadGate();
            if (off) return off;
            if (input.lead_id) {
                const lead = await findLeadInScope(ctx.user, input.lead_id);
                if (!lead) return NOT_FOUND;
            }
            const card = await lastVisitCard({ account_id: input.account_id ?? null, dealer_lead_id: input.lead_id ?? null });
            if (!card) return { kind: "numbers", data: { last_visit: null, note: "Is dealer par abhi tak koi visit record nahi hai." } };
            return {
                kind: "numbers",
                data: {
                    last_visit_date: card.last_visit_date,
                    visit_outcome: card.visit_outcome,
                    remarks: card.remarks,
                    next_visit_date: card.next_visit_date,
                    last_purpose: card.last_purpose ? purposeLabel(card.last_purpose) : null,
                    last_answers: card.last_answers,
                    pending_stops: card.pending_count,
                },
            };
        },
    });

export const pjpCheckinLink: ToolFactory = () =>
    defineTool({
        name: "pjp_checkin_link",
        kind: "read",
        description:
            "The Check-in link for a PJP stop planned TODAY: opens the CRM's camera + live-location page for that dealer and comes back to the plan. " +
            "Use when the ASM is at the shop ('pahunch gaya', 'check-in'). A stop on another day or already visited gets a reason instead.",
        schema: z.object({ stop_id: z.string().uuid() }),
        run: async (ctx, input): Promise<ToolResult> => {
            const off = await pjpReadGate();
            if (off) return off;
            const own = await ownStopOr(ctx, input.stop_id);
            if (own.result) return own.result;
            const stop = own.stop;
            const lock = lockedDay(stop.planned_date, istToday(ctx.now));
            if (lock !== "today") {
                return {
                    kind: "declined",
                    reason:
                        lock === "open"
                            ? `${stop.dealer_name ?? "Yeh stop"} ${shortDate(stop.planned_date)} ko plan hai – check-in us din hi hota hai.`
                            : `${stop.dealer_name ?? "Yeh stop"} ${shortDate(stop.planned_date)} ka tha – ab check-in nahi ho sakta.`,
                    crm_url: pjpUrl(),
                };
            }
            if (stop.plan_status !== "planned") {
                return { kind: "declined", reason: `${stop.dealer_name ?? "Yeh stop"} already ${toStopSummary(stop).status_label} hai.`, crm_url: pjpUrl() };
            }
            return {
                kind: "link",
                title: `Check-in — ${stop.dealer_name ?? "Dealer"}`,
                url: `${crmBaseUrl()}${checkinPath(stop)}`,
                note: "Shop par pahunch ke link kholo: live location + camera photo lo. Visit verified hoke plan mein ✅ ho jayegi.",
                stop_id: stop.id,
            };
        },
    });
