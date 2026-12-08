import db from "../db.server";
import {
  extractEmailFromText,
  extractOrderNameFromText,
  isCancelActionIntent,
  isOrderTrackingIntent,
} from "./order-tracking.server";
import {
  findRememberedCredentialsFromHistory,
  getRememberedCredentials,
  persistRememberedCredentials,
} from "./session-memory.server";
import {
  formatItemList,
  formatReasonList,
  isRefundReturnIntent,
  isRefundPolicyInquiry,
  parseReasonFromText,
  submitReturnRequest,
  validateOrderForRefund,
  type RefundOrderSnapshot,
  type ReturnReasonCode,
  RETURN_REASON_OPTIONS,
} from "./refund-return.server";

export const PENDING_REFUND_RETURN = "refund_return";

export type RefundPendingPayload = {
  step:
    | "need_order"
    | "need_email"
    | "need_item"
    | "need_reason"
    | "need_note"
    | "need_confirm";
  orderName?: string;
  email?: string;
  order?: RefundOrderSnapshot;
  windowDays?: number;
  daysLeft?: number;
  selectedIndex?: number;
  reason?: ReturnReasonCode;
  note?: string;
};

function parsePayload(raw: string | null | undefined): RefundPendingPayload | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RefundPendingPayload;
  } catch {
    return null;
  }
}

async function setRefundPending(
  conversationId: string,
  orderName: string | null,
  payload: RefundPendingPayload,
) {
  await db.chatConversation.update({
    where: { id: conversationId },
    data: {
      pendingAction: PENDING_REFUND_RETURN,
      pendingOrderName: orderName,
      pendingPayload: JSON.stringify(payload),
    },
  });
}

async function clearPending(conversationId: string) {
  await db.chatConversation.update({
    where: { id: conversationId },
    data: {
      pendingAction: null,
      pendingOrderName: null,
      pendingPayload: null,
    },
  });
}

function isYes(text: string) {
  return /^(yes|y|confirm|ok|okay|sure|submit)$/i.test(text.trim());
}

function isNo(text: string) {
  return /^(no|n|cancel|stop)$/i.test(text.trim());
}

function isSkip(text: string) {
  return /^(skip|no|none|-)$/i.test(text.trim());
}

export async function handleRefundReturnFlow(params: {
  shop: string;
  conversation: {
    id: string;
    pendingAction: string | null;
    pendingOrderName: string | null;
    pendingPayload: string | null;
  };
  settings: {
    allowRefundRequests: boolean;
    returnWindowDays: number;
  };
  message: string;
}): Promise<string | null> {
  const { shop, conversation, settings, message } = params;
  const inFlow = conversation.pendingAction === PENDING_REFUND_RETURN;
  const intent = isRefundReturnIntent(message);

  if (!settings.allowRefundRequests) {
    if (inFlow || intent) {
      await clearPending(conversation.id);
      return "Returns and refunds are currently unavailable in chat. Please contact the store directly.";
    }
    return null;
  }

  if (!inFlow && !intent) return null;
  // If user is inquiring about policies/rules, do NOT hijack with the Order ID transaction prompt
  if (!inFlow && isRefundPolicyInquiry(message)) return null;

  if (inFlow && isCancelActionIntent(message)) {
    await clearPending(conversation.id);
    return "Okay, I cancelled the return/refund request. How else can I help?";
  }

  let payload: RefundPendingPayload =
    (inFlow && parsePayload(conversation.pendingPayload)) || {
      step: "need_order",
    };

  // Topic-switch escape hatch when waiting for initial credentials
  if (
    inFlow &&
    (payload.step === "need_order" || payload.step === "need_email") &&
    !extractOrderNameFromText(message) &&
    !extractEmailFromText(message) &&
    !isRefundReturnIntent(message) &&
    (isOrderTrackingIntent(message) ||
      /\b(product|products|sell|snowboard|hoodie|shirt|price|cost|buy|show\s+me|recommend|suggest|available|stock|policy|shipping)\b/i.test(
        message,
      ))
  ) {
    await clearPending(conversation.id);
    return null;
  }

  // Fresh start
  if (!inFlow && intent) {
    const orderFromMsg = extractOrderNameFromText(message);
    const emailFromMsg = extractEmailFromText(message);

    // Retrieve remembered credentials from session memory / chat history
    const mem = getRememberedCredentials(conversation.pendingPayload);
    const historyMem = (!mem.orderName || !mem.email) ? await findRememberedCredentialsFromHistory(conversation.id) : {};
    const effectiveOrder = orderFromMsg || mem.orderName || historyMem.orderName;
    const effectiveEmail = emailFromMsg || mem.email || historyMem.email;

    if (effectiveOrder && effectiveEmail) {
      await persistRememberedCredentials(conversation.id, { orderName: effectiveOrder, email: effectiveEmail }, conversation.pendingPayload);
      return continueAfterCredentials({
        shop,
        conversationId: conversation.id,
        orderName: effectiveOrder,
        email: effectiveEmail,
        returnWindowDays: settings.returnWindowDays,
      });
    }
    if (effectiveOrder) {
      await setRefundPending(conversation.id, effectiveOrder, {
        step: "need_email",
        orderName: effectiveOrder,
      });
      return `Got Order #${effectiveOrder}. For security, please share the email address used at checkout.`;
    }
    await setRefundPending(conversation.id, null, { step: "need_order" });
    return `I can help with a return/refund request. Please enter your Order ID (e.g. #1001). Type cancel to stop.`;
  }

  // --- in flow ---
  if (payload.step === "need_order") {
    const orderFromMsg = extractOrderNameFromText(message);
    const emailFromMsg = extractEmailFromText(message);
    if (!orderFromMsg) {
      return "Please enter your Order ID (e.g. #1001), or type cancel.";
    }
    if (emailFromMsg) {
      return continueAfterCredentials({
        shop,
        conversationId: conversation.id,
        orderName: orderFromMsg,
        email: emailFromMsg,
        returnWindowDays: settings.returnWindowDays,
      });
    }
    await setRefundPending(conversation.id, orderFromMsg, {
      step: "need_email",
      orderName: orderFromMsg,
    });
    return `Got Order #${orderFromMsg}. Please share the checkout email.`;
  }

  if (payload.step === "need_email") {
    const orderFromMsg =
      extractOrderNameFromText(message) || payload.orderName || conversation.pendingOrderName;
    const emailFromMsg = extractEmailFromText(message);
    if (orderFromMsg && orderFromMsg !== payload.orderName) {
      payload.orderName = orderFromMsg;
    }
    if (!emailFromMsg) {
      return `Please share the email used at checkout for Order #${payload.orderName}.`;
    }
    return continueAfterCredentials({
      shop,
      conversationId: conversation.id,
      orderName: orderFromMsg || payload.orderName!,
      email: emailFromMsg,
      returnWindowDays: settings.returnWindowDays,
    });
  }

  if (payload.step === "need_item" && payload.order) {
    const idx = Number.parseInt(message.trim(), 10);
    if (Number.isNaN(idx) || idx < 1 || idx > payload.order.items.length) {
      return `Please reply with the item number:\n${formatItemList(payload.order.items)}`;
    }
    payload.selectedIndex = idx - 1;
    payload.step = "need_reason";
    await setRefundPending(conversation.id, payload.orderName || null, payload);
    return `Why are you returning this item?\n${formatReasonList()}\nReply with a number or reason.`;
  }

  if (payload.step === "need_reason" && payload.order) {
    const reason = parseReasonFromText(message);
    if (!reason) {
      return `Please choose a reason:\n${formatReasonList()}`;
    }
    payload.reason = reason;
    payload.step = "need_note";
    await setRefundPending(conversation.id, payload.orderName || null, payload);
    return `Any extra note for the store? (or type skip)`;
  }

  if (payload.step === "need_note" && payload.order && payload.reason) {
    payload.note = isSkip(message) ? "" : message.trim().slice(0, 500);
    payload.step = "need_confirm";
    await setRefundPending(conversation.id, payload.orderName || null, payload);
    const item = payload.order.items[payload.selectedIndex ?? 0];
    const reasonLabel =
      RETURN_REASON_OPTIONS.find((r) => r.code === payload.reason)?.label ||
      payload.reason;
    return (
      `Please confirm your return request:\n` +
      `• Order ${payload.order.orderName}\n` +
      `• Item: ${item.title} ×${item.quantity}\n` +
      `• Reason: ${reasonLabel}\n` +
      (payload.note ? `• Note: ${payload.note}\n` : "") +
      `• Payment: ${payload.order.financialStatus} · within ${payload.windowDays}-day policy` +
      (payload.daysLeft != null ? ` (${payload.daysLeft}d left)` : "") +
      `\nReply yes to submit, or no to cancel.`
    );
  }

  if (payload.step === "need_confirm" && payload.order && payload.reason != null) {
    if (isNo(message)) {
      await clearPending(conversation.id);
      return "Return request cancelled. How else can I help?";
    }
    if (!isYes(message)) {
      return "Reply yes to submit the return request, or no to cancel.";
    }
    const item = payload.order.items[payload.selectedIndex ?? 0];
    const result = await submitReturnRequest({
      shop,
      orderId: payload.order.orderId,
      orderName: payload.order.orderName,
      customerEmail: payload.order.email || payload.email || "",
      itemTitle: item.title,
      fulfillmentLineItemId: item.fulfillmentLineItemId,
      quantity: item.quantity,
      reason: payload.reason,
      customerNote: payload.note,
      refundAmount: item.amount,
      currency: item.currency,
    });
    await clearPending(conversation.id);
    if (!result.ok) return result.summary;
    return (
      `Your return/refund request was submitted (${result.returnName}, status: ${result.status}). ` +
      `It appears in the merchant app Inbox for review — money is not refunded until the store approves.`
    );
  }

  // Recovery
  await setRefundPending(conversation.id, null, { step: "need_order" });
  return "Let's restart. Please enter your Order ID (e.g. #1001).";
}

async function continueAfterCredentials(params: {
  shop: string;
  conversationId: string;
  orderName: string;
  email: string;
  returnWindowDays: number;
}): Promise<string> {
  const validated = await validateOrderForRefund({
    shop: params.shop,
    orderName: params.orderName,
    email: params.email,
    returnWindowDays: params.returnWindowDays,
  });

  if (!validated.ok) {
    // Keep flow open for retry on credential issues
    if (validated.reason === "not_found") {
      await setRefundPending(params.conversationId, params.orderName, {
        step: "need_email",
        orderName: params.orderName,
      });
    } else {
      await clearPending(params.conversationId);
    }
    return validated.summary;
  }

  // Persist verified credentials to session memory so subsequent actions remember them
  await persistRememberedCredentials(params.conversationId, {
    orderName: params.orderName,
    email: params.email,
  });

  const payload: RefundPendingPayload = {
    step: "need_item",
    orderName: params.orderName,
    email: params.email,
    order: validated.order,
    windowDays: validated.windowDays,
    daysLeft: validated.daysLeft,
  };
  await setRefundPending(params.conversationId, params.orderName, payload);

  return (
    `Order ${validated.order.orderName} verified. Payment: ${validated.order.financialStatus}. ` +
    `Within ${validated.windowDays}-day return policy (${validated.daysLeft} day(s) left).\n` +
    `Which item do you want to return?\n${formatItemList(validated.order.items)}`
  );
}
