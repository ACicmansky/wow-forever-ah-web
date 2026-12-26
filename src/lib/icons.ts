/**
 * Blizzard item icons. The catalog's `icon` column is either a compact render-CDN stem (the
 * `file_data_id`, e.g. `"132889"`) that expands under the envelope's `icon_base_url`, or a full
 * `https://render.worldofwarcraft.com/...` URL when the asset falls outside that template. Only
 * Blizzard's render host is ever rendered — never Wowhead or any other third party.
 */

const BLIZZARD_RENDER_PREFIX = "https://render.worldofwarcraft.com/";
/** Only `file_data_id`-style stems (`132889`, `inv_misc_herb_02`): the negated class is the strict form of `^[A-Za-z0-9_-]+$`, whose `$` would admit a trailing newline. */
const NON_STEM_CHAR = /[^A-Za-z0-9_-]/;
const isStem = (icon: string): boolean => icon.length > 0 && !NON_STEM_CHAR.test(icon);

/** Blizzard's standard icon prefix; the deployment's own `catalog.icon_base_url` wins when known. */
export const DEFAULT_ICON_BASE_URL = `${BLIZZARD_RENDER_PREFIX}forever-eu/icons/56`;

/**
 * The `<img src>` for an item icon, or null when there is nothing safe to load: no icon, a stem without a
 * valid render-CDN prefix, or anything not on Blizzard's render host (stems with path or query tricks,
 * `http://`, `wowhead.com`, …).
 */
export function resolveIconUrl(icon: string | null | undefined, iconBaseUrl: string | null | undefined): string | null {
  if (!icon) return null;
  if (icon.startsWith(BLIZZARD_RENDER_PREFIX)) return icon;
  if (!iconBaseUrl || !iconBaseUrl.startsWith(BLIZZARD_RENDER_PREFIX) || !isStem(icon)) return null;
  return `${iconBaseUrl.replace(/\/+$/, "")}/${icon}.jpg`;
}
