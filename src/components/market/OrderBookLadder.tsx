/** Live order-book depth ladder with horizontal quantity bars and bait-tier flagging. */
import { useMemo } from "react";
import { analyzeOrderBook } from "../../lib/market";
import { formatMoney } from "../../lib/money";

interface OrderBookLadderProps {
  tiers: readonly [number, number][] | undefined;
  low30: number;
}

export function OrderBookLadder({ tiers, low30 }: OrderBookLadderProps) {
  const analyzed = useMemo(() => analyzeOrderBook(tiers ?? [], low30), [tiers, low30]);

  if (analyzed.length === 0) {
    return (
      <section className="card mkt-section-card" aria-label="Live order book">
        <div className="mkt-section-head">
          <h2>Live Order Book</h2>
        </div>
        <div className="mkt-state">
          <p className="muted">No live order book in the latest snapshot for this item.</p>
        </div>
      </section>
    );
  }

  const maxTierQty = Math.max(1, ...analyzed.map((t) => t.qty));
  const totalQty = analyzed[analyzed.length - 1]!.cumQty;
  const baitCount = analyzed.filter((t) => t.isBait).length;

  return (
    <section className="card mkt-section-card" aria-label="Live order book">
      <div className="mkt-section-head">
        <h2>Live Order Book</h2>
        <div className="mkt-detail-badges">
          <span className="muted num" style={{ fontSize: "0.84rem" }}>
            {analyzed.length} {analyzed.length === 1 ? "tier" : "tiers"} · {totalQty.toLocaleString()} listed
          </span>
          {baitCount > 0 && (
            <span className="mkt-bait-badge" title="Bottom tier priced well below low30 or tier 2">
              {baitCount} likely bait
            </span>
          )}
        </div>
      </div>

      <div className="mkt-table-wrap">
        <table className="mkt-book-table">
          <thead>
            <tr>
              <th>Unit Price</th>
              <th>Qty</th>
              <th>Cum. Qty</th>
              <th>Avg Unit</th>
              <th>Cum. Cost</th>
            </tr>
          </thead>
          <tbody>
            {analyzed.map((tier, idx) => {
              const barPct = Math.max(2, Math.round((tier.qty / maxTierQty) * 100));
              return (
                <tr key={`${tier.unitPrice}-${idx}`} className={tier.isBait ? "mkt-book-row-bait" : undefined}>
                  <td>
                    <span className="mkt-book-price">
                      <span>{formatMoney(tier.unitPrice)}</span>
                      {tier.isBait && (
                        <span className="mkt-bait-badge" title={tier.baitReason ?? "Likely bait listing"}>
                          BAIT
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="mkt-depth-cell">
                    <span
                      className={`mkt-depth-bar${tier.isBait ? " mkt-depth-bar-bait" : ""}`}
                      style={{ width: `${barPct}%` }}
                      aria-hidden="true"
                    />
                    <span className="mkt-depth-qty">{tier.qty.toLocaleString()}</span>
                  </td>
                  <td className="mkt-num">{tier.cumQty.toLocaleString()}</td>
                  <td className="mkt-num muted">{formatMoney(tier.avgUnitPrice)}</td>
                  <td className="mkt-num">{formatMoney(tier.cumCost)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
