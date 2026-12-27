/**
 * The tooltip's WoW card: a 32px framed icon, the quality-colored name, `#id` and a one-line subtitle, then
 * titled sections of label / value rows. One card per table row type (Market items and the three Deals
 * boards), all built from the row already on screen — no fetches.
 */
import type { ReactNode } from "react";
import type { BuyResellDeal, CatalogItem, CraftDeal, DisenchantDeal } from "../../types/ah";
import { formatDealPct } from "../../lib/deals";
import {
  CRAFT_MAT_SOURCE_LABEL,
  UNKNOWN,
  ahCut,
  craftName,
  craftSourceLabel,
  depthCap,
  dosDays,
  marginPct,
  netProfit,
  reagentCost,
  sellHour,
  sellPct,
  skillBand,
  soldPerDay,
  type CraftRow,
} from "../../lib/crafts";
import {
  BAIT_LOW30_RATIO,
  deltaClass,
  deltaPct,
  formatCompactDeltaPct,
  formatRate,
  formatDeltaPct,
  itemDisplayName,
  itemKind,
  qualityClass,
} from "../../lib/market";
import { describeVerdict, effectivePrice, verdictForItem } from "../../lib/verdict";
import { ItemIcon } from "../ItemIcon";
import { Money } from "../Money";
import { SellWindow, TimingCell } from "./TimingCell";
import { VerdictBadge } from "./VerdictBadge";

/** The capped material list of a tooltip card. */
const MATS_SHOWN = 4;

function TipCard({ icon, quality, name, itemId, subtitle, iconBaseUrl, children }: { icon: string | null; quality: string | null; name: string; itemId: number; subtitle: string; iconBaseUrl: string | null; children: ReactNode }) {
  return (
    <div className="mkt-tip">
      <div className="mkt-tip-head">
        <ItemIcon icon={icon} quality={quality} size={32} iconBaseUrl={iconBaseUrl} />
        <div className="mkt-tip-title">
          <span className={`mkt-tip-name ${qualityClass(quality)}`}>{name}</span>
          <span className="mkt-tip-sub num">
            #{itemId}
            {subtitle && ` · ${subtitle}`}
          </span>
        </div>
      </div>
      {children}
    </div>
  );
}

function TipSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mkt-tip-section">
      <span className="mkt-tip-heading">{title}</span>
      {children}
    </div>
  );
}

function TipRow({ label, tone = "", children }: { label: string; tone?: string; children: ReactNode }) {
  return (
    <div className="mkt-tip-row">
      <span className="mkt-tip-k">{label}</span>
      <span className={`mkt-tip-v num${tone ? ` ${tone}` : ""}`}>{children}</span>
    </div>
  );
}

function Demand({ value }: { value: CatalogItem["demand_conf"] }) {
  return <span className={`mkt-dem mkt-dem-${value}`}>{value}</span>;
}

/** `Commodity`, `Equipment · iLvl N · Req M` (levels only when nonzero), or `Item`. */
export function itemSubtitle(item: CatalogItem): string {
  const kind = itemKind(item);
  if (kind === "COM") return "Commodity";
  const parts = [kind === "EQP" ? "Equipment" : "Item"];
  if (item.item_level > 0) parts.push(`iLvl ${item.item_level}`);
  if (item.required_level > 0) parts.push(`Req ${item.required_level}`);
  return parts.join(" · ");
}

/** A Market row: verdict line, prices (bait flagged), both timing windows, and liquidity. */
export function ItemTooltipCard({ item, windowLabels, iconBaseUrl }: { item: CatalogItem; windowLabels: readonly string[]; iconBaseUrl: string | null }) {
  const pct = deltaPct(item);
  const verdict = verdictForItem(item);
  const bait = item.low30 > 0 && item.min_price > 0 && item.min_price < item.low30 * BAIT_LOW30_RATIO;
  return (
    <TipCard icon={item.icon} quality={item.quality} name={itemDisplayName(item)} itemId={item.item_id} subtitle={itemSubtitle(item)} iconBaseUrl={iconBaseUrl}>
      <div className="mkt-tip-verdict">
        <VerdictBadge verdict={verdict} />
        <span>
          {verdict
            ? describeVerdict(verdict, effectivePrice(item), item.median_7d, item.sell_price, item.median_24h)
            : "No verdict — no live listing or no 7-day baseline."}
        </span>
      </div>
      <TipSection title="Prices">
        <TipRow label="Now (Low30)">{item.low30 > 0 ? <Money copper={item.low30} /> : "—"}</TipRow>
        <TipRow label="Min" tone={bait ? "mkt-price-bait" : undefined}>
          {item.min_price > 0 ? (
            <>
              <Money copper={item.min_price} />
              {bait && " · bait?"}
            </>
          ) : (
            "—"
          )}
        </TipRow>
        {item.median_24h !== null && item.median_24h > 0 && (
          <TipRow label="24h Med">
            <Money copper={item.median_24h} />
          </TipRow>
        )}
        <TipRow label="7d Med">
          {item.median_7d !== null && item.median_7d > 0 ? (
            <>
              <Money copper={item.median_7d} />
              {pct !== null && <span className={deltaClass(pct)}>{formatDeltaPct(pct)}</span>}
            </>
          ) : (
            "—"
          )}
        </TipRow>
        {item.sell_price > 0 && (
          <TipRow label="Vendor">
            <Money copper={item.sell_price} />
          </TipRow>
        )}
      </TipSection>
      <TipSection title="Timing">
        <TipRow label="Best Buy">
          <TimingCell hour={item.best_buy_hour} pct={item.best_buy_pct} side="buy" windowLabels={windowLabels} />
        </TipRow>
        <TipRow label="Best Sell">
          <TimingCell hour={item.best_sell_hour} pct={item.best_sell_pct} side="sell" windowLabels={windowLabels} />
        </TipRow>
      </TipSection>
      <TipSection title="Liquidity">
        <TipRow label="Supply">{item.supply.toLocaleString()}</TipRow>
        <TipRow label="Sold/day">{formatRate(item.sold_low_day)}</TipRow>
        <TipRow label="DoS">{item.dos !== null ? `${item.dos.toFixed(1)}d` : "—"}</TipRow>
        <TipRow label="Relist">{item.relist_noise !== null ? `${item.relist_noise.toFixed(2)}×` : "—"}</TipRow>
        <TipRow label="Demand">
          <Demand value={item.demand_conf} />
        </TipRow>
      </TipSection>
    </TipCard>
  );
}

function DealLiquidity({ supply, sold, dos, demand }: { supply?: number; sold?: number; dos?: number | null; demand: CatalogItem["demand_conf"] }) {
  return (
    <TipSection title="Liquidity">
      {supply !== undefined && <TipRow label="Supply">{supply.toLocaleString()}</TipRow>}
      {sold !== undefined && <TipRow label="Sold/day">{formatRate(sold)}</TipRow>}
      {dos !== undefined && <TipRow label="DoS">{dos !== null ? `${dos.toFixed(1)}d` : "—"}</TipRow>}
      <TipRow label="Demand">
        <Demand value={demand} />
      </TipRow>
    </TipSection>
  );
}

/** Buy & Resell: the buy, its exit and kind, discount, profit and margin, the sell window, liquidity. */
export function BuyResellTooltipCard({ deal, windowLabels, iconBaseUrl }: { deal: BuyResellDeal; windowLabels: readonly string[]; iconBaseUrl: string | null }) {
  return (
    <TipCard icon={deal.icon} quality={deal.quality} name={itemDisplayName(deal)} itemId={deal.item_id} subtitle={`Resell · ${deal.ref_kind === "vendor_floor" ? "Vendor Floor" : "7d Median"}`} iconBaseUrl={iconBaseUrl}>
      <TipSection title="Deal">
        <TipRow label="Buy At">
          <Money copper={deal.buy_price} />
        </TipRow>
        <TipRow label="Ref">
          <Money copper={deal.ref_price} />
          <span className={`mkt-badge ${deal.ref_kind === "vendor_floor" ? "mkt-deals-vendor" : "mkt-deals-med"}`}>{deal.ref_kind === "vendor_floor" ? "Vendor Floor" : "7d med"}</span>
        </TipRow>
        <TipRow label="Discount" tone="mkt-delta mkt-delta-good">
          {formatCompactDeltaPct(-deal.discount_pct)}
        </TipRow>
        <TipRow label="Net Profit" tone="mkt-deals-profit">
          <Money copper={deal.net_profit} />
        </TipRow>
        <TipRow label="Margin">{formatDealPct(deal.margin_pct)}</TipRow>
        <TipRow label="Best Sell">
          <SellWindow hour={deal.best_sell_hour} windowLabels={windowLabels}>
            {deal.best_sell_pct !== null ? formatCompactDeltaPct(deal.best_sell_pct) : ""}
          </SellWindow>
        </TipRow>
      </TipSection>
      <DealLiquidity supply={deal.supply} sold={deal.sold_low_day} dos={deal.dos} demand={deal.demand_conf} />
    </TipCard>
  );
}

/** Disenchant Flips: ilvl, the buy, the expected loot value, profit and margin, and the top materials. */
export function DisenchantTooltipCard({ deal, iconBaseUrl }: { deal: DisenchantDeal; iconBaseUrl: string | null }) {
  return (
    <TipCard icon={deal.icon} quality={deal.quality} name={itemDisplayName(deal)} itemId={deal.item_id} subtitle={`Disenchant · iLvl ${deal.item_level}`} iconBaseUrl={iconBaseUrl}>
      <TipSection title="Deal">
        <TipRow label="Buy At">
          <Money copper={deal.buy_price} />
        </TipRow>
        <TipRow label="DE Value">
          <Money copper={deal.de_value} />
        </TipRow>
        <TipRow label="Net Profit" tone="mkt-deals-profit">
          <Money copper={deal.net_profit} />
        </TipRow>
        <TipRow label="Margin">{formatDealPct(deal.margin_pct)}</TipRow>
      </TipSection>
      <DealLiquidity supply={deal.supply} demand={deal.demand_conf} />
      {deal.mats.length > 0 && (
        <TipSection title="Materials">
          {deal.mats.slice(0, MATS_SHOWN).map((mat) => (
            <TipRow key={mat.item_id} label={itemDisplayName(mat)}>
              {Math.round(mat.chance * 100)}% × {Number(mat.avg_qty.toFixed(2))} × <Money copper={mat.unit_price} /> = <Money copper={mat.expected_value} />
            </TipRow>
          ))}
          {deal.mats.length > MATS_SHOWN && <span className="muted">+{deal.mats.length - MATS_SHOWN} more</span>}
        </TipSection>
      )}
    </TipCard>
  );
}

/** Known Crafts: profession, reagent cost → sale price, profit and margin, the sell window, and the top reagents. */
export function CraftTooltipCard({ deal, windowLabels, iconBaseUrl }: { deal: CraftDeal; windowLabels: readonly string[]; iconBaseUrl: string | null }) {
  return (
    <TipCard icon={deal.icon} quality={deal.quality} name={itemDisplayName({ item_id: deal.output_item_id, name: deal.name })} itemId={deal.output_item_id} subtitle={`Craft · ${deal.profession}`} iconBaseUrl={iconBaseUrl}>
      <TipSection title="Deal">
        <TipRow label="Mat Cost">
          <Money copper={deal.mat_cost} />
        </TipRow>
        <TipRow label="Sale">
          <Money copper={deal.sale_price} />
        </TipRow>
        {deal.deposit !== undefined && (
          <TipRow label="Deposit">
            <Deposit deposit={deal.deposit} />
          </TipRow>
        )}
        <TipRow label="Net Profit" tone="mkt-deals-profit">
          <Money copper={deal.net_profit} />
        </TipRow>
        <TipRow label="Margin">{formatDealPct(deal.margin_pct)}</TipRow>
        <TipRow label="Best Sell">
          <SellWindow hour={deal.best_sell_hour} windowLabels={windowLabels} />
        </TipRow>
      </TipSection>
      <DealLiquidity sold={deal.sold_low_day} dos={deal.dos} demand={deal.demand_conf} />
      {deal.mats.length > 0 && (
        <TipSection title="Reagents">
          {deal.mats.slice(0, MATS_SHOWN).map((mat) => (
            <TipRow key={mat.item_id} label={itemDisplayName(mat)}>
              {mat.qty} × <Money copper={mat.unit_price} />
              {mat.source === "subcraft" && " (subcraft)"}
            </TipRow>
          ))}
          {deal.mats.length > MATS_SHOWN && <span className="muted">+{deal.mats.length - MATS_SHOWN} more</span>}
        </TipSection>
      )}
    </TipCard>
  );
}

/** `Req 250 · Yellow 275 · Green 300 · Gray 325` in the difficulty colours, and the band at the crafter's own skill. */
export function SkillBands({ req, yellow, green, gray, skill }: { req: number; yellow: number; green: number; gray: number; skill?: number | null }) {
  if (req < 0) return <>—</>;
  const band = skill !== null && skill !== undefined ? skillBand(req, yellow, green, gray, skill) : null;
  const at = (value: number, color: "orange" | "yellow" | "green" | "gray", label: string) =>
    value >= 0 ? (
      <span className={`mkt-skill-${color}${band === color ? " mkt-skill-at" : ""}`}>
        {label} {value}
      </span>
    ) : null;
  return (
    <span className="mkt-skill-bands">
      {at(req, "orange", "Req")}
      {yellow >= 0 && (
        <>
          {" "}· {at(yellow, "yellow", "Yellow")}
        </>
      )}
      {green >= 0 && (
        <>
          {" "}· {at(green, "green", "Green")}
        </>
      )}
      {gray >= 0 && (
        <>
          {" "}· {at(gray, "gray", "Gray")}
        </>
      )}
      {band && (
        <span className={`mkt-skill-${band} mkt-skill-at mkt-skill-now`}>
          {" "}· {band} at {skill}
        </span>
      )}
    </span>
  );
}

/** The deposit line: copper, `none`, or the unknown marker (never a pretend 0). */
function Deposit({ deposit }: { deposit: number }) {
  if (deposit === UNKNOWN) {
    return (
      <span className="mkt-craft-deposit-unknown" title="Deposit unknown: a custom item Blizzard's static API does not know has no vendor sell price, so the expected deposit cannot be estimated and is not deducted">
        unknown — not deducted
      </span>
    );
  }
  return deposit > 0 ? <Money copper={deposit} /> : <>none</>;
}

/** The full reagent cost breakdown of a `/crafts` row: recipe facts, the money line by line, every reagent with its source, liquidity. */
export function CraftBreakdown({ row, windowLabels, skill }: { row: CraftRow; windowLabels: readonly string[]; skill?: number | null }) {
  const solved = row.matCost !== UNKNOWN;
  const cut = ahCut(row);
  const net = netProfit(row);
  const margin = marginPct(row);
  const cap = depthCap(row);
  const sold = soldPerDay(row);
  const dos = dosDays(row);
  const pct = sellPct(row);
  const reagentName = (reagent: CraftRow["reagents"][number]) => (reagent.name ? reagent.name : `Item #${reagent.itemId}`);
  return (
    <>
      <TipSection title="Recipe">
        <TipRow label="Profession">
          {row.profession || "—"}
          {row.spec && <span className="mkt-badge mkt-meta-badge">{row.spec}</span>}
        </TipRow>
        <TipRow label="Skill">
          <SkillBands req={row.req} yellow={row.yellow} green={row.green} gray={row.gray} skill={skill} />
        </TipRow>
        {(row.itemLevel > 0 || row.outputQty > 1) && (
          <TipRow label="Output">
            {row.itemLevel > 0 && <>iLvl {row.itemLevel}</>}
            {row.itemLevel > 0 && row.outputQty > 1 && " · "}
            {row.outputQty > 1 && <>{row.outputQty} per craft</>}
          </TipRow>
        )}
        {row.sources.length > 0 && (
          <TipRow label="Pattern">
            {row.sources.map(craftSourceLabel).join(", ")}
            {row.patternId > 0 && ` · #${row.patternId}`}
          </TipRow>
        )}
        {row.category && (
          <TipRow label="Category">
            {row.category}
          </TipRow>
        )}
        {row.boe !== 1 && (
          <TipRow label="Binding">
            {row.boe === 0 ? "Binds when picked up — never sold on the AH" : "Unverified custom item — binding unknown to Blizzard's data"}
          </TipRow>
        )}
      </TipSection>
      <TipSection title="Economics">
        <TipRow label="Mat Cost">
          {solved ? <Money copper={row.matCost} /> : "—"}
        </TipRow>
        <TipRow label="Sale">
          {row.salePrice > 0 ? (
            <>
              <Money copper={row.salePrice} />
              {row.outputQty > 1 && <span className="muted"> × {row.outputQty}</span>}
            </>
          ) : solved ? (
            <span title="No AH listing or 7-day median for the output: nothing to sell at">— no AH price</span>
          ) : (
            "—"
          )}
        </TipRow>
        <TipRow label="AH Cut (5%)">{cut === UNKNOWN ? "—" : <Money copper={cut} />}</TipRow>
        <TipRow label="Deposit">
          {net === null && row.deposit === UNKNOWN ? "—" : <Deposit deposit={row.deposit} />}
        </TipRow>
        <TipRow label="Net Profit" tone={net !== null && net > 0 ? "mkt-deals-profit" : net !== null && net < 0 ? "mkt-craft-loss" : undefined}>
          {net === null ? "—" : <Money copper={net} />}
        </TipRow>
        <TipRow label="Margin">{margin === null ? "—" : formatDealPct(margin)}</TipRow>
        <TipRow label="Depth Cap">
          {cap !== null ? (
            <>{cap.toLocaleString()} craft{cap === 1 ? "" : "s"}</>
          ) : solved ? (
            <span title="No reagent is bought off the AH, so supply caps nothing">—</span>
          ) : (
            "—"
          )}
        </TipRow>
      </TipSection>
      <TipSection title="Reagents">
        {row.reagents.length === 0 && <span className="muted">No reagents listed.</span>}
        {row.reagents.map((reagent, i) => {
          const lineCost = reagentCost(reagent);
          return (
            <div key={`${reagent.itemId}:${i}`} className="mkt-tip-reagent">
              <span className="mkt-tip-reagent-name">{reagentName(reagent)}</span>
              {reagent.source ? (
                <span className={`mkt-badge ${reagent.source === "vendor" ? "mkt-deals-vendor" : reagent.source === "subcraft" ? "mkt-deals-subcraft" : "mkt-deals-med"}`}>
                  {CRAFT_MAT_SOURCE_LABEL[reagent.source]}
                </span>
              ) : (
                <span />
              )}
              <span className="mkt-tip-reagent-math num">
                <span className="muted">#{reagent.itemId} · </span>
                {lineCost === UNKNOWN ? (
                  <span title="This reagent has no AH, vendor, or sub-craft price, so the recipe does not price">— unpriced</span>
                ) : (
                  <>
                    <span className="muted">{reagent.qty} ×</span> <Money copper={reagent.unitPrice} /> <span className="muted">=</span>{" "}
                    <Money copper={lineCost} />
                  </>
                )}
              </span>
            </div>
          );
        })}
      </TipSection>
      <TipSection title="Liquidity">
        <TipRow label="Demand">
          {row.demand ? <Demand value={row.demand} /> : "—"}
        </TipRow>
        <TipRow label="Sold/day">{sold !== null ? formatRate(sold) : "—"}</TipRow>
        <TipRow label="DoS">{dos !== null ? `${dos.toFixed(1)}d` : "—"}</TipRow>
        <TipRow label="Best Sell">
          <SellWindow hour={sellHour(row)} windowLabels={windowLabels}>
            {pct !== null ? formatCompactDeltaPct(pct) : ""}
          </SellWindow>
        </TipRow>
      </TipSection>
    </>
  );
}

/** A `/crafts` row: the output, then the full reagent cost breakdown (every reagent, its source tag, the AH cut, the deposit, net, depth cap, skill bands). */
export function CraftRowTooltipCard({ row, windowLabels, iconBaseUrl, skill }: { row: CraftRow; windowLabels: readonly string[]; iconBaseUrl: string | null; skill?: number | null }) {
  const binding = row.boe === -1 ? " · Unverified" : row.boe === 0 ? " · BoP" : "";
  return (
    <TipCard icon={row.icon} quality={row.quality} name={craftName(row)} itemId={row.outputItemId} subtitle={`Craft · ${row.profession || "—"}${binding}`} iconBaseUrl={iconBaseUrl}>
      <CraftBreakdown row={row} windowLabels={windowLabels} skill={skill} />
    </TipCard>
  );
}
