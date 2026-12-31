"use client";

// Fields the shared forms use. On the desktop each one is the plain element it
// replaced; for an ASM on a phone a dropdown with a few choices turns into
// chips to tap. Values and onChange are the same either way.

import { Children, Fragment, isValidElement, type ReactElement, type ReactNode, type SelectHTMLAttributes } from "react";
import { useAsmMobile } from "./useAsmMobile";

/** More choices than this stay a dropdown on the phone too. */
const MAX_CHIPS = 12;

type Opt = { value: string; label: ReactNode; disabled?: boolean };

function readOptions(children: ReactNode): Opt[] | null {
    const out: Opt[] = [];
    let plain = true;
    const walk = (nodes: ReactNode) =>
        Children.forEach(nodes, (c) => {
            if (!isValidElement(c)) return;
            const el = c as ReactElement<{ value?: string | number; children?: ReactNode; disabled?: boolean }>;
            if (el.type === Fragment) walk(el.props.children);
            else if (el.type === "option") out.push({ value: String(el.props.value ?? el.props.children ?? ""), label: el.props.children, disabled: el.props.disabled });
            else plain = false; // optgroup and the like
        });
    walk(children);
    return plain ? out : null;
}

export function TapSelect({ maxChips = MAX_CHIPS, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { maxChips?: number }) {
    const mobile = useAsmMobile();
    const opts = mobile ? readOptions(props.children) : null;
    if (!opts || opts.length === 0 || opts.length > maxChips || props.multiple) return <select {...props} />;
    const pick = (value: string) => {
        const target = { value, name: props.name ?? "" } as HTMLSelectElement;
        props.onChange?.({ target, currentTarget: target } as React.ChangeEvent<HTMLSelectElement>);
    };
    return (
        <div className="m-pk" role="group" aria-label={props["aria-label"]} id={props.id}>
            {opts.map((o) => {
                const on = String(props.value ?? "") === o.value;
                // "Select…" placeholders are not a choice.
                if (o.value === "" && (o.disabled || props.required)) return null;
                return (
                    <button key={o.value} type="button" aria-pressed={on} className={on ? "on" : ""} disabled={props.disabled || o.disabled} onClick={() => pick(o.value)}>
                        {o.label}
                    </button>
                );
            })}
        </div>
    );
}

const istPlus = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Tomorrow / In 3 days / Next week above a date (or date-time) field. Nothing on the desktop. */
export function QuickDates({ value, onPick, time }: { value: string; onPick: (v: string) => void; time?: string }) {
    const mobile = useAsmMobile();
    if (!mobile) return null;
    return (
        <div className="m-pk mb-2" role="group" aria-label="Quick dates">
            {(
                [
                    ["Tomorrow", 1],
                    ["In 3 days", 3],
                    ["Next week", 7],
                ] as const
            ).map(([label, n]) => {
                const v = time ? `${istPlus(n)}T${time}` : istPlus(n);
                return (
                    <button key={n} type="button" aria-pressed={value === v} className={value === v ? "on" : ""} onClick={() => onPick(v)}>
                        {label}
                    </button>
                );
            })}
        </div>
    );
}
