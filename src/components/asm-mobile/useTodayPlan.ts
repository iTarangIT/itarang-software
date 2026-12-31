"use client";

// Today's PJP stops, for the route on My visits and the Check in quick action.
// Same query key as the PJP page, so the two never show different plans.

import { useQuery } from "@tanstack/react-query";
import { api, type WeekResponse } from "@/app/(dashboard)/asm/pjp/_components/pjpClient";
import { useAuth } from "@/components/auth/AuthProvider";
import { istToday, weekOf } from "@/lib/pjp/pjpRules";

export function useTodayPlan() {
    const { user } = useAuth();
    const today = istToday();
    const start = weekOf(today).start;
    const q = useQuery({
        queryKey: ["pjp-week", start, user?.id],
        queryFn: () => api<WeekResponse>(`/api/pjp/week?start=${start}`),
        enabled: Boolean(user?.id),
        retry: false,
    });
    const day = q.data?.days.find((d) => d.date === today) ?? null;
    const stops = (day?.stops ?? []).filter((s) => s.plan_status !== "rescheduled");
    return {
        today,
        loading: q.isLoading,
        /** null: Sunday, or no PJP on this server. */
        day,
        stops,
        planned: stops.filter((s) => s.plan_status === "planned"),
        done: stops.filter((s) => s.plan_status === "verified" || s.plan_status === "partial" || s.plan_status === "off_plan").length,
    };
}
