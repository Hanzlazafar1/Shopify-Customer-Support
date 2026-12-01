import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";

/** Old template page — keep route but send to Dashboard */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { redirect } = await authenticate.admin(request);
  return redirect("/app");
};
