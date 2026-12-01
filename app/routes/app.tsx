import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Link, Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";
import { NavMenu } from "@shopify/app-bridge-react";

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
      <NavMenu>
        {hasAccess ? (
          <>
            <Link to="/app" rel="home">
              Dashboard
            </Link>
            <Link to="/app/inbox">Inbox</Link>
            {emailAccess ? (
              <Link to="/app/email-responder">Email</Link>
            ) : null}
            <Link to="/app/ai-rules">AI Rules</Link>
            <Link to="/app/widget">Widget</Link>
            <Link to="/app/analytics">Analytics</Link>
            <Link to="/app/settings">Settings</Link>
          </>
        ) : (
          <Link to="/app/settings/plans" rel="home">
            Choose a plan
          </Link>
        )}
      </NavMenu>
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
