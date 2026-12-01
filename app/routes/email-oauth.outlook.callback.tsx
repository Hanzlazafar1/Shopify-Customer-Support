import { handleOAuthCallback } from "../services/email/oauth-callback.server";

export async function loader({ request }: { request: Request }) {
  return handleOAuthCallback(request, "OUTLOOK");
}
