import type { Metric } from "../lib/types";

/** Renders a metric honestly: estimates look different, and missing data says why instead of showing 0. */
export function Value<T>({ metric, format }: { metric: Metric<T> | undefined | null; format: (v: T) => string }) {
  if (!metric || metric.value == null) {
    const reason = metric?.provenance.kind === "unavailable" ? metric.provenance.reason : "Waiting for data";
    return (
      <span className="text-dim" title={reason}>
        Not available
      </span>
    );
  }
  if (metric.provenance.kind === "estimate") {
    return (
      <span className="is-estimate" title="Estimate from firmware, not a precise sensor">
        {format(metric.value)} est.
      </span>
    );
  }
  return <span>{format(metric.value)}</span>;
}
