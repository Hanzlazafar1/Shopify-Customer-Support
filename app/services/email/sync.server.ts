import prisma from "../../db.server";
import {
  clearQuotaErrorIfAny,
  getCredentials,
  markConnectionError,
  markSynced,
  saveConnection,
} from "./connection.server";
import { EmailDraftError, generateEmailDraft } from "./draft.server";
import { EmailConnectError } from "./errors.server";
import type { ImapCredentials } from "./imap.server";
import { fetchImapInbox } from "./imap.server";
import {
  fetchGmailInbox,
  getValidGoogleAccessToken,
} from "./gmail.server";
import {
  fetchOutlookInbox,
  getValidOutlookAccessToken,
} from "./outlook.server";
import type { OAuthCredentials } from "./oauth-common.server";
import type { FetchedMail } from "./mail-types";
import type { EmailProvider } from "./state.server";

export type SyncResult = {
  ok: boolean;
  imported: number;
  drafted: number;
  error?: string;
};

async function upsertTickets(shop: string, mails: FetchedMail[]) {
  let imported = 0;
  const newInboundIds: string[] = [];

  for (const m of mails) {
    const existing = await prisma.emailTicket.findUnique({
      where: {
        shop_providerMessageId: {
          shop,
          providerMessageId: m.providerMessageId,
        },
      },
    });

    if (existing) {
      // Always keep thread linkage fresh; refresh body only for unread inbox
      const base = {
        threadKey: m.threadKey || existing.threadKey,
        direction: m.direction || existing.direction,
        syncedAt: new Date(),
      };
      if (existing.status === "inbox") {
        await prisma.emailTicket.update({
          where: { id: existing.id },
          data: {
            ...base,
            fromAddress: m.fromAddress,
            subject: m.subject,
            bodyPreview: m.bodyPreview,
            fullBody: m.fullBody,
            receivedAt: m.receivedAt,
          },
        });
      } else {
        await prisma.emailTicket.update({
          where: { id: existing.id },
          data: base,
        });
      }
    } else {
      // Outbound (our own sends pulled from Gmail thread) → archive as sent, no AI draft
      const status =
        m.direction === "outbound" ? "sent" : "inbox";
      const created = await prisma.emailTicket.create({
        data: {
          shop,
          providerMessageId: m.providerMessageId,
          threadKey: m.threadKey,
          direction: m.direction,
          fromAddress: m.fromAddress,
          subject: m.subject,
          bodyPreview: m.bodyPreview,
          fullBody: m.fullBody,
          status,
          aiDraft: m.direction === "outbound" ? m.fullBody.slice(0, 5000) : null,
          receivedAt: m.receivedAt,
          syncedAt: new Date(),
        },
      });
      imported += 1;
      if (m.direction === "inbound") {
        newInboundIds.push(created.id);
      }
    }
  }
  return { imported, newIds: newInboundIds };
}

/** Build chronological thread transcript for Anthropic context. */
async function threadTranscript(
  shop: string,
  threadKey: string,
  excludeId?: string,
): Promise<string> {
  if (!threadKey) return "";
  const msgs = await prisma.emailTicket.findMany({
    where: { shop, threadKey },
    orderBy: { receivedAt: "asc" },
    take: 40,
  });
  const lines: string[] = [];
  for (const m of msgs) {
    if (excludeId && m.id === excludeId) continue;
    const who = m.direction === "outbound" ? "Support (you)" : "Customer";
    const body = (m.fullBody || m.bodyPreview || "").slice(0, 1500);
    if (m.direction === "outbound" && m.aiDraft && m.status === "sent") {
      lines.push(`[${who}] ${m.aiDraft.slice(0, 1500)}`);
    } else {
      lines.push(`[${who} — ${m.fromAddress}]\n${body}`);
    }
  }
  return lines.join("\n\n---\n\n").slice(0, 8000);
}

/** Create AI drafts for inbound inbox tickets → Drafts tab. */
async function draftPendingTickets(shop: string, preferIds: string[]) {
  const pending = await prisma.emailTicket.findMany({
    where: {
      shop,
      status: "inbox",
      direction: "inbound",
    },
    orderBy: { receivedAt: "desc" },
    take: 20,
  });

  pending.sort((a, b) => {
    const an = preferIds.includes(a.id) ? 0 : 1;
    const bn = preferIds.includes(b.id) ? 0 : 1;
    return an - bn;
  });

  let drafted = 0;
  let lastError: string | null = null;
  for (const t of pending.slice(0, 15)) {
    try {
      const history = await threadTranscript(shop, t.threadKey, t.id);
      const result = await generateEmailDraft({
        fromAddress: t.fromAddress,
        subject: t.subject,
        body: t.fullBody || t.bodyPreview,
        threadHistory: history || undefined,
        shop,
      });
      await prisma.emailTicket.update({
        where: { id: t.id },
        data: {
          aiDraft: result.draft,
          category: result.category,
          status: "draft",
        },
      });
      drafted += 1;
    } catch (err) {
      lastError =
        err instanceof EmailDraftError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Draft failed";
      console.error("[email-sync] draft skip", t.id, lastError);
    }
  }
  if (pending.length && drafted === 0 && lastError) {
    throw new EmailDraftError(lastError);
  }
  return drafted;
}

async function persistRefreshedOAuth(
  shop: string,
  provider: "GMAIL" | "OUTLOOK",
  emailAddress: string,
  creds: OAuthCredentials,
) {
  await saveConnection({ shop, provider, emailAddress, credentials: creds });
}

/**
 * Pull recent inbox messages (and full Gmail threads), then AI-draft new inbound ones.
 */
export async function syncShopInbox(shop: string): Promise<SyncResult> {
  await clearQuotaErrorIfAny(shop);
  const row = await prisma.emailConnection.findUnique({ where: { shop } });
  if (!row) {
    return {
      ok: false,
      imported: 0,
      drafted: 0,
      error: "No email connection. Connect a mailbox in Settings first.",
    };
  }

  const provider = row.provider as EmailProvider;

  try {
    let mails: FetchedMail[] = [];

    if (provider === "GMAIL") {
      const creds = await getCredentials<OAuthCredentials>(shop);
      if (!creds || creds.type !== "oauth") {
        throw new EmailConnectError("Gmail credentials missing. Please reconnect.");
      }
      const { accessToken, creds: next } = await getValidGoogleAccessToken(creds);
      if (next.accessToken !== creds.accessToken) {
        await persistRefreshedOAuth(shop, "GMAIL", row.emailAddress, next);
      }
      // Free-tier safe: only expand threads with new ids, few at a time, with delay
      const known = await prisma.emailTicket.findMany({
        where: { shop, providerMessageId: { startsWith: "gmail:" } },
        select: { providerMessageId: true },
        take: 500,
      });
      mails = await fetchGmailInbox(accessToken, 10, row.emailAddress, {
        skipProviderIds: new Set(known.map((k) => k.providerMessageId)),
        maxThreadExpands: 5,
        delayMs: 500,
      });
    } else if (provider === "OUTLOOK") {
      const creds = await getCredentials<OAuthCredentials>(shop);
      if (!creds || creds.type !== "oauth") {
        throw new EmailConnectError("Outlook credentials missing. Please reconnect.");
      }
      const { accessToken, creds: next } = await getValidOutlookAccessToken(creds);
      if (next.accessToken !== creds.accessToken) {
        await persistRefreshedOAuth(shop, "OUTLOOK", row.emailAddress, next);
      }
      mails = await fetchOutlookInbox(accessToken, 25);
    } else if (provider === "IMAP") {
      const creds = await getCredentials<ImapCredentials>(shop);
      if (!creds || creds.type !== "imap") {
        throw new EmailConnectError("IMAP credentials missing. Please reconnect.");
      }
      mails = await fetchImapInbox(creds, 25);
    } else {
      return { ok: false, imported: 0, drafted: 0, error: "Unknown email provider." };
    }

    const { imported, newIds } = await upsertTickets(shop, mails);
    // On-demand drafting: Do NOT auto-draft all emails during sync.
    // Merchant clicks "Generate AI Draft" on specific tickets in the dashboard to save tokens.
    await markSynced(shop);
    return {
      ok: true,
      imported,
      drafted: 0,
      error: undefined,
    };
  } catch (err) {
    const message =
      err instanceof EmailConnectError
        ? err.message
        : err instanceof EmailDraftError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Sync failed.";
    const quota =
      /quota exceeded|rate limit|units per minute/i.test(message);
    // Quota is temporary — do not force "Reconnect" ERROR state
    if (!(err instanceof EmailDraftError) && !quota) {
      await markConnectionError(shop, message);
    }
    console.error("[email-sync]", shop, message);
    return {
      ok: false,
      imported: 0,
      drafted: 0,
      error: quota
        ? "Gmail free quota busy — syncing slower. Try again in ~1 minute."
        : message,
    };
  }
}

/** Auto-sync if last sync older than staleMs (default 90s — free-tier friendly). */
export async function syncIfStale(
  shop: string,
  staleMs = 90_000,
): Promise<SyncResult | null> {
  const row = await prisma.emailConnection.findUnique({ where: { shop } });
  if (!row) return null;
  if (row.lastSyncedAt && Date.now() - row.lastSyncedAt.getTime() < staleMs) {
    return null;
  }
  return syncShopInbox(shop);
}
