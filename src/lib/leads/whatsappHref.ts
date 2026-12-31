/** wa.me wants the number with its country code and digits only. */
export function whatsappHref(phone: string): string | null {
    let d = phone.replace(/\D/g, "");
    if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    if (d.length === 10) d = `91${d}`;
    return d.length >= 11 ? `https://wa.me/${d}` : null;
}

/** Opens the phone's maps app on the shop. null when there is nothing to search for. */
export function directionsHref(...parts: Array<string | null | undefined>): string | null {
    const q = parts.map((p) => p?.trim()).filter(Boolean).join(", ");
    return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
}
