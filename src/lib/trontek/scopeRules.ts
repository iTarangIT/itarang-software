/** Whose data a caller may see in the Trontek module. Pure; scope.ts loads the facts. */
import { TRONTEK_PAGE_ROLES } from "./accessRules";

export type TrontekScope =
  /** Every manager: iTarang staff and Trontek management. */
  | { kind: "all" }
  /** One manager and the executives reporting to them now. */
  | { kind: "team"; managerId: string; executiveIds: string[] };

export type TrontekMemberFacts = {
  id: string;
  kind: string;
  isActive: boolean;
} | null;

/**
 * A role alone is not enough for a Trontek login: it must also be linked to an
 * active member of the matching kind. A missing fact is a refusal (null).
 */
export function decideTrontekScope(input: {
  role: string | null | undefined;
  member: TrontekMemberFacts;
  executiveIds: string[];
}): TrontekScope | null {
  const role = (input.role ?? "").trim().toLowerCase();
  if (!(TRONTEK_PAGE_ROLES as readonly string[]).includes(role)) return null;
  if (role !== "trontek_management" && role !== "trontek_manager") return { kind: "all" };

  const m = input.member;
  if (!m || !m.isActive) return null;
  if (role === "trontek_management") return m.kind === "management" ? { kind: "all" } : null;
  return m.kind === "manager"
    ? { kind: "team", managerId: m.id, executiveIds: [...input.executiveIds] }
    : null;
}

/** May this scope see something credited to `executiveId`? An unknown executive is "all" only. */
export function scopeCoversExecutive(scope: TrontekScope, executiveId: string | null | undefined): boolean {
  if (scope.kind === "all") return true;
  return !!executiveId && scope.executiveIds.includes(executiveId);
}
