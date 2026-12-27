import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { StarButton } from "./StarButton";

const render = (props: Partial<Parameters<typeof StarButton>[0]>) =>
  renderToStaticMarkup(createElement(StarButton, { itemId: 13468, name: "Black Lotus", starred: false, onToggle: () => {}, ...props }));

test("a compact toggle: ☆ when not starred, ★ when starred, with aria-pressed and a name-specific label", () => {
  const off = render({});
  expect(off).toContain('aria-pressed="false"');
  expect(off).toContain('aria-label="Star Black Lotus"');
  expect(off).toContain("☆");
  expect(off).not.toContain("mkt-star-on");
  const on = render({ starred: true });
  expect(on).toContain('aria-pressed="true"');
  expect(on).toContain('aria-label="Remove Black Lotus from starred"');
  expect(on).toContain("★");
  expect(on).toContain("mkt-star-on");
  expect(off).toContain("<button");
  expect(off).not.toContain("Watchlist"); // distinct from the signed-in Alerts watchlist
});

test("with a label it reads Star / Starred", () => {
  expect(render({ withLabel: true })).toContain("<span>Star</span>");
  expect(render({ withLabel: true, starred: true })).toContain("<span>Starred</span>");
  expect(render({ withLabel: true })).toContain("mkt-star-labeled");
});
