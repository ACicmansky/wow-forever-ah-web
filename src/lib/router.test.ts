import { describe, expect, test } from "vitest";
import { loginPath, safeNextPath } from "./router";

describe("safeNextPath", () => {
  test.each(["/", "/alerts", "/alerts?add=12359", "/alerts?add=12359&tab=rules", "/item/15872", "/item/%E0"])("accepts the same-origin path %s", (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  test.each([
    null,
    undefined,
    "",
    "alerts",
    " /alerts",
    "//evil.example/alerts",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\u000b/evil.example",
    "/alerts\u0000",
    "/alerts\u007f",
    "/\\evil.example",
    "\\\\evil.example",
    "https://evil.example/alerts",
    "javascript:alert(1)",
    "/https://evil.example/alerts",
    "/alerts?next=javascript:alert(1)",
  ])("rejects %j (open redirects, scheme-like paths, anything not rooted here)", (path) => {
    expect(safeNextPath(path)).toBeNull();
  });
});

describe("loginPath", () => {
  test("keeps a safe path and its query as next", () => {
    expect(loginPath("/alerts?add=12359")).toBe("/login?next=%2Falerts%3Fadd%3D12359");
    expect(loginPath("/item/15872")).toBe("/login?next=%2Fitem%2F15872");
  });

  test("an unsafe next degrades to the bare /login", () => {
    expect(loginPath("//evil.example/alerts")).toBe("/login");
    expect(loginPath("/\t/evil.example")).toBe("/login");
    expect(loginPath("")).toBe("/login");
  });
});
