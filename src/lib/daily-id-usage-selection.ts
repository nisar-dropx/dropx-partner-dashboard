import { workedIdReviewDays } from "./worked-id-history.ts";
import { workedIdKey } from "./worked-id-review.ts";

type StationDay = {
  key: string;
  workerId: string;
  date: string;
  hasPaySetup: boolean;
  reviewElsewhere?: string | null;
  lockReason?: string;
  multipleFixedStations?: boolean;
  linkedPayConflict?: boolean;
};

export const dailyIdDay = (row: StationDay) => workedIdKey(row.workerId, row.date);

export const dailyIdEditable = (row: StationDay) =>
  !row.lockReason && row.hasPaySetup && !row.reviewElsewhere;

export function dailyIdChooseStation(
  selected: Record<string, string>,
  row: StationDay,
  checked: boolean,
) {
  const day = dailyIdDay(row);
  if (checked && dailyIdEditable(row)) return { ...selected, [day]: row.key };
  if (selected[day] !== row.key) return selected;
  const next = { ...selected };
  delete next[day];
  return next;
}

// One saved decision covers the associate's day. Keep every station's evidence
// visible, but never guess the station when the user selects dates in bulk.
export function dailyIdAvailableDays(rows: StationDay[], selected: Record<string, string>) {
  const next: Record<string, string> = {};
  for (const sites of workedIdReviewDays(rows.filter(dailyIdEditable))) {
    const day = dailyIdDay(sites[0]);
    const chosen = sites.find((site) => site.key === selected[day]);
    if (chosen) next[day] = chosen.key;
    else if (sites.length === 1 && !sites[0].multipleFixedStations && !sites[0].linkedPayConflict)
      next[day] = sites[0].key;
  }
  return next;
}
