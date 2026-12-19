import { Fragment, useState } from "react";
import { generatedAtMs } from "../types/ah";
import { formatAge, formatTime, freshness, type Ops } from "../lib/useOps";

/** Collector freshness pill: status dot, snapshot age, item count; click for the collector details. */
export function OpsPill({ ops }: { ops: Ops }) {
  const [open, setOpen] = useState(false);
  const { level, ageSec } = freshness(ops);
  const data = ops.data;
  const label = !data ? "No data" : ops.error ? "Unreachable" : level === "green" ? "Live" : "Stale";
  const age = ageSec === null ? "no snapshot" : `${formatAge(ageSec)} ago`;

  return (
    <div
      className="ops"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        className={`pill pill-${level}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="dot" aria-hidden="true" />
        {label} · {age}
        {data && <span className="items"> · {data.item_count.toLocaleString()} items</span>}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Collector details">
          <dl>
            <dt>Latest snapshot</dt>
            <dd>{data?.latest_snapshot_ts ? formatTime(data.latest_snapshot_ts * 1000) : "none"}</dd>
            <dt>Age</dt>
            <dd>{age}</dd>
            {data?.houses.map((house) => (
              <Fragment key={`${house.region}:${house.ruleset_id}:${house.house_id}`}>
                <dt>
                  {house.region} house {house.house_id}
                </dt>
                <dd>
                  snapshot {house.snapshot_id} · {formatAge(Date.now() / 1000 - house.last_modified_ts)} ago
                </dd>
              </Fragment>
            ))}
            {data?.heartbeat && (
              <>
                <dt>Collector</dt>
                <dd>
                  {data.heartbeat.status} · last run {formatAge(Date.now() / 1000 - data.heartbeat.last_run_ts)} ago ·{" "}
                  {data.heartbeat.consecutive_errors} consecutive error(s)
                  {data.heartbeat.last_error && ` · ${data.heartbeat.last_error}`}
                </dd>
                <dt>Increment</dt>
                <dd>{data.heartbeat.latest_increment ?? "—"}</dd>
              </>
            )}
            {data && (
              <>
                <dt>Alerts</dt>
                <dd>
                  {data.alerts_status ?? "unknown"} · config v{data.config_version ?? "—"} ({data.config_source})
                </dd>
                <dt>Exported</dt>
                <dd>{formatTime(generatedAtMs(data.generated_at))}</dd>
              </>
            )}
            {ops.error && (
              <>
                <dt>Error</dt>
                <dd className="error">{ops.error}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}
