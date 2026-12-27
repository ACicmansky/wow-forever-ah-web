/**
 * A Blizzard-hosted item icon in a WoW-style frame with a subtle quality-tinted border. When the item has
 * no icon, or the image fails to load, a same-size quality-tinted placeholder takes its place — never a
 * broken-image glyph, and never a layout shift (older snapshots start with 0 % icons until backfill).
 * Only `resolveIconUrl`-approved Blizzard render URLs are ever loaded.
 */
import { useState } from "react";
import type { CSSProperties } from "react";
import { DEFAULT_ICON_BASE_URL, resolveIconUrl } from "../lib/icons";

interface ItemIconProps {
  icon: string | null | undefined;
  quality?: string | null;
  /** Box size in px: 24 in tables, 40 on Item Detail. */
  size?: number;
  /** The catalog's `icon_base_url`; Blizzard's standard EU prefix when unknown. */
  iconBaseUrl?: string | null;
  /** Alt text; empty by default — the item name sits next to the icon, so it is decorative. */
  alt?: string;
  className?: string;
}

export function ItemIcon({ icon, quality = null, size = 24, iconBaseUrl, alt = "", className = "" }: ItemIconProps) {
  // The failed URL is remembered, not a flag, so a new `src` (another item reusing the component) loads again.
  const [failed, setFailed] = useState<string | null>(null);
  const src = resolveIconUrl(icon, iconBaseUrl ?? DEFAULT_ICON_BASE_URL);
  const qualityClass = `mkt-icon-q-${quality ? quality.toUpperCase() : "UNKNOWN"}`;
  const box: CSSProperties = { width: size, height: size };
  if (!src || failed === src) {
    return <span className={`mkt-icon mkt-icon-placeholder ${qualityClass}${className ? ` ${className}` : ""}`} style={box} aria-hidden="true" />;
  }
  return (
    <img
      className={`mkt-icon ${qualityClass}${className ? ` ${className}` : ""}`}
      style={box}
      src={src}
      alt={alt}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(src)}
    />
  );
}
