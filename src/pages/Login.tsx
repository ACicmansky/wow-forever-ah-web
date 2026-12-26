import { useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api } from "../lib/api";
import { Link, useRouter } from "../lib/router";

interface LoginProps {
  /** Re-reads the session; resolves once the new cookie state is in React state. */
  onLogin: () => Promise<void>;
  /** Same-origin path (already validated) to open after signing in. */
  next: string;
  publicMarket: boolean;
  notice?: string;
}

export function Login({ onLogin, next, publicMarket, notice }: LoginProps) {
  const { navigate } = useRouter();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(password);
      await onLogin();
      navigate(next, { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 503
          ? "Sign-in is not configured on the server: set AUTH_PASSWORD and a 16+ character AUTH_SECRET."
          : err instanceof ApiError && err.status === 401
            ? "Wrong password."
            : err instanceof Error
              ? err.message
              : String(err),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card login" onSubmit={submit}>
      <h1>Sign in</h1>
      {publicMarket ? (
        <p className="muted">
          The Market is open to everyone — browse live prices, order books, and the best times to buy and sell
          without signing in. Signing in unlocks <strong>Alerts &amp; Rules</strong>: your watchlist and alert rules.
        </p>
      ) : (
        <p className="muted">This site is private: market data is read-only and only shown after sign-in.</p>
      )}
      {notice && (
        <div role="alert" className="banner">
          {notice}
        </div>
      )}
      <label>
        Password
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy || !password}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
      {publicMarket && (
        <Link to="/" className="mkt-back">
          ← Back to Market
        </Link>
      )}
    </form>
  );
}
