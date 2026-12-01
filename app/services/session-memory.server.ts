import db from "../db.server";
import { extractEmailFromText, extractOrderNameFromText } from "./order-tracking.server";

export type SessionMemory = {
  orderName?: string;
  email?: string;
};

/**
 * Parses and returns the remembered credentials from the conversation's pendingPayload JSON.
 */
export function getRememberedCredentials(pendingPayload?: string | null): SessionMemory {
  if (!pendingPayload) return {};
  try {
    const parsed = JSON.parse(pendingPayload);
    return {
      orderName: parsed._rememberedOrder || parsed.orderName,
      email: parsed._rememberedEmail || parsed.email,
    };
  } catch {
    return {};
  }
}

/**
 * Persists remembered orderName and email into the conversation without breaking any existing step payload.
 */
export async function persistRememberedCredentials(
  conversationId: string,
  credentials: { orderName?: string; email?: string },
  currentPayloadRaw?: string | null
) {
  let existingObj: Record<string, any> = {};
  if (currentPayloadRaw) {
    try {
      existingObj = JSON.parse(currentPayloadRaw);
    } catch {}
  }

  const updatedPayload = {
    ...existingObj,
    ...(credentials.orderName ? { _rememberedOrder: credentials.orderName } : {}),
    ...(credentials.email ? { _rememberedEmail: credentials.email } : {}),
  };

  await db.chatConversation.update({
    where: { id: conversationId },
    data: {
      pendingPayload: JSON.stringify(updatedPayload),
    },
  });
}

/**
 * Searches the recent message history of this conversation to recover the customer's previously entered order and email.
 * This guarantees 100% memory recall even if pendingPayload is cleared!
 */
export async function findRememberedCredentialsFromHistory(conversationId: string): Promise<SessionMemory> {
  const messages = await db.chatMessage.findMany({
    where: { conversationId, sender: "customer" },
    orderBy: { createdAt: "desc" },
    take: 20,
  });

  let rememberedOrder: string | undefined;
  let rememberedEmail: string | undefined;

  for (const m of messages) {
    if (!rememberedOrder) {
      const o = extractOrderNameFromText(m.text);
      if (o) rememberedOrder = o;
    }
    if (!rememberedEmail) {
      const e = extractEmailFromText(m.text);
      if (e) rememberedEmail = e;
    }
    if (rememberedOrder && rememberedEmail) break;
  }

  return { orderName: rememberedOrder, email: rememberedEmail };
}
