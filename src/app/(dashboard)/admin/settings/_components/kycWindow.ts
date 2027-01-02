/** Review windows on the KYC automation screen: cards, presets and wording. */

/** E-248 — the cards that can carry their own window. Order = the review screen. */
export const CARD_TYPES = ["aadhaar", "pan", "bank", "cibil", "rc"] as const;
export type CardType = (typeof CARD_TYPES)[number];

export const CARD_LABELS: Record<CardType, string> = {
    aadhaar: "Aadhaar Verification",
    pan: "PAN Verification",
    bank: "Bank Account Verification",
    cibil: "Equifax Credit Score",
    rc: "RC to Chassis (Vehicle)",
};

export const MIN_MINUTES = 1;
export const MAX_MINUTES = 7 * 24 * 60;

/** One-click windows, in minutes. Anything else goes through Custom. */
export const PRESETS = [5, 15, 30, 60, 120, 240, 480, 720, 1440, 2880];

export const UNITS = [
    { key: "minutes", label: "minutes", mult: 1 },
    { key: "hours", label: "hours", mult: 60 },
    { key: "days", label: "days", mult: 1440 },
] as const;

export type UnitKey = (typeof UNITS)[number]["key"];

export function formatWindow(minutes: number): string {
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
    if (minutes % 1440 === 0) {
        const d = minutes / 1440;
        return `${d} day${d === 1 ? "" : "s"}`;
    }
    if (minutes % 60 === 0) {
        const h = minutes / 60;
        return `${h} hour${h === 1 ? "" : "s"}`;
    }
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Pick the largest unit that divides the value exactly, so 120 → "2 hours". */
export function splitMinutes(minutes: number): { value: number; unit: UnitKey } {
    if (minutes % 1440 === 0) return { value: minutes / 1440, unit: "days" };
    if (minutes % 60 === 0) return { value: minutes / 60, unit: "hours" };
    return { value: minutes, unit: "minutes" };
}
