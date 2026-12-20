import { describe, expect, test } from "vitest";
import type { Env } from "../functions/_lib/auth";
import { onRequest as middleware } from "../functions/_middleware";
import {
  FORBIDDEN_KEYS,
  MAX_CONFIG_BYTES,
  MAX_LIST_ENTRIES,
  validateSharedAlertConfig,
} from "../functions/_lib/config-validation";
import { onRequestGet as getConfig, onRequestPost as postConfig } from "../functions/api/admin/config";
import type { SharedAlertConfig } from "../src/types/ah";
import { ctx, PASSWORD, SECRET, ORIGIN } from "./ctx";

const CONFIG_URL = `${ORIGIN}/api/admin/config`;
const DRY_RUN_URL = `${CONFIG_URL}?dry_run=1`;
const WRITE_TOKEN = "write-token-0123456789abcdef0123456789abcdef";
const bearer = { Authorization: `Bearer ${WRITE_TOKEN}` };

function writableEnv(initial: Record<string, string> = {}, overrides: Partial<Env> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const env: Env = {
    AH_KV: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    } as unknown as KVNamespace,
    AUTH_PASSWORD: PASSWORD,
    AUTH_SECRET: SECRET,
    ...overrides,
  };
  return { env, store };
}

function validConfig(overrides: Partial<SharedAlertConfig> = {}): SharedAlertConfig {
  return {
    version: 3,
    updated_at: 1797619590,
    enabled: true,
    cooldown_hours: 12,
    retrigger_improve_pct: 25,
    min_digest_interval_minutes: 30,
    max_alerts_per_digest: 5,
    quiet_hours: {
      enabled: true,
      timezone: "Europe/Prague",
      start: "04:00",
      end: "09:00",
      watchlist_bypass_quiet: false,
    },
    keep_items: [{ item_id: 6367, name: "Big Iron Fishing Pole" }],
    thresholds: {
      watchlist: [
        { item_id: 12359, name: "Thorium Bar", max_unit_copper: 1900, min_depth: 100, enabled: true },
        { item_id: 15872, name: "Arcanite Skeleton Key", max_unit_copper: 105000, min_depth: 2, enabled: true },
      ],
      big_ticket: {
        enabled: true,
        min_profit_copper: 50000,
        min_roi_pct: 30,
        exclude_gear: true,
        max_days_of_supply: 5,
        max_cheap_qty: 3,
        max_bankroll_share: 0.25,
        gear_max_bankroll_share: 0.15,
        gear_deflation_pct: 5,
        max_cost_copper: null,
        min_sold_low: 10,
        min_sold_bars: 10,
        min_confidence_ratio: 0.3,
        max_relist_noise: 6.5,
      },
      raid_herb_cycle: { enabled: true, cooldown_hours: 12, allow_retrigger: false },
      micro_reset: { enabled: false, cooldown_hours: 1 },
      commodity_dip: {
        enabled: false,
        min_dip_pct: 20,
        min_sold_per_day: 100,
        max_absorption_hours: 1,
        max_day_drift_pct: 10,
        min_net_roi_pct: 15,
        min_depth_units: 20,
        max_bait_ratio: 0.75,
        max_vs_7d_median_ratio: 1,
        min_7d_bars: 24,
        max_trade_units: 100,
      },
    },
    ...overrides,
  };
}

function sendPost(env: Env, body: string, headers: Record<string, string> = {}, url = CONFIG_URL) {
  return postConfig(ctx(env, { method: "POST", url, body, headers }));
}

describe("POST /api/admin/config — forbidden secrets & unknown keys", () => {
  test.each([...FORBIDDEN_KEYS])("hard-rejects secret/local-only key %s at top-level with 400 and never writes KV", async (key) => {
    const { env, store } = writableEnv();
    const payload = { expected_version: 0, config: { ...validConfig(), [key]: { secret: true } } };
    const res = await sendPost(env, JSON.stringify(payload));
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; errors: { path: string; message: string }[] };
    expect(json.error).toBe("validation_failed");
    expect(json.errors.some((e) => e.path.endsWith(key))).toBe(true);
    expect(store.has("config:alerts")).toBe(false);
  });

  test("hard-rejects forbidden keys nested inside thresholds, watchlist, quiet_hours, or envelope", async () => {
    const { env, store } = writableEnv();
    const nestedCases = [
      { expected_version: 0, config: { thresholds: { sell_exit: { enabled: true } } } },
      { expected_version: 0, config: { thresholds: { craft_spike: { enabled: true } } } },
      { expected_version: 0, config: { quiet_hours: { webhook_url: "https://hooks.example" } } },
      {
        expected_version: 0,
        config: {
          thresholds: {
            watchlist: [{ item_id: 12359, name: "Thorium Bar", max_unit_copper: 1900, min_depth: 10, enabled: true, ntfy: "x" }],
          },
        },
      },
      { expected_version: 0, windows_toast: true, config: { enabled: true } },
    ];
    for (const payload of nestedCases) {
      const res = await sendPost(env, JSON.stringify(payload));
      expect(res.status).toBe(400);
    }
    expect(store.size).toBe(0);
  });

  test("rejects unknown top-level, quiet_hours, thresholds, and rule keys", async () => {
    const { env } = writableEnv();
    const unknownCases = [
      { expected_version: 0, config: { bogus: 1 } },
      { expected_version: 0, config: { quiet_hours: { bogus: true } } },
      { expected_version: 0, config: { thresholds: { unknown_rule: { enabled: true } } } },
      { expected_version: 0, config: { thresholds: { big_ticket: { unknown_knob: 42 } } } },
      { expected_version: 0, extra_envelope: true, config: { enabled: true } },
    ];
    for (const payload of unknownCases) {
      const res = await sendPost(env, JSON.stringify(payload));
      expect(res.status).toBe(400);
    }
  });
});

describe("POST /api/admin/config — bounds, formats, and size limits", () => {
  test("rejects invalid JSON with 400 and oversized body (> 64 KB) with 413", async () => {
    const { env } = writableEnv();
    const badJson = await sendPost(env, "{not json");
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ error: "invalid_json" });

    const huge = "x".repeat(MAX_CONFIG_BYTES + 1);
    const tooBig = await sendPost(env, huge);
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toMatchObject({ error: "payload_too_large", max_bytes: MAX_CONFIG_BYTES });

    const spoofedHeader = await sendPost(env, "{}", { "Content-Length": String(MAX_CONFIG_BYTES + 10) });
    expect(spoofedHeader.status).toBe(413);
  });

  test("rejects out-of-bounds top-level numeric fields", async () => {
    const badTopLevel: Record<string, unknown>[] = [
      { cooldown_hours: -1 },
      { cooldown_hours: 169 },
      { cooldown_hours: "12" },
      { retrigger_improve_pct: -0.1 },
      { retrigger_improve_pct: 100.1 },
      { min_digest_interval_minutes: -1 },
      { min_digest_interval_minutes: 1441 },
      { max_alerts_per_digest: 0 },
      { max_alerts_per_digest: 51 },
      { max_alerts_per_digest: 5.5 },
      { enabled: "true" },
    ];
    for (const patch of badTopLevel) {
      const result = validateSharedAlertConfig(patch);
      expect(result.ok, JSON.stringify(patch)).toBe(false);
    }
    expect(validateSharedAlertConfig({ cooldown_hours: Number.NaN }).ok).toBe(false);
    expect(validateSharedAlertConfig({ cooldown_hours: Number.POSITIVE_INFINITY }).ok).toBe(false);
  });

  test("validates quiet_hours HH:MM format and IANA timezone strictly", () => {
    for (const badTime of ["9:00", "24:00", "04:60", "04:00:00", "-01:00", "", "ab:cd"]) {
      expect(validateSharedAlertConfig({ quiet_hours: { start: badTime } }).ok, badTime).toBe(false);
      expect(validateSharedAlertConfig({ quiet_hours: { end: badTime } }).ok, badTime).toBe(false);
    }
    for (const okTime of ["00:00", "04:00", "09:30", "23:59"]) {
      expect(validateSharedAlertConfig({ quiet_hours: { start: okTime, end: okTime } }).ok, okTime).toBe(true);
    }
    for (const badTz of ["Mars/Phobos", "", "   ", "+02:00", "Europe/prague", "utc"]) {
      expect(validateSharedAlertConfig({ quiet_hours: { timezone: badTz } }).ok, badTz).toBe(false);
    }
    for (const okTz of ["Europe/Prague", "UTC", "Etc/UTC", "America/New_York"]) {
      expect(validateSharedAlertConfig({ quiet_hours: { timezone: okTz } }).ok, okTz).toBe(true);
    }
  });

  test("rejects duplicate watchlist items, >200 watchlist entries, and out-of-range watchlist values", async () => {
    const { env } = writableEnv();

    const dup = await sendPost(
      env,
      JSON.stringify({
        expected_version: 0,
        config: {
          thresholds: {
            watchlist: [
              { item_id: 12359, name: "Thorium Bar", max_unit_copper: 1900, min_depth: 10, enabled: true },
              { item_id: 12359, name: "Thorium Bar dup", max_unit_copper: 1800, min_depth: 5, enabled: true },
            ],
          },
        },
      }),
    );
    expect(dup.status).toBe(400);
    expect(JSON.stringify(await dup.json())).toContain("duplicate item_id 12359");

    const makeList = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        item_id: i + 1,
        name: `Item ${i + 1}`,
        max_unit_copper: 100,
        min_depth: 1,
        enabled: true,
      }));
    expect(validateSharedAlertConfig({ thresholds: { watchlist: makeList(MAX_LIST_ENTRIES) } }).ok).toBe(true);
    expect(validateSharedAlertConfig({ thresholds: { watchlist: makeList(MAX_LIST_ENTRIES + 1) } }).ok).toBe(false);

    const badEntries = [
      { item_id: 0, name: "Zero", max_unit_copper: 100, min_depth: 1, enabled: true },
      { item_id: 1.5, name: "Float", max_unit_copper: 100, min_depth: 1, enabled: true },
      { item_id: 1, name: "x".repeat(201), max_unit_copper: 100, min_depth: 1, enabled: true },
      { item_id: 1, name: "ZeroCap", max_unit_copper: 0, min_depth: 1, enabled: true },
      { item_id: 1, name: "HugeCap", max_unit_copper: 10_000_000_001, min_depth: 1, enabled: true },
      { item_id: 1, name: "FloatCap", max_unit_copper: 100.5, min_depth: 1, enabled: true },
      { item_id: 1, name: "ZeroDepth", max_unit_copper: 100, min_depth: 0, enabled: true },
      { item_id: 1, name: "BadEnabled", max_unit_copper: 100, min_depth: 1, enabled: "yes" },
    ];
    for (const entry of badEntries) {
      expect(validateSharedAlertConfig({ thresholds: { watchlist: [entry] } }).ok, JSON.stringify(entry)).toBe(false);
    }
  });

  test("validates keep_items and rule thresholds (including nullable max_cost_copper)", () => {
    expect(validateSharedAlertConfig({ keep_items: [{ item_id: 1, name: "   " }] }).ok).toBe(false);
    expect(validateSharedAlertConfig({ keep_items: [{ item_id: 0, name: "Pole" }] }).ok).toBe(false);
    expect(
      validateSharedAlertConfig({
        keep_items: [
          { item_id: 6367, name: "Big Iron Fishing Pole" },
          { item_id: 6367, name: "Duplicate" },
        ],
      }).ok,
    ).toBe(false);

    expect(validateSharedAlertConfig({ thresholds: { big_ticket: { max_cost_copper: null } } }).ok).toBe(true);
    expect(validateSharedAlertConfig({ thresholds: { big_ticket: { max_cost_copper: 1_000_000 } } }).ok).toBe(true);
    expect(validateSharedAlertConfig({ thresholds: { big_ticket: { max_cost_copper: -1 } } }).ok).toBe(false);
    expect(validateSharedAlertConfig({ thresholds: { big_ticket: { max_cost_copper: 1_000_000_001 } } }).ok).toBe(false);
    expect(validateSharedAlertConfig({ thresholds: { big_ticket: { min_profit_copper: null } } }).ok).toBe(false);
    expect(validateSharedAlertConfig({ thresholds: { big_ticket: { exclude_gear: 1 } } }).ok).toBe(false);
    expect(validateSharedAlertConfig({ thresholds: { commodity_dip: { min_depth_units: 10.5 } } }).ok).toBe(false);
    expect(validateSharedAlertConfig({ thresholds: { commodity_dip: { min_dip_pct: -5 } } }).ok).toBe(false);
  });
});

describe("POST /api/admin/config — optimistic locking, persistence, and auth gate", () => {
  test("works when KV starts empty: expected_version 0 saves version 1 with updated_at", async () => {
    const { env, store } = writableEnv();
    const before = Math.floor(Date.now() / 1000);
    const res = await sendPost(env, JSON.stringify({ expected_version: 0, config: validConfig({ version: 0 }) }));
    const after = Math.floor(Date.now() / 1000);

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const saved = (await res.json()) as SharedAlertConfig;
    expect(saved.version).toBe(1);
    expect(saved.updated_at).toBeGreaterThanOrEqual(before);
    expect(saved.updated_at).toBeLessThanOrEqual(after);
    expect(JSON.parse(store.get("config:alerts")!)).toEqual(saved);

    const fetched = await getConfig(ctx(env, { url: CONFIG_URL }));
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toEqual(saved);
  });

  test("bumps version, stamps updated_at, and writes plain JSON to KV on valid save", async () => {
    const initial = validConfig({ version: 3, updated_at: 1700000000 });
    const { env, store } = writableEnv({ "config:alerts": JSON.stringify(initial) });
    const edited = validConfig({ version: 99, updated_at: 123, cooldown_hours: 6 });

    const res = await sendPost(env, JSON.stringify({ expected_version: 3, config: edited }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const saved = (await res.json()) as SharedAlertConfig;
    expect(saved.version).toBe(4);
    expect(saved.updated_at).toBeGreaterThan(1700000000);
    expect(saved.cooldown_hours).toBe(6);
    expect(JSON.parse(store.get("config:alerts")!)).toEqual(saved);
  });

  test("returns 409 Conflict with current_version and current_config on stale expected_version", async () => {
    const initial = validConfig({ version: 5, cooldown_hours: 8 });
    const rawInitial = JSON.stringify(initial);
    const { env, store } = writableEnv({ "config:alerts": rawInitial });

    const res = await sendPost(env, JSON.stringify({ expected_version: 4, config: validConfig({ cooldown_hours: 1 }) }));
    expect(res.status).toBe(409);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      error: "version_conflict",
      current_version: 5,
      current_config: initial,
    });
    expect(store.get("config:alerts")).toBe(rawInitial);
  });

  test("returns 409 when KV is empty and caller sends expected_version > 0", async () => {
    const { env } = writableEnv();
    const res = await sendPost(env, JSON.stringify({ expected_version: 1, config: validConfig() }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "version_conflict",
      current_version: 0,
      current_config: null,
    });
  });

  test("middleware keeps POST /api/admin/config auth-gated even when PUBLIC_MARKET=true", async () => {
    const { env } = writableEnv({}, { PUBLIC_MARKET: "true" });
    const res = await middleware(
      ctx(env, { method: "POST", url: CONFIG_URL, body: JSON.stringify({ expected_version: 0, config: validConfig() }) }),
    );
    expect(res.status).toBe(401);
  });
});

describe("POST /api/admin/config — ?dry_run=1 preview and updated_by provenance", () => {
  const seeded = () => {
    const raw = JSON.stringify(validConfig({ version: 3, updated_at: 1700000000 }));
    return { ...writableEnv({ "config:alerts": raw }), raw };
  };

  test("?dry_run=1 returns the stamped would_save and never writes KV; a stale version is still 409", async () => {
    const { env, store, raw } = seeded();
    const res = await sendPost(env, JSON.stringify({ expected_version: 3, config: validConfig({ cooldown_hours: 6 }) }), bearer, DRY_RUN_URL);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      dry_run: true,
      would_save: { version: 4, cooldown_hours: 6, updated_by: "web" },
    });
    expect(store.get("config:alerts")).toBe(raw);

    const stale = await sendPost(env, JSON.stringify({ expected_version: 2, config: validConfig() }), bearer, DRY_RUN_URL);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "version_conflict", current_version: 3 });
    // The preview bumped nothing: the same expected_version still saves for real.
    expect((await sendPost(env, JSON.stringify({ expected_version: 3, config: validConfig({ cooldown_hours: 6 }) }), bearer)).status).toBe(200);
    expect(store.has("config:alerts")).toBe(true);
    expect(JSON.parse(store.get("config:alerts")!)).toMatchObject({ version: 4, cooldown_hours: 6 });
  });

  test("?dry_run with any value other than exactly \"1\" is 400 invalid_dry_run and never writes KV", async () => {
    const { env, store, raw } = seeded();
    const body = JSON.stringify({ expected_version: 3, config: validConfig({ cooldown_hours: 6 }) });
    for (const query of ["?dry_run=true", "?dry_run=0", "?dry_run=yes", "?dry_run=01", "?dry_run="]) {
      const res = await sendPost(env, body, {}, `${CONFIG_URL}${query}`);
      expect(res.status, query).toBe(400);
      expect(await res.json(), query).toEqual({ error: "invalid_dry_run" });
      expect(store.get("config:alerts"), query).toBe(raw);
    }
    // No dry_run parameter at all stays a normal save.
    expect((await sendPost(env, body)).status).toBe(200);
    expect(JSON.parse(store.get("config:alerts")!)).toMatchObject({ version: 4, cooldown_hours: 6 });
  });

  test("actor stamps updated_by; a save without actor (the browser) is stamped \"web\"", async () => {
    const { env, store } = seeded();
    const res = await sendPost(env, JSON.stringify({ expected_version: 3, actor: "crewmate-1", config: validConfig() }), bearer);
    const saved = (await res.json()) as SharedAlertConfig;
    expect(saved).toMatchObject({ version: 4, updated_by: "crewmate-1" });
    expect(JSON.parse(store.get("config:alerts")!)).toEqual(saved);

    // A client-supplied config.updated_by round-trips through validation but is always overwritten.
    const browser = await sendPost(env, JSON.stringify({ expected_version: 4, config: validConfig({ updated_by: "spoof" }) }));
    expect(((await browser.json()) as SharedAlertConfig).updated_by).toBe("web");
  });

  test("an invalid actor is 400 and never writes KV; exactly 64 chars of the allowed alphabet pass", async () => {
    const { env, store } = writableEnv();
    for (const actor of ["", "x".repeat(65), "has space", "sl/ash", "ünïcode", 42, null]) {
      const res = await sendPost(env, JSON.stringify({ expected_version: 0, actor, config: validConfig() }));
      expect(res.status, JSON.stringify(actor)).toBe(400);
      const body = (await res.json()) as { error: string; errors: { path: string; message: string }[] };
      expect(body.error).toBe("validation_failed");
      expect(body.errors.some((e) => e.path === "actor"), JSON.stringify(actor)).toBe(true);
    }
    expect(store.size).toBe(0);

    const maxActor = "crew.mate_1@host:rc-2".padEnd(64, "x");
    const res = await sendPost(env, JSON.stringify({ expected_version: 0, actor: maxActor, config: validConfig() }));
    expect(((await res.json()) as SharedAlertConfig).updated_by).toBe(maxActor);
  });

  test("updated_by is an optional trimmed string of at most 64 chars", () => {
    expect(validateSharedAlertConfig({ version: 1 })).toEqual({ ok: true, value: { version: 1 } });
    expect(validateSharedAlertConfig({ updated_by: "  crewmate-1  " })).toEqual({ ok: true, value: { version: 0, updated_by: "crewmate-1" } });
    for (const bad of ["", "   ", "x".repeat(65), 42, null]) {
      expect(validateSharedAlertConfig({ updated_by: bad }).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  test("forbidden keys are still 400 under a write bearer token: the gate opens, the validator does not", async () => {
    const { env, store } = writableEnv({}, { BOT_TOKEN_WRITE: WRITE_TOKEN });
    const context = ctx(env, {
      method: "POST",
      url: CONFIG_URL,
      body: JSON.stringify({ expected_version: 0, config: { ...validConfig(), ntfy: { topic: "secret" } } }),
      headers: bearer,
    });
    expect(await (await middleware(context)).text()).toBe("next");
    const res = await postConfig(context);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "validation_failed" });
    expect(store.size).toBe(0);
  });
});
