/**
 * WoW money: 100 copper = 1 silver, 100 silver = 1 gold.
 * `formatMoney` renders `16g 00s`, `18s 50c`, `-2g 10s 05c` (silver is zero-padded only under gold,
 * copper is dropped when zero); `parseMoney` reads the same shapes plus bare copper back.
 */

export interface MoneyParts {
  sign: "-" | "";
  gold: number;
  silver: number;
  copper: number;
}

/** Splits copper into whole coins; `formatMoney` and the `<Money>` component render the same parts. */
export function moneyParts(copper: number): MoneyParts {
  if (!Number.isFinite(copper)) throw new RangeError(`copper must be a finite number, got ${copper}`);
  const n = Math.round(copper);
  const abs = Math.abs(n);
  return { sign: n < 0 ? "-" : "", gold: Math.floor(abs / 10000), silver: Math.floor((abs % 10000) / 100), copper: abs % 100 };
}

export function formatMoney(copper: number): string {
  const { sign, gold, silver, copper: coins } = moneyParts(copper);
  const cents = coins ? ` ${String(coins).padStart(2, "0")}c` : "";
  if (gold > 0) return `${sign}${gold}g ${String(silver).padStart(2, "0")}s${cents}`;
  if (silver > 0) return `${sign}${silver}s${cents}`;
  return `${sign}${coins}c`;
}

const UNIT = /^\s*(-)?\s*(?:(\d+)\s*g)?\s*(?:(\d+)\s*s)?\s*(?:(\d+)\s*c)?\s*$/i;
const PLAIN = /^-?\d+$/;

/** `16g`, `1g50s`, `7s50c`, `16g 00s 05c`, `-2g`, or plain copper (`500`) → copper; anything else → null. */
export function parseMoney(input: string): number | null {
  const text = input.trim();
  if (PLAIN.test(text)) return Number(text);
  const match = UNIT.exec(text);
  if (!match || (match[2] === undefined && match[3] === undefined && match[4] === undefined)) return null;
  const copper = Number(match[2] ?? 0) * 10000 + Number(match[3] ?? 0) * 100 + Number(match[4] ?? 0);
  return match[1] ? -copper : copper;
}
