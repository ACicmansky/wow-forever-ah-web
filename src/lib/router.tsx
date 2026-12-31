/** Minimal History-API router: `/`, `/item/:id`, `/deals`, `/crafts`, `/leveling`, `/alerts`, `/login` without a routing dependency. */
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";

interface RouterValue {
  path: string;
  search: string; // the query string with its `?`, or ""
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

const RouterContext = createContext<RouterValue | null>(null);

/** `/alerts/` is `/alerts`; the root keeps its slash. Off the page (SSR, tests) the location is the bare root. */
const normalize = (path: string): string => path.replace(/\/+$/, "") || "/";
const currentPath = (): string => (typeof window === "undefined" ? "/" : normalize(window.location.pathname));
const currentSearch = (): string => (typeof window === "undefined" ? "" : window.location.search);

export function Router({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState({ path: currentPath(), search: currentSearch() });
  useEffect(() => {
    const onPop = () => setRoute({ path: currentPath(), search: currentSearch() });
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    window.history[options?.replace ? "replaceState" : "pushState"](null, "", to);
    setRoute({ path: currentPath(), search: currentSearch() });
  }, []);
  const value = useMemo(() => ({ ...route, navigate }), [route, navigate]);
  return createElement(RouterContext.Provider, { value }, children);
}

export function useRouter(): RouterValue {
  const value = useContext(RouterContext);
  if (!value) throw new Error("useRouter() must be used inside <Router>");
  return value;
}

/** `matchPath("/item/:id", "/item/12359")` → `{ id: "12359" }`, or null when the pattern does not match. */
export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const patternParts = pattern.split("/");
  const pathParts = path.split("/");
  if (patternParts.length !== pathParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i++) {
    const expected = patternParts[i]!;
    const actual = pathParts[i]!;
    if (expected.startsWith(":")) {
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        return null; // malformed escape such as /item/%E0
      }
    } else if (expected !== actual) return null;
  }
  return params;
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; replace?: boolean };

/** A plain `<a>` that pushes history for normal left-clicks; modified clicks and new tabs stay native. */
export function Link({ to, replace, onClick, children, ...rest }: LinkProps) {
  const { path, navigate } = useRouter();
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    navigate(to, { replace });
  };
  return createElement("a", { ...rest, href: to, "aria-current": path === normalize(to) ? "page" : undefined, onClick: handleClick }, children);
}

/** Client-side redirect (replaces the history entry so Back does not bounce into the guard again). */
export function Navigate({ to }: { to: string }) {
  const { navigate } = useRouter();
  useEffect(() => navigate(to, { replace: true }), [to, navigate]);
  return null;
}

const SCHEME = /[a-zA-Z][a-zA-Z0-9+.-]*:/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const DUMMY_ORIGIN = "https://example.invalid";

/**
 * The `next` of `/login?next=…`: only a same-origin path with optional query (`/alerts?add=12359`), never
 * `//host`, `/\host`, a backslash, control characters, or anything with a URL scheme — anything else is null
 * so the caller falls back to its own default instead of redirecting off-site.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || CONTROL_CHARS.test(raw) || SCHEME.test(raw)) {
    return null;
  }
  try {
    if (new URL(raw, DUMMY_ORIGIN).origin !== DUMMY_ORIGIN) return null;
  } catch {
    return null;
  }
  return raw;
}

/** `/login?next=<path and query>` for a same-origin path; the bare `/login` when `next` is not safe. */
export function loginPath(next: string): string {
  const safe = safeNextPath(next);
  return safe ? `/login?next=${encodeURIComponent(safe)}` : "/login";
}
