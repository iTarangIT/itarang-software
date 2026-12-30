/**
 * Reading Decentro's bank answer (PURE). The v2 call we use
 * (/core_banking/money_transfer/validate_account) answers with `accountStatus`
 * "Valid" | "Invalid" | "nre_account" | "Inconclusive" at the top level; it has
 * no api_status / responseStatus / response_key, which older shapes had.
 * accountStatus wins when present: Decentro says not to judge by `status`.
 */
export function bankAccountIsValid(res: Record<string, unknown> | null | undefined): boolean {
  if (!res) return false;
  const nested = res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : {};
  const account = String(res.accountStatus ?? nested.accountStatus ?? nested.account_status ?? "").trim().toLowerCase();
  if (account) return account === "valid";
  return res.api_status === "Success" || res.responseStatus === "SUCCESS" || res.response_key === "success";
}

/** Decentro refuses a name match without a name, and special characters in one. Null = send no name. */
export function bankHolderName(name: string | null | undefined): string | null {
  const clean = (name ?? "").replace(/[^\p{L}\p{M}\p{N}\s.-]/gu, " ").replace(/\s+/g, " ").trim();
  return clean || null;
}
