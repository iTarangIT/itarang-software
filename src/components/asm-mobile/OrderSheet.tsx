"use client";

// "Order placed" on the phone: the same form the desktop opens inline, in a sheet.

import { useState } from "react";
import { OrderPlacedButton } from "@/components/accounts/OrderClaims";
import { MSheet, cx } from "./kit";

export function OrderPlacedSheetButton({ accountId, name, small, primary }: { accountId: string; name: string; small?: boolean; primary?: boolean }) {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" className={cx("m-b", primary ? "pr" : "em", small && "s")} onClick={() => setOpen(true)}>
                Order placed
            </button>
            <MSheet open={open} onClose={() => setOpen(false)} title="Order placed" sub={name}>
                <div className="m-form m-order">
                    <OrderPlacedButton accountId={accountId} open={open} onOpenChange={setOpen} />
                </div>
            </MSheet>
        </>
    );
}
