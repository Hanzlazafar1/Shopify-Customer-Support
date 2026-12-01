import prisma from "../../db.server";
import {
  getCredentials,
  markConnectionError,
  saveConnection,
} from "./connection.server";
import { EmailConnectError } from "./errors.server";
import {
  extractEmailAddress,
  getValidGoogleAccessToken,
  sendGmailMessage,
} from "./gmail.server";
import type { OAuthCredentials } from "./oauth-common.server";

export type SendReplyResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

/**
 * Approve draft and send from the connected mailbox (Gmail first).
 */
export async function sendTicketReply(params: {
  shop: string;
  ticketId: string;
  finalMessage: string;
}): Promise<SendReplyResult> {
  const { shop, ticketId, finalMessage } = params;
  const body = finalMessage.trim();
  if (!body) return { ok: false, message: "Reply cannot be empty." };

  const ticket = await prisma.emailTicket.findFirst({
    where: { id: ticketId, shop },
  });
  if (!ticket) return { ok: false, message: "Ticket not found." };

  const conn = await prisma.emailConnection.findUnique({ where: { shop } });
  if (!conn) {
    return { ok: false, message: "No mailbox connected. Connect email in Settings." };
  }

  const subject = ticket.subject.toLowerCase().startsWith("re:")
    ? ticket.subject
    : `Re: ${ticket.subject}`;
  const to = extractEmailAddress(ticket.fromAddress);
  const gmailThreadId = ticket.threadKey.startsWith("gmail-thread:")
    ? ticket.threadKey.slice("gmail-thread:".length)
    : undefined;

  try {
    if (conn.provider === "GMAIL") {
      const creds = await getCredentials<OAuthCredentials>(shop);
      if (!creds || creds.type !== "oauth") {
        throw new EmailConnectError("Gmail credentials missing. Please reconnect.");
      }
      const { accessToken, creds: next } = await getValidGoogleAccessToken(creds);
      if (next.accessToken !== creds.accessToken) {
        await saveConnection({
          shop,
          provider: "GMAIL",
          emailAddress: conn.emailAddress,
          credentials: next,
        });
      }

      await sendGmailMessage(accessToken, {
        to,
        subject,
        body,
        threadId: gmailThreadId,
      });

      await prisma.emailTicket.update({
        where: { id: ticket.id },
        data: {
          aiDraft: body,
          status: "sent",
          direction: "inbound",
          threadKey: ticket.threadKey || (gmailThreadId ? `gmail-thread:${gmailThreadId}` : ""),
        },
      });

      return { ok: true, message: `Reply sent to ${to} via Gmail.` };
    }

    // Outlook / IMAP send — next phase
    await prisma.emailTicket.update({
      where: { id: ticket.id },
      data: { aiDraft: body, status: "sent" },
    });
    return {
      ok: false,
      message: `Sending from ${conn.provider} is not enabled yet. Draft saved as sent locally only.`,
    };
  } catch (err) {
    const message =
      err instanceof EmailConnectError
        ? err.message
        : err instanceof Error
          ? err.message
          : "Send failed.";
    await markConnectionError(shop, message);
    return { ok: false, message };
  }
}
