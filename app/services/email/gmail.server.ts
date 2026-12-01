import { EmailConnectError } from "./errors.server";
import {
  postForm,
  redirectUri,
  requireEnv,
  type OAuthCredentials,
} from "./oauth-common.server";
import type { FetchedMail } from "./mail-types";
import { subjectThreadKey } from "./mail-types";
export type { FetchedMail } from "./mail-types";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.modify", // read + send + labels
];

export function buildGoogleAuthUrl(state: string): string {
  const p = new URLSearchParams({
    client_id: requireEnv("GOOGLE_CLIENT_ID"),
    redirect_uri: redirectUri("google"),
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent", // taake refresh_token hamesha mile
    include_granted_scopes: "true",
    state,
  });
  return `${AUTH_URL}?${p.toString()}`;
}

export async function completeGoogleOAuth(code: string): Promise<{
  emailAddress: string;
  credentials: OAuthCredentials;
}> {
  const tok = await postForm(TOKEN_URL, {
    code,
    client_id: requireEnv("GOOGLE_CLIENT_ID"),
    client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
    redirect_uri: redirectUri("google"),
    grant_type: "authorization_code",
  });

  if (!tok.refresh_token || !tok.access_token) {
    throw new EmailConnectError(
      "Google did not return offline access. Remove the app from your Google account's access list and try again.",
    );
  }

  const res = await fetch(USERINFO_URL, {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  });
  const info: any = await res.json().catch(() => ({}));
  if (!res.ok || !info.email) {
    throw new EmailConnectError("Could not read your Google email address.");
  }

  return {
    emailAddress: String(info.email),
    credentials: {
      type: "oauth",
      provider: "GMAIL",
      refreshToken: tok.refresh_token,
      accessToken: tok.access_token,
      expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
      scope: tok.scope,
    },
  };
}

export async function refreshGoogleAccessToken(
  refreshToken: string,
): Promise<{ accessToken: string; expiresAt: number }> {
  const tok = await postForm(TOKEN_URL, {
    client_id: requireEnv("GOOGLE_CLIENT_ID"),
    client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  if (!tok.access_token) {
    throw new EmailConnectError("Google token refresh failed. Please reconnect Gmail.");
  }
  return {
    accessToken: tok.access_token,
    expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
  };
}

export async function getValidGoogleAccessToken(
  creds: OAuthCredentials,
): Promise<{ accessToken: string; creds: OAuthCredentials }> {
  if (creds.accessToken && creds.expiresAt > Date.now() + 60_000) {
    return { accessToken: creds.accessToken, creds };
  }
  const refreshed = await refreshGoogleAccessToken(creds.refreshToken);
  return {
    accessToken: refreshed.accessToken,
    creds: { ...creds, accessToken: refreshed.accessToken, expiresAt: refreshed.expiresAt },
  };
}

function headerValue(headers: Array<{ name: string; value: string }> | undefined, name: string) {
  const h = headers?.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h?.value || "";
}

function decodeBodyData(data?: string | null): string {
  if (!data) return "";
  try {
    const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(normalized, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function extractBody(payload: any): string {
  if (!payload) return "";
  if (payload.body?.data) return decodeBodyData(payload.body.data);
  const parts = payload.parts || [];
  const plain = parts.find((p: any) => p.mimeType === "text/plain");
  if (plain?.body?.data) return decodeBodyData(plain.body.data);
  const html = parts.find((p: any) => p.mimeType === "text/html");
  if (html?.body?.data) {
    return decodeBodyData(html.body.data)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  for (const part of parts) {
    const nested = extractBody(part);
    if (nested) return nested;
  }
  return "";
}

function parseGmailMessage(
  msg: any,
  opts?: { mailboxEmail?: string },
): FetchedMail | null {
  if (!msg?.id) return null;
  const headers = msg.payload?.headers || [];
  const from = headerValue(headers, "From") || "unknown";
  const subject = headerValue(headers, "Subject") || "(no subject)";
  const fullBody = extractBody(msg.payload) || msg.snippet || "";
  const receivedAt = msg.internalDate
    ? new Date(Number(msg.internalDate))
    : new Date();
  const threadId = msg.threadId ? String(msg.threadId) : "";
  const threadKey = threadId
    ? `gmail-thread:${threadId}`
    : subjectThreadKey(subject, from);

  const mailbox = (opts?.mailboxEmail || "").toLowerCase();
  const fromEmail = extractEmailAddress(from).toLowerCase();
  const direction: "inbound" | "outbound" =
    mailbox && fromEmail && fromEmail === mailbox ? "outbound" : "inbound";

  return {
    providerMessageId: `gmail:${msg.id}`,
    threadKey,
    direction,
    fromAddress: from,
    subject,
    bodyPreview: String(msg.snippet || fullBody).slice(0, 280),
    fullBody: fullBody.slice(0, 20_000),
    receivedAt,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isGmailQuotaPayload(json: any, status: number): boolean {
  const msg = String(json?.error?.message || "");
  return (
    status === 429 ||
    /quota exceeded|rateLimitExceeded|userRateLimitExceeded/i.test(msg)
  );
}

async function gmailApiGet(
  accessToken: string,
  url: string,
): Promise<{ ok: boolean; status: number; json: any }> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json: any = await res.json().catch(() => ({}));
  if (isGmailQuotaPayload(json, res.status)) {
    throw new EmailConnectError(
      json?.error?.message ||
        "Gmail API quota exceeded. Sync will retry slowly — wait a minute.",
    );
  }
  return { ok: res.ok, status: res.status, json };
}

export type GmailFetchOptions = {
  /** Skip threads whose inbox message ids are already stored */
  skipProviderIds?: Set<string>;
  /** Max full-thread expansions per sync (free-tier friendly) */
  maxThreadExpands?: number;
  /** Pause between thread fetches to stay under units/minute */
  delayMs?: number;
};

/**
 * Slow/gradual inbox sync for free Gmail API quotas:
 * 1 list call → expand only threads that have new messages, with delay.
 */
export async function fetchGmailInbox(
  accessToken: string,
  limit = 10,
  mailboxEmail?: string,
  opts?: GmailFetchOptions,
): Promise<FetchedMail[]> {
  const skip = opts?.skipProviderIds ?? new Set<string>();
  const maxThreadExpands = opts?.maxThreadExpands ?? 5;
  const delayMs = opts?.delayMs ?? 450;

  const listUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
  listUrl.searchParams.set("maxResults", String(Math.min(limit, 15)));
  listUrl.searchParams.set("labelIds", "INBOX");

  const list = await gmailApiGet(accessToken, listUrl.toString());
  if (!list.ok) {
    throw new EmailConnectError(
      list.json?.error?.message || "Could not list Gmail messages. Please reconnect.",
    );
  }

  // list already includes threadId — no per-message get needed
  const listed: { id: string; threadId: string }[] = (list.json.messages || [])
    .map((m: any) => ({
      id: String(m.id || ""),
      threadId: String(m.threadId || ""),
    }))
    .filter((m: { id: string }) => m.id);

  const threadsNeedingFetch: string[] = [];
  const seenThread = new Set<string>();
  for (const m of listed) {
    const providerId = `gmail:${m.id}`;
    if (skip.has(providerId)) continue;
    if (!m.threadId || seenThread.has(m.threadId)) continue;
    seenThread.add(m.threadId);
    threadsNeedingFetch.push(m.threadId);
  }

  const byId = new Map<string, FetchedMail>();
  const toExpand = threadsNeedingFetch.slice(0, maxThreadExpands);

  for (let i = 0; i < toExpand.length; i++) {
    if (i > 0 && delayMs > 0) await sleep(delayMs);
    const threadId = toExpand[i];
    const thr = await gmailApiGet(
      accessToken,
      `https://gmail.googleapis.com/gmail/v1/users/me/threads/${threadId}?format=full`,
    );
    if (!thr.ok) continue;
    for (const msg of thr.json.messages || []) {
      const parsed = parseGmailMessage(msg, { mailboxEmail });
      if (parsed) byId.set(parsed.providerMessageId, parsed);
    }
  }

  return [...byId.values()].sort(
    (a, b) => b.receivedAt.getTime() - a.receivedAt.getTime(),
  );
}

/** Parse "Name <email@x.com>" → email@x.com */
export function extractEmailAddress(from: string): string {
  const m = from.match(/<([^>]+)>/);
  if (m?.[1]) return m[1].trim();
  const bare = from.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bare)) return bare;
  return bare;
}

function toBase64Url(raw: string): string {
  return Buffer.from(raw, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

/** Send a plain-text email via Gmail API (users.messages.send). */
export async function sendGmailMessage(
  accessToken: string,
  opts: {
    to: string;
    subject: string;
    body: string;
    /** Gmail threadId so Re: stays in the same conversation */
    threadId?: string;
    inReplyTo?: string;
    references?: string;
  },
): Promise<{ id: string; threadId?: string }> {
  const to = extractEmailAddress(opts.to);
  if (!to || !to.includes("@")) {
    throw new EmailConnectError("Cannot send: invalid recipient email.");
  }

  const subject = opts.subject.replace(/\r?\n/g, " ").trim() || "(no subject)";
  const headers = [
    `To: ${to}`,
    `Subject: ${subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
  ];
  if (opts.inReplyTo) headers.push(`In-Reply-To: ${opts.inReplyTo}`);
  if (opts.references) headers.push(`References: ${opts.references}`);

  const mime = [...headers, ``, opts.body].join("\r\n");

  const payload: Record<string, string> = { raw: toBase64Url(mime) };
  if (opts.threadId) payload.threadId = opts.threadId;

  const res = await fetch(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    },
  );
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new EmailConnectError(
      json?.error?.message || "Gmail could not send the message. Please try again.",
    );
  }
  return {
    id: String(json.id || ""),
    threadId: json.threadId ? String(json.threadId) : opts.threadId,
  };
}
