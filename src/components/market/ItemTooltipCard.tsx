/**
 * The tooltip's WoW card: a 32px framed icon, the quality-colored name, `#id` and a one-line subtitle, then
 * titled sections of label / value rows. One card per table row type (Market items and the three Deals
 * boards), all built from the row already on screen — no fetches.
 */
import type { ReactNode } from "react";
import type { BuyResellDeal, CatalogItem, CraftDeal, DisenchantDeal } from "../../types/ah";
import { formatDealPct } from "../../lib/deals";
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
