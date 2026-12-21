/** What the WhatsApp bot does with a Trontek executive's code. Pure. */
export type TrontekTurn =
  /** Not for us: the message goes on as if it had no code. */
  | "ignore"
  /** Already with iTarang on this number: send the web form for a separate Trontek account. */
  | "link"
  /** Credit the executive and ask the first question. */
  | "start"
  /** Credit the executive and carry on where the dealer was. */
  | "resume";

export function decideTrontekTurn(f: {
  knownCode: boolean;
  /** The message is only the code, perhaps with a greeting. */
  codeOnly: boolean;
  hasApplication: boolean;
  /** An active dealer, or an application already submitted, in correction or rejected. */
  finished: boolean;
  /** That dealer or application is Trontek's already. */
  isTrontek: boolean;
  /** Part-way through onboarding. */
  canResume: boolean;
}): TrontekTurn {
  if (f.finished) return f.knownCode && f.codeOnly && !f.isTrontek ? "link" : "ignore";
  if (!f.hasApplication) return "ignore";
  // An unknown code must not move a half-filled iTarang application to Trontek.
  if (!f.knownCode && (!f.codeOnly || f.canResume)) return "ignore";
  return f.canResume ? "resume" : "start";
}
