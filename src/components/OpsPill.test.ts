import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import type { OpsPayload } from "../types/ah";
import { OpsDetails, OpsPill } from "./OpsPill";

const payload: OpsPayload = {
  schema_version: 1,
  generated_at: "2026-12-19T18:44:55Z",
  latest_snapshot_ts: 1797703374,
  houses: [{ source: "blizzard_api_house", region: "eu", ruleset_id: 1, house_id: 111, snapshot_id: 1091, last_modified_ts: 1797703373 }],
  item_count: 8,
  heartbeat: {
    format_version: 1,
    repo: "private/collector-repo",
    tag: "ah-data",
    last_run_ts: 1797703830,
    last_run_iso: "2026-12-19T18:10:30Z",
    last_new_snapshot_ts: 1797703374,
    last_new_snapshot_iso: "2026-12-19T18:02:54Z",
    last_modified_ts: 1797703374,
    status: "stored",
    consecutive_misses: 0,
    consecutive_errors: 1,
    last_error: "token expired for private/collector-repo",
    latest_increment: "inc-20261219-1802.json.gz",
    release_asset_count: 31,
    compacted_days: [],
    alerts_status: "suppressed",
  },
  alerts_status: "dry_run",
  config_version: 4,
  config_source: "kv",
};

const internals = ["inc-20261219-1802.json.gz", "private/collector-repo", "token expired", "last run", "consecutive error", "config v", "dry_run", "ah-data"];

const details = (authenticated: boolean) =>
  renderToStaticMarkup(createElement(OpsDetails, { data: payload, error: null, ageSec: 653, authenticated, now: 1797704027000 }));

test("public visitors get freshness, houses, and the export time — never collector or alert-config internals", () => {
  const html = details(false);
  for (const shown of ["Latest snapshot", "Age", "10m ago", "eu house 111", "snapshot 1091", "Exported"]) expect(html, shown).toContain(shown);
  for (const secret of internals) expect(html, secret).not.toContain(secret);
});

test("a signed-in session also sees the heartbeat, its last error and increment, and the alert config version", () => {
  const html = details(true);
  for (const shown of ["Collector", "last run", "1 consecutive error(s)", "token expired for private/collector-repo", "Increment", "inc-20261219-1802.json.gz", "Alerts", "config v4 (kv)"]) {
    expect(html, shown).toContain(shown);
  }
});

test("the pill and details render cleanly for a redacted public payload without heartbeat or alert metadata", () => {
  const publicOnly: OpsPayload = {
    schema_version: 1,
    generated_at: payload.generated_at,
    latest_snapshot_ts: payload.latest_snapshot_ts,
    houses: payload.houses,
    item_count: payload.item_count,
  };
  const pillHtml = renderToStaticMarkup(createElement(OpsPill, { ops: { data: publicOnly, error: null }, authenticated: false }));
  expect(pillHtml).toContain("8 items");
  expect(pillHtml).not.toContain("popover");
  for (const authenticated of [false, true]) {
    const detailHtml = renderToStaticMarkup(createElement(OpsDetails, { data: publicOnly, error: null, ageSec: 653, authenticated, now: 1797704027000 }));
    expect(detailHtml).toContain("eu house 111");
    expect(detailHtml).not.toContain("Alerts");
    expect(detailHtml).not.toContain("()");
  }
});

test("the reachability error is shown to everyone, signed in or not", () => {
  expect(details(false)).not.toContain("<dd class=\"error\">");
  const html = renderToStaticMarkup(createElement(OpsDetails, { data: null, error: "ops snapshot not published yet", ageSec: null, authenticated: false }));
  expect(html).toContain("ops snapshot not published yet");
  expect(html).toContain("no snapshot");
});
