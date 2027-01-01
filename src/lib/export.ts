/**
 * CSV download and clipboard copy for the Market and Crafts tables and the Leveling Planner. `toCsv` is pure
 * RFC 4180: comma-separated, CRLF line endings, a field containing a comma, a quote or a line break is quoted
 * with its quotes doubled. Numbers are written bare — a copper total stays a clean number — while a text cell
 * that starts with `=`, `+`, `-` or `@` (or hides one behind spaces / a tab / a carriage return) gets a leading
 * apostrophe, so a crafted item name can never run as a formula when the file is opened in a spreadsheet.
 * The download and clipboard helpers touch the DOM only when called.
 */
export type CsvCell = string | number | null | undefined;

/** The UTF-8 byte order mark: Excel reads the download as UTF-8 with it (programmatic readers strip it). */
export const CSV_BOM = "\uFEFF";

const FORMULA_LEAD = /^[\s\u0000-\u001f]*[=+\-@]/;
const NEEDS_QUOTES = /[",\r\n]/;

/** A text cell made safe for a spreadsheet: unchanged, or with a leading apostrophe when it would parse as a formula. */
export function neutralizeFormula(text: string): string {
  return FORMULA_LEAD.test(text) ? `'${text}` : text;
}

/** One CSV field, quoted only when it needs it. A missing or non-finite value is an empty cell. */
export function csvField(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  // Neutralize the value itself, before quoting: a quoted `"=1+1,"` is the formula `=1+1,` once read back.
  const safe = neutralizeFormula(value);
  return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A whole document: the header row, then every row, CRLF-terminated (header only when there are no rows). */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** `leveling-alchemy-150-225.csv`: the parts lower-cased and slugified, joined with dashes. */
export function csvFilename(...parts: readonly (string | number)[]): string {
  const slug = (part: string | number) => String(part).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `${parts.map(slug).filter(Boolean).join("-")}.csv`;
}

/**
 * Saves `text` as a download. Uses a blob URL where the browser offers one, otherwise a `data:` URL, so it works
 * without `URL.createObjectURL` too. False off the page (no DOM).
 */
export function downloadText(filename: string, text: string, mime = "text/csv;charset=utf-8"): boolean {
  if (typeof document === "undefined") return false;
  const blobUrl = typeof URL.createObjectURL === "function" ? URL.createObjectURL(new Blob([text], { type: mime })) : null;
  const url = blobUrl ?? `data:${mime},${encodeURIComponent(text)}`;
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  if (blobUrl !== null) setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
  return true;
}

/** The CSV document (`toCsv`, with the UTF-8 BOM) saved as `filename`. */
export function downloadCsv(filename: string, header: readonly string[], rows: readonly (readonly CsvCell[])[]): boolean {
  return downloadText(filename, CSV_BOM + toCsv(header, rows));
}

/**
 * Puts `text` on the clipboard: the Clipboard API where it is available and allowed (a secure context), else a
 * hidden textarea and the legacy `copy` command. False when neither worked, so the caller can say so.
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Denied or unavailable: the textarea below still might work.
    }
  }
  if (typeof document === "undefined") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}
