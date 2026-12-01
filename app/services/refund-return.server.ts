import { unauthenticated } from "../shopify.server";
import {
  extractOrderNameFromText,
  normalizeOrderName,
  normalizeShopDomain,
} from "./order-tracking.server";
import {
  RETURN_REASON_OPTIONS,
  type ReturnReasonCode,
} from "./refund-return";

export type { ReturnReasonCode };
export { RETURN_REASON_OPTIONS };

export type RefundableItem = {
  fulfillmentLineItemId: string;
  title: string;
  quantity: number;
  /** Line total estimate in shop currency (unit * qty when available) */
  amount: number | null;
  currency: string;
};

export type RefundOrderSnapshot = {
  orderId: string;
  orderName: string;
  email: string;
  financialStatus: string;
  processedAt: string | null;
  items: RefundableItem[];
};

export type ValidateRefundResult =
  | { ok: true; order: RefundOrderSnapshot; windowDays: number; daysLeft: number }
  | {
    ok: false;
    reason:
    | "not_found"
    | "not_paid"
    | "outside_window"
    | "no_returnable_items"
    | "shop_unavailable"
    | "api_error";
    summary: string;
  };

const ORDER_REFUND_QUERY = `#graphql
  query OrderRefundLookup($query: String!) {
    orders(first: 5, query: $query, sortKey: CREATED_AT, reverse: true) {
      nodes {
        id
        name
        email
        customer {
          email
        }
        displayFinancialStatus
        processedAt
        fulfillments(first: 10) {
          fulfillmentLineItems(first: 50) {
            nodes {
              id
              quantity
              lineItem {
                name
                title
                quantity
                discountedTotalSet {
                  shopMoney {
                    amount
                    currencyCode
                  }
                }
                originalTotalSet {
                  shopMoney {
                    amount
                    currencyCode
                  }
                }
              }
            }
          }
        }
      }
    }
  }
`;

const RETURN_REQUEST_MUTATION = `#graphql
  mutation ReturnRequest($input: ReturnRequestInput!) {
    returnRequest(input: $input) {
      return {
        id
        status
        name
      }
      userErrors {
        field
        message
      }
    }
  }
`;

function isPaidStatus(status: string | null | undefined): boolean {
  const s = (status || "").toUpperCase();
  return s === "PAID" || s === "PARTIALLY_PAID" || s === "PARTIALLY_REFUNDED";
}

function daysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const ms = Date.now() - d.getTime();
  return Math.floor(ms / (1000 * 60 * 60 * 24));
}

function graphqlAccessDenied(errors: unknown): boolean {
  if (!Array.isArray(errors)) return false;
  return errors.some((e: { message?: string }) =>
    String(e?.message || "")
      .toLowerCase()
      .includes("access denied"),
  );
}

export function isRefundReturnIntent(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\brefund\b/.test(t) ||
    /\breturn\b/.test(t) ||
    /\bexchange\b/.test(t) ||
    /\b(wapas|wapis|badalna|badal)\b/.test(t) ||
    t.includes("money back") ||
    t.includes("send back")
  );
}

export function isRefundPolicyInquiry(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /\bpolic(y|ies)\b/.test(t) ||
    /\bhow\s+(do|does|can)\s+.*(return|refund)\b/.test(t) ||
    /\bwhat\s+(is|are|about)\s+.*(return|refund)\b/.test(t) ||
    /\b(return|refund)\s+rules?\b/.test(t) ||
    /\b(return|refund)\s+window\b/.test(t) ||
    /\b(return|refund)\s+process\b/.test(t) ||
    /\bconditions?\s+for\s+(return|refund)\b/.test(t) ||
    (/\bcan\s+i\s+(return|get\s+a\s+refund)\b/.test(t) && /\b(if|when|after|window|policy)\b/.test(t))
  );
}

export function parseReasonFromText(text: string): ReturnReasonCode | null {
  const t = text.trim().toLowerCase();
  const byIndex = Number.parseInt(t, 10);
  if (!Number.isNaN(byIndex) && byIndex >= 1 && byIndex <= RETURN_REASON_OPTIONS.length) {
    return RETURN_REASON_OPTIONS[byIndex - 1].code;
  }
  if (t.includes("wrong")) return "WRONG_ITEM";
  if (t.includes("small")) return "SIZE_TOO_SMALL";
  if (t.includes("large") || t.includes("big")) return "SIZE_TOO_LARGE";
  if (t.includes("damage") || t.includes("defect") || t.includes("broken"))
    return "DEFECTIVE";
  if (t.includes("described") || t.includes("different")) return "NOT_AS_DESCRIBED";
  if (t.includes("mind") || t.includes("unwanted") || t.includes("don't want") || t.includes("dont want"))
    return "UNWANTED";
  if (t === "other" || t.includes("other")) return "OTHER";
  return null;
}

export function formatReasonList(): string {
  return RETURN_REASON_OPTIONS.map((r, i) => `${i + 1}) ${r.label}`).join("\n");
}

export function formatItemList(items: RefundableItem[]): string {
  return items
    .map((it, i) => `${i + 1}) ${it.title} (qty ${it.quantity})`)
    .join("\n");
}

export async function validateOrderForRefund(params: {
  shop: string;
  orderName: string;
  email: string;
  returnWindowDays: number;
}): Promise<ValidateRefundResult> {
  const { shop, email, returnWindowDays } = params;
  const name =
    normalizeOrderName(params.orderName) ||
    extractOrderNameFromText(params.orderName);
  const cleanEmail = email.trim().toLowerCase();
  const shopDomain = normalizeShopDomain(shop);
  const windowDays = Math.max(1, Math.min(365, returnWindowDays || 30));

  if (!name || !cleanEmail) {
    return {
      ok: false,
      reason: "not_found",
      summary:
        "We couldn't verify that order. Please share a valid Order ID and the email used at checkout.",
    };
  }
  if (!shopDomain) {
    return {
      ok: false,
      reason: "api_error",
      summary: "We couldn't look up that order right now. Please try again in a moment.",
    };
  }

  try {
    const { admin } = await unauthenticated.admin(shopDomain);
    const response = await admin.graphql(ORDER_REFUND_QUERY, {
      variables: { query: `name:#${name}` },
    });
    const json = await response.json();

    if (graphqlAccessDenied(json.errors)) {
      return {
        ok: false,
        reason: "shop_unavailable",
        summary:
          "Order access is blocked. Please enable Protected customer data for Orders/email in the Partner Dashboard, then try again.",
      };
    }
    if (json.errors?.length) {
      console.error("Refund lookup GraphQL errors:", JSON.stringify(json.errors));
      return {
        ok: false,
        reason: "api_error",
        summary: "We couldn't look up that order right now. Please try again shortly.",
      };
    }

    const nodes = (json.data?.orders?.nodes || []).filter(Boolean);
    const matched = nodes.find(
      (o: {
        id: string;
        name?: string;
        email?: string | null;
        customer?: { email?: string | null } | null;
        displayFinancialStatus?: string | null;
        processedAt?: string | null;
      }) => {
        const orderEmail = (o.email || o.customer?.email || "").trim().toLowerCase();
        return (
          orderEmail === cleanEmail &&
          String(o.name || "").replace(/^#/, "") === name
        );
      },
    );

    if (!matched) {
      // email mismatch vs not found
      const sameName = nodes.find(
        (o: { name?: string }) => String(o.name || "").replace(/^#/, "") === name,
      );
      if (sameName) {
        return {
          ok: false,
          reason: "not_found",
          summary:
            "That Order ID was found, but the email does not match checkout. Please use the email from your order confirmation.",
        };
      }
      return {
        ok: false,
        reason: "not_found",
        summary:
          "We couldn't find an order matching that Order ID and email. Please double-check both.",
      };
    }

    const financialStatus = String(matched.displayFinancialStatus || "");
    if (!isPaidStatus(financialStatus)) {
      return {
        ok: false,
        reason: "not_paid",
        summary: `Order #${name} is not eligible for a refund yet because payment status is ${financialStatus || "unknown"} (must be Paid).`,
      };
    }

    const ageDays = daysSince(matched.processedAt);
    if (ageDays != null && ageDays > windowDays) {
      return {
        ok: false,
        reason: "outside_window",
        summary: `Order #${name} is outside our ${windowDays}-day return window (ordered ${ageDays} days ago). Please contact the store for help.`,
      };
    }

    const items: RefundableItem[] = [];
    for (const fulfillment of matched.fulfillments || []) {
      for (const node of fulfillment?.fulfillmentLineItems?.nodes || []) {
        if (!node?.id || !node.quantity) continue;
        const title =
          node.lineItem?.title || node.lineItem?.name || "Item";
        const money =
          node.lineItem?.discountedTotalSet?.shopMoney ||
          node.lineItem?.originalTotalSet?.shopMoney;
        const lineTotal = money?.amount != null ? Number(money.amount) : null;
        const lineQty = Number(node.lineItem?.quantity || node.quantity || 1);
        // Scale by return qty vs original line qty when possible
        const amount =
          lineTotal != null && lineQty > 0
            ? (lineTotal / lineQty) * node.quantity
            : lineTotal;
        items.push({
          fulfillmentLineItemId: node.id,
          title,
          quantity: node.quantity,
          amount: amount != null && !Number.isNaN(amount) ? amount : null,
          currency: money?.currencyCode || "USD",
        });
      }
    }

    if (!items.length) {
      return {
        ok: false,
        reason: "no_returnable_items",
        summary: `Order #${name} is paid and verified, but it has no shipped items to return yet. If it hasn't shipped, ask the store to cancel/refund before fulfillment.`,
      };
    }

    const daysLeft =
      ageDays == null ? windowDays : Math.max(0, windowDays - ageDays);

    return {
      ok: true,
      windowDays,
      daysLeft,
      order: {
        orderId: matched.id,
        orderName: String(matched.name || `#${name}`),
        email: cleanEmail,
        financialStatus,
        processedAt: matched.processedAt || null,
        items,
      },
    };
  } catch (error) {
    console.error("validateOrderForRefund error:", error);
    const msg = error instanceof Error ? error.message.toLowerCase() : "";
    if (msg.includes("access denied")) {
      return {
        ok: false,
        reason: "shop_unavailable",
        summary:
          "Order access is blocked. Please enable Protected customer data for Orders/email, then try again.",
      };
    }
    return {
      ok: false,
      reason: "api_error",
      summary: "We couldn't look up that order right now. Please try again shortly.",
    };
  }
}

export async function submitReturnRequest(params: {
  shop: string;
  orderId: string;
  orderName: string;
  customerEmail: string;
  itemTitle: string;
  fulfillmentLineItemId: string;
  quantity: number;
  reason: ReturnReasonCode;
  customerNote?: string;
  refundAmount?: number | null;
  currency?: string;
}): Promise<
  | {
    ok: true;
    returnName: string;
    status: string;
    shopifyReturnId: string | null;
    localId: string;
  }
  | { ok: false; summary: string }
> {
  const shopDomain = normalizeShopDomain(params.shop);
  if (!shopDomain) {
    return { ok: false, summary: "Shop unavailable. Please try again." };
  }

  try {
    const { admin } = await unauthenticated.admin(shopDomain);
    const note =
      params.reason === "OTHER"
        ? params.customerNote?.trim() || "Customer requested return via chat"
        : params.customerNote?.trim() || undefined;

    const response = await admin.graphql(RETURN_REQUEST_MUTATION, {
      variables: {
        input: {
          orderId: params.orderId,
          returnLineItems: [
            {
              fulfillmentLineItemId: params.fulfillmentLineItemId,
              quantity: params.quantity,
              returnReason: params.reason,
              ...(note ? { customerNote: note } : {}),
            },
          ],
        },
      },
    });
    const json = await response.json();
    const payload = json?.data?.returnRequest;
    const errors = payload?.userErrors || json?.errors || [];

    if (errors.length) {
      const msg = errors
        .map((e: { message?: string }) => e.message || JSON.stringify(e))
        .join("; ");
      console.error("returnRequest errors:", msg);
      return {
        ok: false,
        summary: `We couldn't submit the return request: ${msg}`,
      };
    }

    const ret = payload?.return;
    const shopifyReturnId = (ret?.id as string) || null;
    const returnName = ret?.name || ret?.id || "submitted";
    const status = ret?.status || "REQUESTED";

    // Always mirror into app Inbox (merchant panel)
    const { default: db } = await import("../db.server");
    const local = await db.returnRequestLog.create({
      data: {
        shop: shopDomain,
        shopifyReturnId,
        returnName: String(returnName),
        orderId: params.orderId,
        orderName: params.orderName,
        customerEmail: params.customerEmail,
        itemTitle: params.itemTitle,
        quantity: params.quantity,
        reason: params.reason,
        note: note || null,
        status: String(status),
        refundAmount:
          params.refundAmount != null && !Number.isNaN(params.refundAmount)
            ? params.refundAmount
            : null,
        currency: params.currency || "USD",
      },
    });

    return {
      ok: true,
      returnName: String(returnName),
      status: String(status),
      shopifyReturnId,
      localId: local.id,
    };
  } catch (error) {
    console.error("submitReturnRequest error:", error);
    const msg = error instanceof Error ? error.message : "Unknown error";
    if (msg.toLowerCase().includes("access") || msg.toLowerCase().includes("scope")) {
      return {
        ok: false,
        summary:
          "Return requests need the write_returns permission. Reinstall/update the app scopes, then try again.",
      };
    }
    return {
      ok: false,
      summary: "We couldn't submit the return request right now. Please try again shortly.",
    };
  }
}

const APPROVE_MUTATION = `#graphql
  mutation ReturnApproveRequest($input: ReturnApproveRequestInput!) {
    returnApproveRequest(input: $input) {
      return { id status name }
      userErrors { field message }
    }
  }
`;

const DECLINE_MUTATION = `#graphql
  mutation ReturnDeclineRequest($input: ReturnDeclineRequestInput!) {
    returnDeclineRequest(input: $input) {
      return { id status name }
      userErrors { field message }
    }
  }
`;

export async function merchantDecideReturn(params: {
  shop: string;
  localId: string;
  decision: "approve" | "decline";
}): Promise<{ ok: true; status: string } | { ok: false; summary: string }> {
  const { default: db } = await import("../db.server");
  const shopDomain = normalizeShopDomain(params.shop);
  if (!shopDomain) return { ok: false, summary: "Invalid shop" };

  const row = await db.returnRequestLog.findFirst({
    where: { id: params.localId, shop: shopDomain },
  });
  if (!row) return { ok: false, summary: "Request not found" };
  if (row.status !== "REQUESTED") {
    return { ok: false, summary: `Already ${row.status}` };
  }

  try {
    const { admin } = await unauthenticated.admin(shopDomain);

    if (row.shopifyReturnId) {
      const mutation =
        params.decision === "approve" ? APPROVE_MUTATION : DECLINE_MUTATION;
      const key =
        params.decision === "approve"
          ? "returnApproveRequest"
          : "returnDeclineRequest";
      const response = await admin.graphql(mutation, {
        variables: {
          input:
            params.decision === "approve"
              ? { id: row.shopifyReturnId }
              : {
                id: row.shopifyReturnId,
                declineReason: "RETURN_PERIOD_ENDED",
              },
        },
      });
      const json = await response.json();
      const errors = json?.data?.[key]?.userErrors || json?.errors || [];
      if (errors.length) {
        const msg = errors
          .map((e: { message?: string }) => e.message || "")
          .join("; ");
        return { ok: false, summary: msg || "Shopify decision failed" };
      }
      const status =
        json?.data?.[key]?.return?.status ||
        (params.decision === "approve" ? "OPEN" : "DECLINED");
      await db.returnRequestLog.update({
        where: { id: row.id },
        data: { status: String(status) },
      });
      return { ok: true, status: String(status) };
    }

    // No Shopify id (edge) — update local only
    const status = params.decision === "approve" ? "OPEN" : "DECLINED";
    await db.returnRequestLog.update({
      where: { id: row.id },
      data: { status },
    });
    return { ok: true, status };
  } catch (error) {
    console.error("merchantDecideReturn:", error);
    return {
      ok: false,
      summary:
        error instanceof Error ? error.message : "Could not update return request",
    };
  }
}
