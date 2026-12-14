import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { data } from "react-router";
import db from "../db.server";
import {
  getShopSubscription,
  isSubscriptionUsable,
} from "../services/billing.server";
import { getAnthropicApiKey } from "../services/anthropic.server";
import { getGroqApiKey } from "../services/groq.server";
import {
  extractEmailFromText,
  extractOrderNameFromText,
  isCancelActionIntent,
  isOrderTrackingIntent,
  normalizeShopDomain,
  trackOrderByNameAndEmail,
} from "../services/order-tracking.server";
import { handleRefundReturnFlow } from "../services/refund-flow.server";
import {
  isRefundPolicyInquiry,
  isRefundReturnIntent,
} from "../services/refund-return.server";
import {
  handleProductLookupFlow,
  type ProductCard,
} from "../services/product-lookup.server";
import { handleQuickConversationRules } from "../services/quick-rules.server";
import {
  findRememberedCredentialsFromHistory,
  getRememberedCredentials,
  persistRememberedCredentials,
} from "../services/session-memory.server";
import {
  getStoreCatalogProfile,
  isBroadCatalogIntent,
} from "../services/store-context.server";

const DISABLED_FEATURES = {
  allowOrderTracking: false,
  allowRefundRequests: false,
  allowProductLookup: false,
  allowShippingEstimates: false,
  allowStorePolicies: false,
};

async function shopHasBillingAccess(shop: string) {
  const sub = await getShopSubscription(shop);
  return isSubscriptionUsable(sub);
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const DEFAULT_FEATURES = {
  allowOrderTracking: true,
  allowRefundRequests: true,
  allowProductLookup: true,
  allowShippingEstimates: true,
  allowStorePolicies: true,
};

function shopFromRequest(request: Request, bodyShop?: string) {
  const url = new URL(request.url);
  const raw = (url.searchParams.get("shop") || bodyShop || "").trim();
  return normalizeShopDomain(raw) || raw;
}

const DEFAULT_WIDGET = {
  themeMode: "store" as "store" | "custom",
  primaryColor: "#008060",
  position: "right" as "left" | "right",
  greeting: "Hi! How can we help?",
  agentName: "AI Assistant",
};

async function loadWidgetConfig(shop: string) {
  const settings = await db.appSettings.findUnique({
    where: { shop },
    select: {
      aiAgentName: true,
      widgetThemeMode: true,
      widgetPrimaryColor: true,
      widgetPosition: true,
      widgetGreeting: true,
    },
  });
  if (!settings) return DEFAULT_WIDGET;
  return {
    themeMode:
      settings.widgetThemeMode === "custom" ? ("custom" as const) : ("store" as const),
    primaryColor: settings.widgetPrimaryColor || DEFAULT_WIDGET.primaryColor,
    position: settings.widgetPosition === "left" ? ("left" as const) : ("right" as const),
    greeting: settings.widgetGreeting || DEFAULT_WIDGET.greeting,
    agentName: settings.aiAgentName || DEFAULT_WIDGET.agentName,
  };
}

async function loadFeatures(shop: string) {
  const settings = await db.appSettings.findUnique({
    where: { shop },
    select: {
      allowOrderTracking: true,
      allowRefundRequests: true,
      allowProductLookup: true,
      allowShippingEstimates: true,
      allowStorePolicies: true,
    },
  });
  return settings ? featuresFromSettings(settings) : DEFAULT_FEATURES;
}

const PENDING_ORDER_TRACKING = "order_tracking";

function featuresFromSettings(settings: {
  allowOrderTracking: boolean;
  allowRefundRequests: boolean;
  allowProductLookup: boolean;
  allowShippingEstimates: boolean;
  allowStorePolicies: boolean;
}) {
  return {
    allowOrderTracking: settings.allowOrderTracking,
    allowRefundRequests: settings.allowRefundRequests,
    allowProductLookup: settings.allowProductLookup,
    allowShippingEstimates: settings.allowShippingEstimates,
    allowStorePolicies: settings.allowStorePolicies,
  };
}

function buildFeatureRules(settings: {
  aiAgentName: string;
  allowOrderTracking: boolean;
  allowRefundRequests: boolean;
  allowProductLookup: boolean;
  allowShippingEstimates: boolean;
  allowStorePolicies: boolean;
}) {
  const enabled: string[] = [];
  const disabled: string[] = [];
  const map: [boolean, string][] = [
    [settings.allowOrderTracking, "order tracking / status"],
    [settings.allowRefundRequests, "returns & refunds"],
    [settings.allowProductLookup, "product info / availability"],
    [settings.allowShippingEstimates, "shipping & delivery estimates"],
    [settings.allowStorePolicies, "store policies (shipping / return / privacy FAQ)"],
  ];
  for (const [on, label] of map) {
    (on ? enabled : disabled).push(label);
  }
  return `
Enabled support topics: ${enabled.length ? enabled.join("; ") : "none"}.
Disabled support topics (do NOT help with these; politely say they are unavailable): ${disabled.length ? disabled.join("; ") : "none"}.
Your name is ${settings.aiAgentName} (already shown in the chat header).
Do NOT prefix replies with your name (e.g. never write "[${settings.aiAgentName}]:" or "AI Assistant:").
Introduce yourself only once if this is clearly the first message; never re-introduce on later replies.
For order tracking: never invent tracking data, dates, or carriers. Ask for Order ID and checkout email; the system validates via Shopify before answering. If the customer only sends an email/order id mid-tracking, do not fabricate status.
For returns/refunds: the system validates Order ID + email, Paid status, and the merchant return window before creating a return request. Never invent refund approval or money-back confirmation.
For product and store info: answer customer questions accurately using the verified store and catalog context in the prompt. If recommending items, use the real items from the store context. Never invent prices, stock, or policies that are not in the store context.`;
}

async function clearPendingAction(conversationId: string) {
  // Preserve remembered credentials while clearing transient flow
  const conv = await db.chatConversation.findUnique({
    where: { id: conversationId },
    select: { pendingPayload: true },
  });
  const mem = getRememberedCredentials(conv?.pendingPayload);
  const preservedPayload = mem.orderName || mem.email ? JSON.stringify({ _rememberedOrder: mem.orderName, _rememberedEmail: mem.email }) : null;

  await db.chatConversation.update({
    where: { id: conversationId },
    data: { pendingAction: null, pendingOrderName: null, pendingPayload: preservedPayload },
  });
}

/** Keep flow open on failed lookup so customer can retry email/order id */
async function keepOrderTrackingPending(conversationId: string, orderName: string | null) {
  const conv = await db.chatConversation.findUnique({
    where: { id: conversationId },
    select: { pendingPayload: true },
  });
  const mem = getRememberedCredentials(conv?.pendingPayload);
  const preservedPayload = mem.email ? JSON.stringify({ _rememberedOrder: orderName || mem.orderName, _rememberedEmail: mem.email }) : null;

  await db.chatConversation.update({
    where: { id: conversationId },
    data: {
      pendingAction: PENDING_ORDER_TRACKING,
      pendingOrderName: orderName,
      pendingPayload: preservedPayload,
    },
  });
}

async function replyFromTrackResult(params: {
  conversationId: string;
  orderName: string;
  result: Awaited<ReturnType<typeof trackOrderByNameAndEmail>>;
  email?: string;
}): Promise<string> {
  const { conversationId, orderName, result, email } = params;

  if (result.ok) {
    if (email) {
      await persistRememberedCredentials(conversationId, { orderName, email });
    }
    await clearPendingAction(conversationId);
    return result.summary;
  }

  // not_found / api_error → stay in flow so next message retries (do NOT fall through to Claude)
  await keepOrderTrackingPending(conversationId, orderName);

  if (result.reason === "not_found") {
    return `${result.summary} Please send the correct checkout email for Order #${orderName}, or type cancel.`;
  }

  return `${result.summary} You can try again with the same Order #${orderName}, or type cancel.`;
}

function isBareOrderIdMessage(text: string): boolean {
  return /^#?\d{3,8}$/.test(text.trim());
}

function isAffirmativeSameOrder(text: string): boolean {
  return /^(yes|yeah|yep|yup|same|that\s*one|check\s*(it|that)|ok|okay)$/i.test(
    text.trim(),
  );
}

function isTopicSwitchFromTracking(text: string): boolean {
  if (extractOrderNameFromText(text) || extractEmailFromText(text)) return false;
  if (isAffirmativeSameOrder(text)) return false;
  if (isOrderTrackingIntent(text)) return false;
  if (isRefundReturnIntent(text)) return true;
  if (
    /\b(product|products|sell|snowboard|hoodie|shirt|price|cost|buy|show\s+me|recommend|suggest|available|stock|catalog|collection|policy|policies|shipping|delivery\s+time|return\s+policy|faq)\b/i.test(
      text,
    )
  ) {
    return true;
  }
  if (/^(hi|hello|hey|salam|bye|goodbye|thanks|thank\s+you)\b/i.test(text.trim())) {
    return true;
  }
  return false;
}

/**
 * 2-step Order Tracking: Order ID → email → Shopify validate + track.
 * Returns reply string if handled; null to fall through to sim/AI.
 */
async function handleOrderTrackingFlow(params: {
  shop: string;
  conversation: {
    id: string;
    pendingAction: string | null;
    pendingOrderName: string | null;
    pendingPayload?: string | null;
  };
  settings: { aiAgentName: string; allowOrderTracking: boolean };
  message: string;
}): Promise<string | null> {
  const { shop, conversation, settings, message } = params;

  // Another action owns this conversation
  if (
    conversation.pendingAction &&
    conversation.pendingAction !== PENDING_ORDER_TRACKING
  ) {
    return null;
  }

  if (!settings.allowOrderTracking) {
    if (conversation.pendingAction === PENDING_ORDER_TRACKING || isOrderTrackingIntent(message)) {
      await clearPendingAction(conversation.id);
      return `Order tracking is currently unavailable. Please contact the store for help.`;
    }
    return null;
  }

  // Cancel mid-flow
  if (conversation.pendingAction === PENDING_ORDER_TRACKING && isCancelActionIntent(message)) {
    await clearPendingAction(conversation.id);
    return `Okay, I cancelled order tracking. How else can I help?`;
  }

  // Continue pending flow
  if (conversation.pendingAction === PENDING_ORDER_TRACKING) {
    if (isTopicSwitchFromTracking(message)) {
      await clearPendingAction(conversation.id);
      return null;
    }

    const orderFromMsg = extractOrderNameFromText(message);
    const emailFromMsg = extractEmailFromText(message);
    const mem = getRememberedCredentials(conversation.pendingPayload);

    // Still need order id
    if (!conversation.pendingOrderName) {
      if (!orderFromMsg && !emailFromMsg && isAffirmativeSameOrder(message) && mem.orderName && mem.email) {
        const result = await trackOrderByNameAndEmail(shop, mem.orderName, mem.email);
        return replyFromTrackResult({
          conversationId: conversation.id,
          orderName: mem.orderName,
          result,
          email: mem.email,
        });
      }
      if (orderFromMsg && emailFromMsg) {
        const result = await trackOrderByNameAndEmail(shop, orderFromMsg, emailFromMsg);
        return replyFromTrackResult({
          conversationId: conversation.id,
          orderName: orderFromMsg,
          result,
          email: emailFromMsg,
        });
      }
      if (orderFromMsg) {
        if (mem.email) {
          const result = await trackOrderByNameAndEmail(shop, orderFromMsg, mem.email);
          return replyFromTrackResult({
            conversationId: conversation.id,
            orderName: orderFromMsg,
            result,
            email: mem.email,
          });
        }
        await keepOrderTrackingPending(conversation.id, orderFromMsg);
        return `Got Order #${orderFromMsg}. For security, please share the email address used at checkout.`;
      }
      if (emailFromMsg) {
        return `Thanks. Please also share your Order ID (e.g. #1001) so I can look it up.`;
      }
      return `Please enter your Order ID (e.g. #1001). You can type cancel to stop.`;
    }

    // Have order id — need email (or both again)
    // Never let digits inside an email override the stored order id
    const orderName = orderFromMsg || conversation.pendingOrderName;
    if (orderFromMsg && orderFromMsg !== conversation.pendingOrderName) {
      await keepOrderTrackingPending(conversation.id, orderFromMsg);
    }

    const email = emailFromMsg || (orderFromMsg ? mem.email : undefined);
    if (!email) {
      if (orderFromMsg) {
        return `Updated to Order #${orderFromMsg}. Now please share the checkout email.`;
      }
      return `Please share the email used at checkout for Order #${orderName}. Type cancel to stop.`;
    }

    const result = await trackOrderByNameAndEmail(shop, orderName, email);
    return replyFromTrackResult({
      conversationId: conversation.id,
      orderName,
      result,
      email,
    });
  }

  // Start new tracking flow OR intercept bare Order ID (#1007 / 1007) when tracking history exists
  const mem = getRememberedCredentials(conversation.pendingPayload);
  const historyMem =
    !mem.orderName || !mem.email
      ? await findRememberedCredentialsFromHistory(conversation.id)
      : {};
  const hasTrackingContext = Boolean(
    mem.orderName || mem.email || historyMem.orderName || historyMem.email,
  );

  if (isOrderTrackingIntent(message) || (isBareOrderIdMessage(message) && hasTrackingContext)) {
    const orderFromMsg = extractOrderNameFromText(message);
    const emailFromMsg = extractEmailFromText(message);
    const rememberedOrder = mem.orderName || historyMem.orderName;
    const rememberedEmail = mem.email || historyMem.email;

    if (orderFromMsg && emailFromMsg) {
      await keepOrderTrackingPending(conversation.id, orderFromMsg);
      const result = await trackOrderByNameAndEmail(shop, orderFromMsg, emailFromMsg);
      return replyFromTrackResult({
        conversationId: conversation.id,
        orderName: orderFromMsg,
        result,
        email: emailFromMsg,
      });
    }

    if (orderFromMsg) {
      if (rememberedEmail) {
        await keepOrderTrackingPending(conversation.id, orderFromMsg);
        const result = await trackOrderByNameAndEmail(shop, orderFromMsg, rememberedEmail);
        return replyFromTrackResult({
          conversationId: conversation.id,
          orderName: orderFromMsg,
          result,
          email: rememberedEmail,
        });
      }
      await keepOrderTrackingPending(conversation.id, orderFromMsg);
      return `Got Order #${orderFromMsg}. For security, please share the email address used at checkout.`;
    }

    if (rememberedOrder) {
      await keepOrderTrackingPending(conversation.id, null);
      return `Would you like to check Order #${rememberedOrder} again, or enter a different Order ID?`;
    }

    await keepOrderTrackingPending(conversation.id, null);
    return `I can help track your order. Please enter your Order ID (e.g. #1001).`;
  }

  return null;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  const shop = shopFromRequest(request);
  if (!shop) {
    return data({ error: "Missing required fields" }, { status: 400, headers: corsHeaders });
  }
  const hasAccess = await shopHasBillingAccess(shop);
  const features = hasAccess ? await loadFeatures(shop) : DISABLED_FEATURES;
  const widget = await loadWidgetConfig(shop);
  return data(
    { features, widget, billingRequired: !hasAccess },
    { status: 200, headers: { ...corsHeaders, "Cache-Control": "private, max-age=15" } },
  );
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (request.method !== "POST") {
    return data({ error: "Method not allowed" }, { status: 405, headers: corsHeaders });
  }

  try {
    const body = await request.json();
    const { message, conversationId, action: clientAction } = body;
    const shop = shopFromRequest(request, body.shop);

    if (!shop) {
      return data({ error: "Missing required fields" }, { status: 400, headers: corsHeaders });
    }

    if (clientAction === "get_features") {
      const hasAccess = await shopHasBillingAccess(shop);
      const features = hasAccess ? await loadFeatures(shop) : DISABLED_FEATURES;
      const widget = await loadWidgetConfig(shop);
      return data(
        { features, widget, billingRequired: !hasAccess },
        { status: 200, headers: corsHeaders },
      );
    }

    const hasBillingAccess = await shopHasBillingAccess(shop);
    if (!hasBillingAccess) {
      return data(
        {
          error: "billing_required",
          response:
            "This store has not activated an AI Customer Agent plan yet. Please ask the store owner to subscribe from the app admin.",
          billingRequired: true,
          features: DISABLED_FEATURES,
        },
        { status: 402, headers: corsHeaders },
      );
    }

    let settings = await db.appSettings.findUnique({
      where: { shop },
    });

    if (!settings) {
      settings = await db.appSettings.create({
        data: { shop },
      });
    }

    let conversation;
    if (conversationId) {
      conversation = await db.chatConversation.findUnique({
        where: { id: conversationId },
      });
    }

    if (conversationId && (message === undefined || message === null || message.trim() === "")) {
      if (conversation) {
        const history = await db.chatMessage.findMany({
          where: { conversationId: conversation.id },
          orderBy: { createdAt: "asc" },
        });
        return data(
          {
            response: null,
            history: history.map((m) => ({ sender: m.sender, text: m.text })),
            conversationId: conversation.id,
            features: featuresFromSettings(settings),
          },
          { status: 200, headers: corsHeaders },
        );
      }
      return data(
        { response: null, history: [], conversationId: null, features: featuresFromSettings(settings) },
        { status: 200, headers: corsHeaders },
      );
    }

    if (!conversation) {
      conversation = await db.chatConversation.create({
        data: {
          shop,
          status: "active",
        },
      });
    }

    if (!message || message.trim() === "") {
      return data(
        { response: "Hello!", conversationId: conversation.id, features: featuresFromSettings(settings) },
        { status: 200, headers: corsHeaders },
      );
    }

    await db.chatMessage.create({
      data: {
        conversationId: conversation.id,
        sender: "customer",
        text: message,
      },
    });

    // Refresh conversation for pending fields after possible earlier updates
    conversation = (await db.chatConversation.findUnique({
      where: { id: conversation.id },
    }))!;

    let finalBotResponse = "";
    let productCards: ProductCard[] = [];

    // 1) Actions first: refund/return → order tracking → product lookup
    const refundReply = await handleRefundReturnFlow({
      shop,
      conversation: {
        id: conversation.id,
        pendingAction: conversation.pendingAction,
        pendingOrderName: conversation.pendingOrderName,
        pendingPayload: conversation.pendingPayload,
      },
      settings: {
        allowRefundRequests: settings.allowRefundRequests,
        returnWindowDays: settings.returnWindowDays ?? 30,
      },
      message,
    });

    // Re-read pending after each action that may have updated it
    conversation = (await db.chatConversation.findUnique({
      where: { id: conversation.id },
    }))!;

    const trackingReply =
      refundReply == null
        ? await handleOrderTrackingFlow({
          shop,
          conversation,
          settings,
          message,
        })
        : null;

    conversation = (await db.chatConversation.findUnique({
      where: { id: conversation.id },
    }))!;

    const productReply =
      refundReply == null && trackingReply == null
        ? await handleProductLookupFlow({
          shop,
          conversation,
          settings: { allowProductLookup: settings.allowProductLookup },
          message,
        })
        : null;

    const actionReply =
      refundReply ?? trackingReply ?? productReply?.text ?? null;

    if (productReply?.products?.length) {
      productCards = productReply.products;
    }

    if (actionReply) {
      finalBotResponse = actionReply;
    } else {
      // 2) Fast Zero-Cost Rules: Greetings, Gratitude, Farewells, Help, and Bot Identity
      const quickRule = handleQuickConversationRules(message, {
        aiAgentName: settings.aiAgentName,
        allowOrderTracking: settings.allowOrderTracking,
        allowRefundRequests: settings.allowRefundRequests,
        allowProductLookup: settings.allowProductLookup,
      });

      // Check for broad catalog inquiries ("what do you sell?", "what products do you have?")
      const catalogProfile = await getStoreCatalogProfile(shop);
      const isCatalogOverviewQuery = isBroadCatalogIntent(message);

      if (quickRule.handled && quickRule.reply) {
        console.log(`⚡ [LOCAL RULE ENGINE] Intercepted "${message}" -> 0 Tokens Used!`);
        finalBotResponse = quickRule.reply;
      } else if (
        !getGroqApiKey() &&
        (!getAnthropicApiKey() || getAnthropicApiKey().includes("change-this-later"))
      ) {
        const lower = message.toLowerCase();

        if (lower.includes("refund") || lower.includes("return")) {
          // Should rarely hit — refund flow usually owns this intent
          finalBotResponse = settings.allowRefundRequests
            ? `I can help with a return/refund. Please share your Order ID (e.g. #1001). Policy: ${settings.returnWindowDays ?? 30} days from order date, and the order must be Paid.`
            : "Returns and refunds are currently unavailable in chat. Please contact the store directly.";
        } else if (
          lower.includes("shipping") ||
          lower.includes("delivery") ||
          lower.includes("deliver") ||
          lower.includes("estimate")
        ) {
          if (!settings.allowShippingEstimates) {
            finalBotResponse =
              "Shipping and delivery estimates are currently unavailable in chat.";
          } else {
            finalBotResponse =
              "Delivery timeframes depend on your destination and the shipping method selected at checkout. Please check our store shipping policy or share your location for more details.";
          }
        } else if (
          lower.includes("policy") ||
          lower.includes("policies") ||
          lower.includes("privacy") ||
          lower.includes("faq")
        ) {
          if (!settings.allowStorePolicies) {
            finalBotResponse =
              "Store policy FAQs are currently unavailable in chat.";
          } else {
            finalBotResponse =
              "I can help with shipping, return, or privacy policy questions. Which policy would you like to know about?";
          }
        } else {
          finalBotResponse = `I received your message about "${message}". How else can I help?`;
        }
      } else {
        try {
          const { assertAiBudget, recordAiTokens } =
            await import("../services/ai-usage.server");
          await assertAiBudget(shop);

          // Vector RAG: Search store embeddings for semantic context
          const { searchStoreKnowledge, formatRagContextBlock, indexStoreKnowledge } = await import(
            "../services/store-rag.server"
          );

          // Auto-index store knowledge on-the-fly if empty so RAG has real store vectors immediately
          const existingVectorsCount = await db.storeEmbedding.count({ where: { shop } });
          if (existingVectorsCount === 0) {
            console.log(`[RAG Auto-Index] Initializing store vectors on-the-fly for ${shop}...`);
            await indexStoreKnowledge(shop);
          }

          const ragResults = await searchStoreKnowledge(shop, message, 4);
          const ragContextBlock = formatRagContextBlock(ragResults);

          // If RAG found high-relevance product matches, attach product cards ONLY for shopping/product queries
          // (never attach product buy cards when customer is asking about returns, policies, shipping, or tracking)
          const isSupportOrPolicyQuery =
            isRefundPolicyInquiry(message) ||
            isRefundReturnIntent(message) ||
            isOrderTrackingIntent(message) ||
            /\b(return|refund|exchange|track|status|policy|policies|shipping|delivery|faq|terms)\b/i.test(message);

          if (!productCards.length && !isSupportOrPolicyQuery) {
            const isRecommendationIntent = /\b(suggest|recommend|what\s+should\s+i\s+buy|what\s+to\s+buy|buy|best\s+seller|popular|khareed|khareedun|lena|lenay)\b/i.test(message);
            const cardThreshold = isRecommendationIntent ? 0.25 : 0.40;

            const matchedProducts = ragResults
              .filter((r) => r.docType === "product" && r.score >= cardThreshold && r.metadata?.url)
              .slice(0, 3)
              .map((r) => ({
                id: r.externalId,
                title: r.title,
                handle: r.metadata.handle || "",
                url: r.metadata.url,
                price: r.metadata.price || null,
                image: r.metadata.imageUrl || null,
                available: true,
              }));

            if (matchedProducts.length) {
              productCards = matchedProducts;
            }
          }

          const officialStoreName = catalogProfile?.shopName || shop.replace(/\.myshopify\.com$/, "");
          const storeContextBlock = catalogProfile?.summaryText
            ? `\n\n${catalogProfile.summaryText}\n- Official Store Name: ${officialStoreName}`
            : `\n\nSTORE OVERVIEW & IDENTITY:\n- Official Store Name: ${officialStoreName}\n- Store Domain: ${shop}`;

          const systemInstructions = `[CRITICAL RULE - STRICT LANGUAGE MATCHING]:
Always reply in the EXACT SAME LANGUAGE and script used by the customer in their message.
- If the customer asks in Spanish, your entire response MUST be in fluent Spanish.
- If the customer asks in Roman Urdu or Urdu (e.g. "kitne din lagte hain", "kya policy hai"), your entire response MUST be in Roman Urdu / Urdu.
- If the customer asks in French, German, Arabic, etc., your entire response MUST be in that language.
- NEVER answer in English if the customer asked in another language, even though the store context and instructions are in English.

STRICT ANTI-HALLUCINATION RULES:
1. NEVER invent, assume, or fabricate store details, product names, prices, or policies.
2. If a customer asks for a product, category, or information that is NOT present in the verified store context, you MUST politely state that our store does not carry it or that you do not have that information.
3. If the customer asks for the store name, use ONLY the official store name (${officialStoreName}).
4. NEVER invent or copy an order's date, fulfillment status, payment status, or tracking number from earlier messages in the chat history. Always call track_order.
5. If the user asks about an order in any language, slang, or with typos (e.g., 'did 1007 ship?', 'mera parcel kahan hai?'), call track_order.

${settings.systemPrompt}
${buildFeatureRules(settings)}${storeContextBlock}${ragContextBlock}
Keep responses concise, professional, and limited to a maximum of 3 sentences. 
CRITICAL: Introduce yourself and say your name ONLY once at the very beginning of the conversation. Do NOT repeat introductions or your name in subsequent messages.`;

          const previousMessages = await db.chatMessage.findMany({
            where: { conversationId: conversation.id },
            orderBy: { createdAt: "desc" },
            take: 6,
          });
          previousMessages.reverse();

          const formattedMessages = previousMessages.map((msg) => ({
            role: msg.sender === "customer" ? ("user" as const) : ("assistant" as const),
            content:
              msg.sender === "ai"
                ? msg.text.replace(/^\[[^\]]+\]:\s*/, "")
                : msg.text,
          }));

          // 3) Forced LLM Intent Router (tool_choice: "required")
          const { routeUserIntent } = await import("../services/intent-router.server");
          const route = await routeUserIntent({
            message,
            recentHistory: formattedMessages.slice(0, -1).slice(-3),
            pendingAction: conversation.pendingAction,
            pendingOrderName: conversation.pendingOrderName,
          });
          console.log(
            `🧭 [INTENT ROUTER:${route.source}] "${message}" -> ${route.intent}` +
              (route.orderName ? ` order=${route.orderName}` : "") +
              (route.email ? ` email=${route.email}` : ""),
          );

          let totalTokens = route.tokensUsed;

          if (route.intent === "track_order") {
            if (!settings.allowOrderTracking) {
              finalBotResponse =
                "Order tracking is currently unavailable. Please contact the store for help.";
            } else {
              const mem = getRememberedCredentials(conversation.pendingPayload);
              const orderName = route.orderName;
              const email = route.email || mem.email;

              if (orderName && email) {
                await keepOrderTrackingPending(conversation.id, orderName);
                const result = await trackOrderByNameAndEmail(shop, orderName, email);
                finalBotResponse = await replyFromTrackResult({
                  conversationId: conversation.id,
                  orderName,
                  result,
                  email,
                });
              } else if (orderName) {
                await keepOrderTrackingPending(conversation.id, orderName);
                finalBotResponse = `Got Order #${orderName}. For security, please share the email address used at checkout.`;
              } else if (mem.orderName) {
                await keepOrderTrackingPending(conversation.id, null);
                finalBotResponse = `Would you like to check Order #${mem.orderName} again, or enter a different Order ID?`;
              } else {
                await keepOrderTrackingPending(conversation.id, null);
                finalBotResponse = `I can help track your order. Please enter your Order ID (e.g. #1001).`;
              }
            }
          } else if (route.intent === "start_return") {
            if (!settings.allowRefundRequests) {
              finalBotResponse =
                "Returns and refunds are currently unavailable in chat. Please contact the store for help.";
            } else {
              const synthetic = [
                "return order",
                route.orderName ? `#${route.orderName}` : "",
                route.email || "",
              ]
                .filter(Boolean)
                .join(" ");
              const reply = await handleRefundReturnFlow({
                shop,
                conversation: {
                  id: conversation.id,
                  pendingAction: conversation.pendingAction,
                  pendingOrderName: conversation.pendingOrderName,
                  pendingPayload: conversation.pendingPayload,
                },
                settings: {
                  allowRefundRequests: settings.allowRefundRequests,
                  returnWindowDays: settings.returnWindowDays ?? 30,
                },
                message: synthetic,
              });
              finalBotResponse =
                reply ||
                "I can help with your return. Please share your Order ID (e.g. #1001).";
            }
          } else {
            // search_products, cancel_order, or store_faq → Local Vector RAG + Qwen answer
            if (route.intent === "search_products" && settings.allowProductLookup && !productCards.length) {
              const lookup = await handleProductLookupFlow({
                shop,
                conversation,
                settings: { allowProductLookup: true },
                message: route.query || message,
              });
              if (lookup?.products?.length) {
                productCards = lookup.products;
              }
            }

            const { createGroqChatCompletion, getGroqModel } = await import(
              "../services/groq.server"
            );
            const chosenModel = getGroqModel();
            console.log(`⚡ [GROQ LLM] Answering (${route.intent}) with "${chosenModel}"`);

            const groqMessages = [
              { role: "system" as const, content: systemInstructions },
              ...formattedMessages,
            ];

            const groqResponse = await createGroqChatCompletion({
              messages: groqMessages,
              model: chosenModel,
              max_tokens: 250,
              temperature: 0.4,
            });
            totalTokens += groqResponse.usage.total_tokens;

            finalBotResponse =
              groqResponse.text ||
              "I am processing your request but could not format the text. Please try again.";
          }

          await recordAiTokens(shop, totalTokens);
        } catch (aiErr: any) {
          if (aiErr?.name === "AiQuotaError") {
            finalBotResponse =
              "AI chat is temporarily unavailable — this store’s plan AI limit was reached. Please try again next month or ask the store to upgrade.";
          } else {
            throw aiErr;
          }
        }
      }
    }

    await db.chatMessage.create({
      data: {
        conversationId: conversation.id,
        sender: "ai",
        text: finalBotResponse,
      },
    });

    return data(
      {
        response: finalBotResponse,
        history: [],
        conversationId: conversation.id,
        products: productCards,
      },
      { status: 200, headers: corsHeaders },
    );
  } catch (error: any) {
    console.error("⛔ Database or AI Pipeline Crash:", error);
    return data(
      { error: "Internal server data layer fault", details: error.message },
      { status: 500, headers: corsHeaders },
    );
  }
};
