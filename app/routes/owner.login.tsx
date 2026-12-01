import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useActionData } from "react-router";
import {
  createOwnerSession,
  getOwnerPassword,
  getOwnerSession,
} from "../services/owner-auth.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const session = await getOwnerSession(request);
  if (session.get("ownerAuthenticated")) {
    throw redirect("/owner");
  }
  return {};
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const formData = await request.formData();
  const password = String(formData.get("password") || "");

  if (password !== getOwnerPassword()) {
    return { error: "Invalid password" };
  }

  return redirect("/owner", {
    headers: {
      "Set-Cookie": await createOwnerSession(),
    },
  });
};

export default function OwnerLogin() {
  const actionData = useActionData<typeof action>();

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        background: "#0f172a",
        color: "#e2e8f0",
        fontFamily: "system-ui, sans-serif",
        margin: 0,
      }}
    >
      <div
        style={{
          background: "#1e293b",
          padding: "2rem",
          borderRadius: 12,
          width: "min(400px, 92vw)",
          boxShadow: "0 20px 50px rgba(0,0,0,.35)",
        }}
      >
        <h1 style={{ margin: "0 0 .5rem", fontSize: "1.4rem" }}>Owner Admin</h1>
        <p style={{ margin: "0 0 1.25rem", color: "#94a3b8", fontSize: ".95rem" }}>
          Platform settings for Customer Agent billing.
        </p>
        {actionData?.error ? (
          <div style={{ color: "#fca5a5", marginBottom: ".75rem", fontSize: ".9rem" }}>
            {actionData.error}
          </div>
        ) : null}
        <Form method="post">
          <label
            htmlFor="password"
            style={{ display: "block", marginBottom: ".4rem", fontSize: ".85rem" }}
          >
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            style={{
              width: "100%",
              boxSizing: "border-box",
              padding: ".7rem .8rem",
              borderRadius: 8,
              border: "1px solid #334155",
              background: "#0f172a",
              color: "#fff",
              marginBottom: "1rem",
            }}
          />
          <button
            type="submit"
            style={{
              width: "100%",
              padding: ".75rem",
              border: 0,
              borderRadius: 8,
              background: "#38bdf8",
              color: "#0f172a",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            Sign in
          </button>
        </Form>
      </div>
    </div>
  );
}
