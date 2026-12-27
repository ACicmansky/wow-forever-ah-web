/**
 * The compact funnel beside a column label: it opens a small obsidian popover anchored to the header with a
 * data-typed control per filter spec — WoW money / number / percent bounds, checkboxes, timing toggles, text —
 * kept inside the viewport (rightmost columns align right). Checkboxes, toggles, and text filter at once;
 * typed bounds apply on Enter or Apply. Escape, a click outside, or a scroll closes it. The trigger lights up
 * antique gold with a dot while the column has an active filter.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  boundInputText,
  isActiveValue,
  parseBoundInput,
  type BoundSpec,
  type ColumnFilter,
  type FilterValue,
  type RangeFilterSpec,
  type SelectFilter,
  type TextFilter,
  type TimingFilter,
  type TimingFilterSpec,
} from "../../lib/columnFilters";
import { placePopover } from "../../lib/floating";

interface BoundsDraft {
  min: string;
  max: string;
  activeNow: boolean;
  hasTiming: boolean;
}

type Drafts = Record<string, BoundsDraft>;

const MONEY_HINT = "WoW money — 50s, 2g 50s, 12s 30c; a plain number is gold (10 = 10g).";
const BLANK_DRAFT: BoundsDraft = { min: "", max: "", activeNow: false, hasTiming: false };
const NO_TIMING: TimingFilter = { min: null, max: null, activeNow: false, hasTiming: false };

/** Range and timing specs edit typed bounds (plus a timing spec's two toggles); text and select specs are instant. */
function isBounds<T>(filter: ColumnFilter<T>): filter is RangeFilterSpec<T> | TimingFilterSpec<T> {
  return filter.type !== "text" && filter.type !== "select";
}

function initialDrafts(filters: readonly ColumnFilter<never>[], values: Readonly<Record<string, FilterValue | undefined>>): Drafts {
  const drafts: Drafts = {};
  for (const filter of filters) {
    if (!isBounds(filter)) continue;
    const value = values[filter.key] as TimingFilter | undefined;
    drafts[filter.key] = {
      min: boundInputText(filter, value?.min ?? null),
      max: boundInputText(filter, value?.max ?? null),
      activeNow: value?.activeNow ?? false,
      hasTiming: value?.hasTiming ?? false,
    };
  }
  return drafts;
}

interface ControlProps<T> {
  filter: ColumnFilter<T>;
  value: FilterValue | undefined;
  draft: BoundsDraft | undefined;
  onDraft: (key: string, patch: Partial<BoundsDraft>) => void;
  onCommit: (key: string, value: FilterValue | undefined) => void;
  /** The parsed bounds of the draft, for inline validation. */
  parsed: { min: { value: number | null; error: string | null }; max: { value: number | null; error: string | null } };
}

/** One filter's control: a text box, a checkbox list, a Min / Max pair, or the timing toggles plus bounds. */
export function FilterControl<T>({ filter, value, draft, onDraft, onCommit, parsed }: ControlProps<T>) {
  switch (filter.type) {
    case "text": {
      const text = (value as TextFilter | undefined) ?? "";
      return (
        <label className="mkt-pop-field">
          <span className="mkt-pop-label">{filter.label}</span>
          <input
            type="text"
            className="mkt-pop-input"
            name={`filter-${filter.key}`}
            value={text}
            placeholder="Search by name"
            autoComplete="off"
            onChange={(event) => onCommit(filter.key, event.target.value)}
          />
        </label>
      );
    }
    case "select": {
      const picked = (value as SelectFilter | undefined) ?? [];
      return (
        <fieldset className="mkt-pop-field mkt-pop-checks">
          <legend className="mkt-pop-label">{filter.label}</legend>
          {filter.options.map((option) => (
            <label key={option.value} className="mkt-check">
              <input
                type="checkbox"
                name={`filter-${filter.key}`}
                checked={picked.includes(option.value)}
                onChange={(event) =>
                  // Option order, whatever the click order.
                  onCommit(
                    filter.key,
                    event.target.checked
                      ? filter.options.map((o) => o.value).filter((v) => v === option.value || picked.includes(v))
                      : picked.filter((v) => v !== option.value),
                  )
                }
              />
              <span>{option.label}</span>
            </label>
          ))}
        </fieldset>
      );
    }
    default: {
      const bounds = (
        <>
          <div className="mkt-pop-bounds">
            <BoundInput filter={filter} field="min" id={`${filter.key}-min`} label="Min" text={draft?.min ?? ""} parsed={parsed.min} onDraft={onDraft} />
            <BoundInput filter={filter} field="max" id={`${filter.key}-max`} label="Max" text={draft?.max ?? ""} parsed={parsed.max} onDraft={onDraft} />
          </div>
          {filter.type === "money" && <p className="mkt-pop-hint">{MONEY_HINT}</p>}
        </>
      );
      if (filter.type !== "timing") return <div className="mkt-pop-field"><span className="mkt-pop-label">{filter.label}</span>{bounds}</div>;
      return (
        <div className="mkt-pop-field">
          <span className="mkt-pop-label">{filter.label}</span>
          <div className="mkt-pop-checks">
            {(["activeNow", "hasTiming"] as const).map((flag) => (
              <label key={flag} className="mkt-check">
                <input
                  type="checkbox"
                  name={`filter-${filter.key}-${flag}`}
                  checked={draft?.[flag] ?? false}
                  onChange={(event) => onDraft(filter.key, { [flag]: event.target.checked })}
                />
                <span>{flag === "activeNow" ? "Active now" : "Has timing"}</span>
              </label>
            ))}
          </div>
          {filter.pct && bounds}
        </div>
      );
    }
  }
}

function BoundInput({
  filter,
  field,
  id,
  label,
  text,
  parsed,
  onDraft,
}: {
  filter: BoundSpec & { key: string };
  field: "min" | "max";
  id: string;
  label: string;
  text: string;
  parsed: { value: number | null; error: string | null };
  onDraft: (key: string, patch: Partial<BoundsDraft>) => void;
}) {
  const errorId = `${id}-error`;
  return (
    <label className="mkt-pop-bound" htmlFor={id}>
      <span className="mkt-pop-label">{label}</span>
      <input
        id={id}
        type="text"
        inputMode={filter.type === "money" || (filter.type === "number" && filter.integer) ? "numeric" : "decimal"}
        className={`mkt-pop-input${parsed.error ? " mkt-pop-invalid" : ""}`}
        value={text}
        placeholder={filter.type === "money" ? "e.g. 2g 50s" : filter.type === "pct" ? "%" : "0"}
        autoComplete="off"
        aria-invalid={parsed.error ? true : undefined}
        aria-describedby={parsed.error ? errorId : undefined}
        onChange={(event) => onDraft(filter.key, { [field]: event.target.value })}
      />
      {parsed.error && (
        <span id={errorId} className="mkt-pop-error">
          {parsed.error}
        </span>
      )}
    </label>
  );
}

interface ColumnFilterPopoverProps<T> {
  /** The column label: the trigger's accessible name (`Filter Low30`) and the dialog title. */
  label: string;
  filters: readonly ColumnFilter<T>[];
  values: Readonly<Record<string, FilterValue | undefined>>;
  onChange: (key: string, value: FilterValue | undefined) => void;
}

export function ColumnFilterPopover<T>({ label, filters, values, onChange }: ColumnFilterPopoverProps<T>) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties | null>(null);
  const [drafts, setDrafts] = useState<Drafts>({});
  const active = filters.some((filter) => isActiveValue(values[filter.key]));

  const commit = (key: string, value: FilterValue | undefined) => onChange(key, isActiveValue(value) ? value : undefined);
  const close = (restoreFocus = false) => {
    setOpen(false);
    setStyle(null);
    if (restoreFocus) triggerRef.current?.focus();
  };
  const openPanel = () => {
    setDrafts(initialDrafts(filters, values));
    setOpen(true);
  };

  // Anchored below the trigger, re-measured after every render so validation lines keep it inside the viewport.
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = rootRef.current?.getBoundingClientRect();
    const panel = panelRef.current?.getBoundingClientRect();
    if (!anchor || !panel) return;
    const next = placePopover(anchor, { width: panel.width, height: panel.height }, { width: window.innerWidth, height: window.innerHeight });
    setStyle((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node | null)) close();
    };
    const onScroll = () => close();
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  // Focus the first field so the keyboard lands inside the dialog.
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>("input")?.focus();
  }, [open]);

  const parsedBounds = filters.filter(isBounds).map((filter) => {
    const draft = drafts[filter.key];
    return { filter, min: parseBoundInput(filter, draft?.min ?? ""), max: parseBoundInput(filter, draft?.max ?? "") };
  });
  const valid = parsedBounds.every((p) => p.min.error === null && p.max.error === null);
  const hasBounds = parsedBounds.length > 0;

  const apply = () => {
    if (!valid) return;
    for (const { filter, min, max } of parsedBounds) {
      if (filter.type === "timing") {
        const draft = drafts[filter.key];
        commit(filter.key, { min: min.value, max: max.value, activeNow: draft?.activeNow ?? false, hasTiming: draft?.hasTiming ?? false });
      } else commit(filter.key, { min: min.value, max: max.value });
    }
    close(true);
  };
  const reset = () => {
    for (const filter of filters) commit(filter.key, undefined);
    close(true);
  };
  const onDraft = (key: string, patch: Partial<BoundsDraft>) => {
    // A timing toggle filters at once, on top of the bounds already committed; typed bounds wait for Apply.
    const filter = filters.find((f) => f.key === key);
    setDrafts((prev) => ({ ...prev, [key]: { ...(prev[key] ?? BLANK_DRAFT), ...patch } }));
    if (filter?.type === "timing" && ("activeNow" in patch || "hasTiming" in patch)) {
      const committed = (values[key] as TimingFilter | undefined) ?? NO_TIMING;
      commit(key, { min: committed.min, max: committed.max, activeNow: patch.activeNow ?? committed.activeNow, hasTiming: patch.hasTiming ?? committed.hasTiming });
    }
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLSpanElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "Enter" && hasBounds && (event.target as HTMLElement).tagName === "INPUT" && (event.target as HTMLInputElement).type === "text") {
      event.preventDefault();
      apply();
    }
  };

  return (
    <span className="mkt-filter" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className={`mkt-filter-btn${active ? " mkt-filter-on" : ""}${open ? " mkt-filter-open" : ""}`}
        aria-label={`Filter ${label}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={active ? `${label} filter active — edit or reset` : `Filter by ${label}`}
        onClick={() => (open ? close() : openPanel())}
      >
        <svg className="mkt-filter-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M1.5 2.5h13L9.5 8.4v4.6l-3-1.6V8.4z" fill="currentColor" />
        </svg>
        {active && <span className="mkt-filter-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div
          ref={panelRef}
          className="mkt-popover"
          role="dialog"
          aria-label={`${label} filter`}
          style={style ?? undefined}
        >
          {filters.map((filter) => {
            const bounds = parsedBounds.find((p) => p.filter === filter);
            return (
              <FilterControl
                key={filter.key}
                filter={filter}
                value={values[filter.key]}
                draft={drafts[filter.key]}
                onDraft={onDraft}
                onCommit={commit}
                parsed={bounds ? { min: bounds.min, max: bounds.max } : { min: { value: null, error: null }, max: { value: null, error: null } }}
              />
            );
          })}
          {parsedBounds.some((p) => p.min.value !== null && p.max.value !== null && p.min.value > p.max.value) && (
            <p className="mkt-pop-warning">Min is above max — nothing will match.</p>
          )}
          <div className="mkt-popover-actions">
            <button type="button" className="btn mkt-popover-reset" disabled={!active} onClick={reset}>
              Reset column
            </button>
            {hasBounds && (
              <button type="button" className="btn btn-primary mkt-popover-apply" disabled={!valid} onClick={apply}>
                Apply
              </button>
            )}
          </div>
        </div>
      )}
    </span>
  );
}
