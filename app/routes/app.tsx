import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import {
  getShopSubscription,
  hasEmailAccess,
  isSubscriptionUsable,
} from "../services/billing.server";

function isBillingExemptPath(pathname: string) {
  return (
    pathname === "/app/settings/plans" ||
    pathname.startsWith("/app/settings/plans/") ||
    pathname === "/app/plans" ||
    pathname.startsWith("/app/plans/") ||
    pathname === "/app/plan" ||
    pathname.startsWith("/app/plan/") ||
    pathname === "/app/billing/confirm" ||
    pathname.startsWith("/app/billing/confirm")
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, redirect } = await authenticate.admin(request);
  const url = new URL(request.url);
  const subscription = await getShopSubscription(session.shop);
  const hasAccess = isSubscriptionUsable(subscription);

  // Must use authenticate.admin redirect so shop/host/embedded params stay intact
  if (!hasAccess && !isBillingExemptPath(url.pathname)) {
    throw redirect("/app/settings/plans");
  }

  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    hasAccess,
    emailAccess: hasEmailAccess(subscription),
    planName: subscription?.plan?.name || null,
  };
};

export default function App() {
  const { apiKey, hasAccess, emailAccess, planName } =
    useLoaderData<typeof loader>();

  return (
    <AppProvider embedded apiKey={apiKey}>
      {/* Requires embedded+apiKey so app-bridge.js loads and hoists nav into admin sidebar. */}
      <s-app-nav>
        {hasAccess ? (
          <>
            <s-link href="/app" rel="home">
              Dashboard
            </s-link>
            <s-link href="/app/inbox">Inbox</s-link>
            {emailAccess ? (
              <s-link href="/app/email-responder">Email</s-link>
            ) : null}
            <s-link href="/app/ai-rules">AI Rules</s-link>
            <s-link href="/app/widget">Widget</s-link>
            <s-link href="/app/analytics">Analytics</s-link>
            <s-link href="/app/settings">Settings</s-link>
          </>
        ) : (
          <s-link href="/app/settings/plans" rel="home">
            Choose a plan
          </s-link>
        )}
      </s-app-nav>
      <Outlet context={{ hasAccess, emailAccess, planName }} />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
