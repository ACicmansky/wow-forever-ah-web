import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ItemIcon } from "./ItemIcon";

const BASE = "https://render.worldofwarcraft.com/forever-eu/icons/56";
const render = (props: Partial<Parameters<typeof ItemIcon>[0]>) => renderToStaticMarkup(createElement(ItemIcon, { icon: null, ...props }));

test("a stem renders a lazy, async-decoded, no-referrer image of the asked size with a quality-tinted frame", () => {
  const html = render({ icon: "132889", quality: "rare", size: 40, iconBaseUrl: BASE });
  expect(html).toContain(`src="${BASE}/132889.jpg"`);
  expect(html).toContain('loading="lazy"');
  expect(html).toContain('decoding="async"');
  expect(html).toMatch(/referrerpolicy="no-referrer"/i);
  expect(html).toContain('width="40"');
  expect(html).toContain('height="40"');
  expect(html).toContain("width:40px;height:40px");
  expect(html).toContain("mkt-icon-q-RARE"); // the quality class is upper-cased
  expect(html).toContain('alt=""'); // decorative: the name sits beside it
  expect(html).toContain("<img");
  expect(html).not.toContain("mkt-icon-placeholder");
});

test("a full Blizzard render URL passes through; an unknown base falls back to Blizzard's standard EU prefix", () => {
  const full = "https://render.worldofwarcraft.com/forever-us/icons/56/999.jpg";
  expect(render({ icon: full, iconBaseUrl: BASE })).toContain(`src="${full}"`);
  expect(render({ icon: "7" })).toContain('src="https://render.worldofwarcraft.com/forever-eu/icons/56/7.jpg"');
});

test("no icon, an empty stem, or anything not on Blizzard's render host is a same-size quality-tinted placeholder — never a broken image", () => {
  for (const icon of [null, undefined, "", "https://www.wowhead.com/icons/132889", "https://wowhead.com/x", "132889.jpg", "../1"]) {
    const html = render({ icon, quality: "EPIC", size: 24, iconBaseUrl: BASE });
    expect(html, String(icon)).not.toContain("<img");
    expect(html, String(icon)).toContain("mkt-icon-placeholder");
    expect(html, String(icon)).toContain("mkt-icon-q-EPIC");
    expect(html, String(icon)).toContain("width:24px;height:24px"); // the icon's box is kept: no layout shift
    expect(html, String(icon)).toContain('aria-hidden="true"');
  }
  expect(render({ icon: "132889", iconBaseUrl: null })).toContain("<img"); // a null base still falls back to Blizzard's prefix
  expect(render({ icon: "132889", iconBaseUrl: "https://cdn.example.com/icons" })).not.toContain("<img"); // a foreign base is refused
  expect(render({ icon: "132889" })).toContain("mkt-icon-q-UNKNOWN"); // no quality → neutral bronze ring
});
