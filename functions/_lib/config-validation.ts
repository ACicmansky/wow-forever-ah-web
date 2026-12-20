/**
 * Pure ES2022 validator & optimistic-concurrency write helpers for KV key `config:alerts`.
 * Shared by the Cloudflare Pages Function, the Vite dev mock, the Alerts UI, and unit tests.
 * Bounds match Segment 1 (`wow-forever-config` -> `tools/ah_alerts.py:validate_shared_alert_rules`),
 * except secret/local-only and unknown keys are hard-rejected on write (400) rather than stripped.
 */
import type { QuietHours, RuleSet, SharedAlertConfig, WatchlistEntry } from "../../src/types/ah";

export const MAX_CONFIG_BYTES = 64 * 1024;
export const MAX_LIST_ENTRIES = 200;
export const MAX_NAME_LEN = 200;
export const MAX_ACTOR_LEN = 64; // `updated_by` / envelope `actor`
export const MAX_RULE_NUMERIC = 1_000_000_000;
export const MAX_WATCHLIST_COPPER = 10_000_000_000;

export const FORBIDDEN_KEYS = new Set(["ntfy", "windows_toast", "webhook_url", "sell_exit", "craft_spike"]);

const TOP_LEVEL_KEYS = new Set([
  "version",
  "updated_at",
  "enabled",
  "quiet_hours",
  "cooldown_hours",
  "retrigger_improve_pct",
  "min_digest_interval_minutes",
  "max_alerts_per_digest",
  "keep_items",
  "thresholds",
  "updated_by",
]);

const QUIET_HOURS_KEYS = new Set(["enabled", "timezone", "start", "end", "watchlist_bypass_quiet"]);
const KEEP_ITEM_KEYS = new Set(["item_id", "name"]);
const WATCHLIST_KEYS = new Set(["item_id", "name", "max_unit_copper", "min_depth", "enabled"]);
const THRESHOLD_SECTIONS = new Set(["watchlist", "big_ticket", "raid_herb_cycle", "micro_reset", "commodity_dip"]);
const ENVELOPE_KEYS = new Set(["expected_version", "config", "actor"]);
const ACTOR = /^[A-Za-z0-9_.:@-]{1,64}$/;

const HH_MM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export type RuleName = "big_ticket" | "raid_herb_cycle" | "micro_reset" | "commodity_dip";
export type FieldKind = "bool" | "number" | "int" | "nullable_int";

/** Known threshold keys matching `tools/cloud_alerts_config.json` defaults. */
export const RULE_SCHEMAS: Record<RuleName, Record<string, FieldKind>> = {
  big_ticket: {
    enabled: "bool",
    min_profit_copper: "int",
    min_roi_pct: "number",
    exclude_gear: "bool",
    max_days_of_supply: "number",
    max_cheap_qty: "int",
    max_bankroll_share: "number",
    gear_max_bankroll_share: "number",
    gear_deflation_pct: "number",
    max_cost_copper: "nullable_int",
    min_sold_low: "int",
    min_sold_bars: "int",
    min_confidence_ratio: "number",
    max_relist_noise: "number",
  },
  raid_herb_cycle: {
    enabled: "bool",
    cooldown_hours: "number",
    allow_retrigger: "bool",
  },
  micro_reset: {
    enabled: "bool",
    cooldown_hours: "number",
  },
  commodity_dip: {
    enabled: "bool",
    min_dip_pct: "number",
    min_sold_per_day: "number",
    max_absorption_hours: "number",
    max_day_drift_pct: "number",
    min_net_roi_pct: "number",
    min_depth_units: "int",
    max_bait_ratio: "number",
    max_vs_7d_median_ratio: "number",
    min_7d_bars: "int",
    max_trade_units: "int",
  },
};

export interface ValidationError {
  path: string;
  message: string;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationError[] };

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function joinPath(base: string, key: string): string {
  return base ? `${base}.${key}` : key;
}

function isFiniteNumberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function isSafeIntInRange(value: unknown, min: number, max: number = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function isValidTimezone(tz: string): boolean {
  if (!tz || tz.trim() !== tz || tz.length > 100 || /^[+-]/.test(tz)) return false;
  try {
    const resolved = new Intl.DateTimeFormat(undefined, { timeZone: tz }).resolvedOptions().timeZone;
    // Reject wrong-case variants (e.g. "Europe/prague", "utc") that V8 normalizes but Python ZoneInfo rejects.
    if (tz.toLowerCase() === resolved.toLowerCase() && tz !== resolved) return false;
    return true;
  } catch {
    return false;
  }
}

/** Recursively records every secret/channel/local-only key anywhere in a payload. */
function scanForbiddenKeys(value: unknown, path: string, errors: ValidationError[]): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) scanForbiddenKeys(value[i], `${path}[${i}]`, errors);
    return;
  }
  if (!isPlainObject(value)) return;
  for (const key of Object.keys(value)) {
    const keyPath = joinPath(path, key);
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push({ path: keyPath, message: `secret or local-only key "${key}" is not allowed in shared config` });
    }
    scanForbiddenKeys(value[key], keyPath, errors);
  }
}

function rejectUnknownKeys(obj: PlainObject, allowed: Set<string>, path: string, errors: ValidationError[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key) && !FORBIDDEN_KEYS.has(key)) {
      errors.push({ path: joinPath(path, key), message: `unknown key "${key}"` });
    }
  }
}

function validateRuleSet(raw: unknown, ruleName: RuleName, path: string, errors: ValidationError[]): RuleSet | undefined {
  if (!isPlainObject(raw)) {
    errors.push({ path, message: "must be an object" });
    return undefined;
  }
  const schema = RULE_SCHEMAS[ruleName];
  const allowed = new Set(Object.keys(schema));
  rejectUnknownKeys(raw, allowed, path, errors);

  const out: RuleSet = {};
  for (const [key, kind] of Object.entries(schema)) {
    if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) continue;
    const value = raw[key];
    const fieldPath = joinPath(path, key);
    if (kind === "bool") {
      if (typeof value !== "boolean") errors.push({ path: fieldPath, message: "must be a boolean" });
      else out[key] = value;
    } else if (kind === "number") {
      if (!isFiniteNumberInRange(value, 0, MAX_RULE_NUMERIC)) {
        errors.push({ path: fieldPath, message: `must be a finite number between 0 and ${MAX_RULE_NUMERIC}` });
      } else {
        out[key] = value;
      }
    } else if (kind === "int") {
      if (!isSafeIntInRange(value, 0, MAX_RULE_NUMERIC)) {
        errors.push({ path: fieldPath, message: `must be an integer between 0 and ${MAX_RULE_NUMERIC}` });
      } else {
        out[key] = value;
      }
    } else {
      if (value !== null && !isSafeIntInRange(value, 0, MAX_RULE_NUMERIC)) {
        errors.push({ path: fieldPath, message: `must be null or an integer between 0 and ${MAX_RULE_NUMERIC}` });
      } else {
        out[key] = value;
      }
    }
  }
  return out;
}

export function validateSharedAlertConfig(input: unknown, prefix = ""): ValidationResult<SharedAlertConfig> {
  const errors: ValidationError[] = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ path: prefix, message: "config must be a JSON object" }] };
  }

  scanForbiddenKeys(input, prefix, errors);
  rejectUnknownKeys(input, TOP_LEVEL_KEYS, prefix, errors);

  const out: SharedAlertConfig = { version: 0 };

  if (input.version !== undefined) {
    if (!isSafeIntInRange(input.version, 0)) {
      errors.push({ path: joinPath(prefix, "version"), message: "must be a non-negative integer" });
    } else {
      out.version = input.version;
    }
  }

  if (input.updated_at !== undefined) {
    if (!isFiniteNumberInRange(input.updated_at, 0, Number.MAX_SAFE_INTEGER)) {
      errors.push({ path: joinPath(prefix, "updated_at"), message: "must be a non-negative epoch timestamp" });
    } else {
      out.updated_at = input.updated_at;
    }
  }

  if (input.updated_by !== undefined) {
    const who = typeof input.updated_by === "string" ? input.updated_by.trim() : "";
    if (who.length < 1 || who.length > MAX_ACTOR_LEN) {
      errors.push({ path: joinPath(prefix, "updated_by"), message: `must be a non-empty string of at most ${MAX_ACTOR_LEN} chars` });
    } else {
      out.updated_by = who;
    }
  }

  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") {
      errors.push({ path: joinPath(prefix, "enabled"), message: "must be a boolean" });
    } else {
      out.enabled = input.enabled;
    }
  }

  if (input.cooldown_hours !== undefined) {
    if (!isFiniteNumberInRange(input.cooldown_hours, 0, 168)) {
      errors.push({ path: joinPath(prefix, "cooldown_hours"), message: "must be a number between 0 and 168" });
    } else {
      out.cooldown_hours = input.cooldown_hours;
    }
  }

  if (input.retrigger_improve_pct !== undefined) {
    if (!isFiniteNumberInRange(input.retrigger_improve_pct, 0, 100)) {
      errors.push({ path: joinPath(prefix, "retrigger_improve_pct"), message: "must be a number between 0 and 100" });
    } else {
      out.retrigger_improve_pct = input.retrigger_improve_pct;
    }
  }

  if (input.min_digest_interval_minutes !== undefined) {
    if (!isFiniteNumberInRange(input.min_digest_interval_minutes, 0, 1440)) {
      errors.push({
        path: joinPath(prefix, "min_digest_interval_minutes"),
        message: "must be a number between 0 and 1440",
      });
    } else {
      out.min_digest_interval_minutes = input.min_digest_interval_minutes;
    }
  }

  if (input.max_alerts_per_digest !== undefined) {
    if (!isSafeIntInRange(input.max_alerts_per_digest, 1, 50)) {
      errors.push({ path: joinPath(prefix, "max_alerts_per_digest"), message: "must be an integer between 1 and 50" });
    } else {
      out.max_alerts_per_digest = input.max_alerts_per_digest;
    }
  }

  if (input.quiet_hours !== undefined) {
    const qhPath = joinPath(prefix, "quiet_hours");
    if (!isPlainObject(input.quiet_hours)) {
      errors.push({ path: qhPath, message: "must be an object" });
    } else {
      const qh = input.quiet_hours;
      rejectUnknownKeys(qh, QUIET_HOURS_KEYS, qhPath, errors);
      const nextQh: Partial<QuietHours> = {};

      if (qh.enabled !== undefined) {
        if (typeof qh.enabled !== "boolean") errors.push({ path: joinPath(qhPath, "enabled"), message: "must be a boolean" });
        else nextQh.enabled = qh.enabled;
      }
      if (qh.start !== undefined) {
        if (typeof qh.start !== "string" || !HH_MM.test(qh.start)) {
          errors.push({ path: joinPath(qhPath, "start"), message: 'must be strict HH:MM ("00:00"–"23:59")' });
        } else {
          nextQh.start = qh.start;
        }
      }
      if (qh.end !== undefined) {
        if (typeof qh.end !== "string" || !HH_MM.test(qh.end)) {
          errors.push({ path: joinPath(qhPath, "end"), message: 'must be strict HH:MM ("00:00"–"23:59")' });
        } else {
          nextQh.end = qh.end;
        }
      }
      if (qh.timezone !== undefined) {
        if (typeof qh.timezone !== "string" || !isValidTimezone(qh.timezone)) {
          errors.push({ path: joinPath(qhPath, "timezone"), message: "must be a valid IANA timezone (e.g. Europe/Prague)" });
        } else {
          nextQh.timezone = qh.timezone;
        }
      }
      if (qh.watchlist_bypass_quiet !== undefined) {
        if (typeof qh.watchlist_bypass_quiet !== "boolean") {
          errors.push({ path: joinPath(qhPath, "watchlist_bypass_quiet"), message: "must be a boolean" });
        } else {
          nextQh.watchlist_bypass_quiet = qh.watchlist_bypass_quiet;
        }
      }
      out.quiet_hours = nextQh as QuietHours;
    }
  }

  if (input.keep_items !== undefined) {
    const keepPath = joinPath(prefix, "keep_items");
    if (!Array.isArray(input.keep_items)) {
      errors.push({ path: keepPath, message: "must be an array" });
    } else {
      if (input.keep_items.length > MAX_LIST_ENTRIES) {
        errors.push({ path: keepPath, message: `must have at most ${MAX_LIST_ENTRIES} entries` });
      }
      const seen = new Set<number>();
      const kept: { item_id: number; name: string }[] = [];
      for (let i = 0; i < input.keep_items.length; i++) {
        const entry = input.keep_items[i];
        const entryPath = `${keepPath}[${i}]`;
        if (!isPlainObject(entry)) {
          errors.push({ path: entryPath, message: "must be an object" });
          continue;
        }
        rejectUnknownKeys(entry, KEEP_ITEM_KEYS, entryPath, errors);
        let itemId: number | null = null;
        if (!isSafeIntInRange(entry.item_id, 1)) {
          errors.push({ path: joinPath(entryPath, "item_id"), message: "must be an integer >= 1" });
        } else if (seen.has(entry.item_id)) {
          errors.push({ path: joinPath(entryPath, "item_id"), message: `duplicate item_id ${entry.item_id}` });
        } else {
          seen.add(entry.item_id);
          itemId = entry.item_id;
        }
        let itemName: string | null = null;
        if (typeof entry.name === "string" && entry.name.trim().length >= 1 && entry.name.length <= MAX_NAME_LEN) {
          itemName = entry.name;
        } else {
          errors.push({ path: joinPath(entryPath, "name"), message: `must be a non-empty string (1..${MAX_NAME_LEN} chars)` });
        }
        if (itemId !== null && itemName !== null) kept.push({ item_id: itemId, name: itemName });
      }
      out.keep_items = kept;
    }
  }

  if (input.thresholds !== undefined) {
    const thPath = joinPath(prefix, "thresholds");
    if (!isPlainObject(input.thresholds)) {
      errors.push({ path: thPath, message: "must be an object" });
    } else {
      const th = input.thresholds;
      rejectUnknownKeys(th, THRESHOLD_SECTIONS, thPath, errors);
      const nextTh: NonNullable<SharedAlertConfig["thresholds"]> = {};

      if (th.watchlist !== undefined) {
        const wlPath = joinPath(thPath, "watchlist");
        if (!Array.isArray(th.watchlist)) {
          errors.push({ path: wlPath, message: "must be an array" });
        } else {
          if (th.watchlist.length > MAX_LIST_ENTRIES) {
            errors.push({ path: wlPath, message: `must have at most ${MAX_LIST_ENTRIES} entries` });
          }
          const seen = new Set<number>();
          const watchlist: WatchlistEntry[] = [];
          for (let i = 0; i < th.watchlist.length; i++) {
            const entry = th.watchlist[i];
            const entryPath = `${wlPath}[${i}]`;
            if (!isPlainObject(entry)) {
              errors.push({ path: entryPath, message: "must be an object" });
              continue;
            }
            rejectUnknownKeys(entry, WATCHLIST_KEYS, entryPath, errors);

            let itemId: number | null = null;
            if (!isSafeIntInRange(entry.item_id, 1)) {
              errors.push({ path: joinPath(entryPath, "item_id"), message: "must be an integer >= 1" });
            } else if (seen.has(entry.item_id)) {
              errors.push({ path: joinPath(entryPath, "item_id"), message: `duplicate item_id ${entry.item_id}` });
            } else {
              seen.add(entry.item_id);
              itemId = entry.item_id;
            }

            let name = "";
            if (entry.name !== undefined) {
              if (typeof entry.name !== "string" || entry.name.length > MAX_NAME_LEN) {
                errors.push({ path: joinPath(entryPath, "name"), message: `must be a string of at most ${MAX_NAME_LEN} chars` });
              } else {
                name = entry.name;
              }
            }

            let maxUnitCopper: number | null = null;
            if (!isSafeIntInRange(entry.max_unit_copper, 1, MAX_WATCHLIST_COPPER)) {
              errors.push({
                path: joinPath(entryPath, "max_unit_copper"),
                message: `must be an integer between 1 and ${MAX_WATCHLIST_COPPER}`,
              });
            } else {
              maxUnitCopper = entry.max_unit_copper;
            }

            let minDepth: number | null = null;
            if (!isSafeIntInRange(entry.min_depth, 1)) {
              errors.push({ path: joinPath(entryPath, "min_depth"), message: "must be an integer >= 1" });
            } else {
              minDepth = entry.min_depth;
            }

            let enabled = true;
            if (entry.enabled !== undefined) {
              if (typeof entry.enabled !== "boolean") {
                errors.push({ path: joinPath(entryPath, "enabled"), message: "must be a boolean" });
              } else {
                enabled = entry.enabled;
              }
            }

            if (itemId !== null && maxUnitCopper !== null && minDepth !== null) {
              watchlist.push({
                item_id: itemId,
                name,
                max_unit_copper: maxUnitCopper,
                min_depth: minDepth,
                enabled,
              });
            }
          }
          nextTh.watchlist = watchlist;
        }
      }

      for (const rule of ["big_ticket", "raid_herb_cycle", "micro_reset", "commodity_dip"] as const) {
        if (th[rule] !== undefined) {
          const validated = validateRuleSet(th[rule], rule, joinPath(thPath, rule), errors);
          if (validated) nextTh[rule] = validated;
        }
      }
      out.thresholds = nextTh;
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: out };
}

export interface ConfigWriteEnvelope {
  expected_version: number;
  config: SharedAlertConfig;
}

export type ParseWriteResult =
  | { ok: true; expectedVersion: number; config: SharedAlertConfig; actor: string | undefined }
  | { ok: false; status: 400; body: { error: string; message?: string; errors?: ValidationError[] } };

/**
 * Parses and validates the `POST /api/admin/config` JSON envelope:
 * `{ expected_version: number, config: SharedAlertConfig, actor?: string }`.
 */
export function parseConfigWriteBody(rawBody: string): ParseWriteResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, body: { error: "invalid_json", message: "Request body must be valid JSON." } };
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      status: 400,
      body: { error: "validation_failed", errors: [{ path: "", message: "body must be a JSON object" }] },
    };
  }

  const errors: ValidationError[] = [];
  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push({ path: key, message: `secret or local-only key "${key}" is not allowed in shared config` });
    } else if (!ENVELOPE_KEYS.has(key)) {
      errors.push({ path: key, message: `unknown key "${key}"` });
    }
  }

  const versionOk = isSafeIntInRange(parsed.expected_version, 0);
  if (!versionOk) {
    errors.push({ path: "expected_version", message: "must be a non-negative integer" });
  }
  const actorOk = parsed.actor === undefined || (typeof parsed.actor === "string" && ACTOR.test(parsed.actor));
  if (!actorOk) {
    errors.push({ path: "actor", message: `must be a string matching ${ACTOR}` });
  }

  const configResult = validateSharedAlertConfig(parsed.config, "config");
  if (!configResult.ok) errors.push(...configResult.errors);

  if (errors.length > 0 || !versionOk || !configResult.ok) {
    return { ok: false, status: 400, body: { error: "validation_failed", errors } };
  }

  return { ok: true, expectedVersion: parsed.expected_version as number, config: configResult.value, actor: parsed.actor as string | undefined };
}

export type PrepareSaveResult =
  | { ok: true; nextConfig: SharedAlertConfig; serialized: string }
  | {
      ok: false;
      status: 409;
      body: { error: "version_conflict"; current_version: number; current_config: SharedAlertConfig | null };
    };

/** Enforces optimistic locking against current KV state and stamps the next version, updated_at and updated_by (`actor`, or "web" for browser saves). */
export function prepareConfigSave(
  expectedVersion: number,
  config: SharedAlertConfig,
  currentRaw: string | null,
  nowSec: number = Math.floor(Date.now() / 1000),
  actor?: string,
): PrepareSaveResult {
  let currentVersion = 0;
  let currentConfig: SharedAlertConfig | null = null;
  if (currentRaw !== null) {
    try {
      const parsed = JSON.parse(currentRaw) as unknown;
      if (isPlainObject(parsed) && isSafeIntInRange(parsed.version, 0)) {
        currentVersion = parsed.version;
        currentConfig = parsed as unknown as SharedAlertConfig;
      }
    } catch {
      // Treat corrupted KV value as uninitialized so an authorized write can recover cleanly.
    }
  }

  if (expectedVersion !== currentVersion) {
    return {
      ok: false,
      status: 409,
      body: { error: "version_conflict", current_version: currentVersion, current_config: currentConfig },
    };
  }

  const nextConfig: SharedAlertConfig = {
    ...config,
    version: currentVersion + 1,
    updated_at: Math.floor(nowSec),
    updated_by: actor ?? "web",
  };
  return { ok: true, nextConfig, serialized: JSON.stringify(nextConfig) };
}
