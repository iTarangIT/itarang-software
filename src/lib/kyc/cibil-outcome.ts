/** What a credit-bureau answer means for the row already on file. Pure. */

export type StoredCibil = { status: string | null; match_score: string | null; api_request: unknown; api_response: unknown };

const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
const panOf = (v: unknown) => String(obj(v)?.pan ?? "").replace(/\s/g, "").toUpperCase();

/** The full report's summary on file, if it was pulled for this same PAN. */
export function storedSummary(row: StoredCibil | undefined, pan: string): Record<string, unknown> | null {
  if (!row || !panOf({ pan }) || panOf(row.api_request) !== panOf({ pan })) return null;
  return obj(obj(obj(row.api_response)?.data)?.summary);
}

/**
 * A retry that failed (bureau down, wrong format) must not wipe out a score or
 * report already received for the same PAN. For a changed PAN the old answer is
 * about someone else, so it goes.
 */
export function keepsStoredResult(row: StoredCibil | undefined, pan: string): boolean {
  if (!row || row.status !== "success") return false;
  if (storedSummary(row, pan)) return true;
  return row.match_score != null && !!panOf({ pan }) && panOf(row.api_request) === panOf({ pan });
}
