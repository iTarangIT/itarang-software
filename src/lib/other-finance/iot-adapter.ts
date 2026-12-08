/**
 * Other Finance — IoT command seam (doc §6.1 "Today: no command reaches a device
 * yet (same stub as the NBFC immobilisation plan)").
 *
 * The Sales Head's approval calls `getIotAdapter().send(...)`. Until the device
 * contract (endpoint, auth, ACK) is agreed the STUB adapter records the command
 * and the request stops at "Awaiting device confirmation"; an ACK arrives later
 * through POST /api/iot/other-finance/ack (or an Admin marks it by hand).
 *
 *   OTHER_FINANCE_IOT_ADAPTER = stub (default) | http
 *   OTHER_FINANCE_IOT_COMMAND_URL / OTHER_FINANCE_IOT_COMMAND_TOKEN  (http adapter)
 */
export type IotAction = "immobilise" | "mobilise";

export interface IotCommand {
  requestId: string;
  serial: string;
  deviceId: string | null;
  action: IotAction;
  dealerCode: string;
  reason: string;
}

export interface IotCommandResult {
  /** The adapter took the command (it may still be pending on the device). */
  accepted: boolean;
  /** Provider reference to match the ACK against. */
  ref: string | null;
  /** The device confirmed synchronously. */
  acked: boolean;
  message: string;
  adapter: string;
}

export interface OtherFinanceIotAdapter {
  readonly name: string;
  send(cmd: IotCommand): Promise<IotCommandResult>;
}

class StubAdapter implements OtherFinanceIotAdapter {
  readonly name = "stub";
  async send(cmd: IotCommand): Promise<IotCommandResult> {
    return {
      accepted: true,
      ref: `stub-${cmd.action}-${cmd.requestId}`,
      acked: false,
      message: "No device contract yet — the command is recorded and waits for device confirmation.",
      adapter: this.name,
    };
  }
}

class HttpAdapter implements OtherFinanceIotAdapter {
  readonly name = "http";
  async send(cmd: IotCommand): Promise<IotCommandResult> {
    const url = process.env.OTHER_FINANCE_IOT_COMMAND_URL?.trim();
    if (!url) return { accepted: false, ref: null, acked: false, message: "OTHER_FINANCE_IOT_COMMAND_URL is not set.", adapter: this.name };
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(process.env.OTHER_FINANCE_IOT_COMMAND_TOKEN ? { authorization: `Bearer ${process.env.OTHER_FINANCE_IOT_COMMAND_TOKEN}` } : {}) },
        body: JSON.stringify({ request_id: cmd.requestId, serial: cmd.serial, device_id: cmd.deviceId, action: cmd.action, reason: cmd.reason }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await res.json().catch(() => ({}))) as { ref?: string; command_id?: string; acked?: boolean; message?: string };
      if (!res.ok) return { accepted: false, ref: null, acked: false, message: body.message || `Device service answered ${res.status}.`, adapter: this.name };
      return { accepted: true, ref: body.ref ?? body.command_id ?? null, acked: body.acked === true, message: body.message || "Command sent to the device service.", adapter: this.name };
    } catch (err) {
      return { accepted: false, ref: null, acked: false, message: err instanceof Error ? err.message : "Device service unreachable.", adapter: this.name };
    }
  }
}

let cached: OtherFinanceIotAdapter | null = null;
export function getIotAdapter(): OtherFinanceIotAdapter {
  if (cached) return cached;
  cached = (process.env.OTHER_FINANCE_IOT_ADAPTER ?? "stub").trim().toLowerCase() === "http" ? new HttpAdapter() : new StubAdapter();
  return cached;
}

/** Tests / env switches. */
export function _resetIotAdapter() {
  cached = null;
}
