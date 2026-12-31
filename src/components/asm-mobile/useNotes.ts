"use client";

// The same feed as the desktop bell (/api/notifications), for the phone's bell
// badge and its full-screen list. One shared query, polled once a minute.

import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Note, NoteAction } from "@/components/shared/NotificationBell";

type Feed = { notifications: Note[]; unread_count: number };
const KEY = ["asm-m-notifications"];

const patch = (body: Record<string, unknown>) =>
    fetch("/api/notifications", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function useNotes() {
    const qc = useQueryClient();
    const [busy, setBusy] = useState<string | null>(null);
    const [results, setResults] = useState<Record<string, string>>({});
    const q = useQuery<Feed>({
        queryKey: KEY,
        queryFn: async () => {
            const json = await fetch("/api/notifications", { cache: "no-store" }).then((r) => r.json());
            if (!json?.success) throw new Error("Could not load notifications");
            return { notifications: json.data?.notifications ?? [], unread_count: json.data?.unread_count ?? 0 };
        },
        refetchInterval: 60_000,
        refetchOnWindowFocus: true,
        retry: false,
    });
    const reload = useCallback(() => qc.invalidateQueries({ queryKey: KEY }), [qc]);
    const markRead = useCallback(async (ids?: string[]) => {
        await patch(ids ? { ids } : {}).catch(() => undefined);
        await reload();
    }, [reload]);

    const run = async (note: Note, action: NoteAction, i: number) => {
        if (action.confirm && !window.confirm(action.confirm)) return;
        const key = `${note.id}:${i}`;
        setBusy(key);
        try {
            const res = await fetch(action.endpoint, {
                method: action.method ?? "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(action.body ?? {}),
            });
            const json = await res.json().catch(() => ({}));
            const ok = res.ok && json?.ok !== false && json?.success !== false;
            setResults((r) => ({ ...r, [key]: ok ? (action.successLabel ?? "Done") : (json?.error?.message ?? json?.error ?? "Failed") }));
            if (ok) await markRead([note.id]);
        } catch {
            setResults((r) => ({ ...r, [key]: "Failed" }));
        } finally {
            setBusy(null);
        }
    };

    return { notes: q.data?.notifications ?? [], unread: q.data?.unread_count ?? 0, loading: q.isLoading, failed: q.isError, markRead, run, busy, results };
}
