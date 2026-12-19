import { useEffect, useState } from "react";
import { api, type Session } from "./lib/api";
import { Link, Navigate, Router, matchPath, useRouter } from "./lib/router";
import { formatAge, freshness, useOps } from "./lib/useOps";
import { OpsPill } from "./components/OpsPill";
import { Alerts } from "./pages/Alerts";
import { ItemDetail } from "./pages/ItemDetail";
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
  const ops = useOps(canBrowse);

  useEffect(() => {
    api.session().then(
      (value) => setSession(value),
      (err: unknown) => setSession({ authenticated: false, publicMarket: false, error: describe(err) }),
    );
  }, []);

  if (!session) return null;

  const refresh = () => api.session().then(setSession, (err: unknown) => setSession({ ...session, authenticated: false, error: describe(err) }));
  const { level, ageSec } = freshness(ops);

  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="brand">
          WoW Forever AH
        </Link>
        <nav className="nav" aria-label="Main">
          <Link to="/">Market</Link>
          <Link to="/alerts">Alerts &amp; Rules</Link>
          {session.authenticated && (
            <button type="button" className="btn" onClick={() => void api.logout().then(refresh, refresh)}>
              Log out
            </button>
          )}
        </nav>
        {canBrowse && <OpsPill ops={ops} />}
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

function Routes({ session, onLogin }: { session: State; onLogin: () => void }) {
  const { path } = useRouter();
  if (path === "/login") return session.authenticated ? <Navigate to="/" /> : <Login onLogin={onLogin} notice={session.error} />;
  if (!session.authenticated && !session.publicMarket) return <Navigate to="/login" />;
  if (path === "/") return <Market />;
  const item = matchPath("/item/:id", path);
  if (item) return <ItemDetail id={item.id!} />;
  if (path === "/alerts") return session.authenticated ? <Alerts /> : <Navigate to="/login" />;
  return (
    <section className="card">
      <h1>Not found</h1>
      <p className="muted">No page at {path}.</p>
    </section>
  );
}

