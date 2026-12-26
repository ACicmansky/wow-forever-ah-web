import type { OpsHouse, PublicOpsPayload } from "../../src/types/ah";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactHouse(raw: unknown): OpsHouse | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.source !== "string" ||
    typeof raw.region !== "string" ||
    typeof raw.ruleset_id !== "number" ||
    typeof raw.house_id !== "number" ||
    typeof raw.snapshot_id !== "number" ||
    typeof raw.last_modified_ts !== "number"
  ) {
    return null;
  }
  return {
    source: raw.source,
    region: raw.region,
    ruleset_id: raw.ruleset_id,
    house_id: raw.house_id,
    snapshot_id: raw.snapshot_id,
    last_modified_ts: raw.last_modified_ts,
  };
}

export function redactPublicOps(raw: unknown): PublicOpsPayload | null {
  if (!isRecord(raw)) return null;
  if (
    raw.schema_version !== 1 ||
    (typeof raw.generated_at !== "string" && typeof raw.generated_at !== "number") ||
    (raw.latest_snapshot_ts !== null && typeof raw.latest_snapshot_ts !== "number") ||
    !Array.isArray(raw.houses) ||
    typeof raw.item_count !== "number"
  ) {
    return null;
  }
  const houses: OpsHouse[] = [];
  for (const entry of raw.houses) {
    const house = redactHouse(entry);
    if (!house) return null;
    houses.push(house);
  }
  return {
    schema_version: 1,
    generated_at: raw.generated_at,
    latest_snapshot_ts: raw.latest_snapshot_ts,
    houses,
    item_count: raw.item_count,
  };
}
