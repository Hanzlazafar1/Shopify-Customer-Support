import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { normalizeShopDomain } from "./order-tracking.server";
import {
  generateBatchEmbeddings,
  generateEmbedding,
  cosineSimilarity,
} from "./embedding.server";

export function isCustomerFacingCollection(title: string, handle?: string): boolean {
  const t = (title || "").toLowerCase().trim();
  const h = (handle || "").toLowerCase().trim();
  const ignored = [
    "home page",
    "homepage",
    "frontpage",
    "automated collection",
    "all",
    "all products",
    "featured products",
  ];
  return !ignored.includes(t) && !ignored.includes(h);
}

const STORE_CATALOG_INDEX_QUERY = `#graphql
  query IndexStoreProductsAndMeta($firstProducts: Int!) {
    shop {
      name
      currencyCode
    }
    collections(first: 20) {
      nodes {
        id
        title
        handle
        description
      }
    }
    products(first: $firstProducts, query: "status:active") {
      nodes {
        id
        title
        handle
        description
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

const STORE_POLICIES_QUERY = `#graphql
  query IndexStorePolicies {
    shop {
      shopPolicies {
        type
        title
        body
        url
      }
    }
  }
`;

function cleanHtmlText(html: string): string {
  if (!html) return "";
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type RagSearchResult = {
  id: string;
  externalId: string;
  docType: string;
  title: string;
  content: string;
  score: number;
  metadata: Record<string, any>;
};

/**
 * Indexes a store's products, collections, and policies into the MySQL vector store.
 * Safe to call on install, sync, or background jobs.
 */
export async function indexStoreKnowledge(shopDomain: string): Promise<{
  ok: boolean;
  indexedCount: number;
  productsCount: number;
  policiesCount: number;
  error?: string;
}> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop) {
    return { ok: false, indexedCount: 0, productsCount: 0, policiesCount: 0, error: "Invalid shop domain" };
  }

  try {
    const { admin } = await unauthenticated.admin(normShop);

    // 1. Fetch Products & Collections (always succeeds with read_products)
    const catalogResponse = await admin.graphql(STORE_CATALOG_INDEX_QUERY, {
      variables: { firstProducts: 100 },
    });
    const catalogJson = await catalogResponse.json();

    if (!catalogJson.data || !catalogJson.data.shop) {
      return { ok: false, indexedCount: 0, productsCount: 0, policiesCount: 0, error: "Could not fetch store catalog" };
    }

    const shopData = catalogJson.data.shop;
    const products = catalogJson.data.products?.nodes || [];
    const collections = catalogJson.data.collections?.nodes || [];

    // 2. Fetch Policies gracefully (if read_legal_policies scope is not granted, fallback gracefully)
    let policies: Array<{ type: string; title: string; body: string; url?: string }> = [];
    try {
      const policyResponse = await admin.graphql(STORE_POLICIES_QUERY);
      const policyJson = await policyResponse.json();
      policies = policyJson.data?.shop?.shopPolicies || [];
    } catch (polErr) {
      console.warn("[RAG Indexer] shopPolicies skipped, using appSettings policy fallback:", polErr);
    }

    // 3. Fallback policies from db.appSettings if shopPolicies is empty or restricted
    const settings = await db.appSettings.findUnique({ where: { shop: normShop } });
    const returnDays = settings?.returnWindowDays ?? 30;

    const hasRefundPol = policies.some(
      (p) => (p.type || "").toLowerCase().includes("refund") || (p.title || "").toLowerCase().includes("return")
    );
    if (!hasRefundPol) {
      policies.push({
        type: "REFUND_POLICY",
        title: "Refund & Return Policy",
        body: `We accept returns and refund requests within ${returnDays} days of order delivery for paid orders. Items must be in their original, unused condition with all tags and packaging intact. Customers can request a return directly in chat with their Order ID and checkout email.`,
        url: `https://${normShop}/policies/refund-policy`,
      });
    }

    const hasShippingPol = policies.some(
      (p) => (p.type || "").toLowerCase().includes("shipping") || (p.title || "").toLowerCase().includes("delivery")
    );
    if (!hasShippingPol) {
      policies.push({
        type: "SHIPPING_POLICY",
        title: "Shipping & Delivery Policy",
        body: `Standard delivery takes 3 to 7 business days depending on location. Tracking information is sent once your order ships. Customers can also track order status directly in chat with their Order ID and checkout email.`,
        url: `https://${normShop}/policies/shipping-policy`,
      });
    }

    const documentsToEmbed: Array<{
      shop: string;
      docType: string;
      externalId: string;
      title: string;
      content: string;
      metadata: Record<string, any>;
    }> = [];

    // 1. Process Products
    for (const p of products) {
      const desc = cleanHtmlText(p.description || "").slice(0, 400);
      const tags = (p.tags || []).join(", ");
      const type = p.productType || "General";
      const price = p.priceRangeV2?.minVariantPrice?.amount
        ? `${p.priceRangeV2.minVariantPrice.amount} ${p.priceRangeV2.minVariantPrice.currencyCode || "USD"}`
        : "";

      const content = `Product: ${p.title} | Category: ${type} | Description: ${desc} | Tags: ${tags}`.trim();

      documentsToEmbed.push({
        shop: normShop,
        docType: "product",
        externalId: p.id,
        title: p.title,
        content,
        metadata: {
          handle: p.handle,
          url: p.onlineStoreUrl || `https://${normShop}/products/${p.handle}`,
          imageUrl: p.featuredImage?.url || null,
          price,
          productType: type,
        },
      });
    }

    // 2. Process Store Policies
    for (const pol of policies) {
      const body = cleanHtmlText(pol.body || "").slice(0, 800);
      if (!body) continue;

      const content = `Store Policy (${pol.title}): ${body}`;
      documentsToEmbed.push({
        shop: normShop,
        docType: "policy",
        externalId: `policy_${pol.type}`,
        title: pol.title,
        content,
        metadata: {
          type: pol.type,
          url: pol.url || null,
        },
      });
    }

    // 3. Process Collections (Skip internal Shopify collections like "Home page" or "Automated Collection")
    for (const col of collections) {
      if (!isCustomerFacingCollection(col.title, col.handle)) continue;
      const desc = cleanHtmlText(col.description || "").slice(0, 300);
      const content = `Collection: ${col.title}${desc ? ` | ${desc}` : ""}`;

      documentsToEmbed.push({
        shop: normShop,
        docType: "collection",
        externalId: col.id,
        title: col.title,
        content,
        metadata: {
          handle: col.handle,
          url: `https://${normShop}/collections/${col.handle}`,
        },
      });
    }

    // 4. Create a dedicated Catalog Overview Document
    // Dynamically generated from the merchant's live Shopify catalog.
    // Works 100% store-agnostic for ANY merchant (fashion, electronics, jewelry, sports, food, etc.)
    const productTypesSet = new Set<string>();
    const collectionTitlesSet = new Set<string>();
    const productTitles: string[] = [];
    const allTagsSet = new Set<string>();

    for (const p of products) {
      if (p.productType && p.productType.trim()) productTypesSet.add(p.productType.trim());
      if (p.title && p.title.trim()) productTitles.push(p.title.trim());
      if (Array.isArray(p.tags)) {
        for (const tag of p.tags) {
          if (tag && tag.trim()) allTagsSet.add(tag.trim());
        }
      }
    }

    for (const c of collections) {
      if (c.title && c.title.trim() && isCustomerFacingCollection(c.title, c.handle)) {
        collectionTitlesSet.add(c.title.trim());
      }
    }

    const categoriesList = Array.from(productTypesSet).join(", ");
    const collectionsList = Array.from(collectionTitlesSet).join(", ");
    const topTags = Array.from(allTagsSet).slice(0, 15).join(", ");
    const sampleProducts = productTitles.slice(0, 15).join(", ");

    const parts: string[] = [`Store Catalog & Product Offerings Overview:`];
    parts.push(`This store offers a wide selection of products and merchandise.`);
    if (categoriesList) {
      parts.push(`Categories & Product Types: ${categoriesList}.`);
    }
    if (collectionsList) {
      parts.push(`Featured Collections: ${collectionsList}.`);
    }
    if (sampleProducts) {
      parts.push(`Available Products: ${sampleProducts}.`);
    }
    if (topTags) {
      parts.push(`Product Themes & Tags: ${topTags}.`);
    }
    parts.push(`Customers can browse our catalog, inquire about specific items, check availability, pricing, and place orders.`);

    const overviewContent = parts.join(" ");

    documentsToEmbed.push({
      shop: normShop,
      docType: "catalog_overview",
      externalId: "catalog_overview_summary",
      title: "Store Catalog, Available Products & Categories Overview",
      content: overviewContent,
      metadata: {
        categories: Array.from(productTypesSet),
        sampleProducts: productTitles.slice(0, 10),
      },
    });

    if (!documentsToEmbed.length) {
      return { ok: true, indexedCount: 0, productsCount: 0, policiesCount: 0 };
    }

    // Generate Embeddings in batch
    console.log(`[RAG Indexer] Generating embeddings for ${documentsToEmbed.length} documents on ${normShop}...`);
    const texts = documentsToEmbed.map((d) => d.content);
    const vectors = await generateBatchEmbeddings(texts);

    // Delete existing records for this shop to ensure a fresh, clean index
    await db.storeEmbedding.deleteMany({
      where: { shop: normShop },
    });

    // Bulk save in chunks
    const recordsToInsert = documentsToEmbed.map((doc, idx) => ({
      shop: doc.shop,
      docType: doc.docType,
      externalId: doc.externalId,
      title: doc.title,
      content: doc.content,
      embedding: JSON.stringify(vectors[idx]),
      metadata: JSON.stringify(doc.metadata),
    }));

    // Insert into MySQL
    await db.storeEmbedding.createMany({
      data: recordsToInsert,
    });

    console.log(`[RAG Indexer] Successfully indexed ${recordsToInsert.length} documents for ${normShop}!`);

    return {
      ok: true,
      indexedCount: recordsToInsert.length,
      productsCount: products.length,
      policiesCount: policies.length,
    };
  } catch (error: any) {
    console.error("[RAG Indexer Error]", error);
    return {
      ok: false,
      indexedCount: 0,
      productsCount: 0,
      policiesCount: 0,
      error: error?.message || "Indexing failed",
    };
  }
}

/**
 * Searches the store vector embeddings for semantic matches to the customer query.
 */
export async function searchStoreKnowledge(
  shopDomain: string,
  query: string,
  topK = 5,
  minScore = 0.25,
): Promise<RagSearchResult[]> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop || !query.trim()) return [];

  try {
    // 1. Fetch all embeddings for this specific store (multi-tenant isolation)
    const stored = await db.storeEmbedding.findMany({
      where: { shop: normShop },
      select: {
        id: true,
        externalId: true,
        docType: true,
        title: true,
        content: true,
        embedding: true,
        metadata: true,
      },
    });

    if (!stored.length) return [];

    // 2. Generate embedding for customer's query
    const queryVec = await generateEmbedding(query);

    // 3. Compute cosine similarities in-memory (~1ms for 100-500 items)
    const scored: RagSearchResult[] = [];
    const lowerQuery = query.toLowerCase();
    const isPolicyIntent =
      /\b(return|refund|exchange|shipping|delivery|ship|policy|policies|guarantee|warranty|cancel|window|days)\b/i.test(
        lowerQuery,
      );
    const isCatalogOrRecommendIntent =
      /\b(product|products|item|items|catalog|catalogue|sell|have|buy|recommend|suggest|what\s+can\s+i|available|offer)\b/i.test(
        lowerQuery,
      ) ||
      /\b(cheez|cheezain|products|maal|khareed|lena|lenay|bechte|bechtey|bechty|sell)\b/i.test(lowerQuery);

    for (const item of stored) {
      try {
        const itemVec: number[] = JSON.parse(item.embedding);
        let score = cosineSimilarity(queryVec, itemVec);

        // If customer is asking a policy, shipping, or return question, boost matching policy documents
        if (isPolicyIntent && item.docType === "policy") {
          score += 0.25;
        }

        // If customer is asking general catalog/recommendation questions, boost catalog overview
        if (isCatalogOrRecommendIntent && item.docType === "catalog_overview") {
          score += 0.35;
        }

        const effectiveMinScore =
          (item.docType === "policy" && isPolicyIntent) ||
          (item.docType === "catalog_overview" && isCatalogOrRecommendIntent)
            ? 0.15
            : minScore;

        if (score >= effectiveMinScore) {
          let parsedMeta: Record<string, any> = {};
          if (item.metadata) {
            try {
              parsedMeta = JSON.parse(item.metadata);
            } catch {}
          }

          scored.push({
            id: item.id,
            externalId: item.externalId,
            docType: item.docType,
            title: item.title,
            content: item.content,
            score,
            metadata: parsedMeta,
          });
        }
      } catch {
        // Skip malformed vector
      }
    }

    // 4. Sort descending by similarity score
    scored.sort((a, b) => b.score - a.score);

    // If query has policy intent, ensure at least one relevant policy document is included in topK
    let results = scored.slice(0, topK);
    if (isPolicyIntent && !results.some((r) => r.docType === "policy")) {
      const topPolicy = scored.find((r) => r.docType === "policy");
      if (topPolicy) {
        results = [topPolicy, ...results.slice(0, topK - 1)];
      }
    }

    // If query has catalog overview intent, ensure catalog_overview is included
    if (isCatalogOrRecommendIntent && !results.some((r) => r.docType === "catalog_overview")) {
      const topOverview = scored.find((r) => r.docType === "catalog_overview");
      if (topOverview) {
        results = [topOverview, ...results.slice(0, topK - 1)];
      }
    }

    return results;
  } catch (err) {
    console.error("[RAG Search Error]", err);
    return [];
  }
}

/**
 * Formats retrieved RAG knowledge into a clean context prompt block for the LLM.
 */
export function formatRagContextBlock(results: RagSearchResult[]): string {
  if (!results.length) return "";

  const lines = results.map((r, i) => {
    const metaInfo = r.metadata?.price ? ` (Price: ${r.metadata.price})` : "";
    return `[#${i + 1} - ${r.docType.toUpperCase()}] ${r.title}${metaInfo}: ${r.content}`;
  });

  return `\n\n=== RELEVANT STORE CONTEXT (REAL-TIME RAG KNOWLEDGE) ===\n${lines.join(
    "\n",
  )}\n======================================================\nUse the relevant store knowledge above to answer the customer accurately. Do NOT invent prices, stock, or policies that contradict this verified store knowledge.`;
}

/**
 * Refreshes the dynamic catalog overview vector in the background
 * after any product or collection change.
 */
export async function updateDynamicCatalogOverview(shopDomain: string): Promise<void> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop) return;

  try {
    const products = await db.storeEmbedding.findMany({
      where: { shop: normShop, docType: "product" },
      select: { title: true, metadata: true },
      take: 50,
    });
    const collections = await db.storeEmbedding.findMany({
      where: { shop: normShop, docType: "collection" },
      select: { title: true },
      take: 15,
    });

    const productTypesSet = new Set<string>();
    const productTitles: string[] = [];

    for (const p of products) {
      if (p.title) productTitles.push(p.title);
      if (p.metadata) {
        try {
          const meta = JSON.parse(p.metadata);
          if (meta.productType) productTypesSet.add(meta.productType);
        } catch {}
      }
    }

    const categoriesList = Array.from(productTypesSet).join(", ");
    const collectionsList = collections.map((c) => c.title).join(", ");
    const sampleProducts = productTitles.slice(0, 15).join(", ");

    const parts: string[] = [`Store Catalog & Product Offerings Overview:`];
    parts.push(`This store offers a wide selection of products and merchandise.`);
    if (categoriesList) parts.push(`Categories & Product Types: ${categoriesList}.`);
    if (collectionsList) parts.push(`Featured Collections: ${collectionsList}.`);
    if (sampleProducts) parts.push(`Available Products: ${sampleProducts}.`);
    parts.push(`Customers can browse our catalog, inquire about specific items, check availability, pricing, and place orders.`);

    const overviewContent = parts.join(" ");
    const vector = await generateEmbedding(overviewContent);

    await db.storeEmbedding.deleteMany({
      where: { shop: normShop, docType: "catalog_overview" },
    });

    await db.storeEmbedding.create({
      data: {
        shop: normShop,
        docType: "catalog_overview",
        externalId: "catalog_overview_summary",
        title: "Store Catalog, Available Products & Categories Overview",
        content: overviewContent,
        embedding: JSON.stringify(vector),
        metadata: JSON.stringify({
          categories: Array.from(productTypesSet),
          sampleProducts: productTitles.slice(0, 10),
        }),
      },
    });
  } catch (err) {
    console.error("[updateDynamicCatalogOverview Error]", err);
  }
}

/**
 * Real-time Webhook Handler: Syncs a created or updated product into vector embeddings.
 */
export async function syncProductWebhook(shopDomain: string, payload: any): Promise<void> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop || !payload?.id) return;

  try {
    const rawId = payload.id;
    const gid = typeof rawId === "string" && rawId.startsWith("gid://") ? rawId : `gid://shopify/Product/${rawId}`;
    const title = (payload.title || "").trim();
    const desc = cleanHtmlText(payload.body_html || payload.description || "").slice(0, 400);
    const tags = Array.isArray(payload.tags)
      ? payload.tags.join(", ")
      : typeof payload.tags === "string"
      ? payload.tags
      : "";
    const type = payload.product_type || payload.productType || "General";
    const handle = payload.handle || "";
    const url = payload.onlineStoreUrl || `https://${normShop}/products/${handle}`;

    let price = "";
    if (payload.variants && Array.isArray(payload.variants) && payload.variants.length > 0) {
      const v = payload.variants[0];
      if (v.price) {
        price = `${v.price} ${v.currency || "USD"}`;
      }
    }

    let imageUrl: string | null = null;
    if (payload.image?.src) {
      imageUrl = payload.image.src;
    } else if (payload.images && payload.images[0]?.src) {
      imageUrl = payload.images[0].src;
    }

    const content = `Product: ${title} | Category: ${type} | Description: ${desc} | Tags: ${tags}`.trim();
    const vector = await generateEmbedding(content);

    // Upsert into StoreEmbedding
    await db.storeEmbedding.deleteMany({
      where: { shop: normShop, externalId: gid },
    });

    await db.storeEmbedding.create({
      data: {
        shop: normShop,
        docType: "product",
        externalId: gid,
        title,
        content,
        embedding: JSON.stringify(vector),
        metadata: JSON.stringify({
          handle,
          url,
          imageUrl,
          price,
          productType: type,
        }),
      },
    });

    console.log(`⚡ [Real-Time Vector Sync] Updated product embedding "${title}" (${gid}) for ${normShop}`);

    // Update catalog overview in background
    updateDynamicCatalogOverview(normShop).catch(() => {});
  } catch (err) {
    console.error("[syncProductWebhook Error]", err);
  }
}

/**
 * Real-time Webhook Handler: Deletes a product from vector embeddings.
 */
export async function deleteProductWebhook(shopDomain: string, payload: any): Promise<void> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop || !payload?.id) return;

  try {
    const rawId = payload.id;
    const gid = typeof rawId === "string" && rawId.startsWith("gid://") ? rawId : `gid://shopify/Product/${rawId}`;

    const res = await db.storeEmbedding.deleteMany({
      where: { shop: normShop, externalId: gid },
    });

    console.log(`⚡ [Real-Time Vector Sync] Deleted product embedding (${gid}) for ${normShop}: ${res.count} removed`);

    // Update catalog overview in background
    updateDynamicCatalogOverview(normShop).catch(() => {});
  } catch (err) {
    console.error("[deleteProductWebhook Error]", err);
  }
}

/**
 * Real-time Webhook Handler: Syncs a created or updated collection into vector embeddings.
 */
export async function syncCollectionWebhook(shopDomain: string, payload: any): Promise<void> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop || !payload?.id) return;

  try {
    const rawId = payload.id;
    const gid = typeof rawId === "string" && rawId.startsWith("gid://") ? rawId : `gid://shopify/Collection/${rawId}`;
    const title = (payload.title || "").trim();
    const desc = cleanHtmlText(payload.body_html || payload.description || "").slice(0, 300);
    const handle = payload.handle || "";

    const content = `Collection: ${title}${desc ? ` | ${desc}` : ""}`;
    const vector = await generateEmbedding(content);

    await db.storeEmbedding.deleteMany({
      where: { shop: normShop, externalId: gid },
    });

    await db.storeEmbedding.create({
      data: {
        shop: normShop,
        docType: "collection",
        externalId: gid,
        title,
        content,
        embedding: JSON.stringify(vector),
        metadata: JSON.stringify({
          handle,
          url: `https://${normShop}/collections/${handle}`,
        }),
      },
    });

    console.log(`⚡ [Real-Time Vector Sync] Updated collection embedding "${title}" (${gid}) for ${normShop}`);

    // Update catalog overview in background
    updateDynamicCatalogOverview(normShop).catch(() => {});
  } catch (err) {
    console.error("[syncCollectionWebhook Error]", err);
  }
}

/**
 * Real-time Webhook Handler: Deletes a collection from vector embeddings.
 */
export async function deleteCollectionWebhook(shopDomain: string, payload: any): Promise<void> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop || !payload?.id) return;

  try {
    const rawId = payload.id;
    const gid = typeof rawId === "string" && rawId.startsWith("gid://") ? rawId : `gid://shopify/Collection/${rawId}`;

    await db.storeEmbedding.deleteMany({
      where: { shop: normShop, externalId: gid },
    });

    console.log(`⚡ [Real-Time Vector Sync] Deleted collection embedding (${gid}) for ${normShop}`);

    updateDynamicCatalogOverview(normShop).catch(() => {});
  } catch (err) {
    console.error("[deleteCollectionWebhook Error]", err);
  }
}
