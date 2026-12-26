import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError, lostSessionRedirect, redirectToLogin, request } from "./api";

const unauthorized = () => new Response('{"error":"unauthorized"}', { status: 401 });

function browserAt(pathname: string, search = "") {
  const replace = vi.fn();
  vi.stubGlobal("window", { location: { pathname, search, replace } });
  return replace;
}

afterEach(() => vi.unstubAllGlobals());

describe("401 → /login?next", () => {
  test("lostSessionRedirect keeps the path and query and refuses to loop on /login", () => {
    expect(lostSessionRedirect("/alerts", "?add=12359")).toBe("/login?next=%2Falerts%3Fadd%3D12359");
    expect(lostSessionRedirect("/item/15872", "")).toBe("/login?next=%2Fitem%2F15872");
    expect(lostSessionRedirect("/login", "?next=%2Falerts")).toBeNull();
    expect(lostSessionRedirect("/login/", "")).toBeNull();
    expect(lostSessionRedirect("//evil.example/alerts", "")).toBe("/login"); // unsafe → no next
  });

  test("request() sends the browser to /login?next=<here> on a 401 — except for /api/auth/* and when already on /login", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => unauthorized()));

    const onAlerts = browserAt("/alerts", "?add=12359");
    await expect(request("/api/admin/config")).rejects.toBeInstanceOf(ApiError);
    expect(onAlerts).toHaveBeenCalledWith("/login?next=%2Falerts%3Fadd%3D12359");

    const onItem = browserAt("/item/15872");
    await expect(request("/api/admin/alert-candidates")).rejects.toBeInstanceOf(ApiError);
    expect(onItem).toHaveBeenCalledWith("/login?next=%2Fitem%2F15872");

    const onLogin = browserAt("/login", "?next=%2Falerts");
    await expect(request("/api/admin/config")).rejects.toBeInstanceOf(ApiError); // a stale tab on /login
    await expect(request("/api/auth/login", { method: "POST", body: "{}" })).rejects.toBeInstanceOf(ApiError); // wrong password
    expect(onLogin).not.toHaveBeenCalled();
  });

  test("redirectToLogin is a no-op without a window (tests, SSR)", () => {
    expect(() => redirectToLogin()).not.toThrow();
  });

  test("non-401 errors never redirect", async () => {
    const replace = browserAt("/", "");
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"not_found"}', { status: 404 })));
    await expect(request("/api/market/ops")).rejects.toMatchObject({ status: 404 });
    expect(replace).not.toHaveBeenCalled();
  });
});
