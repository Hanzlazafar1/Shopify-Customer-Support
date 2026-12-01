import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";

/** Legacy URL → Settings → Plans */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { redirect } = await authenticate.admin(request);
  const url = new URL(request.url);
  const keep = new URLSearchParams(url.search);
  keep.delete("id_token");
  const qs = keep.toString();
  return redirect(`/app/settings/plans${qs ? `?${qs}` : ""}`);
};
