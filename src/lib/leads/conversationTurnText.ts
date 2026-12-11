// The spoken text of one stored conversation turn, whatever provider wrote it.
// Pure — unit-tested in __tests__/conversationTurnText.test.ts.
//
//   Bolna       { role, content }   (sometimes transcript / message)
//   ElevenLabs  { role, message }
//   Sarvam      { role, en_text, indic_text }  — English preferred, as in
//               ai_call_logs.transcript; the Indic text only when English is empty.

export type ConversationTurnLike = {
  role?: unknown;
  content?: unknown;
  message?: unknown;
  text?: unknown;
  transcript?: unknown;
  en_text?: unknown;
  indic_text?: unknown;
};

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function conversationTurnText(t: ConversationTurnLike): string {
  return (
    str(t.content) ||
    str(t.message) ||
    str(t.text) ||
    str(t.transcript) ||
    str(t.en_text) ||
    str(t.indic_text)
  );
}
