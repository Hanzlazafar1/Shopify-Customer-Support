import { EmailConnectError } from "./errors.server";
import {
  postForm,
  redirectUri,
  requireEnv,
  type OAuthCredentials,
} from "./oauth-common.server";
import type { FetchedMail } from "./mail-types";
import { subjectThreadKey } from "./mail-types";

const AUTH_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const GRAPH_ME = "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName";
const SCOPES = [
  "offline_access",
  "openid",
  "email",
  "User.Read",
  "Mail.ReadWrite",
  "Mail.Send",
];

export function buildOutlookAuthUrl(state: string): string {
  const p = new URLSearchParams({
    client_id: requireEnv("MICROSOFT_CLIENT_ID"),
    redirect_uri: redirectUri("outlook"),
    response_type: "code",
    response_mode: "query",
    scope: SCOPES.join(" "),
    prompt: "select_account",
    state,
  });
  return `${AUTH_URL}?${p.toString()}`;
}

export async function completeOutlookOAuth(code: string): Promise<{
  emailAddress: string;
  credentials: OAuthCredentials;
}> {
  const tok = await postForm(TOKEN_URL, {
    code,
    client_id: requireEnv("MICROSOFT_CLIENT_ID"),
    client_secret: requireEnv("MICROSOFT_CLIENT_SECRET"),
    redirect_uri: redirectUri("outlook"),
    grant_type: "authorization_code",
    scope: SCOPES.join(" "),
  });

  if (!tok.refresh_token || !tok.access_token) {
    throw new EmailConnectError("Microsoft did not return offline access. Please try again.");
  }

  const res = await fetch(GRAPH_ME, {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  });
  const me: any = await res.json().catch(() => ({}));
  const emailAddress = me?.mail || me?.userPrincipalName;
  if (!res.ok || !emailAddress) {
    throw new EmailConnectError("Could not read your Microsoft email address.");
  }

  return {
    emailAddress: String(emailAddress),
    credentials: {
      type: "oauth",
      provider: "OUTLOOK",
      refreshToken: tok.refresh_token,
      accessToken: tok.access_token,
      expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
      scope: tok.scope,
    },
  };
}

export async function refreshOutlookAccessToken(
  refreshToken: string,
): Promise<{ accessToken: string; expiresAt: number }> {
  const tok = await postForm(TOKEN_URL, {
    client_id: requireEnv("MICROSOFT_CLIENT_ID"),
    client_secret: requireEnv("MICROSOFT_CLIENT_SECRET"),
    refresh_token: refreshToken,
    grant_type: "refresh_token",
    scope: SCOPES.join(" "),
  });
  if (!tok.access_token) {
    throw new EmailConnectError(
      "Microsoft token refresh failed. Please reconnect Outlook.",
    );
  }
  return {
    accessToken: tok.access_token,
    expiresAt: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
  };
}

export async function getValidOutlookAccessToken(
  creds: OAuthCredentials,
): Promise<{ accessToken: string; creds: OAuthCredentials }> {
  if (creds.accessToken && creds.expiresAt > Date.now() + 60_000) {
    return { accessToken: creds.accessToken, creds };
  }
  const refreshed = await refreshOutlookAccessToken(creds.refreshToken);
  return {
    accessToken: refreshed.accessToken,
    creds: {
      ...creds,
      accessToken: refreshed.accessToken,
      expiresAt: refreshed.expiresAt,
    },
  };
}

export async function fetchOutlookInbox(
  accessToken: string,
  limit = 20,
): Promise<FetchedMail[]> {
  const url = new URL("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages");
  url.searchParams.set("$top", String(limit));
  url.searchParams.set("$orderby", "receivedDateTime desc");
  url.searchParams.set(
    "$select",
    "id,subject,bodyPreview,body,from,receivedDateTime,conversationId",
  );

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new EmailConnectError(
      json?.error?.message || "Could not list Outlook messages. Please reconnect.",
    );
  }

  const rows = json.value || [];
  return rows.map((m: any) => {
    const from =
      m.from?.emailAddress?.address ||
      m.from?.emailAddress?.name ||
      "unknown";
    const fullBody =
      typeof m.body?.content === "string"
        ? m.body.contentType === "html"
          ? m.body.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
          : m.body.content
        : m.bodyPreview || "";
    const subject = String(m.subject || "(no subject)");
    const threadKey = m.conversationId
      ? `outlook-thread:${m.conversationId}`
      : subjectThreadKey(subject, String(from));
    return {
      providerMessageId: `outlook:${m.id}`,
      threadKey,
      direction: "inbound" as const,
      fromAddress: String(from),
      subject,
      bodyPreview: String(m.bodyPreview || fullBody).slice(0, 280),
      fullBody: String(fullBody).slice(0, 20_000),
      receivedAt: m.receivedDateTime ? new Date(m.receivedDateTime) : new Date(),
    } satisfies FetchedMail;
  });
}
