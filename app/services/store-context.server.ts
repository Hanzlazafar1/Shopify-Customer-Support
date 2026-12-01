import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { normalizeShopDomain } from "./order-tracking.server";
import { isCustomerFacingCollection } from "./store-rag.server";

export type StoreCatalogProfile = {
  shopName: string;
  currencyCode: string;
  productTypes: string[];
  collections: string[];
  samplePriceRange: { min: string; max: string } | null;
  summaryText: string;
};

// In-memory cache with 6-hour TTL per shop to eliminate redundant GraphQL calls
const catalogCache = new Map<string, { profile: StoreCatalogProfile; expiresAt: number }>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const STORE_CATALOG_QUERY = `#graphql
  query StoreCatalogOverview {
    shop {
      name
      currencyCode
    }
    productTypes(first: 20) {
      nodes
    }
    collections(first: 10) {
      nodes {
        title
      }
    }
    products(first: 20) {
      nodes {
        title
        priceRangeV2 {
          minVariantPrice {
            amount
            currencyCode
          }
          maxVariantPrice {
            amount
            currencyCode
          }
        }
      }
    }
  }
`;

/**
 * Builds a rich catalog profile directly from local StoreEmbedding table in MySQL.
 * Acts as an instant, 100% reliable fallback whenever GraphQL is unavailable.
 */
async function buildProfileFromDatabase(normShop: string): Promise<StoreCatalogProfile | null> {
  try {
    const products = await db.storeEmbedding.findMany({
      where: { shop: normShop, docType: "product" },
      select: { title: true, metadata: true },
      take: 30,
    });
    if (!products.length) return null;

    const collections = await db.storeEmbedding.findMany({
      where: { shop: normShop, docType: "collection" },
      select: { title: true },
      take: 10,
    });

    const productTypesSet = new Set<string>();
    const productTitles: string[] = [];
    let minPrice: number | null = null;
    let maxPrice: number | null = null;
    let currency = "USD";

    for (const p of products) {
      productTitles.push(p.title);
      if (p.metadata) {
        try {
          const meta = JSON.parse(p.metadata);
          if (meta.productType) productTypesSet.add(meta.productType);
          if (meta.price) {
            const parts = meta.price.split(" ");
            const num = parseFloat(parts[0]);
            if (parts[1]) currency = parts[1];
            if (!isNaN(num)) {
              if (minPrice === null || num < minPrice) minPrice = num;
              if (maxPrice === null || num > maxPrice) maxPrice = num;
            }
          }
        } catch {}
      }
    }

    const shopName = normShop.replace(/\.myshopify\.com$/, "");
    const productTypes = Array.from(productTypesSet);
    const collectionTitles = collections.map((c) => c.title).filter((t: string) => isCustomerFacingCollection(t));
    const priceRange =
      minPrice !== null && maxPrice !== null
        ? { min: `${currency} ${minPrice.toFixed(2)}`, max: `${currency} ${maxPrice.toFixed(2)}` }
        : null;

    const parts: string[] = [`STORE OVERVIEW & CATALOG:`];
    parts.push(`- Store: ${shopName}`);
    if (productTypes.length > 0) {
      parts.push(`- Product Types / Categories: ${productTypes.join(", ")}`);
    }
    parts.push(`- Available Products in Store: ${productTitles.slice(0, 15).join(", ")}`);
    if (collectionTitles.length > 0) {
      parts.push(`- Featured Collections: ${collectionTitles.join(", ")}`);
    }
    if (priceRange) {
      parts.push(`- General Price Range: ${priceRange.min} to ${priceRange.max}`);
    }

    return {
      shopName,
      currencyCode: currency,
      productTypes,
      collections: collectionTitles,
      samplePriceRange: priceRange,
      summaryText: parts.join("\n"),
    };
  } catch (err) {
    console.error("[store-context] Failed to build fallback profile from DB:", err);
    return null;
  }
}

/**
 * Fetches store overview & catalog metadata directly from Shopify GraphQL,
 * with an automatic fallback to local MySQL StoreEmbedding data.
 */
export async function getStoreCatalogProfile(shopDomain: string): Promise<StoreCatalogProfile | null> {
  const normShop = normalizeShopDomain(shopDomain);
  if (!normShop) return null;

  const cached = catalogCache.get(normShop);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.profile;
  }

  try {
    const { admin } = await unauthenticated.admin(normShop);
    const response = await admin.graphql(STORE_CATALOG_QUERY);
    const json = await response.json();

    if (!json.data || !json.data.shop) {
      const fallback = await buildProfileFromDatabase(normShop);
      if (fallback) {
        catalogCache.set(normShop, { profile: fallback, expiresAt: Date.now() + CACHE_TTL_MS });
      }
      return fallback;
    }

    const shopData = json.data.shop;
    const shopName = shopData.name || normShop.replace(/\.myshopify\.com$/, "");
    const currency = shopData.currencyCode || "USD";

    // Extract product types
    const productTypes: string[] = (json.data.productTypes?.nodes || [])
      .filter((t: string) => Boolean(t && t.trim()))
      .slice(0, 15);

    // Extract collection titles (filter out internal system collections)
    const collections: string[] = (json.data.collections?.nodes || [])
      .map((c: { title: string }) => c.title)
      .filter((title: string) => isCustomerFacingCollection(title))
      .slice(0, 8);

    // Calculate sample price range across products
    let minPrice: number | null = null;
    let maxPrice: number | null = null;
    const productNodes = json.data.products?.nodes || [];
    const productTitles: string[] = [];

    for (const p of productNodes) {
      if (p.title) productTitles.push(p.title);
      const min = parseFloat(p.priceRangeV2?.minVariantPrice?.amount || "0");
      const max = parseFloat(p.priceRangeV2?.maxVariantPrice?.amount || "0");
      if (!isNaN(min) && (minPrice === null || min < minPrice)) minPrice = min;
      if (!isNaN(max) && (maxPrice === null || max > maxPrice)) maxPrice = max;
    }

    const priceRange =
      minPrice !== null && maxPrice !== null
        ? { min: `${currency} ${minPrice.toFixed(2)}`, max: `${currency} ${maxPrice.toFixed(2)}` }
        : null;

    const parts: string[] = [`STORE OVERVIEW & CATALOG:`];
    parts.push(`- Store: ${shopName}`);
    if (productTypes.length > 0) {
      parts.push(`- Product Types / Categories: ${productTypes.join(", ")}`);
    }
    if (productTitles.length > 0) {
      parts.push(`- Available Products in Store: ${productTitles.slice(0, 15).join(", ")}`);
    }
    if (collections.length > 0) {
      parts.push(`- Featured Collections: ${collections.join(", ")}`);
    }
    if (priceRange) {
      parts.push(`- General Price Range: ${priceRange.min} to ${priceRange.max}`);
    }

    const summaryText = parts.join("\n");

    const profile: StoreCatalogProfile = {
      shopName,
      currencyCode: currency,
      productTypes,
      collections,
      samplePriceRange: priceRange,
      summaryText,
    };

    catalogCache.set(normShop, {
      profile,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });

    return profile;
  } catch (error) {
    console.warn("[store-context] GraphQL unavailable, using local MySQL database fallback for:", normShop);
    const fallback = await buildProfileFromDatabase(normShop);
    if (fallback) {
      catalogCache.set(normShop, { profile: fallback, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return fallback;
  }
}

/**
 * Checks if the customer message is asking a high-level question about the store catalog
 * (e.g. "what do you sell?", "what products do you have?", "tell me about your store").
 */
export function isBroadCatalogIntent(message: string): boolean {
  let clean = message.toLowerCase().trim();
  clean = clean.replace(/\bu\b/g, "you");
  clean = clean.replace(/\bur\b/g, "your");
  clean = clean.replace(/\bwat\b|\bwht\b/g, "what");
  clean = clean.replace(/\bprodcts?\b|\bproduc?ts?\b|\bprducts?\b/g, "products");
  clean = clean.replace(/\bcatgory\b|\bcatgories\b/g, "category");

  const patterns = [
    /\bwhat\s+(do\s+you|kind\s+of\s+products?\s+do\s+you|types?\s+of\s+products?\s+do\s+you)\s+sell\b/i,
    /\bwhat\s+(products?|items?)\s+(do\s+you\s+have|are\s+available|do\s+you\s+offer)\b/i,
    /\bwhat\s+(are\s+the|are\s+your)\s+products?\b/i,
    /\bwhat\s+products?\s+(u|you)\s+(have|sell)\b/i,
    /\bwhat\s+(are\s+your\s+categories|categories\s+do\s+you\s+have)\b/i,
    /\btell\s+me\s+about\s+(your\s+store|what\s+you\s+sell|your\s+products?)\b/i,
    /\bwhat\s+can\s+i\s+buy\s+(here|from\s+you|for\s+my\s+friend)?\b/i,
    /\b(types?|kinds?)\s+of\s+products?\b/i,
    /\bwhat\s+type\s+of\b/i,
    /\b(ap|aap)\s+.*(sell|bech)\b/i,
    /\b(kya\s+kya|kon\s+kon\s+si)\s+products?\b/i,
  ];

  return patterns.some((p) => p.test(clean));
}
