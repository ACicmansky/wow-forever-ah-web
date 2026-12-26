import { describe, expect, test } from "vitest";
import { DEFAULT_ICON_BASE_URL, resolveIconUrl } from "./icons";

const BASE = "https://render.worldofwarcraft.com/forever-eu/icons/56";
const FULL = "https://render.worldofwarcraft.com/forever-us/icons/56/132889.jpg";

describe("resolveIconUrl", () => {
  test("a stem expands under the catalog's icon_base_url as a .jpg", () => {
    expect(resolveIconUrl("132889", BASE)).toBe(`${BASE}/132889.jpg`);
    expect(resolveIconUrl("inv_misc_herb_02", BASE)).toBe(`${BASE}/inv_misc_herb_02.jpg`);
    expect(resolveIconUrl("a-b_C9", `${BASE}///`)).toBe(`${BASE}/a-b_C9.jpg`); // trailing slashes are normalized
    expect(resolveIconUrl("1", DEFAULT_ICON_BASE_URL)).toBe(`${DEFAULT_ICON_BASE_URL}/1.jpg`);
  });

  test("a full Blizzard render URL passes through untouched, whatever icon_base_url says", () => {
    expect(resolveIconUrl(FULL, BASE)).toBe(FULL);
    expect(resolveIconUrl(FULL, null)).toBe(FULL);
    expect(resolveIconUrl("https://render.worldofwarcraft.com/forever-eu/icons/56/x.png", undefined)).toBe(
      "https://render.worldofwarcraft.com/forever-eu/icons/56/x.png",
    );
  });

  test("no icon means no URL", () => {
    expect(resolveIconUrl(null, BASE)).toBeNull();
    expect(resolveIconUrl(undefined, BASE)).toBeNull();
    expect(resolveIconUrl("", BASE)).toBeNull(); // the exporter's "no icon" stem
  });

  test("a stem without a valid Blizzard render prefix is refused", () => {
    expect(resolveIconUrl("132889", null)).toBeNull();
    expect(resolveIconUrl("132889", undefined)).toBeNull();
    expect(resolveIconUrl("132889", "")).toBeNull();
    expect(resolveIconUrl("132889", "http://render.worldofwarcraft.com/forever-eu/icons/56")).toBeNull(); // not https
    expect(resolveIconUrl("132889", "https://render.worldofwarcraft.com.evil.example/icons/56")).toBeNull(); // look-alike host
    expect(resolveIconUrl("132889", "https://www.wowhead.com/icons")).toBeNull();
    expect(resolveIconUrl("132889", "https://cdn.example.com/icons")).toBeNull();
    expect(resolveIconUrl("132889", "//render.worldofwarcraft.com/forever-eu/icons/56")).toBeNull();
  });

  test("stems with anything but [A-Za-z0-9_-] are refused — no paths, queries, hosts, or tricks", () => {
    for (const icon of [
      "https://www.wowhead.com/icon=132889", // Wowhead hotlink
      "http://render.worldofwarcraft.com/forever-eu/icons/56/132889.jpg", // wrong scheme, not the trusted prefix
      "https://wowhead.com/icons/132889",
      "//evil.example/132889.jpg",
      "132889.jpg",
      "../132889",
      "56/132889",
      "132889?x=1",
      "132889#frag",
      "132 889",
      "132889\n",
      "é",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
    ]) {
      expect(resolveIconUrl(icon, BASE), icon).toBeNull();
    }
  });

  test("the Blizzard host is exact: a prefix that merely starts with its text is not it", () => {
    expect(resolveIconUrl("https://render.worldofwarcraft.com.evil.example/icons/56/1.jpg", BASE)).toBeNull();
    expect(resolveIconUrl("https://render.worldofwarcraft.com:8443/icons/56/1.jpg", BASE)).toBeNull(); // port ≠ the trusted prefix
    expect(resolveIconUrl("HTTPS://render.worldofwarcraft.com/forever-eu/icons/56/1.jpg", BASE)).toBeNull();
  });
});
