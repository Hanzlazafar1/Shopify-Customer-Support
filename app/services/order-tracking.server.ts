import { unauthenticated } from "../shopify.server";

export type OrderTrackResult =
  | { ok: true; summary: string }
  | { ok: false; reason: "not_found" | "shop_unavailable" | "api_error"; summary: string };

type ShopifyOrderNode = {
  name: string;
  email?: string | null;
  customer?: {
    email?: string | null;
    defaultEmailAddress?: {
      emailAddress?: string | null;
    } | null;
  } | null;
  displayFulfillmentStatus?: string | null;
  displayFinancialStatus?: string | null;
  processedAt?: string | null;
  fulfillments?: Array<{
    status?: string | null;
    createdAt?: string | null;
    trackingInfo?: Array<{
      company?: string | null;
      number?: string | null;
      url?: string | null;
    } | null> | null;
  } | null> | null;
};

const ORDER_TRACK_QUERY = `#graphql
  query OrderTrackLookup($query: String!) {
    orders(first: 5, query: $query, sortKey: CREATED_AT, reverse: true) {
      nodes {
        name
        email
        customer {
          email
          defaultEmailAddress {
            emailAddress
          }
        }
        displayFulfillmentStatus
        displayFinancialStatus
        processedAt
        fulfillments(first: 5) {
          status
          createdAt
          trackingInfo {
            company
            number
            url
          }
        }
      }
    }
  }
`;

const ORDER_TRACK_QUERY_BASIC = `#graphql
  query OrderTrackLookupBasic($query: String!) {
    orders(first: 5, query: $query, sortKey: CREATED_AT, reverse: true) {
      nodes {
        name
        email
        customer {
          email
          defaultEmailAddress {
            emailAddress
          }
        }
        displayFulfillmentStatus
        displayFinancialStatus
        processedAt
      }
    }
  }
`;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function stripEmails(text: string): string {
  return text.replace(EMAIL_RE, " ");
}

/** Ensure shop matches offline session key: store.myshopify.com */
export function normalizeShopDomain(shop: string): string | null {
  if (!shop) return null;
  let s = shop.trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (s === "myshopify.com" || !s.includes(".")) return null;
  return s;
}

export function normalizeOrderName(input: string): string | null {
  const match = stripEmails(input).match(/#?\s*(\d{2,}[\w-]*)/);
  if (!match?.[1]) return null;
  return match[1].replace(/^#/, "");
}

export function extractOrderNameFromText(text: string): string | null {
  const cleaned = stripEmails(text);

  const hashMatch = cleaned.match(/#\s*(\d[\w-]*)/i);
  if (hashMatch?.[1]) return hashMatch[1];

  const labeled = cleaned.match(
    /\border(?:\s*(?:number|id|no\.?|#))?\s*(?:is|:)?\s*#?\s*(\d[\w-]*)/i,
  );
  if (labeled?.[1]) return labeled[1];

  const trimmed = cleaned.trim();
  if (/^\d[\w-]*$/.test(trimmed) && trimmed.length >= 2) {
    return trimmed;
  }

  return null;
}

export function extractEmailFromText(text: string): string | null {
  const match = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0].toLowerCase() : null;
}

function formatFulfillmentStatus(status: string | null | undefined): string {
  if (!status) return "Unknown";
  return status
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function orderNameMatches(orderName: string, wanted: string): boolean {
  const a = orderName.replace(/^#/, "").toLowerCase();
  const b = wanted.replace(/^#/, "").toLowerCase();
  return a === b || a.endsWith(b) || b.endsWith(a);
}

function buildTrackingSummary(order: ShopifyOrderNode): string {
  const fulfillment = formatFulfillmentStatus(order.displayFulfillmentStatus);
  const payment = formatFulfillmentStatus(order.displayFinancialStatus);
  const placedOn = formatDate(order.processedAt);
  const lines: string[] = [`Order ${order.name} found.`];

  if (placedOn) {
    lines.push(`Placed on ${placedOn}.`);
  }
  lines.push(`Fulfillment: ${fulfillment}. Payment: ${payment}.`);

  const trackParts: string[] = [];
  let shippedOn: string | null = null;
  for (const f of order.fulfillments || []) {
    if (!f) continue;
    if (!shippedOn) {
      shippedOn = formatDate(f.createdAt);
    }
    for (const t of f.trackingInfo || []) {
      if (!t) continue;
      const bits = [t.company, t.number].filter(Boolean).join(" ");
      if (t.url) {
        trackParts.push(bits ? `${bits} (${t.url})` : t.url);
      } else if (bits) {
        trackParts.push(bits);
      }
    }
  }

  if (shippedOn) {
    lines.push(`Shipment recorded on ${shippedOn}.`);
  }

  if (trackParts.length) {
    lines.push(`Tracking: ${trackParts.join("; ")}.`);
  } else if (
    order.displayFulfillmentStatus === "UNFULFILLED" ||
    order.displayFulfillmentStatus === "IN_PROGRESS"
  ) {
    lines.push("No carrier tracking number yet — order is still being prepared or is on its way.");
  } else {
    lines.push("No carrier tracking number is available on this order.");
  }

  return lines.join(" ");
}

function graphqlHasAccessDenied(errors: any[] | undefined): boolean {
  if (!errors?.length) return false;
  return errors.some((e) => {
    const code = String(e?.extensions?.code || "").toUpperCase();
    const msg = String(e?.message || "").toLowerCase();
    return (
      code === "ACCESS_DENIED" ||
      msg.includes("access denied") ||
      msg.includes("read_orders") ||
      msg.includes("unauthorized")
    );
  });
}

function isAccessDeniedError(error: unknown): boolean {
  const chunks: string[] = [];
  if (error instanceof Error) {
    chunks.push(error.name, error.message);
  }
  try {
    chunks.push(JSON.stringify(error));
  } catch {
    chunks.push(String(error));
  }
  // Shopify GraphqlQueryError nests details under body.errors.graphQLErrors
  const anyErr = error as any;
  const nested =
    anyErr?.body?.errors?.graphQLErrors ||
    anyErr?.graphQLErrors ||
    anyErr?.body?.errors ||
    [];
  if (Array.isArray(nested)) {
    for (const item of nested) {
      chunks.push(String(item?.message || ""), String(item?.extensions?.code || ""));
    }
  } else if (nested && typeof nested === "object") {
    chunks.push(JSON.stringify(nested));
  }

  const lower = chunks.join(" ").toLowerCase();
  return (
    lower.includes("access denied") ||
    lower.includes("access_denied") ||
    lower.includes("read_orders") ||
    lower.includes("unauthorized") ||
    lower.includes("not approved to access") ||
    lower.includes("protected customer")
  );
}

async function runOrderQuery(
  admin: { graphql: Function },
  searchQuery: string,
  document: string,
): Promise<{ nodes: ShopifyOrderNode[]; accessDenied: boolean; hardError: boolean }> {
  try {
    const response = await admin.graphql(document, {
      variables: { query: searchQuery },
    });
    const json = await response.json();

    if (graphqlHasAccessDenied(json.errors)) {
      console.error("Order track ACCESS_DENIED:", json.errors);
      return { nodes: [], accessDenied: true, hardError: false };
    }

    if (json.errors?.length) {
      console.error("Order track GraphQL errors:", JSON.stringify(json.errors));
      return { nodes: [], accessDenied: false, hardError: true };
    }

    return {
      nodes: (json.data?.orders?.nodes || []).filter(Boolean),
      accessDenied: false,
      hardError: false,
    };
  } catch (error) {
    console.error("Order track graphql throw:", error);
    if (isAccessDeniedError(error)) {
      return { nodes: [], accessDenied: true, hardError: false };
    }
    return { nodes: [], accessDenied: false, hardError: true };
  }
}

async function queryOrdersByName(
  admin: { graphql: Function },
  name: string,
): Promise<{ orders: ShopifyOrderNode[]; accessDenied: boolean; hardError: boolean }> {
  const searches = [`name:${name}`, `name:#${name}`, `name:"#${name}"`];
  const seen = new Set<string>();
  const nodes: ShopifyOrderNode[] = [];
  let accessDenied = false;
  let hardError = false;

  for (const searchQuery of searches) {
    let result = await runOrderQuery(admin, searchQuery, ORDER_TRACK_QUERY);
    if (result.hardError && !result.accessDenied) {
      result = await runOrderQuery(admin, searchQuery, ORDER_TRACK_QUERY_BASIC);
    }

    if (result.accessDenied) {
      // Scope / protected-customer-data block — stop immediately
      return { orders: [], accessDenied: true, hardError: false };
    }
    if (result.hardError) hardError = true;

    for (const node of result.nodes) {
      if (!node?.name || seen.has(node.name)) continue;
      if (!orderNameMatches(node.name, name)) continue;
      seen.add(node.name);
      nodes.push(node);
    }
    if (nodes.length) break;
  }

  return { orders: nodes, accessDenied, hardError };
}

function isSessionMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  const lower = `${name} ${message}`.toLowerCase();
  return (
    lower.includes("sessionnotfound") ||
    lower.includes("no session") ||
    lower.includes("could not find a session") ||
    lower.includes("session not found") ||
    (lower.includes("offline") && lower.includes("session")) ||
    lower.includes("access denied") ||
    lower.includes("401") ||
    lower.includes("unauthorized")
  );
}

export async function trackOrderByNameAndEmail(
  shop: string,
  orderName: string,
  email: string,
): Promise<OrderTrackResult> {
  const name = normalizeOrderName(orderName) || extractOrderNameFromText(orderName);
  const cleanEmail = email.trim().toLowerCase();
  const shopDomain = normalizeShopDomain(shop);

  if (!name || !cleanEmail) {
    return {
      ok: false,
      reason: "not_found",
      summary:
        "We couldn't verify that order. Please share a valid Order ID (e.g. #1001) and the email used at checkout.",
    };
  }

  if (!shopDomain) {
    return {
      ok: false,
      reason: "api_error",
      summary:
        "We couldn't look up that order right now. Please try again in a moment.",
    };
  }

  try {
    const { admin } = await unauthenticated.admin(shopDomain);
    const { orders, accessDenied, hardError } = await queryOrdersByName(admin, name);

    if (accessDenied) {
      return {
        ok: false,
        reason: "shop_unavailable",
        summary:
          "Order access is blocked. In Partner Dashboard → your app → API access → Protected customer data, enable Orders (and email) for development, save, then reopen the app and try again.",
      };
    }

    if (!orders.length) {
      if (hardError) {
        return {
          ok: false,
          reason: "api_error",
          summary:
            "We couldn't look up that order right now. Please try again in a moment.",
        };
      }
      return {
        ok: false,
        reason: "not_found",
        summary:
          "We couldn't find an order matching that Order ID and email. Please double-check both and try again.",
      };
    }

    const matched = orders.find((o) => {
      const candidates = [
        o.email,
        o.customer?.email,
        o.customer?.defaultEmailAddress?.emailAddress,
      ];
      return candidates.some(
        (c) => (c || "").trim().toLowerCase() === cleanEmail,
      );
    });

    if (!matched) {
      return {
        ok: false,
        reason: "not_found",
        summary:
          "We couldn't find an order matching that Order ID and email. Please double-check both and try again.",
      };
    }

    return { ok: true, summary: buildTrackingSummary(matched) };
  } catch (error) {
    console.error("Order track failed:", error);
    if (isSessionMissingError(error)) {
      return {
        ok: false,
        reason: "shop_unavailable",
        summary:
          "Order access is blocked. In Partner Dashboard → your app → API access → Protected customer data, enable Orders (and email) for development, save, then reopen the app and try again.",
      };
    }
    return {
      ok: false,
      reason: "api_error",
      summary:
        "We couldn't look up that order right now. Please try again in a moment.",
    };
  }
}

export function isOrderTrackingIntent(text: string): boolean {
  const lower = text.toLowerCase();

  // 1. "order ... track" or "track ... order" in any order (e.g. "apna order track krwana hai", "track my order")
  if (
    /\b(track|tracking)\b/i.test(lower) &&
    /\b(order|package|parcel|shipment|delivery|item|cheez|maal|apna)\b/i.test(lower)
  ) {
    return true;
  }

  // 2. "track" with action verbs (e.g. "track krwana", "track karna", "track please", "check tracking")
  if (
    /\b(track|tracking)\b/i.test(lower) &&
    /\b(krwana|karna|karein|karo|check|status|details|please|pls|help)\b/i.test(lower)
  ) {
    return true;
  }

  // 3. Status and location inquiries (e.g. "where is my order", "order status", "kahan hai mera order")
  if (
    /\bwhere\s+is\s+my\s+(order|package|parcel|item|delivery)\b/i.test(lower) ||
    /\b(order|shipment|delivery|package)\s+status\b/i.test(lower) ||
    /\b(kahan\s+hai|kidhar\s+hai|kahan\s+pohancha)\b/i.test(lower) ||
    lower.includes("order tracking") ||
    lower.includes("track my order") ||
    lower.includes("track order") ||
    lower.includes("i want to know about: order tracking")
  ) {
    return true;
  }

  // 4. Any tracking keyword when combined with an Order ID
  if (/\btrack(ing)?\b/i.test(lower) && extractOrderNameFromText(text)) {
    return true;
  }

  return false;
}

export function isCancelActionIntent(text: string): boolean {
  const lower = text.trim().toLowerCase();
  return ["cancel", "cancle", "nevermind", "never mind", "stop", "quit"].includes(lower);
}
