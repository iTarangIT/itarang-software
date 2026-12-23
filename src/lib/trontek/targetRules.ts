/**
 * Targets for Trontek sales executives (23 Dec 2026). Pure: who may do what.
 *
 *   trontek_management  sets each executive's monthly targets, sends them to the
 *                       executive's manager, removes them
 *   trontek_manager     own team only: changes a number (up or down) or leaves it,
 *                       then sends the targets to the executive
 *   the executive       sees them on their ASM login, accepted as they are sent;
 *                       never accepts, asks for a correction, edits or deletes
 *   iTarang's CEO, Sales Head and admin   view only
 *
 * Storage and versions are iTarang's (src/lib/targets/service.ts), where management
 * sits in the "ceo" seat and the manager in the "sales_head" seat. "viewer" has no
 * rights in the service at all.
 */
export type TargetSeat = "ceo" | "sales_head" | "viewer";

const SEATS: Record<string, TargetSeat> = {
  trontek_management: "ceo",
  trontek_manager: "sales_head",
  ceo: "viewer",
  sales_head: "viewer",
  admin: "viewer",
};

/** Null = no part in targets. */
export function targetSeat(role: string | null | undefined): TargetSeat | null {
  return SEATS[(role ?? "").trim().toLowerCase()] ?? null;
}

const ACTIONS: Record<TargetSeat, readonly string[]> = {
  ceo: ["add_person", "add_metric", "update", "post", "remove", "set_actual"],
  sales_head: ["revise", "send_to_member", "set_actual"],
  viewer: [],
};

/** Everything not listed for the seat is refused. */
export function mayRunTargetAction(seat: TargetSeat, action: string): boolean {
  return ACTIONS[seat].includes(action);
}

/** What the screen offers; same shape as targetCan() plus `revise`. */
export function trontekTargetCan(seat: TargetSeat) {
  const may = (a: string) => mayRunTargetAction(seat, a);
  return {
    add_person: may("add_person"),
    set_ceo_target: may("update"),
    set_stretch: false,
    approve: may("send_to_member"),
    edit_metrics: may("add_metric"),
    remove_any: may("remove"),
    remove_own: false,
    enter_progress: may("set_actual"),
    post: may("post"),
    send_to_member: may("send_to_member"),
    revise: may("revise"),
  };
}

/** Every id asked for must belong to someone the caller may set targets for. */
export function allCovered(owners: ReadonlyMap<string, string>, ids: readonly string[], allowed: ReadonlySet<string>): boolean {
  return ids.every((id) => {
    const owner = owners.get(id);
    return !!owner && allowed.has(owner);
  });
}
