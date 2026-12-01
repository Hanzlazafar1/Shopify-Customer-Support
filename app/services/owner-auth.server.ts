import { createCookieSessionStorage, redirect } from "react-router";

const OWNER_SESSION_SECRET =
  process.env.OWNER_SESSION_SECRET ||
  process.env.SHOPIFY_API_SECRET ||
  "owner-dev-secret-change-me";

const storage = createCookieSessionStorage({
  cookie: {
    name: "__owner_session",
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secrets: [OWNER_SESSION_SECRET],
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 7,
  },
});

export function getOwnerPassword() {
  return process.env.OWNER_ADMIN_PASSWORD || "admin123";
}

export async function getOwnerSession(request: Request) {
  return storage.getSession(request.headers.get("Cookie"));
}

export async function requireOwner(request: Request) {
  const session = await getOwnerSession(request);
  if (!session.get("ownerAuthenticated")) {
    throw redirect("/owner/login");
  }
  return session;
}

export async function createOwnerSession() {
  const session = await storage.getSession();
  session.set("ownerAuthenticated", true);
  return storage.commitSession(session);
}

export async function destroyOwnerSession(request: Request) {
  const session = await getOwnerSession(request);
  return storage.destroySession(session);
}
