import { createState } from "./state.server";
import { saveConnection, deleteConnection } from "./connection.server";
import {
  verifyImapSmtp,
  checkVerifyRateLimit,
  type ImapCredentials,
} from "./imap.server";
import { buildGoogleAuthUrl } from "./gmail.server";
import { buildOutlookAuthUrl } from "./outlook.server";
import { EmailConnectError } from "./errors.server";

export type EmailActionResult = {
  ok: boolean;
  intent: string;
  url?: string;
  error?: string;
};

export const isEmailIntent = (intent: string) => intent.startsWith("email-");

/**
 * Settings action se call karein.
 * `allowed` = shop ka plan email support deta hai (server-side check).
 */
export async function handleEmailSettingsAction(
  shop: string,
  form: FormData,
  opts: { allowed: boolean },
): Promise<EmailActionResult> {
  const intent = String(form.get("intent") ?? "");
  const str = (k: string) => String(form.get(k) ?? "").trim();
  const bool = (k: string) => ["on", "true", "1"].includes(str(k));

  try {
    if (intent === "email-disconnect") {
      await deleteConnection(shop);
      return { ok: true, intent };
    }

    if (!opts.allowed) {
      return {
        ok: false,
        intent,
        error: "Your plan does not include email support.",
      };
    }

    if (intent === "email-start-oauth") {
      const provider = str("provider");
      if (provider !== "GMAIL" && provider !== "OUTLOOK") {
        return { ok: false, intent, error: "Unknown provider." };
      }

      if (provider === "OUTLOOK") {
        if (
          !process.env.MICROSOFT_CLIENT_ID ||
          !process.env.MICROSOFT_CLIENT_SECRET
        ) {
          return {
            ok: false,
            intent,
            error:
              "Outlook is not configured on this app yet. Ask the app owner to set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET.",
          };
        }
      }

      if (provider === "GMAIL") {
        if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
          return {
            ok: false,
            intent,
            error:
              "Gmail is not configured on this app yet. Ask the app owner to set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
          };
        }
      }

      const state = await createState(shop, provider);
      const url =
        provider === "GMAIL"
          ? buildGoogleAuthUrl(state)
          : buildOutlookAuthUrl(state);
      return { ok: true, intent, url };
    }

    if (intent === "email-connect-imap") {
      checkVerifyRateLimit(shop);

      const email = str("email").toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return { ok: false, intent, error: "Enter a valid email address." };
      }
      const password = String(form.get("password") ?? "");
      if (!password) return { ok: false, intent, error: "Password is required." };

      const imapPort = Number(str("imapPort"));
      const smtpPort = Number(str("smtpPort"));
      if (!Number.isFinite(imapPort) || !Number.isFinite(smtpPort)) {
        return { ok: false, intent, error: "IMAP and SMTP ports must be numbers." };
      }

      const creds: ImapCredentials = {
        type: "imap",
        email,
        username: str("username") || email,
        password,
        imapHost: str("imapHost").toLowerCase(),
        imapPort,
        imapSecure: bool("imapSecure"),
        smtpHost: str("smtpHost").toLowerCase(),
        smtpPort,
        smtpSecure: bool("smtpSecure"),
      };
      if (!creds.imapHost || !creds.smtpHost) {
        return {
          ok: false,
          intent,
          error: "IMAP and SMTP hosts are required.",
        };
      }

      await verifyImapSmtp(creds);
      await saveConnection({
        shop,
        provider: "IMAP",
        emailAddress: email,
        credentials: creds,
      });
      return { ok: true, intent };
    }

    return { ok: false, intent, error: "Unknown action." };
  } catch (err) {
    if (err instanceof EmailConnectError)
      return { ok: false, intent, error: err.message };
    console.error(
      "[email] action failed:",
      err instanceof Error ? err.message : "unknown",
    );
    return {
      ok: false,
      intent,
      error: "Something went wrong. Please try again.",
    };
  }
}
