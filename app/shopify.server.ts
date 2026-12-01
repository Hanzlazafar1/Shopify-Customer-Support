import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY || "649d1f656891f2e71e8cb4b9051304f0",
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "standalone_secret_fallback_key",

  apiVersion: ApiVersion.July26,
  scopes: process.env.SCOPES?.split(",") || ["read_products"],
  appUrl: process.env.SHOPIFY_APP_URL || "https://example.com",

  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  future: {
    expiringOfflineAccessTokens: true,
  },
  hooks: {
    afterAuth: async ({ session }) => {
      console.log(`🎉 [Store Installed/Authed] New session established for ${session.shop}`);
      // 1. Register webhooks automatically for real-time catalog & price updates
      shopify.registerWebhooks({ session });

      // 2. Automatically generate and store vector embeddings for this new store
      import("./services/store-rag.server")
        .then(({ indexStoreKnowledge }) => {
          console.log(`[Auto-Index on Install] Vectorizing catalog for ${session.shop}...`);
          indexStoreKnowledge(session.shop).catch((err) =>
            console.error(`[Auto-Index Error on Install] ${session.shop}:`, err),
          );
        })
        .catch((err) => console.error("[Auto-Index Import Error]:", err));
    },
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),
});

export default shopify;
export const apiVersion = ApiVersion.July26;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
