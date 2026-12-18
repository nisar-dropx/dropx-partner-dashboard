import type { ReviewMetric } from "@/components/performance-review-desk";
import { TrendButton } from "@/components/performance-trends";
import { ReviewDetails, ReviewDetailsClose } from "@/components/review-details";

const valueText = (value: number | null) => value == null ? "—" : `${(value * 100).toFixed(1)}%`;

export function buildReviewScorecard(rows: ReviewMetric[]) {
  // Only observed values count towards health. An imported zero is a real result.
  const metrics = rows.filter(metric => Number.isFinite(metric.actual));
  const misses = metrics.filter(metric => metric.severity === "red" || metric.severity === "amber");
  return { metrics, misses };
}

export function ReviewScorecard({ metrics, missCount }: { metrics: ReviewMetric[]; missCount: number }) {
  if (!metrics.length) return null;
  return <ReviewDetails className="performance-inline-detail review-scorecard" open>
    <summary><span>Performance scorecard</span><b>{missCount} {missCount === 1 ? "miss" : "misses"} · {metrics.length} {metrics.length === 1 ? "metric" : "metrics"}</b></summary>
    <div className="review-scorecard-toolbar">
      <span>Imported metrics · tap a card for history</span>
      <ReviewDetailsClose label="Close performance scorecard"/>
    </div>
    <div className="performance-review-metrics">{metrics.map(metric => <article className={metric.severity} key={metric.key}>
      <span title={metric.label}>{metric.short}</span><strong>{valueText(metric.actual)}</strong>
      <small>{metric.target == null ? "Target not configured" : `Target ${metric.direction === "higher" ? "≥" : "≤"} ${valueText(metric.target)}`}</small>
      <TrendButton group="performance" metric={metric.key} label={metric.short} variant="card"/>
    </article>)}</div>
  </ReviewDetails>;
}
