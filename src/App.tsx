import { useEffect, useState } from "react";
import { api, type Session } from "./lib/api";
import { Link, Navigate, Router, loginPath, matchPath, safeNextPath, useRouter } from "./lib/router";
import { formatAge, freshness, useOps } from "./lib/useOps";
import { AhCrest } from "./components/AhCrest";
import { OpsPill } from "./components/OpsPill";
import { Alerts } from "./pages/Alerts";
import { Crafts } from "./pages/Crafts";
import { Deals } from "./pages/Deals";
import { ItemDetail } from "./pages/ItemDetail";
import { Leveling } from "./pages/Leveling";
import { Login } from "./pages/Login";
import { Market } from "./pages/Market";

type State = Session & { error?: string };

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export default function App() {
  return (
    <Router>
      <Shell />
    </Router>
  );
}

function Shell() {
  const [session, setSession] = useState<State | null>(null);
  const canBrowse = !!session && (session.authenticated || session.publicMarket);
  const ops = useOps(canBrowse, !!session?.authenticated);

  useEffect(() => {
    api.session().then(
      (value) => setSession(value),
      (err: unknown) => setSession({ authenticated: false, publicMarket: false, error: describe(err) }),
    );
  }, []);

  if (!session) return null;

  const refresh = (): Promise<void> =>
    api.session().then(setSession, (err: unknown) => setSession({ ...session, authenticated: false, error: describe(err) }));
  const { level, ageSec } = freshness(ops);

  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="brand">
          <AhCrest className="brand-crest" />
          WoW Forever AH
        </Link>
        <nav className="nav" aria-label="Main">
          <Link to="/">Market</Link>
          <Link to="/crafts">Crafts</Link>
          <Link to="/leveling">Leveling</Link>
          <Link to="/deals">Deals</Link>
          <Link
            to="/alerts"
            className="nav-alerts"
            title={session.authenticated ? undefined : "Sign in to open Alerts & Rules"}
          >
            {!session.authenticated && <LockIcon />}
            Alerts &amp; Rules
          </Link>
          {session.authenticated && (
            <button type="button" className="btn" onClick={() => void api.logout().then(refresh, refresh)}>
              Log out
            </button>
          )}
        </nav>
        {canBrowse && <OpsPill ops={ops} authenticated={session.authenticated} />}
      </header>
      {session.error && (
        <div role="alert" className="banner">
          Session check failed: {session.error}
        </div>
      )}
      {canBrowse && level === "red" && (
        <div role="alert" className="banner">
          Collector data is {ageSec === null ? "missing" : `${formatAge(ageSec)} old`}
          {ops.error && ` (${ops.error})`} — the market view may be out of date.
        </div>
      )}
      <main className="page">
        <Routes session={session} onLogin={refresh} />
      </main>
    </div>
  );
}

/** Padlock on the `Alerts & Rules` link while signed out. */
function LockIcon() {
  return (
    <svg className="nav-lock" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" />
    </svg>
  );
}

function Routes({ session, onLogin }: { session: State; onLogin: () => Promise<void> }) {
  const { path, search } = useRouter();
  const requested = safeNextPath(new URLSearchParams(search).get("next"));

  // `/login`: already signed in → straight on to `next`; otherwise sign in, then open `next` — the page
  // that asked, or Alerts & Rules when the Market is public and the root when it is private.
  if (path === "/login") {
    if (session.authenticated) return <Navigate to={requested ?? "/"} />;
    return (
      <Login
        onLogin={onLogin}
        next={requested ?? (session.publicMarket ? "/alerts" : "/")}
        publicMarket={session.publicMarket}
        notice={session.error}
      />
    );
  }
  // Private market: everything needs the session. Public market: only the Alerts & Rules editor does.
  if (!session.authenticated && !session.publicMarket) return <Navigate to={loginPath(path + search)} />;
  if (path === "/") return <Market />;
  if (path === "/crafts") return <Crafts />;
  if (path === "/leveling") return <Leveling />;
  if (path === "/deals") return <Deals />;
  const item = matchPath("/item/:id", path);
  if (item) return <ItemDetail id={item.id!} />;
  if (path === "/alerts") return session.authenticated ? <Alerts /> : <Navigate to={loginPath(path + search)} />;
  return (
    <section className="card">
      <h1>Not found</h1>
      <p className="muted">No page at {path}.</p>
    </section>
  );
}
