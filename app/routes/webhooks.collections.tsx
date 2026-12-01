import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import {
  syncCollectionWebhook,
  deleteCollectionWebhook,
} from "../services/store-rag.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload, topic } = await authenticate.webhook(request);

  console.log(`📁 [Collection Webhook] Received ${topic} for ${shop}`);

  try {
    if (topic === "COLLECTIONS_DELETE") {
      await deleteCollectionWebhook(shop, payload);
    } else {
      // COLLECTIONS_CREATE or COLLECTIONS_UPDATE
      await syncCollectionWebhook(shop, payload);
    }
  } catch (error) {
    console.error(`[Collection Webhook Error] Failed to process ${topic} for ${shop}:`, error);
  }

  return new Response(null, { status: 200 });
};
