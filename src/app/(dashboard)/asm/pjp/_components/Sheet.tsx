"use client";

import { useEffect } from "react";
import { X } from "lucide-react";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { MSheet } from "@/components/asm-mobile/kit";

/** Bottom sheet on the phone (< 640 px), centred dialog on the desktop. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose]);
    const phone = useAsmMobile();
    if (!open) return null;
    if (phone) {
        return (
            <MSheet onClose={onClose} title={title}>
                {children}
            </MSheet>
        );
    }
    return (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center sm:justify-center">
            <div className="absolute inset-0 bg-black/40" onClick={onClose} aria-hidden />
            <div
                role="dialog"
                aria-modal
                aria-label={title}
                className="relative max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 pb-6 shadow-xl sm:max-w-lg sm:rounded-2xl"
            >
                <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-base font-semibold text-gray-900">{title}</h2>
                    <button type="button" onClick={onClose} className="rounded-md p-2 text-gray-500 hover:bg-gray-100" aria-label="Close">
                        <X className="h-5 w-5" />
                    </button>
                </div>
                {children}
            </div>
        </div>
    );
}
