import { handleOAuthCallback } from "../services/email/oauth-callback.server";

// Public route (/app ke bahar) — shop signed state se aata hai.
export async function loader({ request }: { request: Request }) {
  return handleOAuthCallback(request, "GMAIL");
}
