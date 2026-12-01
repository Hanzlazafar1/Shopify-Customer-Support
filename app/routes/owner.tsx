import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, Outlet, redirect, useLoaderData, useLocation } from "react-router";
import {
  destroyOwnerSession,
  getOwnerSession,
  requireOwner,
} from "../services/owner-auth.server";
import { ensureBillingDefaults } from "../services/billing.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const isLogin = url.pathname === "/owner/login";

  if (!isLogin) {
    await requireOwner(request);
    await ensureBillingDefaults();
  }

  return { isLogin };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const session = await getOwnerSession(request);
  if (!session.get("ownerAuthenticated")) {
    throw redirect("/owner/login");
  }
  const formData = await request.formData();
  if (formData.get("intent") === "logout") {
    return redirect("/owner/login", {
      headers: { "Set-Cookie": await destroyOwnerSession(request) },
    });
  }
  return {};
};

export default function OwnerLayout() {
  const { isLogin } = useLoaderData<typeof loader>();
  const location = useLocation();

  if (isLogin || location.pathname === "/owner/login") {
    return <Outlet />;
  }

  return (
    <div>
      <style>{`
        :root { color-scheme: dark; }
        * { box-sizing: border-box; }
        .owner-shell { display: grid; grid-template-columns: 220px 1fr; min-height: 100vh; background: #0b1220; color: #e5eefb; font-family: ui-sans-serif, system-ui, sans-serif; }
        .owner-shell a { color: #7dd3fc; text-decoration: none; }
        .owner-shell a:hover { color: #fff; }
        .owner-nav { background: #111827; padding: 1.25rem 1rem; border-right: 1px solid #1f2937; }
        .owner-nav h1 { font-size: 1rem; margin: 0 0 1rem; letter-spacing: .02em; }
        .owner-nav a { display: block; padding: .55rem .7rem; border-radius: 8px; margin-bottom: .25rem; }
        .owner-nav a:hover { background: #1f2937; }
        .owner-main { padding: 1.5rem; }
        .card { background: #111827; border: 1px solid #1f2937; border-radius: 12px; padding: 1.25rem; margin-bottom: 1rem; }
        table { width: 100%; border-collapse: collapse; }
        th, td { text-align: left; padding: .7rem .5rem; border-bottom: 1px solid #1f2937; font-size: .92rem; }
        th { color: #94a3b8; font-weight: 600; }
        input, select { background: #0b1220; border: 1px solid #334155; color: #fff; border-radius: 8px; padding: .55rem .65rem; }
        button { background: #38bdf8; color: #082f49; border: 0; border-radius: 8px; padding: .55rem .9rem; font-weight: 700; cursor: pointer; }
        button.secondary { background: #334155; color: #e2e8f0; }
        .row { display: flex; gap: .75rem; flex-wrap: wrap; align-items: end; margin-bottom: .75rem; }
        .field { display: flex; flex-direction: column; gap: .35rem; }
        .field label { font-size: .8rem; color: #94a3b8; }
        .muted { color: #94a3b8; }
        .badge { display: inline-block; padding: .15rem .5rem; border-radius: 999px; font-size: .75rem; background: #1e293b; }
        .badge.ok { background: #14532d; color: #bbf7d0; }
        .badge.warn { background: #78350f; color: #fde68a; }
        .badge.bad { background: #7f1d1d; color: #fecaca; }
        @media (max-width: 800px) { .owner-shell { grid-template-columns: 1fr; } }
      `}</style>
      <div className="owner-shell">
        <nav className="owner-nav">
          <h1>Owner Admin</h1>
          <Link to="/owner">Dashboard</Link>
          <Link to="/owner/merchants">Merchants</Link>
          <Link to="/owner/plans">Plans & Trial</Link>
          <Form method="post" style={{ marginTop: "1.5rem" }}>
            <input type="hidden" name="intent" value="logout" />
            <button type="submit" className="secondary" style={{ width: "100%" }}>
              Log out
            </button>
          </Form>
        </nav>
        <main className="owner-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
