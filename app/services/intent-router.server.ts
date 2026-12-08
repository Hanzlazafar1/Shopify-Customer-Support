import {
  createGroqChatCompletion,
  getGroqApiKey,
  getGroqModel,
  type GroqChatMessage,
  type GroqToolDefinition,
} from "./groq.server";
import {
  extractEmailFromText,
  extractOrderNameFromText,
  isOrderTrackingIntent,
} from "./order-tracking.server";
import { isRefundPolicyInquiry, isRefundReturnIntent } from "./refund-return.server";

export type RoutedIntent =
  | "track_order"
  | "start_return"
  | "cancel_order"
  | "search_products"
  | "store_faq";

export type IntentRouteResult = {
  intent: RoutedIntent;
  orderName: string | null;
  email: string | null;
  query: string;
  tokensUsed: number;
  source: "llm_router" | "fallback";
};

const ROUTER_TOOLS: GroqToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "track_order",
      description:
        "Use when the customer asks about an order's shipping status, delivery progress, tracking number, or provides an order number/email to check an order (in any language, e.g., 'where is my order', 'did 1007 ship', 'mera order khn tak pouncha', 'order number 1006').",
      parameters: {
        type: "object",
        properties: {
          order_name: {
            type: "string",
            description: "Order number/ID if mentioned (e.g. '1006' or '#1006')",
          },
          email: {
            type: "string",
            description: "Customer email if mentioned",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "start_return",
      description:
        "Use ONLY when the customer wants to actually initiate/request a return, refund, or exchange for an order or item (NOT when asking what the return policy is).",
      parameters: {
        type: "object",
        properties: {
          order_name: {
            type: "string",
            description: "Order number/ID if mentioned",
          },
          email: {
            type: "string",
            description: "Customer email if mentioned",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "cancel_order",
      description:
        "Use when the customer wants to cancel an order (e.g., 'cancel my order', 'mujhy order cancel krna hai').",
      parameters: {
        type: "object",
        properties: {
          order_name: {
            type: "string",
            description: "Order number/ID if mentioned",
          },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_products",
      description:
        "Use when the customer is looking for products, prices, stock availability, categories, or buying recommendations (e.g., 'show me snowboards', 'do you sell hoodies under $50').",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "Search keywords or product question",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "store_faq",
      description:
        "Use for store policies (return policy, shipping policy, privacy), delivery timeframes, store name/info, or general store questions.",
      parameters: {
        type: "object",
        properties: {
          topic: {
            type: "string",
            description: "Short topic summary",
          },
        },
        required: ["topic"],
      },
    },
  },
];

function cleanOrderName(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return extractOrderNameFromText(raw) || raw.replace(/^#/, "").trim() || null;
}

function cleanEmail(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return extractEmailFromText(raw) || (raw.includes("@") ? raw.trim().toLowerCase() : null);
}

function fallbackRoute(message: string): IntentRouteResult {
  const orderName = extractOrderNameFromText(message);
  const email = extractEmailFromText(message);

  if (/\b(cancel|cancle)\b.*\b(order|parcel)\b/i.test(message)) {
    return { intent: "cancel_order", orderName, email, query: message, tokensUsed: 0, source: "fallback" };
  }
  if (isRefundReturnIntent(message) && !isRefundPolicyInquiry(message)) {
    return { intent: "start_return", orderName, email, query: message, tokensUsed: 0, source: "fallback" };
  }
  if (isOrderTrackingIntent(message) || orderName) {
    return { intent: "track_order", orderName, email, query: message, tokensUsed: 0, source: "fallback" };
  }
  return { intent: "store_faq", orderName: null, email, query: message, tokensUsed: 0, source: "fallback" };
}

/**
 * Forced LLM Intent Router:
 * Always classifies the user's message into 1 of 5 strict tools using tool_choice: "required".
 * Never chats freely or fabricates data.
 */
export async function routeUserIntent(params: {
  message: string;
  recentHistory?: Array<{ role: "user" | "assistant"; content: string }>;
  pendingAction?: string | null;
  pendingOrderName?: string | null;
}): Promise<IntentRouteResult> {
  const { message, recentHistory = [], pendingAction, pendingOrderName } = params;

  if (!getGroqApiKey()) {
    return fallbackRoute(message);
  }

  const stateHint = pendingAction
    ? `Active flow: ${pendingAction}${pendingOrderName ? ` (order #${pendingOrderName})` : ""}.`
    : "No active flow.";

  const systemPrompt = `You are a strict intent router for a Shopify store support chatbot.
Your ONLY job is to select the single best tool for the customer's latest message.
Rules:
- Understand English, Urdu/Roman Urdu, Spanish, typos, and slang.
- If the customer asks where their order/parcel is, if it shipped, or gives an order ID/email to check an order -> track_order.
- If the customer wants to return/refund an item -> start_return. (If asking about return rules/days -> store_faq.)
- If the customer wants to cancel an order -> cancel_order.
- If the customer asks about products, prices, stock, or recommendations -> search_products.
- For store policies, shipping times, or anything else -> store_faq.
${stateHint}`;

  const messages: GroqChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...recentHistory.slice(-3),
    { role: "user", content: message },
  ];

  try {
    const res = await createGroqChatCompletion({
      messages,
      model: getGroqModel(),
      max_tokens: 100,
      temperature: 0,
      tools: ROUTER_TOOLS,
      tool_choice: "required",
      parallel_tool_calls: false,
    });

    const tc = res.tool_calls[0];
    if (!tc) {
      const fb = fallbackRoute(message);
      return { ...fb, tokensUsed: res.usage.total_tokens };
    }

    const msgOrder = extractOrderNameFromText(message);
    const msgEmail = extractEmailFromText(message);

    const intent = (
      ["track_order", "start_return", "cancel_order", "search_products", "store_faq"].includes(
        tc.name,
      )
        ? tc.name
        : "store_faq"
    ) as RoutedIntent;

    return {
      intent,
      orderName: cleanOrderName(tc.arguments.order_name) || msgOrder,
      email: cleanEmail(tc.arguments.email) || msgEmail,
      query:
        typeof tc.arguments.query === "string" && tc.arguments.query.trim()
          ? tc.arguments.query.trim()
          : message,
      tokensUsed: res.usage.total_tokens,
      source: "llm_router",
    };
  } catch (err) {
    console.warn(
      "[Intent Router] Falling back to deterministic router:",
      err instanceof Error ? err.message : err,
    );
    return fallbackRoute(message);
  }
}
