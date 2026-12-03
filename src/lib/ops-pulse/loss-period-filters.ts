import {lossFilterMatches, lossFilterValue, lossFilterValues} from './loss-list-controls';

/** Absent means newest; explicit all/empty means all. Never broaden a stale selection. */
export function selectedLossPeriods(requested: string | undefined, periods: string[], allFallback = false) {
  if (requested === 'all' || requested === '' || (requested == null && allFallback)) return 'all';
  return requested == null ? periods[0] ?? null : lossFilterValue(lossFilterValues(requested));
}
export const matchesLossPeriod = (selected: string | null, period: string) =>
  selected === 'all' || (!!selected && lossFilterMatches(selected, period));

type Fact = {period:string; station:string; reason:string; clusters:string[]};
type Filters = {period:string|null; station:string; reason:string; cluster:string};
/** Options come from all scoped metadata, under every other active dimension. */
export function lossPeriodFacets(facts: Fact[], filters: Filters) {
  const matches = (f:Fact, skip:keyof Filters) =>
    (skip==='period'||matchesLossPeriod(filters.period,f.period)) &&
    (skip==='station'||lossFilterMatches(filters.station,f.station)) &&
    (skip==='reason'||lossFilterMatches(filters.reason,f.reason)) &&
    (skip==='cluster'||!filters.cluster||f.clusters.some(c=>lossFilterValues(filters.cluster).includes(c)));
  const values = (key:keyof Filters) => [...new Set([
    ...facts.filter(f=>matches(f,key)).flatMap(f=>key==='cluster'?f.clusters:[f[key]]),
    ...lossFilterValues(key==='period'&&filters.period==='all'?'':filters[key]||''),
  ])];
  return {period:values('period'),station:values('station'),reason:values('reason').sort(),cluster:values('cluster')};
}

/** Single-period views need a month tag only for a rejected redispute carried forward. */
export function needsLossMonthTag(selection:string, month:string, redispute?:{workflow_status?:string|null;recovery_cycle_month?:string|null}|null) {
  return selection==='all' || lossFilterValues(selection).length>1 ||
    (redispute?.workflow_status==='lost' && !!redispute.recovery_cycle_month && redispute.recovery_cycle_month>month);
}
