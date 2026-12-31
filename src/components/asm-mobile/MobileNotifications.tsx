"use client";

import { useRouter } from "next/navigation";
import { Bell, CheckCheck, Loader2, TriangleAlert } from "lucide-react";
import { provenance, timeAgo, type Note } from "@/components/shared/NotificationBell";
import { IconButton, Loading, MTop, cx } from "./kit";
import { useNotes } from "./useNotes";

export function MobileNotifications() {
    const router = useRouter();
    const { notes, unread, loading, failed, markRead, run, busy, results } = useNotes();
    const open = (n: Note) => {
        if (n.read !== true) void markRead([n.id]);
        if (n.href) router.push(n.href);
    };
    return (
        <>
            <MTop
                title="Notifications"
                sub={unread ? `${unread} new` : undefined}
                back="/asm"
                right={unread ? <IconButton icon={CheckCheck} label="Mark all read" onClick={() => void markRead()} /> : undefined}
            />
            {loading ? <Loading /> : null}
            {failed ? <p className="m-note rose" role="alert">Could not load notifications. Check your connection.</p> : null}
            {!loading && !failed && notes.length === 0 ? <p className="m-empty">You&apos;re all caught up.</p> : null}
            {notes.length > 0 ? (
                <ul className="m-lst">
                    {notes.map((n) => {
                        const urgent = n.priority === "Critical" || n.priority === "Warning";
                        const line = provenance(n);
                        return (
                            <li key={n.id} style={{ display: "block", padding: "14px 15px", background: n.read !== true ? "#eef8fe" : undefined }}>
                                <button type="button" onClick={() => open(n)} className="flex w-full items-start gap-3 text-left">
                                    <span className={cx("m-sqi", n.priority === "Critical" ? "rose" : urgent ? "amber" : "sky")}>{urgent ? <TriangleAlert /> : <Bell />}</span>
                                    <span className="tx">
                                        {n.title}
                                        <small style={{ color: "#1a2733", fontSize: 14.5 }}>{n.message}</small>
                                        <small>
                                            {timeAgo(n.created_at)}
                                            {line ? ` · ${line}` : ""}
                                        </small>
                                    </span>
                                </button>
                                {n.actions?.length ? (
                                    <div className="m-bs mt-3">
                                        {n.actions.slice(0, 2).map((a, i) => {
                                            const key = `${n.id}:${i}`;
                                            return results[key] ? (
                                                <span key={key} className="m-mu" role="status">{results[key]}</span>
                                            ) : (
                                                <button key={key} type="button" disabled={busy === key} className={cx("m-b s", a.variant === "danger" ? "rose" : a.variant !== "neutral" && "pr")} onClick={() => (a.opensHref ? open(n) : void run(n, a, i))}>
                                                    {busy === key ? <Loader2 className="animate-spin" /> : null}
                                                    {a.label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            ) : null}
        </>
    );
}
