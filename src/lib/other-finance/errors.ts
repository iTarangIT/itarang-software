/** Other Finance — one error shape the API routes turn into `{ error, code }` + status. */
export class OfError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code = "bad_request",
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "OfError";
  }
}

export const notFound = (what = "File") => new OfError(`${what} not found`, 404, "not_found");
export const conflict = (msg: string, extra?: Record<string, unknown>) => new OfError(msg, 409, "conflict", extra);
export const forbidden = (msg = "Not allowed") => new OfError(msg, 403, "forbidden");

/** `relation "other_finance_plans" does not exist` → the migration is not applied here. */
export function isMissingTable(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42P01" || /relation "(other_finance|dealer_wallet)[a-z_]*" does not exist/i.test(msg);
}
