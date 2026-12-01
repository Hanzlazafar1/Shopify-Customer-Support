import { consumeState, type EmailProvider } from "./state.server";
import { saveConnection } from "./connection.server";
import { completeGoogleOAuth } from "./gmail.server";
import { completeOutlookOAuth } from "./outlook.server";
import { EmailConnectError } from "./errors.server";
import { shopAppUrl } from "./oauth-common.server";
import { syncShopInbox } from "./sync.server";

function page(ok: boolean, provider: string, message: string): Response {
  const payload = JSON.stringify({ type: "email-oauth", ok, provider, message }).replace(
    /</g,
    "\\u003c",
  );
  // Notify opener on the Shopify app origin (tunnel), not the OAuth override host.
  let appOrigin = '""';
  try {
    appOrigin = JSON.stringify(new URL(shopAppUrl()).origin);
  } catch {
    appOrigin = '""';
  }
  const safe = message.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Email connection</title>
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px;text-align:center">
<p style="font-size:15px;line-height:1.5">${safe}</p>
<p style="font-size:12px;color:#6d7175">You can close this window.</p>
<script>
(function () {
  var payload = ${payload};
  try {
    if (window.opener) {
      window.opener.postMessage(payload, "*");
      try { window.opener.postMessage(payload, ${appOrigin}); } catch (e) {}
    }
  } catch (e) {}
  setTimeout(function () { try { window.close(); } catch (e) {} }, 800);
})();
</script></body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function handleOAuthCallback(
  request: Request,
  provider: Exclude<EmailProvider, "IMAP">,
): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (url.searchParams.get("error")) {
    return page(false, provider, "Connection was cancelled or denied. You can close this window.");
  }
  if (!code || !state) {
    return page(false, provider, "Invalid response. Please try connecting again.");
  }

  const verified = await consumeState(state, provider);
  if (!verified) {
    return page(false, provider, "This link expired or was already used. Please try again.");
  }

  try {
    const result =
      provider === "GMAIL"
        ? await completeGoogleOAuth(code)
        : await completeOutlookOAuth(code);

    await saveConnection({
      shop: verified.shop,
      provider,
      emailAddress: result.emailAddress,
      credentials: result.credentials,
    });

    // First sync + AI drafts right after connect (best-effort)
    try {
      await syncShopInbox(verified.shop);
    } catch (e) {
      console.error("[email-oauth] initial sync failed:", e);
    }

    return page(
      true,
      provider,
      "Connected! Inbox sync started — you can close this window.",
    );
  } catch (err) {
    console.error("[email-oauth] failed:", err instanceof Error ? err.message : "unknown");
    const msg =
      err instanceof EmailConnectError
        ? err.message
        : "Something went wrong while connecting. Please try again.";
    return page(false, provider, msg);
  }
}
