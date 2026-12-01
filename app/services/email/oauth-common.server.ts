import { EmailConnectError } from "./errors.server";

export type OAuthCredentials = {
  type: "oauth";
  provider: "GMAIL" | "OUTLOOK";
  refreshToken: string;
  accessToken: string;
  expiresAt: number; // epoch ms
  scope?: string;
};

/** Public app URL (Cloudflare tunnel / production) — for links & postMessage. */
export function shopAppUrl(): string {
  const base =
    process.env.SHOPIFY_APP_URL ||
    process.env.EMAIL_OAUTH_BASE_URL ||
    "";
  if (!base) {
    throw new Error("SHOPIFY_APP_URL (or EMAIL_OAUTH_BASE_URL) is not set");
  }
  return base.replace(/\/+$/, "");
}

/**
 * Base URL used ONLY for Google/Microsoft OAuth redirect_uri.
 * Prefer EMAIL_OAUTH_BASE_URL so a stable URI can stay registered in Google
 * Console while Shopify's trycloudflare tunnel hostname keeps changing.
 */
export function appBaseUrl(): string {
  const oauthOverride = (process.env.EMAIL_OAUTH_BASE_URL || "").replace(/\/+$/, "");
  if (oauthOverride) return oauthOverride;
  return shopAppUrl();
}

export function redirectUri(path: "google" | "outlook"): string {
  return `${appBaseUrl()}/email-oauth/${path}/callback`;
}

export async function postForm(url: string, params: Record<string, string>): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new EmailConnectError("The provider rejected the sign-in. Please try again.");
  }
  return data;
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}
