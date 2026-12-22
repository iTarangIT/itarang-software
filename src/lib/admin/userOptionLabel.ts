// How a person's role reads in an owner / reassign picker. Pure.
// 22 Dec 2026: Trontek sales executives are ASMs; they read "Trontek ASM", and
// one with no CRM login yet reads "Trontek · no login yet" (a lead cannot go to them).
import type { UserOption } from "./types";

export function userOptionRole(u: Pick<UserOption, "role" | "trontek" | "noLogin">): string {
    if (u.noLogin) return "Trontek · no login yet";
    if (u.trontek) return "Trontek ASM";
    return (u.role ?? "").replaceAll("_", " ");
}
