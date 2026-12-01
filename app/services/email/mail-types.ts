export type FetchedMail = {
  providerMessageId: string;
  /** Provider conversation id — same for all replies in a thread */
  threadKey: string;
  direction: "inbound" | "outbound";
  fromAddress: string;
  subject: string;
  bodyPreview: string;
  fullBody: string;
  receivedAt: Date;
};

/** Strip Re:/Fwd: prefixes so subject matches Gmail-style threads when needed. */
export function normalizeSubject(subject: string): string {
  let s = (subject || "").trim();
  // Repeat to clear Re: Re: Fwd:
  for (let i = 0; i < 5; i++) {
    const next = s.replace(/^(re|fw|fwd|aw|sv|antw)\s*:\s*/i, "").trim();
    if (next === s) break;
    s = next;
  }
  return s || "(no subject)";
}

export function subjectThreadKey(subject: string, peerEmail: string): string {
  const peer = peerEmail.toLowerCase().replace(/.*</, "").replace(/>.*/, "").trim();
  return `subj:${normalizeSubject(subject).toLowerCase()}|${peer}`;
}
