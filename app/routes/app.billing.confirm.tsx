import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import {
  confirmShopifySubscription,
  isSubscriptionUsable,
} from "../services/billing.server";

/**
 * Step 3 return URL → confirm charge → Step 4 unlock dashboard
 */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session, redirect } = await authenticate.admin(request);
  const url = new URL(request.url);
  const chargeId =
    url.searchParams.get("charge_id") ||
    url.searchParams.get("subscription_id");

  const sub = await confirmShopifySubscription({
    admin,
    shop: session.shop,
    chargeId,
  });

  if (isSubscriptionUsable(sub)) {
    // Step 4: Full access unlocked
    return redirect("/app?welcome=1");
  }

  // Declined / incomplete → back to plan selection
  return redirect("/app/settings/plans?billing=incomplete");
};
