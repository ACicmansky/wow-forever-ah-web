import { useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api } from "../lib/api";

export function Login({ onLogin, notice }: { onLogin: () => void; notice?: string }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(password);
      onLogin();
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
      <p className="muted">This site is private: market data is read-only and only shown after sign-in.</p>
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
    </form>
  );
}
