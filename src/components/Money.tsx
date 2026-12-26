/** Copper as WoW coins: gold, silver, and copper spans tinted like the metals, reading exactly like `formatMoney`. */
import { Fragment } from "react";
import { moneyParts } from "../lib/money";

const pad = (n: number) => String(n).padStart(2, "0");

export function Money({ copper, className = "" }: { copper: number; className?: string }) {
  const { sign, gold, silver, copper: coins } = moneyParts(copper);
  const units: { unit: "g" | "s" | "c"; text: string }[] = [];
  if (gold > 0) units.push({ unit: "g", text: `${gold}g` }, { unit: "s", text: `${pad(silver)}s` });
  else if (silver > 0) units.push({ unit: "s", text: `${silver}s` });
  if (units.length === 0) units.push({ unit: "c", text: `${coins}c` });
  else if (coins) units.push({ unit: "c", text: `${pad(coins)}c` });
  return (
    <span className={`money${className ? ` ${className}` : ""}`}>
      {sign}
      {units.map(({ unit, text }, i) => (
        <Fragment key={unit}>
          {i > 0 && " "}
          <span className={`money-${unit}`}>{text}</span>
        </Fragment>
      ))}
    </span>
  );
}
