import { Fragment, useState } from "react";
import { generatedAtMs, type OpsPayload } from "../types/ah";
import { formatAge, formatTime, freshness, type Ops } from "../lib/useOps";

/**
 * Collector freshness pill: status dot, snapshot age, item count; click for the collector details.
 * Public visitors see the snapshot, its age, the houses, and the export time; the collector heartbeat,
 * its latest increment, and the alert config version/source are shown only to a signed-in session.
 */
export function OpsPill({ ops, authenticated }: { ops: Ops; authenticated: boolean }) {
  const [open, setOpen] = useState(false);
  const { level, ageSec } = freshness(ops);
  const data = ops.data;
  const label = !data ? "No data" : ops.error ? "Unreachable" : level === "green" ? "Live" : "Stale";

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
        {label} · {ageText(ageSec)}
        {data && <span className="items"> · {data.item_count.toLocaleString()} items</span>}
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Collector details">
          <OpsDetails data={data} error={ops.error} ageSec={ageSec} authenticated={authenticated} />
        </div>
      )}
    </div>
  );
}

const ageText = (ageSec: number | null): string => (ageSec === null ? "no snapshot" : `${formatAge(ageSec)} ago`);

/** The pill's popover body. */
export function OpsDetails({
  data,
  error,
  ageSec,
  authenticated,
  now = Date.now(),
}: {
  data: OpsPayload | null;
  error: string | null;
  ageSec: number | null;
  authenticated: boolean;
  now?: number;
}) {
  return (
    <dl>
      <dt>Latest snapshot</dt>
      <dd>{data?.latest_snapshot_ts ? formatTime(data.latest_snapshot_ts * 1000) : "none"}</dd>
      <dt>Age</dt>
      <dd>{ageText(ageSec)}</dd>
      {data?.houses.map((house) => (
        <Fragment key={`${house.region}:${house.ruleset_id}:${house.house_id}`}>
          <dt>
            {house.region} house {house.house_id}
          </dt>
          <dd>
            snapshot {house.snapshot_id} · {formatAge(now / 1000 - house.last_modified_ts)} ago
          </dd>
        </Fragment>
      ))}
      {authenticated && data?.heartbeat && (
        <>
          <dt>Collector</dt>
          <dd>
            {data.heartbeat.status} · last run {formatAge(now / 1000 - data.heartbeat.last_run_ts)} ago ·{" "}
            {data.heartbeat.consecutive_errors} consecutive error(s)
            {data.heartbeat.last_error && ` · ${data.heartbeat.last_error}`}
          </dd>
          <dt>Increment</dt>
          <dd>{data.heartbeat.latest_increment ?? "—"}</dd>
        </>
      )}
      {data && (
        <>
          <dt>Exported</dt>
          <dd>{formatTime(generatedAtMs(data.generated_at))}</dd>
          {authenticated &&
            (data.alerts_status !== undefined || data.config_version !== undefined || data.config_source !== undefined) && (
              <>
                <dt>Alerts</dt>
                <dd>
                  {data.alerts_status ?? "unknown"} · config v{data.config_version ?? "—"}
                  {data.config_source ? ` (${data.config_source})` : ""}
                </dd>
              </>
            )}
        </>
      )}
      {error && (
        <>
          <dt>Error</dt>
          <dd className="error">{error}</dd>
        </>
      )}
    </dl>
  );
}
