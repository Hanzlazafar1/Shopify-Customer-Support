import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import {
  syncProductWebhook,
  deleteProductWebhook,
} from "../services/store-rag.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, topic } = await authenticate.webhook(request);

  console.log(`📦 [Product Webhook] Received ${topic} for ${shop}`);

  try {
    if (topic === "PRODUCTS_DELETE") {
      await deleteProductWebhook(shop, payload);
    } else {
      // PRODUCTS_CREATE or PRODUCTS_UPDATE
      await syncProductWebhook(shop, payload);
    }
  } catch (error) {
    console.error(`[Product Webhook Error] Failed to process ${topic} for ${shop}:`, error);
  }

  return new Response(null, { status: 200 });
};
