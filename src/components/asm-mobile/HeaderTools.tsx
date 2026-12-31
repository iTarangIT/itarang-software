"use client";

import { Bell, Search } from "lucide-react";
import { IconLink } from "./kit";
import { useNotes } from "./useNotes";

/** Search and the bell, on the main tabs' top bar. */
export function HeaderTools() {
    const { unread } = useNotes();
    return (
        <>
            <IconLink icon={Search} label="Search" href="/asm/search" />
            <IconLink icon={Bell} label="Notifications" href="/asm/notifications" count={unread} />
        </>
    );
}
