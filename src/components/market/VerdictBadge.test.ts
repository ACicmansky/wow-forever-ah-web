import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { VerdictBadge } from "./VerdictBadge";

const render = (verdict: Parameters<typeof VerdictBadge>[0]["verdict"]) => renderToStaticMarkup(createElement(VerdictBadge, { verdict }));

test("every verdict is a labelled badge in its own tone; no verdict is a muted dash", () => {
  expect(render("INSTANT BUY")).toBe('<span class="mkt-verdict mkt-verdict-instant-buy">INSTANT BUY</span>');
  expect(render("GREAT BUY")).toBe('<span class="mkt-verdict mkt-verdict-great-buy">GREAT BUY</span>');
  expect(render("OVERPRICED")).toBe('<span class="mkt-verdict mkt-verdict-overpriced">OVERPRICED</span>');
  expect(render(null)).toBe('<span class="muted">—</span>');
});
