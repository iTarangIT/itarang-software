/**
 * Other Finance — device switch-off / switch-on request rules (doc §6.1). PURE.
 *
 *   off: EMI overdue ≥ N days · battery has a linked device · inside the access
 *        period · no other open request on the file · dealer ticked "I told the
 *        customer".
 *   on : the battery was switched off through a request (or is reported
 *        immobilised) · no open request · allowed even after the 12 months.
 *
 * Requests expire `expiryHours` (default 24) after they are raised.
 */
export type DeviceRequestType = "off" | "on";
export type DeviceRequestReason = "emis_overdue" | "unreachable" | "moved_out_of_city" | "payment_received" | "other";
export type DeviceRequestStatus = "raised" | "approved" | "rejected" | "expired" | "cancelled" | "notice_sent" | "command_sent" | "acked" | "failed";

export const OFF_REASONS: readonly DeviceRequestReason[] = ["emis_overdue", "unreachable", "moved_out_of_city", "other"];
export const ON_REASONS: readonly DeviceRequestReason[] = ["payment_received", "other"];
export const OPEN_REQUEST_STATUSES: readonly DeviceRequestStatus[] = ["raised", "approved", "notice_sent", "command_sent"];

export const REASON_LABEL: Record<DeviceRequestReason, string> = {
  emis_overdue: "EMIs overdue",
  unreachable: "Customer unreachable",
  moved_out_of_city: "Battery moved out of city",
  payment_received: "Payment received",
  other: "Other",
};

export const STATUS_LABEL: Record<DeviceRequestStatus, string> = {
  raised: "With Sales Head",
  approved: "Approved",
  rejected: "Rejected",
  expired: "Expired",
  cancelled: "Cancelled",
  notice_sent: "Customer notified",
  command_sent: "Awaiting device confirmation",
  acked: "Done",
  failed: "Failed",
};

export interface EligibilityInput {
  status: string;
  has_device: boolean;
  overdue_days: number;
  overdue_threshold: number;
  access_read_only: boolean;
  open_request: boolean;
  immobilised: boolean;
}

export interface Eligibility {
  allowed: boolean;
  reasons: string[];
}

export function eligibility(type: DeviceRequestType, i: EligibilityInput): Eligibility {
  const reasons: string[] = [];
  if (type === "off" ? i.status !== "active" : !["active", "closed"].includes(i.status)) reasons.push(type === "off" ? "The file is not active." : "The file is not active or closed.");
  if (!i.has_device) reasons.push("No IoT device is linked to this battery.");
  if (i.open_request) reasons.push("A request is already open on this file.");
  if (type === "off") {
    if (i.immobilised) reasons.push("The battery is already switched off.");
    if (i.access_read_only) reasons.push("The access period has ended — renew the file first.");
    if (i.overdue_days < i.overdue_threshold) reasons.push(`An EMI must be overdue ${i.overdue_threshold} days or more (now ${i.overdue_days}).`);
  } else if (!i.immobilised) {
    reasons.push("The battery is not switched off.");
  }
  return { allowed: reasons.length === 0, reasons };
}

export function expiresAt(raisedAt: Date, expiryHours = 24): Date {
  return new Date(raisedAt.getTime() + Math.max(1, expiryHours) * 3_600_000);
}

export function isExpired(req: { status: string; expires_at: Date | string }, now: Date = new Date()): boolean {
  return req.status === "raised" && new Date(req.expires_at).getTime() <= now.getTime();
}

/** "expires in 22 h" / "expired" for the queue. */
export function expiryLabel(expires: Date | string, now: Date = new Date()): string {
  const ms = new Date(expires).getTime() - now.getTime();
  if (ms <= 0) return "expired";
  const h = Math.floor(ms / 3_600_000);
  if (h >= 1) return `expires in ${h} h`;
  return `expires in ${Math.max(1, Math.floor(ms / 60_000))} min`;
}

export interface NoticeInput {
  dealer_name: string;
  dealer_phone: string | null;
  battery_serial: string;
  amount_due: number;
  /** Oldest unpaid due date, ISO. */
  due_date: string | null;
  helpline: string;
}

const inr = (v: number) => "₹" + Math.round(v).toLocaleString("en-IN");
const dmy = (iso: string | null) => (iso ? new Date(iso + (iso.length === 10 ? "T00:00:00Z" : "")).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : "");

/** Doc §7.6 wording: who asked, why, how it is restored, help. */
export function switchOffNotice(n: NoticeInput): string {
  const phone = n.dealer_phone ? ` (${n.dealer_phone})` : "";
  const due = n.due_date ? ` (EMI of ${dmy(n.due_date)})` : "";
  return `${n.dealer_name} has asked iTarang to switch off battery ${n.battery_serial} as ${inr(n.amount_due)}${due} is unpaid. Pay ${n.dealer_name}${phone} and it will be restored within 2–4 hours. Help: ${n.helpline}.`;
}

export function switchOnNotice(n: Pick<NoticeInput, "dealer_name" | "battery_serial" | "helpline">): string {
  return `Thank you. ${n.dealer_name} has asked iTarang to switch battery ${n.battery_serial} back on; it will be restored within 2–4 hours. Help: ${n.helpline}.`;
}

export function restoredNotice(n: Pick<NoticeInput, "battery_serial" | "helpline">): string {
  return `Battery ${n.battery_serial} has been switched back on. Thank you for paying. Help: ${n.helpline}.`;
}

/** Which statuses the DEALER may cancel (only before the Sales Head acts). */
export function dealerMayCancel(status: string): boolean {
  return status === "raised";
}

/** Next status after the Sales Head approves and the notice / command go out. */
export function afterApproval(opts: { noticeSent: boolean; commandAccepted: boolean; acked: boolean }): DeviceRequestStatus {
  if (opts.acked) return "acked";
  if (opts.commandAccepted) return "command_sent";
  if (opts.noticeSent) return "failed"; // notice went but the device refused the command
  return "approved";
}
