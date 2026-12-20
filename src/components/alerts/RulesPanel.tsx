import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { isValidTimezone, MAX_LIST_ENTRIES, MAX_RULE_NUMERIC } from "../../../functions/_lib/config-validation";
import { searchCatalog, type EditorAlertConfig, type RuleName } from "../../lib/alerts";
import { formatMoney, parseMoney } from "../../lib/money";
import { Link } from "../../lib/router";
import type { CatalogItem } from "../../types/ah";

interface RulesPanelProps {
  draft: EditorAlertConfig;
  catalog: CatalogItem[];
  resetKey: number;
  onChange: (updater: (prev: EditorAlertConfig) => EditorAlertConfig) => void;
  onInputErrorsChange: (errors: Record<string, string>) => void;
}

const COMMON_TIMEZONES = [
  "Europe/Prague",
  "UTC",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
];

type RuleFieldDef =
  | { key: string; label: string; kind: "bool" }
  | { key: string; label: string; kind: "money"; nullable?: boolean }
  | { key: string; label: string; kind: "number" | "int"; unit?: string };

interface RuleCardDef {
  rule: RuleName;
  title: string;
  desc: string;
  primary: RuleFieldDef[];
  advanced?: RuleFieldDef[];
}

const RULE_CARDS: RuleCardDef[] = [
  {
    rule: "big_ticket",
    title: "Big Ticket",
    desc: "High-margin underpriced listings backed by confident real sales.",
    primary: [
      { key: "min_profit_copper", label: "Min profit", kind: "money" },
      { key: "min_roi_pct", label: "Min ROI", kind: "number", unit: "%" },
      { key: "max_days_of_supply", label: "Max days of supply", kind: "number", unit: "days" },
      { key: "exclude_gear", label: "Exclude equippable gear", kind: "bool" },
    ],
    advanced: [
      { key: "max_cheap_qty", label: "Max cheap qty", kind: "int" },
      { key: "max_cost_copper", label: "Max cost cap", kind: "money", nullable: true },
      { key: "max_bankroll_share", label: "Max bankroll share", kind: "number", unit: "ratio" },
      { key: "gear_max_bankroll_share", label: "Gear max bankroll share", kind: "number", unit: "ratio" },
      { key: "gear_deflation_pct", label: "Gear deflation", kind: "number", unit: "%" },
      { key: "min_sold_low", label: "Min sold-low", kind: "int", unit: "units" },
      { key: "min_sold_bars", label: "Min sold bars", kind: "int", unit: "bars" },
      { key: "min_confidence_ratio", label: "Min confidence ratio", kind: "number", unit: "ratio" },
      { key: "max_relist_noise", label: "Max relist noise", kind: "number", unit: "ratio" },
    ],
  },
  {
    rule: "raid_herb_cycle",
    title: "Raid Herb Cycle",
    desc: "Weekly raid consumable buy/sell cycle cues.",
    primary: [
      { key: "cooldown_hours", label: "Cooldown", kind: "number", unit: "hours" },
      { key: "allow_retrigger", label: "Allow retrigger", kind: "bool" },
    ],
  },
  {
    rule: "micro_reset",
    title: "Micro Reset",
    desc: "Thin-wall commodity reset opportunities.",
    primary: [{ key: "cooldown_hours", label: "Cooldown", kind: "number", unit: "hours" }],
  },
  {
    rule: "commodity_dip",
    title: "Commodity Dip",
    desc: "Liquid commodity price dips gated against bait bars and falling knives.",
    primary: [
      { key: "min_dip_pct", label: "Min dip", kind: "number", unit: "%" },
      { key: "min_net_roi_pct", label: "Min net ROI", kind: "number", unit: "%" },
      { key: "min_sold_per_day", label: "Min sold / day", kind: "number", unit: "units" },
      { key: "min_depth_units", label: "Min depth", kind: "int", unit: "units" },
    ],
    advanced: [
      { key: "max_absorption_hours", label: "Max absorption", kind: "number", unit: "hours" },
      { key: "max_day_drift_pct", label: "Max day drift", kind: "number", unit: "%" },
      { key: "max_bait_ratio", label: "Max bait ratio", kind: "number", unit: "ratio" },
      { key: "max_vs_7d_median_ratio", label: "Max vs 7d median ratio", kind: "number", unit: "ratio" },
      { key: "min_7d_bars", label: "Min 7d bars", kind: "int", unit: "bars" },
      { key: "max_trade_units", label: "Max trade units", kind: "int", unit: "units" },
    ],
  },
];

const TOP_NUMBERS: {
  key: "cooldown_hours" | "retrigger_improve_pct" | "min_digest_interval_minutes" | "max_alerts_per_digest";
  label: string;
  unit: string;
  min: number;
  max: number;
  integer?: boolean;
}[] = [
  { key: "cooldown_hours", label: "Cooldown", unit: "hours, 0–168", min: 0, max: 168 },
  { key: "retrigger_improve_pct", label: "Retrigger improve", unit: "%, 0–100", min: 0, max: 100 },
  { key: "min_digest_interval_minutes", label: "Min digest interval", unit: "min, 0–1440", min: 0, max: 1440 },
  { key: "max_alerts_per_digest", label: "Max alerts per digest", unit: "1–50", min: 1, max: 50, integer: true },
];

const HH_MM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function RulesPanel({ draft, catalog, resetKey, onChange, onInputErrorsChange }: RulesPanelProps) {
  const [rawInputs, setRawInputs] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const [keepQuery, setKeepQuery] = useState("");
  const [keepId, setKeepId] = useState<number | null>(null);
  const [keepName, setKeepName] = useState("");
  const [keepError, setKeepError] = useState<string | null>(null);

  useEffect(() => {
    setRawInputs({});
    setFieldErrors({});
  }, [resetKey]);

  useEffect(() => {
    onInputErrorsChange(fieldErrors);
  }, [fieldErrors, onInputErrorsChange]);

  useEffect(() => () => onInputErrorsChange({}), [onInputErrorsChange]);

  const setFieldError = (key: string, err: string | null) => {
    setFieldErrors((prev) => {
      if (err === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      if (prev[key] === err) return prev;
      return { ...prev, [key]: err };
    });
  };

  const clearRaw = (key: string) => {
    if (fieldErrors[key]) return;
    setRawInputs((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const setRuleValue = (rule: RuleName, key: string, value: boolean | number | null) => {
    onChange((prev) => ({
      ...prev,
      thresholds: { ...prev.thresholds, [rule]: { ...prev.thresholds[rule], [key]: value } },
    }));
  };

  const renderNumberControl = (
    fieldKey: string,
    label: string,
    value: number,
    min: number,
    max: number,
    integer: boolean,
    unit: string | undefined,
    apply: (n: number) => void,
  ) => {
    const error = fieldErrors[fieldKey];
    return (
      <label key={fieldKey} className="alerts-field" htmlFor={fieldKey}>
        <span>
          {label} {unit && <span className="muted">({unit})</span>}
        </span>
        <input
          id={fieldKey}
          type="number"
          min={min}
          max={max}
          step={integer ? 1 : "any"}
          className={`num ${error ? "alerts-input-invalid" : ""}`}
          value={rawInputs[fieldKey] ?? String(value)}
          onChange={(event) => {
            const text = event.target.value;
            setRawInputs((prev) => ({ ...prev, [fieldKey]: text }));
            const num = Number(text);
            if (!text.trim() || !Number.isFinite(num)) {
              setFieldError(fieldKey, `${label} must be a valid number`);
            } else if (integer && !Number.isSafeInteger(num)) {
              setFieldError(fieldKey, `${label} must be a whole number`);
            } else if (num < min || num > max) {
              setFieldError(fieldKey, `${label} must be between ${min} and ${max}`);
            } else {
              setFieldError(fieldKey, null);
              apply(num);
            }
          }}
          onBlur={() => clearRaw(fieldKey)}
        />
        {error && <span className="error alerts-hint">{error}</span>}
      </label>
    );
  };

  const renderRuleField = (rule: RuleName, def: RuleFieldDef) => {
    const fieldKey = `${rule}.${def.key}`;
    const rawVal = draft.thresholds[rule][def.key];

    if (def.kind === "bool") {
      return (
        <label key={fieldKey} className="alerts-toggle alerts-toggle-align">
          <input
            type="checkbox"
            checked={Boolean(rawVal)}
            onChange={(event) => setRuleValue(rule, def.key, event.target.checked)}
          />
          <span>{def.label}</span>
        </label>
      );
    }

    if (def.kind === "money") {
      const value = rawVal === null || rawVal === undefined ? null : Number(rawVal);
      const error = fieldErrors[fieldKey];
      return (
        <label key={fieldKey} className="alerts-field" htmlFor={fieldKey}>
          <span>{def.label}</span>
          <input
            id={fieldKey}
            type="text"
            className={`num ${error ? "alerts-input-invalid" : ""}`}
            placeholder={def.nullable ? "No cap (blank = null)" : "e.g. 5g 00s"}
            value={rawInputs[fieldKey] ?? (value === null ? "" : formatMoney(value))}
            onChange={(event) => {
              const text = event.target.value;
              setRawInputs((prev) => ({ ...prev, [fieldKey]: text }));
              if (!text.trim()) {
                if (def.nullable) {
                  setFieldError(fieldKey, null);
                  setRuleValue(rule, def.key, null);
                } else {
                  setFieldError(fieldKey, `${def.label} is required (e.g. 5g, 50s, or copper)`);
                }
                return;
              }
              const parsed = parseMoney(text);
              if (parsed === null || !Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_RULE_NUMERIC) {
                setFieldError(fieldKey, `${def.label} must be valid money between 0c and ${formatMoney(MAX_RULE_NUMERIC)}`);
              } else {
                setFieldError(fieldKey, null);
                setRuleValue(rule, def.key, parsed);
              }
            }}
            onBlur={() => clearRaw(fieldKey)}
          />
          {error ? (
            <span className="error alerts-hint">{error}</span>
          ) : (
            <span className="alerts-hint num">
              {value === null ? "No cap (null)" : `= ${formatMoney(value)} (${value.toLocaleString()}c)`}
            </span>
          )}
        </label>
      );
    }

    return renderNumberControl(
      fieldKey,
      def.label,
      Number(rawVal ?? 0),
      0,
      MAX_RULE_NUMERIC,
      def.kind === "int",
      def.unit,
      (num) => setRuleValue(rule, def.key, num),
    );
  };

  const keptIds = useMemo(() => new Set(draft.keep_items.map((item) => item.item_id)), [draft.keep_items]);
  const keepMatches = useMemo(() => searchCatalog(catalog, keepQuery, 10), [catalog, keepQuery]);

  const handleAddKeep = (event: FormEvent) => {
    event.preventDefault();
    if (draft.keep_items.length >= MAX_LIST_ENTRIES) {
      setKeepError(`Keep list is limited to ${MAX_LIST_ENTRIES} items.`);
      return;
    }
    if (keepId === null || !Number.isSafeInteger(keepId) || keepId < 1) {
      setKeepError("Pick an item from the catalog or enter a positive item ID.");
      return;
    }
    if (keptIds.has(keepId)) {
      setKeepError(`Item #${keepId} is already in keep_items.`);
      return;
    }
    const cleanName = keepName.trim();
    if (!cleanName || cleanName.length > 200) {
      setKeepError("Name is required (1–200 chars).");
      return;
    }
    onChange((prev) => ({ ...prev, keep_items: [...prev.keep_items, { item_id: keepId, name: cleanName }] }));
    setKeepQuery("");
    setKeepId(null);
    setKeepName("");
    setKeepError(null);
  };

  const startInvalid = !HH_MM.test(draft.quiet_hours.start);
  const endInvalid = !HH_MM.test(draft.quiet_hours.end);
  const tzInvalid = !isValidTimezone(draft.quiet_hours.timezone);

  return (
    <div className="alerts-stack">
      <div className="alerts-scope-note">
        <strong>Shared cloud rules only:</strong> edits here save to Cloudflare Workers KV (<code>config:alerts</code>) for
        the hourly Blizzard collector. Local-only rules (<code>sell_exit</code>, <code>craft_spike</code>) and delivery
        channels/secrets (<code>ntfy</code> topics/tokens, <code>windows_toast</code>, <code>webhook_url</code>) stay
        strictly on your local PC / GitHub Secrets and are rejected if sent here.
      </div>

      {/* Delivery & Fatigue */}
      <section className="card">
        <div className="alerts-section-head">
          <div>
            <h2>Delivery &amp; Fatigue</h2>
            <p className="muted alerts-sub">Global delivery switch, cooldown spacing, quiet hours, and kept items.</p>
          </div>
          <label className="alerts-toggle">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => onChange((prev) => ({ ...prev, enabled: event.target.checked }))}
            />
            <span>Alerts enabled</span>
          </label>
        </div>

        <div className="alerts-grid">
          {TOP_NUMBERS.map((spec) =>
            renderNumberControl(spec.key, spec.label, draft[spec.key], spec.min, spec.max, Boolean(spec.integer), spec.unit, (num) =>
              onChange((prev) => ({ ...prev, [spec.key]: num })),
            ),
          )}
        </div>

        <hr className="alerts-divider" />

        <div className="alerts-subsection">
          <div className="alerts-section-head">
            <h3>Quiet Hours</h3>
            <label className="alerts-toggle">
              <input
                type="checkbox"
                checked={draft.quiet_hours.enabled}
                onChange={(event) =>
                  onChange((prev) => ({ ...prev, quiet_hours: { ...prev.quiet_hours, enabled: event.target.checked } }))
                }
              />
              <span>Quiet hours enabled</span>
            </label>
          </div>
          <div className="alerts-grid">
            <label className="alerts-field">
              <span>Start (HH:MM)</span>
              <input
                type="text"
                className={`num ${startInvalid ? "alerts-input-invalid" : ""}`}
                placeholder="04:00"
                value={draft.quiet_hours.start}
                onChange={(event) =>
                  onChange((prev) => ({ ...prev, quiet_hours: { ...prev.quiet_hours, start: event.target.value } }))
                }
              />
              {startInvalid && <span className="error alerts-hint">Use strict HH:MM (00:00–23:59)</span>}
            </label>
            <label className="alerts-field">
              <span>End (HH:MM)</span>
              <input
                type="text"
                className={`num ${endInvalid ? "alerts-input-invalid" : ""}`}
                placeholder="09:00"
                value={draft.quiet_hours.end}
                onChange={(event) =>
                  onChange((prev) => ({ ...prev, quiet_hours: { ...prev.quiet_hours, end: event.target.value } }))
                }
              />
              {endInvalid && <span className="error alerts-hint">Use strict HH:MM (00:00–23:59)</span>}
            </label>
            <label className="alerts-field">
              <span>Timezone (IANA)</span>
              <input
                type="text"
                list="alerts-tz-list"
                className={tzInvalid ? "alerts-input-invalid" : ""}
                placeholder="Europe/Prague"
                value={draft.quiet_hours.timezone}
                onChange={(event) =>
                  onChange((prev) => ({ ...prev, quiet_hours: { ...prev.quiet_hours, timezone: event.target.value } }))
                }
              />
              {tzInvalid && <span className="error alerts-hint">Enter a valid IANA timezone (e.g. Europe/Prague)</span>}
              <datalist id="alerts-tz-list">
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz} />
                ))}
              </datalist>
            </label>
            <label className="alerts-toggle alerts-toggle-align">
              <input
                type="checkbox"
                checked={draft.quiet_hours.watchlist_bypass_quiet}
                onChange={(event) =>
                  onChange((prev) => ({
                    ...prev,
                    quiet_hours: { ...prev.quiet_hours, watchlist_bypass_quiet: event.target.checked },
                  }))
                }
              />
              <span>Watchlist bypasses quiet hours</span>
            </label>
          </div>
        </div>

        <hr className="alerts-divider" />

        <div className="alerts-subsection">
          <h3>Keep Items ({draft.keep_items.length})</h3>
          <p className="muted alerts-sub">Personal items protected from flip/sell alerts.</p>
          {draft.keep_items.length > 0 && (
            <ul className="alerts-chips">
              {draft.keep_items.map((item) => (
                <li key={item.item_id} className="alerts-chip">
                  <Link to={`/item/${item.item_id}`}>{item.name}</Link>
                  <span className="muted num">#{item.item_id}</span>
                  <button
                    type="button"
                    className="alerts-chip-remove"
                    aria-label={`Remove ${item.name} from keep items`}
                    onClick={() =>
                      onChange((prev) => ({
                        ...prev,
                        keep_items: prev.keep_items.filter((k) => k.item_id !== item.item_id),
                      }))
                    }
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form className="alerts-keep-form" onSubmit={handleAddKeep}>
            <div className="alerts-picker">
              <input
                type="text"
                placeholder="Search item or enter item ID"
                value={keepQuery}
                onChange={(event) => {
                  const value = event.target.value;
                  setKeepQuery(value);
                  setKeepError(null);
                  const trimmed = value.trim();
                  setKeepId(/^\d+$/.test(trimmed) && Number(trimmed) >= 1 ? Number(trimmed) : null);
                }}
              />
              {keepQuery.trim() && keepId === null && keepMatches.length > 0 && (
                <ul className="alerts-suggestions" role="listbox" aria-label="Keep item matches">
                  {keepMatches.map((item) => (
                    <li key={item.item_id}>
                      <button
                        type="button"
                        className="alerts-suggestion-btn"
                        disabled={keptIds.has(item.item_id)}
                        onClick={() => {
                          setKeepId(item.item_id);
                          setKeepName(item.name ?? `Item #${item.item_id}`);
                          setKeepQuery(`${item.name ?? `Item #${item.item_id}`} (#${item.item_id})`);
                          setKeepError(null);
                        }}
                      >
                        <span>
                          {item.name ?? `Item #${item.item_id}`} <span className="muted num">#{item.item_id}</span>
                        </span>
                        {keptIds.has(item.item_id) && <span className="muted">kept</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <input
              type="text"
              placeholder="Item name"
              maxLength={200}
              value={keepName}
              onChange={(event) => {
                setKeepName(event.target.value);
                setKeepError(null);
              }}
            />
            <button type="submit" className="btn" disabled={keepId === null || !keepName.trim()}>
              Add keep item
            </button>
          </form>
          {keepError && (
            <p className="error alerts-inline-err" role="alert">
              {keepError}
            </p>
          )}
        </div>
      </section>

      {/* Rule Cards */}
      {RULE_CARDS.map((card) => (
        <section key={card.rule} className="card">
          <div className="alerts-section-head">
            <div>
              <h2>{card.title}</h2>
              <p className="muted alerts-sub">{card.desc}</p>
            </div>
            <label className="alerts-toggle">
              <input
                type="checkbox"
                checked={Boolean(draft.thresholds[card.rule].enabled)}
                onChange={(event) => setRuleValue(card.rule, "enabled", event.target.checked)}
              />
              <span>Enabled</span>
            </label>
          </div>
          <div className="alerts-grid">{card.primary.map((def) => renderRuleField(card.rule, def))}</div>
          {card.advanced && (
            <details className="alerts-details">
              <summary>Advanced thresholds</summary>
              <div className="alerts-grid alerts-details-body">
                {card.advanced.map((def) => renderRuleField(card.rule, def))}
              </div>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}
