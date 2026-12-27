/**
 * WoW money: 100 copper = 1 silver, 100 silver = 1 gold.
 * `formatMoney` renders `16g 00s`, `18s 50c`, `-2g 10s 05c` (silver is zero-padded only under gold,
 * copper is dropped when zero); `parseMoney` reads the same shapes plus bare copper back, while
 * `parseMoneyInput` reads what a person types into a filter box (`2g 50s`, `1.5g`, or a bare number as gold).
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

const DECIMAL = String.raw`(\d+(?:\.\d+)?)`;
const INPUT_UNIT = new RegExp(String.raw`^\s*(?:${DECIMAL}\s*g\s*)?(?:${DECIMAL}\s*s\s*)?(?:${DECIMAL}\s*c\s*)?\s*$`, "i");
const INPUT_GOLD = new RegExp(String.raw`^\s*${DECIMAL}\s*$`);

/** Whole copper from a real-number amount (gold may be fractional); null past the safe-integer range. */
function toCopper(amount: number): number | null {
  const copper = Math.round(amount);
  return Number.isSafeInteger(copper) ? copper : null;
}

/**
 * A filter-bound typed as a person writes it: `5g`, `2g 50s`, `50s`, `12s 30c`, `500c`, `1.5g`, or a plain
 * number taken as **gold** (`10` = `10g` = `100000c`, `0.5` = `50s` — unlike `parseMoney`, which reads a bare
 * number as copper). Units may be decimals, may be skipped, and must run gold → silver → copper; the total
 * rounds to the nearest copper. Empty, negative, malformed, or past the safe-integer range → null.
 */
export function parseMoneyInput(input: string): number | null {
  const text = input.trim();
  if (INPUT_GOLD.test(text)) return toCopper(Number(text) * 10000);
  const match = INPUT_UNIT.exec(text);
  if (!match || (match[1] === undefined && match[2] === undefined && match[3] === undefined)) return null;
  return toCopper(Number(match[1] ?? 0) * 10000 + Number(match[2] ?? 0) * 100 + Number(match[3] ?? 0));
}
