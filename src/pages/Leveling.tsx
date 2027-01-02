/**
 * `/leveling` — the Profession Leveling Planner over the live `crafts` snapshot: the cheapest path from one skill
 * point to another with the Auction House's own prices, grouped into steps, with a copy-ready shopping list.
 * The whole view lives in the URL (`/leveling?prof=Alchemy&from=150&to=225&mode=net`), the solver is the pure
 * `src/lib/leveling.ts` (shared with the MCP's `plan_leveling`), and the empty / loading / 404 states mirror
 * the Crafts board's.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../lib/api";
import { CopyButton } from "../components/CopyButton";
import { ItemIcon } from "../components/ItemIcon";
import { Money } from "../components/Money";
import { WOW_CLASSES, parseWowClass, type ClassTier, type WowClass } from "../lib/classLeveling";
import { CRAFT_MAT_SOURCE_LABEL, DEFAULT_CRAFTS_QUERY, craftSourceLabel, type CraftsMeta } from "../lib/crafts";
import { csvFilename, downloadCsv } from "../lib/export";
import {
  DEFAULT_LEVELING_QUERY,
  EXCLUSIONS,
  EXCLUSION_LABEL,
  LEVELING_CSV_HEADER,
  MAX_SKILL_POINT,
  SHOPPING_CSV_HEADER,
  auctionatorLines,
  craftName,
  isShoppingEmpty,
  levelingCsvRows,
  levelingRecipes,
  needOf,
  planLeveling,
  shoppingCsvRows,
  shoppingListText,
  specsForProfession,
  type LevelingMode,
  type LevelingQuery,
  type LevelingStep,
  type ShoppingItem,
} from "../lib/leveling";
import { catalogIconBaseUrl, fetchCatalog, fetchCrafts, qualityClass } from "../lib/market";
import { craftsSearch, levelingSearch, parseLevelingQuery } from "../lib/url";
import { formatAge } from "../lib/useOps";
import { generatedAtMs } from "../types/ah";
import type { CatalogItem, CraftsPayload } from "../types/ah";
import { Link, useRouter } from "../lib/router";
import "../styles/market.css";

type Load =
  | { status: "loading" }
  | { status: "error"; error: string; notPublished: boolean }
  | { status: "ready"; payload: CraftsPayload; catalog: CatalogItem[] };

const MODE_OPTIONS: { value: LevelingMode; label: string; title: string }[] = [
  { value: "net", label: "Net of resale", title: "The reagent cost of every craft, less what the output sells for — but only for an output with an AH price and proven demand. Everything else is costed in full, as if kept." },
  { value: "mat_cost", label: "Mat cost", title: "The full reagent cost of every craft: keep everything, the cheapest pure outlay." },
];
type ShopSource = NonNullable<ShoppingItem["source"]>;
const WHERE: Record<ShopSource, string> = CRAFT_MAT_SOURCE_LABEL;
/** The badge a class-relevant step wears: why the planner preferred it over a cheaper craft. */
const TIER_LABEL: Record<ClassTier, string> = { core: "Core", useful: "Useful" };

const describe = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const pct = (chance: number): string => `${Math.round(chance * 100)}%`;
const round1 = (value: number): string => (Math.round(value * 10) / 10).toLocaleString("en-US");
const copper = (value: number): number => Math.round(value);
const skillRange = (from: number, to: number): string => `${from}–${to}`;
const allAllowed = (sources: readonly string[], meta: CraftsMeta): boolean => sources.length === 0 || meta.sources.every((source) => sources.includes(source));

export function Leveling() {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoad({ status: "loading" });
    // The catalog is only the join (names, icons): without it the planner still works with `Item #<id>`.
    void Promise.allSettled([fetchCrafts(), fetchCatalog()]).then(([crafts, catalog]) => {
      if (!alive) return;
      if (crafts.status === "rejected") {
        setLoad({ status: "error", error: describe(crafts.reason), notPublished: crafts.reason instanceof ApiError && crafts.reason.status === 404 });
        return;
      }
      setLoad({ status: "ready", payload: crafts.value, catalog: catalog.status === "fulfilled" ? catalog.value : [] });
    });
    return () => {
      alive = false;
    };
  }, [reloadTick]);

  return (
    <div className="mkt-stack">
      <header className="mkt-page-head">
        <h1>Leveling</h1>
        <p className="muted">The cheapest way from one skill point to the next with the live Auction House's prices — every step, its skill-up odds, and a copy-ready shopping list.</p>
      </header>
      {load.status === "loading" && (
        <section className="card mkt-state">
          <p className="muted">Loading the crafts snapshot…</p>
        </section>
      )}
      {load.status === "error" && (
        <section className="card mkt-deals-notice" role={load.notPublished ? "status" : "alert"}>
          <h2>{load.notPublished ? "Crafts snapshot not yet published" : "Could not load crafts"}</h2>
          <p className="muted">
            {load.notPublished ? "The planner prices recipes from the crafts snapshot, which is not published yet — it refreshes on the next hourly collector run." : load.error}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => setReloadTick((n) => n + 1)}>
            Retry
          </button>
        </section>
      )}
      {load.status === "ready" && <LevelingBoard payload={load.payload} catalog={load.catalog} iconBaseUrl={catalogIconBaseUrl()} />}
    </div>
  );
}

interface LevelingBoardProps {
  payload: CraftsPayload;
  catalog: readonly CatalogItem[];
  iconBaseUrl: string | null;
  /** Epoch ms, for the snapshot age (injectable in tests). */
  now?: number;
}

/** The controls, the plan and the shopping list over an already loaded payload. Pure: no fetching. */
export function LevelingBoard({ payload, catalog, iconBaseUrl, now = Date.now() }: LevelingBoardProps) {
  const { search, navigate } = useRouter();
  const meta: CraftsMeta = useMemo(
    () => ({ professions: payload.professions ?? [], specs: payload.specs ?? [], sources: payload.sources ?? [] }),
    [payload],
  );
  const defaultProfession = meta.professions[0] ?? "";
  const specsOf = (profession: string): string[] => specsForProfession(payload, profession);
  const recipes = useMemo(() => {
    const items = new Map(catalog.map((item) => [item.item_id, item] as const));
    return levelingRecipes(
      payload,
      (id) => items.get(id)?.name ?? null,
      (id) => items.get(id)?.icon ?? null,
    );
  }, [payload, catalog]);
  // On mount the URL wins; the bare `/leveling` is the first profession, 1–300, net of resale. A `spec=` the profession
  // does not have is dropped, like any other junk value.
  const [initial] = useState(() => parseLevelingQuery(search, meta, defaultProfession, specsOf) ?? { ...DEFAULT_LEVELING_QUERY, profession: defaultProfession });
  const [query, setQuery] = useState<LevelingQuery>(initial);
  const plan = useMemo(() => planLeveling(recipes, query), [recipes, query]);

  // URL ⇄ state, as on the Crafts board: an external navigation is taken from the URL, a local edit is mirrored
  // into it with replaceState, and the URL is rewritten to its canonical form.
  const lastSearch = useRef(search);
  useEffect(() => {
    const searchChanged = lastSearch.current !== search;
    lastSearch.current = search;
    if (searchChanged) {
      const target = parseLevelingQuery(search, meta, defaultProfession, specsOf) ?? { ...DEFAULT_LEVELING_QUERY, profession: defaultProfession };
      if (levelingSearch(target, meta, defaultProfession) !== levelingSearch(query, meta, defaultProfession)) {
        setQuery(target);
        return;
      }
    }
    const canonical = levelingSearch(query, meta, defaultProfession);
    if (canonical !== search) {
      lastSearch.current = canonical;
      navigate(canonical ? `/leveling${canonical}` : "/leveling", { replace: true });
    }
  }, [search, query, navigate, meta, defaultProfession]);

  const update = (patch: Partial<LevelingQuery> | ((prev: LevelingQuery) => Partial<LevelingQuery>)) =>
    setQuery((prev) => ({ ...prev, ...(typeof patch === "function" ? patch(prev) : patch) }));
  const hasFilters =
    query.mode !== DEFAULT_LEVELING_QUERY.mode || query.sources.length > 0 || query.spec !== null || query.wowClass !== null || query.excludeBop || query.includeCooldowns || query.skip.length > 0;
  const resetFilters = () => update({ mode: DEFAULT_LEVELING_QUERY.mode, sources: [], spec: null, wowClass: null, excludeBop: false, includeCooldowns: false, skip: [] });
  /** With every source allowed, ticking one off allows all the others; then ticking adds and removes, and allowing every one clears the restriction. */
  const toggleSource = (source: string) =>
    update((prev) => {
      if (allAllowed(prev.sources, meta)) return { sources: meta.sources.filter((s) => s !== source) };
      const next = prev.sources.includes(source) ? prev.sources.filter((s) => s !== source) : [...prev.sources, source];
      return { sources: allAllowed(next, meta) ? [] : next };
    });

  if (meta.professions.length === 0) {
    return (
      <section className="card mkt-state" role="status">
        <p className="muted">The crafts snapshot carries no professions yet — nothing to plan with.</p>
      </section>
    );
  }

  const { steps, gaps } = plan;
  const excludedCount = EXCLUSIONS.reduce((sum, key) => sum + plan.excluded[key], 0);
  const exclusions = EXCLUSIONS.filter((key) => plan.excluded[key] > 0).map((key) => `${plan.excluded[key]} ${EXCLUSION_LABEL[key]}`);
  const range = skillRange(plan.from, plan.to);
  const shoppingText = shoppingListText(plan);
  const groups: [ShopSource, string, ShoppingItem[]][] = [
    ["ah", "Buy on the Auction House", plan.shopping.ah],
    ["vendor", "Vendor", plan.shopping.vendor],
    ["subcraft", "Craft yourself (cheaper than buying)", plan.shopping.subcraft],
  ];
  const shoppingRows = groups.filter(([, , items]) => items.length > 0);
  const craftsLink = craftsSearch({ ...DEFAULT_CRAFTS_QUERY, profession: plan.profession });
  // Only the professions with specializations offer one, and only their own.
  const professionSpecs = specsOf(plan.profession);

  return (
    <>
      <p className="muted mkt-deals-meta num">
        Exported {new Date(generatedAtMs(payload.generated_at)).toLocaleString()} · snapshot{" "}
        {payload.latest_snapshot_ts > 0 ? `${formatAge(Math.max(0, now / 1000 - payload.latest_snapshot_ts))} old` : "pending"} · house {payload.house_id} ·{" "}
        {payload.recipes.length.toLocaleString()} recipe{payload.recipes.length === 1 ? "" : "s"} ·{" "}
        <Link to={craftsLink ? `/crafts${craftsLink}` : "/crafts"}>these recipes on the Crafts board →</Link>
      </p>

      <section className="mkt-controls" aria-label="Leveling planner">
        <div className="mkt-filters">
          <select
            name="prof"
            className="mkt-select"
            aria-label="Profession"
            value={plan.profession}
            onChange={(e) => update((prev) => (e.target.value === prev.profession ? {} : { profession: e.target.value, spec: null, skip: [] }))}
          >
            {meta.professions.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>

          <div className="mkt-skill-inputs" role="group" aria-label="Skill range">
            <label htmlFor="level-from">From skill</label>
            <SkillInput id="level-from" value={query.from} onCommit={(from) => update({ from })} />
            <span aria-hidden="true">–</span>
            <label htmlFor="level-to">To skill</label>
            <SkillInput id="level-to" value={query.to} onCommit={(to) => update({ to })} />
          </div>

          <div className="mkt-seg" role="group" aria-label="Objective">
            {MODE_OPTIONS.map((opt) => (
              <button key={opt.value} type="button" className="mkt-seg-btn" aria-pressed={query.mode === opt.value} title={opt.title} onClick={() => update({ mode: opt.value })}>
                {opt.label}
              </button>
            ))}
          </div>

          {professionSpecs.length > 0 && (
            <select name="spec" className="mkt-select" aria-label="Specialization" value={query.spec ?? ""} onChange={(e) => update({ spec: e.target.value || null })}>
              <option value="">Any specialization</option>
              {professionSpecs.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          )}

          <select name="class" className="mkt-select" aria-label="Class" value={query.wowClass ?? ""} onChange={(e) => update({ wowClass: parseWowClass(e.target.value) })}>
            <option value="">Any class</option>
            {WOW_CLASSES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>

          {meta.sources.length > 1 && (
            <div className="mkt-seg mkt-seg-wrap" role="group" aria-label="Pattern sources">
              {meta.sources.map((source) => {
                const allowed = allAllowed(query.sources, meta) || query.sources.includes(source);
                return (
                  <button
                    key={source}
                    type="button"
                    className="mkt-seg-btn"
                    aria-pressed={allowed}
                    title={`${craftSourceLabel(source)} patterns — click to ${allowed ? "leave out" : "include"}`}
                    onClick={() => toggleSource(source)}
                  >
                    {craftSourceLabel(source)}
                  </button>
                );
              })}
            </div>
          )}

          <label className="mkt-check">
            <input type="checkbox" checked={query.excludeBop} onChange={(e) => update({ excludeBop: e.target.checked })} />
            <span>Exclude BoP outputs</span>
          </label>
          <label className="mkt-check">
            <input type="checkbox" checked={query.includeCooldowns} onChange={(e) => update({ includeCooldowns: e.target.checked })} />
            <span>Include transmutes (cooldown crafts)</span>
          </label>

          {hasFilters && (
            <button type="button" className="btn mkt-reset-btn" onClick={resetFilters}>
              Reset filters
            </button>
          )}
        </div>
      </section>

      <p className="muted mkt-craft-notes">
        A recipe's skill-up odds follow its colour: orange always, yellow falling from 100 % to 50 %, green from 50 % to nothing at gray; the expected crafts are
        1 ÷ odds per point. <strong>Net of resale</strong> credits an output's conservative sale price (the lower of the going price and the 7-day median, net of the 5 %
        AH cut, less the expected deposit) only when it has an AH price and proven demand — a BoP or illiquid craft costs its full reagents. Each reagent costs the cheapest
        of the AH going price, the <strong>base vendor price</strong> (no reputation discount), or a sub-craft from the same profession (listed as <em>craft yourself</em>).
        Transmutations are left out by default: a plan needing twenty of them is twenty days. A chosen <strong>class</strong> favours the crafts its characters
        use while leveling (badged <strong>Core</strong> or <strong>Useful</strong>) — as a ranking preference only, within 25 % of the cheapest craft at each point and for one
        or two copies of a piece of gear, never changing a price or blocking progression. Skill points nothing eligible can gain are reported as gaps.
      </p>

      <div className="mkt-summary">
        <span className="num">
          {steps.length === 0 ? (
            <strong>No step</strong>
          ) : (
            <>
              <strong>{steps.length}</strong> step{steps.length === 1 ? "" : "s"} · ≈ <strong>{round1(plan.totals.crafts)}</strong> crafts
            </>
          )}
          {" · "}
          {plan.eligible} of {plan.eligible + excludedCount} {(plan.eligible + excludedCount) === 1 ? "recipe" : "recipes"} usable
          {exclusions.length > 0 && <span className="muted"> · {exclusions.join(", ")}</span>}
        </span>
        <span className="num">
          mats <Money copper={copper(plan.totals.matCost)} />
          {plan.totals.resale > 0 && (
            <>
              {" · resale "}
              <Money copper={copper(plan.totals.resale)} />
            </>
          )}
          {plan.totals.deposit > 0 && (
            <>
              {" · deposit "}
              <Money copper={copper(plan.totals.deposit)} />
            </>
          )}
          {" · net "}
          <span className={plan.totals.net < 0 ? "mkt-deals-profit" : undefined}>
            <Money copper={copper(plan.totals.net)} />
          </span>
        </span>
        <span className="mkt-lvl-actions">
          <button type="button" className="btn" disabled={steps.length === 0} onClick={() => downloadCsv(csvFilename("leveling", plan.profession, range), LEVELING_CSV_HEADER, levelingCsvRows(plan))}>
            Download plan (CSV)
          </button>
          <CopyButton label="Copy shopping list" text={shoppingText} disabled={isShoppingEmpty(plan.shopping)} />
          <CopyButton label="Copy Auctionator searches" text={auctionatorLines(plan)} copiedLabel="Searches copied ✓" disabled={plan.shopping.ah.length === 0} />
          <button type="button" className="btn" disabled={isShoppingEmpty(plan.shopping)} onClick={() => downloadCsv(csvFilename("shopping", plan.profession, range), SHOPPING_CSV_HEADER, shoppingCsvRows(plan))}>
            Download shopping list (CSV)
          </button>
        </span>
      </div>

      {gaps.length > 0 && (
        <section className="card mkt-deals-notice" role="alert" aria-label="Skill gaps">
          <h2>
            Skill {gaps.map((gap) => skillRange(gap.from, gap.to - 1)).join(", ")} cannot be gained under these filters
          </h2>
          <p className="muted">
            Nothing eligible gives a skill point there: no recipe is learnable yet, or every candidate is gray, unpriced, or filtered out.
            {exclusions.length > 0 && ` Left out: ${exclusions.join(", ")}.`}
            {steps.length > 0 && " The plan covers the rest."}
          </p>
          {hasFilters && (
            <button type="button" className="btn" onClick={resetFilters}>
              Reset filters
            </button>
          )}
        </section>
      )}

      <section className="mkt-table-card" aria-label="Leveling plan">
        <div className="mkt-table-wrap">
          <table className="mkt-table mkt-lvl-table">
            <thead>
              <tr>
                <th scope="col" className="mkt-num">
                  Skill
                </th>
                <th scope="col">Craft</th>
                <th scope="col">Colour</th>
                <th scope="col" className="mkt-num">
                  Skill-up
                </th>
                <th scope="col" className="mkt-num">
                  Crafts
                </th>
                <th scope="col" className="mkt-num">
                  Mat cost
                </th>
                <th scope="col" className="mkt-num">
                  Resale
                </th>
                <th scope="col" className="mkt-num">
                  Net
                </th>
                <th scope="col">Pattern</th>
                <th scope="col">
                  <span className="muted">Plan around</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {steps.length === 0 && (
                <tr>
                  <td colSpan={10} className="mkt-state-cell">
                    <div className="mkt-state">
                      <p className="muted">
                        {plan.from === plan.to
                          ? `From and to skill are both ${plan.from} — nothing to level.`
                          : `No eligible recipe gives a skill point between ${plan.from} and ${plan.to}${plan.eligible === 0 ? ` — no recipe of ${plan.profession} passes the filters` : ""}.`}
                      </p>
                      {hasFilters && (
                        <button type="button" className="btn" onClick={resetFilters}>
                          Reset filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
              {steps.map((step) => (
                <StepRow
                  key={`${step.from}:${step.recipe.index}`}
                  step={step}
                  wowClass={plan.wowClass}
                  iconBaseUrl={iconBaseUrl}
                  onSkip={() => update((prev) => (prev.skip.includes(step.recipe.index) ? {} : { skip: [...prev.skip, step.recipe.index] }))}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {shoppingRows.length > 0 && (
        <section className="card mkt-lvl-shopping" aria-label="Shopping list">
          <h2>Shopping list</h2>
          <p className="muted num">
            Need is rounded up from the expected quantity ({round1(plan.totals.crafts)} crafts). Lines tagged <strong>{WHERE.subcraft}</strong> are cheaper to make from {plan.profession}'s own recipes than to buy.
          </p>
          <div className="mkt-table-wrap">
            <table className="mkt-table mkt-lvl-shopping-table">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Where</th>
                  <th scope="col" className="mkt-num">
                    Need
                  </th>
                  <th scope="col" className="mkt-num">
                    Expected
                  </th>
                  <th scope="col" className="mkt-num">
                    Unit
                  </th>
                  <th scope="col" className="mkt-num">
                    Cost
                  </th>
                </tr>
              </thead>
              <tbody>
                {shoppingRows.map(([source, title, items]) => (
                  <ShoppingGroup key={source} title={title} items={items} source={source} />
                ))}
              </tbody>
            </table>
          </div>
          <label className="mkt-lvl-text-label" htmlFor="leveling-shopping-text">
            Plain text (select and copy if the button is refused)
          </label>
          <textarea id="leveling-shopping-text" className="mkt-lvl-text num" readOnly rows={Math.min(14, shoppingText.split("\n").length)} value={shoppingText} />
        </section>
      )}
    </>
  );
}

function StepRow({ step, wowClass, iconBaseUrl, onSkip }: { step: LevelingStep; wowClass: WowClass | null; iconBaseUrl: string | null; onSkip: () => void }) {
  const { recipe } = step;
  const name = craftName(recipe);
  return (
    <tr>
      <td className="mkt-num">
        {step.from} → {step.to}
      </td>
      <td>
        <span className="mkt-item-cell">
          <ItemIcon icon={recipe.icon} quality={null} iconBaseUrl={iconBaseUrl} />
          {recipe.outputItemId > 0 ? (
            <Link to={`/item/${recipe.outputItemId}`} className={`mkt-item-link ${qualityClass(null)}`}>
              {name}
            </Link>
          ) : (
            <span className="mkt-item-link">{name}</span>
          )}
          {recipe.spellId > 0 && <span className="muted num"> spell #{recipe.spellId}</span>}
          {step.classTier && (
            <span className={`mkt-badge mkt-lvl-tier-${step.classTier}`} title={`${TIER_LABEL[step.classTier]} leveling craft for ${wowClass}`}>
              {TIER_LABEL[step.classTier]}
            </span>
          )}
        </span>
      </td>
      <td>
        {step.colors.map((color, i) => (
          <span key={color}>
            {i > 0 && " → "}
            <span className={`mkt-skill-${color}`}>{color}</span>
          </span>
        ))}
      </td>
      <td className="mkt-num">
        {pct(step.chanceStart)}
        {step.chanceEnd !== step.chanceStart && ` → ${pct(step.chanceEnd)}`}
      </td>
      <td className="mkt-num">≈ {round1(step.crafts)}</td>
      <td className="mkt-num">
        <Money copper={copper(step.matCost)} />
      </td>
      <td className="mkt-num">{step.resale > 0 ? <Money copper={copper(step.resale)} /> : <span className="muted">—</span>}</td>
      <td className={`mkt-num${step.net < 0 ? " mkt-deals-profit" : ""}`}>
        <Money copper={copper(step.net)} />
      </td>
      <td>
        <span className="mkt-craft-sources">
          {recipe.spec && <span className="mkt-badge mkt-meta-badge">{recipe.spec}</span>}
          {recipe.sources.length > 0 ? (
            recipe.sources.map((source) => (
              <span key={source} className="mkt-badge mkt-meta-badge">
                {craftSourceLabel(source)}
              </span>
            ))
          ) : (
            <span className="muted" title="The snapshot does not say where this pattern comes from">
              source unknown
            </span>
          )}
          {recipe.boe === 0 && <span className="mkt-badge mkt-craft-bop">BoP</span>}
        </span>
      </td>
      <td>
        <button type="button" className="mkt-lvl-skip" aria-label={`Plan around ${name}`} title="Leave this recipe out and plan around it" onClick={onSkip}>
          ×
        </button>
      </td>
    </tr>
  );
}

function ShoppingGroup({ title, items, source }: { title: string; items: readonly ShoppingItem[]; source: ShopSource }) {
  return (
    <>
      <tr className="mkt-lvl-group">
        <th colSpan={6} scope="colgroup">
          {title}
        </th>
      </tr>
      {items.map((item) => (
        <tr key={`${source}:${item.itemId}`}>
          <td>
            <Link to={`/item/${item.itemId}`} className="mkt-item-link">
              {item.name}
            </Link>
            <span className="mkt-item-id">#{item.itemId}</span>
            {source === "subcraft" && (
              <>
                {" "}
                <Link to={`/crafts?item=${item.itemId}`} className="muted">
                  which recipe →
                </Link>
              </>
            )}
          </td>
          <td>
            <span className={`mkt-badge ${source === "vendor" ? "mkt-deals-vendor" : source === "subcraft" ? "mkt-deals-subcraft" : "mkt-deals-med"}`}>{WHERE[source]}</span>
          </td>
          <td className="mkt-num">{needOf(item.qty).toLocaleString("en-US")}</td>
          <td className="mkt-num">{round1(item.qty)}</td>
          <td className="mkt-num">
            <Money copper={item.unitPrice} />
          </td>
          <td className="mkt-num">
            <Money copper={copper(item.cost)} />
          </td>
        </tr>
      ))}
    </>
  );
}

/** A skill bound typed as a whole number clamped to `[1, MAX_SKILL_POINT]`; an empty or invalid field keeps the last value and reopens as it on blur. */
function SkillInput({ id, value, onCommit }: { id: string; value: number; onCommit: (next: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      id={id}
      type="number"
      inputMode="numeric"
      min={1}
      max={MAX_SKILL_POINT}
      value={text}
      onChange={(e) => {
        const raw = e.target.value;
        if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) {
          const clamped = Math.min(MAX_SKILL_POINT, Math.max(1, Number(raw)));
          setText(String(clamped));
          if (clamped !== value) onCommit(clamped);
        } else {
          setText(raw);
        }
      }}
      onBlur={() => setText(String(value))}
    />
  );
}
