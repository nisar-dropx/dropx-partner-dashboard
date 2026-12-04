type Publication = { station_id: string; period_start: string; period_end: string; source_calculated_at: string; published_at: string };
type RefreshJob = { station_id: string; period_start: string; period_end: string; status: string; created_at: string };

/** Publication freshness is separate from the final decision used by live payroll. */
export function workedIdPayoutStatus(
  review: { station_id: string; payroll_station_id?: string | null; work_date: string; updated_at: string },
  publications: Publication[],
  jobs: RefreshJob[],
  available = true,
) {
  if (!available) return { code: "unknown", label: "Publication status unavailable" };
  const matches = (r: Publication | RefreshJob) => r.station_id === (review.payroll_station_id || review.station_id) && r.period_start <= review.work_date && r.period_end >= review.work_date;
  const publication = publications.filter(matches).sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0];
  const outstanding = jobs.filter(j => matches(j) && ["pending", "processing", "failed"].includes(j.status));
  if (outstanding.some(j => j.status === "failed")) return { code: "failed", label: "Published payout needs attention" };
  if (!publication && !outstanding.length) return { code: "unpublished", label: "Not yet published" };
  if (outstanding.length || !publication || !(Date.parse(publication.source_calculated_at) >= Date.parse(review.updated_at))) {
    return { code: "pending", label: "Published payout update pending" };
  }
  return { code: "updated", label: "Published payout updated" };
}
