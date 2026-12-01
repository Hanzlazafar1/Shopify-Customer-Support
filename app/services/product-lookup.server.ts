import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import {
  isCancelActionIntent,
  normalizeShopDomain,
} from "./order-tracking.server";

export const PENDING_PRODUCT_LOOKUP = "product_lookup";

export type ProductCard = {
  id: string;
  title: string;
  handle: string;
  url: string;
  price: string | null;
  image: string | null;
  available: boolean;
};

export type ProductSearchResult =
  | { ok: true; products: ProductCard[]; summary: string }
  | {
    ok: false;
    reason: "not_found" | "shop_unavailable" | "api_error" | "empty_query";
    summary: string;
    products: ProductCard[];
  };

const PRODUCT_SEARCH_QUERY = `#graphql
  query ProductChatSearch($query: String!, $first: Int!) {
    products(first: $first, query: $query, sortKey: RELEVANCE) {
      nodes {
        id
        title
        handle
        status
        productType
        tags
        onlineStoreUrl
        totalInventory
        featuredImage {
          url
          altText
        }
        priceRangeV2 {
          minVariantPrice {
            amount
            currencyCode
          }
        }
      }
    }
  }
`;

const PRODUCT_SEARCH_QUERY_BASIC = `#graphql
  query ProductChatSearchBasic($query: String!, $first: Int!) {
    products(first: $first, query: $query) {
      nodes {
        id
        title
        handle
        status
        productType
        tags
        onlineStoreUrl
        featuredImage {
          url
        }
        priceRangeV2 {
          minVariantPrice {
            amount
            currencyCode
          }
        }
      }
    }
  }
`;

const PRODUCT_CATALOG_SAMPLE = `#graphql
  query ProductCatalogSample($first: Int!) {
    products(first: $first, query: "status:active", sortKey: TITLE) {
      nodes {
        id
        title
        handle
        status
        productType
        tags
        onlineStoreUrl
        totalInventory
        featuredImage {
          url
        }
        priceRangeV2 {
          minVariantPrice {
            amount
            currencyCode
          }
        }
      }
    }
  }
`;

const COLLECTIONS_QUERY = `#graphql
  query ProductChatCollections($first: Int!) {
    collections(first: $first, sortKey: TITLE) {
      nodes {
        title
        handle
        productsCount {
          count
        }
      }
    }
  }
`;

type GqlProduct = {
  id: string;
  title: string;
  handle: string;
  status?: string | null;
  productType?: string | null;
  tags?: string[] | null;
  onlineStoreUrl?: string | null;
  totalInventory?: number | null;
  featuredImage?: { url?: string | null; altText?: string | null } | null;
  priceRangeV2?: {
    minVariantPrice?: { amount?: string | null; currencyCode?: string | null } | null;
  } | null;
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "do",
  "does",
  "did",
  "you",
  "your",
  "me",
  "my",
  "i",
  "we",
  "there",
  "here",
  "any",
  "some",
  "have",
  "has",
  "got",
  "get",
  "can",
  "could",
  "would",
  "please",
  "tell",
  "show",
  "find",
  "look",
  "looking",
  "search",
  "about",
  "for",
  "of",
  "in",
  "on",
  "to",
  "and",
  "or",
  "what",
  "which",
  "who",
  "how",
  "where",
  "when",
  "major",
  "main",
  "available",
  "availability",
  "stock",
  "sell",
  "selling",
  "offer",
  "offering",
  "store",
  "shop",
  "product",
  "products",
  "item",
  "items",
  "info",
  "information",
  "query",
  "want",
  "know",
  "like",
  "need",
  "something",
  "type",
  "types",
  "kind",
  "kinds",
  "sort",
  "variety",
  "category",
  "categories",
  "collection",
  "collections",
  "stuff",
  "things",
  "thing",
  "carry",
  "buy",
  "give",
]);

/** Normalizes chat abbreviations, shorthand, and common e-commerce typos */
export function normalizeQuerySlang(text: string): string {
  let t = text.toLowerCase().trim();
  // Chat slang & abbreviations
  t = t.replace(/\bu\b/g, "you");
  t = t.replace(/\bur\b/g, "your");
  t = t.replace(/\bwat\b|\bwht\b/g, "what");
  t = t.replace(/\br\b/g, "are");
  t = t.replace(/\bplz\b|\bpls\b/g, "please");
  t = t.replace(/\bya\b/g, "you");
  t = t.replace(/\bppl\b/g, "people");
  t = t.replace(/\bshud\b|\bshld\b/g, "should");
  t = t.replace(/\bwud\b|\bwld\b/g, "would");

  // Common product & category typos
  t = t.replace(/\bprodcts?\b/g, "products");
  t = t.replace(/\bproduc?ts?\b/g, "products");
  t = t.replace(/\bprducts?\b/g, "products");
  t = t.replace(/\bprodcut\b/g, "product");
  t = t.replace(/\bprodcuts\b/g, "products");
  t = t.replace(/\bcatgory\b|\bcatgories\b/g, "category");
  t = t.replace(/\bcolletion\b|\bcolletions\b/g, "collection");
  t = t.replace(/\bavialable\b|\bavailble\b/g, "available");
  return t;
}

/** Lightweight synonym expansion for common shopper words */
const SYNONYMS: Record<string, string[]> = {
  clothes: ["apparel", "clothing", "shirt", "jacket", "hoodie", "tee", "wear"],
  clothing: ["apparel", "clothes", "shirt", "jacket"],
  apparel: ["clothing", "clothes"],
  shoes: ["shoe", "sneaker", "boot", "footwear"],
  shoe: ["shoes", "sneaker", "boot"],
};

function formatMoney(amount: string | null | undefined, currency: string | null | undefined) {
  if (amount == null || amount === "") return null;
  const n = Number(amount);
  if (Number.isNaN(n)) return `${currency || ""} ${amount}`.trim();
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency || "USD",
    }).format(n);
  } catch {
    return `${currency || "USD"} ${n.toFixed(2)}`;
  }
}

function productUrl(shopDomain: string, product: GqlProduct) {
  if (product.onlineStoreUrl) return product.onlineStoreUrl;
  return `https://${shopDomain}/products/${product.handle}`;
}

function toCard(shopDomain: string, p: GqlProduct): ProductCard {
  const price = formatMoney(
    p.priceRangeV2?.minVariantPrice?.amount,
    p.priceRangeV2?.minVariantPrice?.currencyCode,
  );
  return {
    id: p.id,
    title: p.title,
    handle: p.handle,
    url: productUrl(shopDomain, p),
    price,
    image: p.featuredImage?.url || null,
    available: (p.totalInventory ?? 1) > 0,
  };
}

function tokenize(text: string): string[] {
  const normalized = normalizeQuerySlang(text);
  return normalized
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

/** Levenshtein distance — used for typo tolerance */
function editDistance(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  const prev = new Array(t.length + 1);
  const cur = new Array(t.length + 1);
  for (let j = 0; j <= t.length; j++) prev[j] = j;
  for (let i = 1; i <= s.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= t.length; j++) prev[j] = cur[j];
  }
  return prev[t.length];
}

function maxTypoDistance(wordLen: number) {
  if (wordLen <= 3) return 0;
  if (wordLen <= 5) return 1;
  if (wordLen <= 8) return 2;
  return 3;
}

function wordsFuzzyMatch(queryWord: string, candidate: string): boolean {
  const c = candidate.toLowerCase();
  const q = queryWord.toLowerCase();
  if (!q || !c) return false;
  if (c.includes(q) || q.includes(c)) return true;
  // prefix: snowbia → snowboard
  if (q.length >= 4 && c.startsWith(q.slice(0, Math.max(4, q.length - 2)))) {
    return true;
  }
  return editDistance(q, c) <= maxTypoDistance(Math.min(q.length, c.length));
}

function productFuzzyScore(product: GqlProduct, queryTokens: string[]): number {
  if (!queryTokens.length) return 0;
  const hayTokens = tokenize(
    `${product.title} ${product.handle} ${product.productType || ""} ${(product.tags || []).join(" ")}`,
  );
  if (!hayTokens.length) return 0;

  let score = 0;
  for (const q of queryTokens) {
    let best = 0;
    for (const h of hayTokens) {
      if (h === q) {
        best = Math.max(best, 10);
      } else if (h.includes(q) || q.includes(h)) {
        best = Math.max(best, 7);
      } else if (wordsFuzzyMatch(q, h)) {
        best = Math.max(best, 5);
      }
    }
    // also try synonym expansion
    const syns = SYNONYMS[q] || [];
    for (const syn of syns) {
      for (const h of hayTokens) {
        if (h.includes(syn) || syn.includes(h) || wordsFuzzyMatch(syn, h)) {
          best = Math.max(best, 4);
        }
      }
    }
    score += best;
  }
  return score;
}

/** Strip chatter → searchable keywords ("is there clothes??" → "clothes") */
export function extractProductSearchQuery(text: string): string | null {
  const raw = text.trim();
  if (!raw) return null;
  if (isCancelActionIntent(raw)) return null;
  if (raw.length < 2) return null;

  const normalized = normalizeQuerySlang(raw);

  // Widget category seed — not a search term
  if (
    normalized.includes("product query") ||
    normalized.includes("product information") ||
    /^i want to know about:\s*product/i.test(normalized)
  ) {
    return null;
  }

  // "I want to know about: ski wax" → "ski wax"
  const aboutMatch = normalized.match(/^i want to know about:\s*(.+)$/i);
  if (aboutMatch?.[1]) {
    const rest = aboutMatch[1].trim();
    if (/product\s*(query|info|information)/i.test(rest) || rest.length < 2) {
      return null;
    }
    const tks = tokenize(rest);
    return tks.length ? tks.join(" ").slice(0, 120) : null;
  }

  const tokens = tokenize(raw);
  if (tokens.length) return tokens.join(" ").slice(0, 120);

  return null;
}

export function isCategoryBrowseIntent(text: string): boolean {
  const t = normalizeQuerySlang(text);

  // If the query has specific topical qualifiers (e.g. "for winter and snow", "under $50", "for hiking"),
  // route to semantic Vector RAG search instead of the static category summary.
  if (
    /\b(for|under|with|about|like)\s+([a-z0-9]+)/.test(t) &&
    !/\b(for|in)\s+(this|our|the)\s+(store|shop|catalog|category|categories)\b/.test(t)
  ) {
    return false;
  }

  return (
    /\bcategor(y|ies)\b/.test(t) ||
    /\bproduct\s+types?\b/.test(t) ||
    /\btypes?\s+of\s+(products?|items?|goods?|stuff|things?)\b/.test(t) ||
    /\bcollections?\b/.test(t) ||
    /\bdepartments?\b/.test(t) ||
    /\bwhat\s+(do\s+you\s+)?(sell|have|offer|carry|stock|got)\b/.test(t) ||
    /\bwhat('s| is| are)\s+(in|available|sold|there)\b/.test(t) ||
    /\bwhat\s+(type|kind|sort|variety)\s+of\b/.test(t) ||
    /\b(types?|kinds?)\s+of\s+prod/.test(t) ||
    /\bwhat\s+products\b/.test(t) ||
    /\bshow\s+(me\s+)?(all\s+)?(products|items|catalog|categories|collections)\b/.test(t) ||
    /\bmajor\s+(categor|type|collection)/.test(t) ||
    /\bbrowse\b/.test(t) ||
    /\bwhat kind of\b/.test(t)
  );
}

export function isProductLookupIntent(text: string): boolean {
  const t = normalizeQuerySlang(text);
  if (
    t.includes("product query") ||
    t.includes("product information") ||
    t.includes("product info") ||
    t.includes("i want to know about: product")
  ) {
    return true;
  }
  if (isCategoryBrowseIntent(t)) return true;
  if (
    /\bproducts?\b/.test(t) &&
    (/\b(find|search|look|show|list|available|stock|price)\b/.test(t) ||
      t.includes("looking for"))
  ) {
    return true;
  }
  if (
    /\b(in stock|out of stock|availability|do you sell|have you got|is there)\b/.test(
      t,
    )
  ) {
    return true;
  }
  return false;
}

async function setProductPending(conversationId: string) {
  await db.chatConversation.update({
    where: { id: conversationId },
    data: {
      pendingAction: PENDING_PRODUCT_LOOKUP,
      pendingOrderName: null,
      pendingPayload: null,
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

function escapeQueryTerm(keyword: string) {
  return keyword.replace(/["\\]/g, " ").trim();
}

function buildQueryVariants(keyword: string): string[] {
  const safe = escapeQueryTerm(keyword);
  const tokens = tokenize(safe);
  const variants = new Set<string>();

  variants.add(`status:active AND title:${safe}*`);
  variants.add(`status:active AND ${safe}`);
  variants.add(`status:active AND product_type:${safe}*`);
  variants.add(`status:active AND tag:${safe}`);

  // Prefix of each token (helps snowbiards → snow*)
  for (const tok of tokens) {
    if (tok.length >= 4) {
      const prefix = tok.slice(0, Math.max(4, tok.length - 2));
      variants.add(`status:active AND title:${prefix}*`);
      variants.add(`status:active AND ${prefix}*`);
    }
    const syns = SYNONYMS[tok] || [];
    for (const syn of syns) {
      variants.add(`status:active AND title:${syn}*`);
      variants.add(`status:active AND ${syn}`);
    }
  }

  return [...variants];
}

type AdminGraphql = {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
};

async function runProductQuery(
  admin: AdminGraphql,
  query: string,
  first: number,
  useBasic: boolean,
): Promise<{ nodes: GqlProduct[]; errored: boolean }> {
  const response = await admin.graphql(
    useBasic ? PRODUCT_SEARCH_QUERY_BASIC : PRODUCT_SEARCH_QUERY,
    { variables: { query, first } },
  );
  const json = await response.json();
  if (json?.errors?.length) {
    console.error("Product search GraphQL errors:", json.errors);
    return { nodes: [], errored: true };
  }
  return {
    nodes: (json?.data?.products?.nodes || []) as GqlProduct[],
    errored: false,
  };
}

async function loadCatalogSample(
  admin: AdminGraphql,
  first = 50,
): Promise<GqlProduct[]> {
  try {
    const response = await admin.graphql(PRODUCT_CATALOG_SAMPLE, {
      variables: { first },
    });
    const json = await response.json();
    if (json?.errors?.length) {
      // Retry without sortKey via basic search
      const fallback = await runProductQuery(
        admin,
        "status:active",
        first,
        true,
      );
      return fallback.nodes;
    }
    return (json?.data?.products?.nodes || []) as GqlProduct[];
  } catch (e) {
    console.error("Catalog sample failed:", e);
    return [];
  }
}

function dedupeProducts(nodes: GqlProduct[]): GqlProduct[] {
  const seen = new Set<string>();
  const out: GqlProduct[] = [];
  for (const n of nodes) {
    if (!n?.id || seen.has(n.id)) continue;
    if ((n.status || "ACTIVE").toUpperCase() !== "ACTIVE") continue;
    seen.add(n.id);
    out.push(n);
  }
  return out;
}

function fuzzyFilterProducts(
  nodes: GqlProduct[],
  keyword: string,
  limit: number,
): GqlProduct[] {
  const tokens = tokenize(keyword);
  if (!tokens.length) return [];

  const scored = nodes
    .map((p) => ({ p, score: productFuzzyScore(p, tokens) }))
    .filter((x) => x.score >= 4)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((x) => x.p);
}

function formatCategoryName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  return trimmed
    .split(/[\s_-]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

export async function listCatalogOverview(
  shop: string,
): Promise<{ summary: string; products: ProductCard[] }> {
  const shopDomain = normalizeShopDomain(shop);
  if (!shopDomain) {
    return {
      summary: "We couldn't load catalog categories right now. Please try again.",
      products: [],
    };
  }

  try {
    const { admin } = await unauthenticated.admin(shopDomain);
    const sample = await loadCatalogSample(admin, 50);

    const typeCounts = new Map<string, number>();
    for (const p of sample) {
      const t = (p.productType || "").trim();
      if (!t) continue;
      typeCounts.set(t, (typeCounts.get(t) || 0) + 1);
    }

    const types = [...typeCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => formatCategoryName(name))
      .filter(Boolean);

    let intro = "Welcome to our store! We offer a wonderful selection of quality products";
    if (types.length === 1) {
      intro = `We specialize in **${types[0]}**`;
    } else if (types.length === 2) {
      intro = `We offer a great selection of **${types[0]}** and **${types[1]}**`;
    } else if (types.length >= 3) {
      intro = `We offer an exciting selection of **${types[0]}**, **${types[1]}**, and **${types[2]}**`;
    }

    // Prioritize active products with images and available stock
    const activeProducts = sample.filter(
      (p) => (p.status || "ACTIVE").toUpperCase() === "ACTIVE",
    );

    const sortedSample = [...activeProducts].sort((a, b) => {
      const aImg = a.featuredImage?.url ? 1 : 0;
      const bImg = b.featuredImage?.url ? 1 : 0;
      return bImg - aImg;
    });

    const products = sortedSample.slice(0, 3).map((p) => toCard(shopDomain, p));

    if (!products.length) {
      return {
        summary:
          "Welcome to our store! We are currently restocking our catalog. Feel free to ask if you're looking for something specific!",
        products: [],
      };
    }

    const summary = `${intro}! Here are a few popular items to get you started:\n\nLooking for a specific style, size, or price? Just let me know what you'd like to find!`;

    return { summary, products };
  } catch (error) {
    console.error("Catalog overview failed:", error);
    return {
      summary:
        "We couldn't load categories right now. Feel free to tell me what kind of product you're looking for!",
      products: [],
    };
  }
}

export async function searchProducts(
  shop: string,
  keyword: string,
  limit = 8,
): Promise<ProductSearchResult> {
  const shopDomain = normalizeShopDomain(shop);
  const q = keyword.trim();

  if (!q) {
    return {
      ok: false,
      reason: "empty_query",
      summary: "Please type a product name or keyword (e.g. product title or category).",
      products: [],
    };
  }

  if (!shopDomain) {
    return {
      ok: false,
      reason: "shop_unavailable",
      summary: "We couldn't look up products right now. Please try again.",
      products: [],
    };
  }

  try {
    const { admin } = await unauthenticated.admin(shopDomain);
    let nodes: GqlProduct[] = [];
    let anyError = false;

    for (const variant of buildQueryVariants(q)) {
      const result = await runProductQuery(admin, variant, limit, false);
      if (result.errored) {
        anyError = true;
        const basic = await runProductQuery(admin, variant, limit, true);
        if (basic.nodes.length) {
          nodes = dedupeProducts([...nodes, ...basic.nodes]);
        }
      } else if (result.nodes.length) {
        nodes = dedupeProducts([...nodes, ...result.nodes]);
      }
      if (nodes.length >= limit) break;
    }

    // Fuzzy pass over a catalog sample when API search is empty / weak
    if (nodes.length < 3) {
      const sample = await loadCatalogSample(admin, 50);
      const fuzzyHits = fuzzyFilterProducts(sample, q, limit);
      nodes = dedupeProducts([...nodes, ...fuzzyHits]);
    }

    // Still empty? score the whole sample anyway and take best near-misses
    if (!nodes.length) {
      const sample = await loadCatalogSample(admin, 50);
      const fuzzyHits = fuzzyFilterProducts(sample, q, limit);
      nodes = fuzzyHits;
    }

    const products = nodes.slice(0, limit).map((p) => toCard(shopDomain, p));

    if (!products.length) {
      if (anyError) {
        return {
          ok: false,
          reason: "api_error",
          summary:
            "We couldn't search products right now. Please try again in a moment.",
          products: [],
        };
      }
      return {
        ok: false,
        reason: "not_found",
        summary: `No products found for “${q}”. Try another keyword, ask about categories, or type cancel to stop.`,
        products: [],
      };
    }

    const summary =
      products.length === 1
        ? `Found 1 product for “${q}”. Tap it to open the product page, or type another keyword.`
        : `Found ${products.length} products for “${q}”. Tap one to open it, or type another keyword / ask for categories.`;

    return { ok: true, products, summary };
  } catch (error) {
    console.error("Product search failed:", error);
    return {
      ok: false,
      reason: "api_error",
      summary:
        "We couldn't search products right now. Please try again in a moment.",
      products: [],
    };
  }
}

export type ProductFlowReply = {
  text: string;
  products: ProductCard[];
};

/**
 * Guided product lookup: ask keyword → search → return clickable cards.
 * Also answers category / catalog overview questions.
 */
export async function handleProductLookupFlow(params: {
  shop: string;
  conversation: {
    id: string;
    pendingAction: string | null;
  };
  settings: { allowProductLookup: boolean };
  message: string;
}): Promise<ProductFlowReply | null> {
  const { shop, conversation, settings, message } = params;

  if (
    conversation.pendingAction &&
    conversation.pendingAction !== PENDING_PRODUCT_LOOKUP
  ) {
    return null;
  }

  const inFlow = conversation.pendingAction === PENDING_PRODUCT_LOOKUP;
  const intent = isProductLookupIntent(message);

  if (!settings.allowProductLookup) {
    if (inFlow || intent) {
      await clearPending(conversation.id);
      return {
        text: "Product information is currently unavailable in chat. Please browse the store catalog.",
        products: [],
      };
    }
    return null;
  }

  if (inFlow && isCancelActionIntent(message)) {
    await clearPending(conversation.id);
    return {
      text: "Okay, I stopped product search. How else can I help?",
      products: [],
    };
  }

  if (inFlow || intent) {
    await setProductPending(conversation.id);

    // Category / "what do you sell" style questions
    if (isCategoryBrowseIntent(message)) {
      await clearPending(conversation.id);
      const overview = await listCatalogOverview(shop);
      return { text: overview.summary, products: overview.products };
    }

    const keyword = extractProductSearchQuery(message);
    if (!keyword) {
      // No specific product keyword: clear pending and fall back to Claude with store context
      await clearPending(conversation.id);
      return null;
    }

    const result = await searchProducts(shop, keyword);
    if (!result.ok || !result.products.length) {
      // 0 matching products: clear pending and fall back to Claude with store context so customer gets a conversational answer
      await clearPending(conversation.id);
      return null;
    }

    await clearPending(conversation.id);
    return { text: result.summary, products: result.products };
  }

  return null;
}
