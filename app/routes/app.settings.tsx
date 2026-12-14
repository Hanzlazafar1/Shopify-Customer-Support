import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {
  Form,
  Link,
  useActionData,
  useFetcher,
  useLoaderData,
  useNavigation,
  useRevalidator,
} from "react-router";
import { useEffect, useRef, useState } from "react";
import { authenticate } from "../shopify.server";
import {
  getShopSubscription,
  getTrialDaysRemaining,
  hasEmailAccess,
  isSubscriptionUsable,
} from "../services/billing.server";
import {
  handleEmailSettingsAction,
  isEmailIntent,
} from "../services/email/actions.server";
import { getPublicConnection } from "../services/email/connection.server";
import { syncShopInbox } from "../services/email/sync.server";
import { getAiUsageSnapshot } from "../services/ai-usage.server";
import { AiUsageBar } from "../components/AiUsageBar";

const IMAP_PRESETS: Record<
  string,
  {
    label: string;
    imapHost: string;
    imapPort: number;
    imapSecure: boolean;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
  }
> = {
  custom: {
    label: "Custom / other",
    imapHost: "",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "",
    smtpPort: 465,
    smtpSecure: true,
  },
  yahoo: {
    label: "Yahoo",
    imapHost: "imap.mail.yahoo.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.mail.yahoo.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  zoho: {
    label: "Zoho",
    imapHost: "imap.zoho.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.zoho.com",
    smtpPort: 465,
    smtpSecure: true,
  },
  icloud: {
    label: "iCloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpSecure: false,
  },
  gmx: {
    label: "GMX",
    imapHost: "imap.gmx.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "mail.gmx.com",
    smtpPort: 587,
    smtpSecure: false,
  },
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const subscription = await getShopSubscription(session.shop);
  const connection = await getPublicConnection(session.shop);
  const aiUsage = await getAiUsageSnapshot(session.shop);

  return {
    shop: session.shop,
    billing: {
      hasAccess: isSubscriptionUsable(subscription),
      planName: subscription?.plan?.name || null,
      status: subscription?.status || "none",
      interval: subscription?.interval || null,
      trialDaysLeft: getTrialDaysRemaining(subscription?.trialEndsAt ?? null),
    },
    aiUsage,
    emailAllowed: hasEmailAccess(subscription),
    connection,
    outlookConfigured: Boolean(
      process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET,
    ),
    gmailConfigured: Boolean(
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET,
    ),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const subscription = await getShopSubscription(shop);
  const form = await request.formData();
  const intent = String(form.get("intent") || "");

  if (intent === "email-sync") {
    if (!hasEmailAccess(subscription)) {
      return {
        ok: false,
        intent,
        error: "Your plan does not include email support.",
      };
    }
    const result = await syncShopInbox(shop);
    const parts: string[] = [];
    if (result.imported > 0) parts.push(`${result.imported} new`);
    if (result.drafted > 0) parts.push(`${result.drafted} AI draft(s)`);
    return {
      ok: result.ok,
      intent,
      error: result.error,
      message: result.ok
        ? parts.length
          ? `Synced: ${parts.join(", ")}.`
          : "Synced. Inbox is up to date."
        : undefined,
    };
  }

  if (isEmailIntent(intent)) {
    return handleEmailSettingsAction(shop, form, {
      allowed: hasEmailAccess(subscription),
    });
  }

  return { ok: false, intent, error: "Unknown action." };
};

type OAuthActionData = {
  ok: boolean;
  intent: string;
  url?: string;
  error?: string;
  message?: string;
};

export default function SettingsIndex() {
  const {
    shop,
    billing,
    emailAllowed,
    connection,
    outlookConfigured,
    gmailConfigured,
    aiUsage,
  } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const oauthFetcher = useFetcher<OAuthActionData>();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const busy = navigation.state !== "idle";
  const oauthPopupRef = useRef<Window | null>(null);

  const [showImap, setShowImap] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<"GMAIL" | "OUTLOOK" | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [preset, setPreset] = useState("custom");
  const [imapForm, setImapForm] = useState({
    email: "",
    username: "",
    password: "",
    imapHost: "",
    imapPort: "993",
    imapSecure: true,
    smtpHost: "",
    smtpPort: "465",
    smtpSecure: true,
  });

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data = event.data;
      if (!data || data.type !== "email-oauth") return;
      setOauthBusy(null);
      try {
        oauthPopupRef.current?.close();
      } catch {
        /* ignore */
      }
      oauthPopupRef.current = null;
      if (data.ok) {
        setOauthError(null);
        revalidator.revalidate();
      } else {
        setOauthError(data.message || "Connection failed.");
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [revalidator]);

  // When OAuth URL arrives from fetcher → navigate the already-opened popup
  useEffect(() => {
    if (oauthFetcher.state !== "idle" || !oauthFetcher.data) return;
    const data = oauthFetcher.data;

    if (data.intent !== "email-start-oauth") return;

    if (!data.ok || !data.url) {
      setOauthBusy(null);
      setOauthError(data.error || "Could not start Google/Microsoft sign-in.");
      try {
        oauthPopupRef.current?.close();
      } catch {
        /* ignore */
      }
      oauthPopupRef.current = null;
      return;
    }

    const popup = oauthPopupRef.current;
    if (popup && !popup.closed) {
      try {
        popup.location.href = data.url;
      } catch {
        // Cross-origin blank page — open URL in new tab as fallback
        window.open(data.url, "_blank", "noopener,noreferrer");
        try {
          popup.close();
        } catch {
          /* ignore */
        }
        oauthPopupRef.current = null;
      }
    } else {
      // Popup was blocked earlier — open in a new tab (user already clicked)
      const w = window.open(data.url, "_blank", "noopener,noreferrer");
      if (!w) {
        setOauthError(
          "Popup blocked. Allow popups for this site, or open this URL manually: " +
            data.url,
        );
        setOauthBusy(null);
        return;
      }
      oauthPopupRef.current = w;
    }

    window.setTimeout(() => setOauthBusy(null), 90_000);
  }, [oauthFetcher.state, oauthFetcher.data]);

  useEffect(() => {
    if (actionData?.ok && actionData.intent === "email-connect-imap") {
      setShowImap(false);
    }
  }, [actionData]);

  function startOAuth(provider: "GMAIL" | "OUTLOOK") {
    setOauthError(null);
    setOauthBusy(provider);

    // Open blank popup synchronously on user click (avoids iframe popup blockers)
    const popup = window.open(
      "about:blank",
      "email-oauth",
      "width=560,height=720,menubar=no,toolbar=no,scrollbars=yes,resizable=yes",
    );
    oauthPopupRef.current = popup;
    if (popup) {
      try {
        popup.document.write(
          "<!doctype html><title>Connecting…</title><body style='font-family:system-ui;padding:24px'>Opening sign-in…</body>",
        );
      } catch {
        /* ignore */
      }
    }

    const fd = new FormData();
    fd.set("intent", "email-start-oauth");
    fd.set("provider", provider);
    oauthFetcher.submit(fd, { method: "post" });
  }

  function applyPreset(key: string) {
    setPreset(key);
    const p = IMAP_PRESETS[key] || IMAP_PRESETS.custom;
    setImapForm((f) => ({
      ...f,
      imapHost: p.imapHost,
      imapPort: String(p.imapPort),
      imapSecure: p.imapSecure,
      smtpHost: p.smtpHost,
      smtpPort: String(p.smtpPort),
      smtpSecure: p.smtpSecure,
    }));
  }

  const flashError =
    oauthError ||
    (actionData && !actionData.ok ? actionData.error : null) ||
    (oauthFetcher.data &&
    oauthFetcher.data.intent === "email-start-oauth" &&
    !oauthFetcher.data.ok
      ? oauthFetcher.data.error
      : null);
  const flashOk =
    actionData?.ok && actionData.intent !== "email-start-oauth"
      ? ("message" in actionData && actionData.message) ||
        (actionData.intent === "email-disconnect"
          ? "Email disconnected."
          : actionData.intent === "email-connect-imap"
            ? "IMAP mailbox connected."
            : null)
      : null;
  const oauthSubmitting = oauthFetcher.state !== "idle" || oauthBusy !== null;

  return (
    <s-page heading="Settings & Integration">
      <style>{`
        .set { max-width: 860px; margin: 0 auto; padding: 8px 4px 24px; font-family: system-ui, sans-serif; color: #202223; }
        .card { background: #fff; border: 1px solid #e1e3e5; border-radius: 12px; padding: 18px; margin-bottom: 14px; }
        .card h2 { margin: 0 0 8px; font-size: 16px; }
        .hint { font-size: 13px; color: #6d7175; margin: 0 0 12px; }
        .pill { font-size: 11px; font-weight: 700; background: #fff4e5; color: #8a6116; padding: 2px 8px; border-radius: 999px; }
        .pill.ok { background: #e6f4ea; color: #137333; }
        .pill.err { background: #fbeae5; color: #8e1f0b; }
        .row { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: center; }
        .btn {
          display: inline-block; background: #008060; color: #fff; text-decoration: none; border: none;
          padding: 10px 14px; border-radius: 8px; font-weight: 700; font-size: 13px; cursor: pointer;
        }
        .btn:disabled { opacity: 0.6; cursor: not-allowed; }
        .btn.ghost { background: #f6f6f7; color: #202223; border: 1px solid #c9cccf; }
        .btn.danger { background: #d72c0d; }
        .btn.ms { background: #2f2f2f; }
        .code {
          font-family: ui-monospace, monospace; font-size: 12px; background: #f6f6f7;
          border: 1px solid #e1e3e5; border-radius: 8px; padding: 12px; overflow: auto;
        }
        .provider-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
        @media (max-width: 720px) { .provider-grid { grid-template-columns: 1fr; } }
        .banner { padding: 10px 12px; border-radius: 8px; font-size: 13px; margin-bottom: 12px; }
        .banner.ok { background: #e6f4ea; color: #137333; }
        .banner.bad { background: #fbeae5; color: #8e1f0b; }
        .modal-backdrop {
          position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 10000;
          display: flex; align-items: center; justify-content: center; padding: 16px;
        }
        .modal {
          background: #fff; border-radius: 12px; width: min(520px, 100%); max-height: 90vh;
          overflow: auto; padding: 18px; box-shadow: 0 12px 40px rgba(0,0,0,.2);
        }
        .modal h3 { margin: 0 0 8px; font-size: 18px; }
        .field { margin-bottom: 10px; }
        .field label { display: block; font-size: 12px; font-weight: 700; color: #6d7175; margin-bottom: 4px; }
        .field input, .field select {
          width: 100%; box-sizing: border-box; padding: 9px 10px; border: 1px solid #c9cccf;
          border-radius: 8px; font-size: 14px;
        }
        .field-row { display: grid; grid-template-columns: 1fr 100px 90px; gap: 8px; }
        .check { display: flex; align-items: center; gap: 6px; font-size: 13px; margin-top: 22px; }
        .modal-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; flex-wrap: wrap; }
      `}</style>

      <div className="set">
        {flashOk ? <div className="banner ok">{flashOk}</div> : null}
        {flashError ? <div className="banner bad">{flashError}</div> : null}

        <div className="card">
          <h2>Billing & plan</h2>
          <p className="hint">
            Active plan: <strong>{billing.planName || "—"}</strong>
            {billing.interval
              ? ` · ${billing.interval === "ANNUAL" ? "Annual" : "Monthly"}`
              : ""}
            {billing.trialDaysLeft != null && billing.trialDaysLeft > 0
              ? ` · Trial: ${billing.trialDaysLeft}d left`
              : ""}
          </p>
          <AiUsageBar
            percent={aiUsage.percent}
            unlimited={aiUsage.unlimited}
            planName={aiUsage.planName}
          />
          <div className="row">
            <span style={{ fontSize: 13, color: "#6d7175" }}>
              Status: {billing.status}
            </span>
            <Link className="btn" to="/app/settings/plans">
              Manage plans & billing
            </Link>
          </div>
        </div>

        <div className="card">
          <h2>Storefront setup</h2>
          <p className="hint">
            Enable the theme app embed for shop <strong>{shop}</strong> in Online
            Store → Themes → App embeds → Customer Chat Widget.
          </p>
          <div className="code">
            Theme editor → App embeds → turn on “Customer Chat Widget”
          </div>
        </div>

        <div className="card">
          <h2>
            Email channel{" "}
            {connection ? (
              <span className={`pill ${connection.status === "ERROR" ? "err" : "ok"}`}>
                {connection.status === "ERROR" ? "Error" : "Connected"}
              </span>
            ) : (
              <span className="pill">Not connected</span>
            )}
          </h2>

          {!emailAllowed ? (
            <>
              <p className="hint">
                Email support is available on Pro and Business plans. Upgrade to
                connect Gmail, Outlook, or IMAP.
              </p>
              <Link className="btn" to="/app/settings/plans">
                View plans
              </Link>
            </>
          ) : connection ? (
            <>
              <p className="hint">
                <strong>{connection.provider}</strong> · {connection.emailAddress}
                {connection.lastVerifiedAt
                  ? ` · Verified ${new Date(connection.lastVerifiedAt).toLocaleString()}`
                  : ""}
                {connection.lastSyncedAt
                  ? ` · Synced ${new Date(connection.lastSyncedAt).toLocaleString()}`
                  : ""}
              </p>
              {connection.lastError ? (
                <div className="banner bad">{connection.lastError}</div>
              ) : null}
              <div className="row">
                <Link className="btn ghost" to="/app/email-responder">
                  Open Email Responder
                </Link>
                <Form method="post">
                  <input type="hidden" name="intent" value="email-sync" />
                  <button type="submit" className="btn ghost" disabled={busy}>
                    Sync now
                  </button>
                </Form>
                <Form method="post">
                  <input type="hidden" name="intent" value="email-disconnect" />
                  <button type="submit" className="btn danger" disabled={busy}>
                    Disconnect
                  </button>
                </Form>
              </div>
            </>
          ) : (
            <>
              <p className="hint">
                Connect the Gmail inbox this store should use for support email.
              </p>
              <div className="provider-grid">
                <button
                  type="button"
                  className="btn"
                  style={{ width: "100%" }}
                  disabled={busy || !gmailConfigured || oauthSubmitting}
                  onClick={() => startOAuth("GMAIL")}
                >
                  {oauthBusy === "GMAIL" ? "Opening Google…" : "Connect Gmail"}
                </button>
                <button
                  type="button"
                  className="btn ms"
                  style={{ width: "100%", display: "none" }}
                  disabled={
                    busy || !outlookConfigured || oauthSubmitting
                  }
                  onClick={() => startOAuth("OUTLOOK")}
                  title={
                    outlookConfigured
                      ? "Continue with Microsoft"
                      : "Microsoft app credentials not configured"
                  }
                >
                  {oauthBusy === "OUTLOOK"
                    ? "Opening Microsoft…"
                    : outlookConfigured
                      ? "Connect Outlook"
                      : "Outlook (not configured)"}
                </button>
                <button
                  type="button"
                  className="btn ghost"
                  style={{ width: "100%", display: "none" }}
                  disabled={busy}
                  onClick={() => setShowImap(true)}
                >
                  Other (IMAP/SMTP)
                </button>
              </div>
              {!gmailConfigured ? (
                <p className="hint" style={{ marginTop: 10 }}>
                  Gmail connection is not available yet. Please contact support.
                </p>
              ) : null}
            </>
          )}
        </div>

        <div className="card">
          <h2>Quick links</h2>
          <div className="row">
            <Link className="btn ghost" to="/app/ai-rules">
              AI Rules & Categories
            </Link>
            <Link className="btn ghost" to="/app/widget">
              Widget Customization
            </Link>
            <Link className="btn ghost" to="/app/inbox">
              Inbox
            </Link>
            {emailAllowed ? (
              <Link className="btn ghost" to="/app/email-responder">
                Email Responder
              </Link>
            ) : null}
          </div>
        </div>
      </div>

      {showImap ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowImap(false);
          }}
        >
          <div className="modal" role="dialog" aria-labelledby="imap-title">
            <h3 id="imap-title">Connect IMAP / SMTP</h3>
            <p className="hint">
              For Yahoo, Zoho, iCloud, or custom hosts. Many providers require an
              app password when 2FA is on.
            </p>
            <Form method="post">
              <input type="hidden" name="intent" value="email-connect-imap" />
              <div className="field">
                <label htmlFor="preset">Provider preset</label>
                <select
                  id="preset"
                  value={preset}
                  onChange={(e) => applyPreset(e.target.value)}
                >
                  {Object.entries(IMAP_PRESETS).map(([key, p]) => (
                    <option key={key} value={key}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="email">Email address</label>
                <input
                  id="email"
                  name="email"
                  type="email"
                  required
                  value={imapForm.email}
                  onChange={(e) =>
                    setImapForm((f) => ({ ...f, email: e.target.value }))
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="username">Username (optional)</label>
                <input
                  id="username"
                  name="username"
                  value={imapForm.username}
                  placeholder="Defaults to email"
                  onChange={(e) =>
                    setImapForm((f) => ({ ...f, username: e.target.value }))
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="password">Password / app password</label>
                <input
                  id="password"
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  value={imapForm.password}
                  onChange={(e) =>
                    setImapForm((f) => ({ ...f, password: e.target.value }))
                  }
                />
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="imapHost">IMAP host</label>
                  <input
                    id="imapHost"
                    name="imapHost"
                    required
                    value={imapForm.imapHost}
                    onChange={(e) =>
                      setImapForm((f) => ({ ...f, imapHost: e.target.value }))
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor="imapPort">Port</label>
                  <input
                    id="imapPort"
                    name="imapPort"
                    required
                    value={imapForm.imapPort}
                    onChange={(e) =>
                      setImapForm((f) => ({ ...f, imapPort: e.target.value }))
                    }
                  />
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    name="imapSecure"
                    value="true"
                    checked={imapForm.imapSecure}
                    onChange={(e) =>
                      setImapForm((f) => ({
                        ...f,
                        imapSecure: e.target.checked,
                      }))
                    }
                  />
                  SSL
                </label>
              </div>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="smtpHost">SMTP host</label>
                  <input
                    id="smtpHost"
                    name="smtpHost"
                    required
                    value={imapForm.smtpHost}
                    onChange={(e) =>
                      setImapForm((f) => ({ ...f, smtpHost: e.target.value }))
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor="smtpPort">Port</label>
                  <input
                    id="smtpPort"
                    name="smtpPort"
                    required
                    value={imapForm.smtpPort}
                    onChange={(e) =>
                      setImapForm((f) => ({ ...f, smtpPort: e.target.value }))
                    }
                  />
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    name="smtpSecure"
                    value="true"
                    checked={imapForm.smtpSecure}
                    onChange={(e) =>
                      setImapForm((f) => ({
                        ...f,
                        smtpSecure: e.target.checked,
                      }))
                    }
                  />
                  SSL
                </label>
              </div>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => setShowImap(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn" disabled={busy}>
                  {busy ? "Verifying…" : "Verify & connect"}
                </button>
              </div>
            </Form>
          </div>
        </div>
      ) : null}
    </s-page>
  );
}
