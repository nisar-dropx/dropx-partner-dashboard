import type { CpsDaDetail } from './cps-details';

export type FixedPayLocation = { code: string; name: string; cluster: string; region: string };
export type FixedPayRow = CpsDaDetail & FixedPayLocation & { payType: string; stationName: string };
export const fixedPayDimensions = ['region', 'cluster', 'code', 'payType'] as const;
export type FixedPayDimension = typeof fixedPayDimensions[number];
export type FixedPayFilters = Record<FixedPayDimension, string[]>;
export function fixedPayRows(details: CpsDaDetail[], locations: FixedPayLocation[]): FixedPayRow[] {
  const scope = new Map(locations.map(l => [l.code, l]));
  return details.filter(d => d.cohort === 'guarantee' && scope.has(d.station_code)).map(d => {
    const location = scope.get(d.station_code)!;
    return { ...d, code: location.code, stationName: location.name, cluster: location.cluster, region: location.region,
      payType: d.pay_type?.replaceAll('_', ' ') || 'Fixed / MG' };
  });
}
export function filterFixedPay(rows: FixedPayRow[], filters: FixedPayFilters, search: string, except?: FixedPayDimension) {
  const query = search.trim().toLowerCase();
  return rows.filter(r => (!query || `${r.name} ${r.dropx_id} ${r.provider_ids.join(' ')} ${r.code} ${r.stationName} ${r.cluster} ${r.region} ${r.payType}`.toLowerCase().includes(query))
    && fixedPayDimensions.every(d => d === except || !filters[d].length || filters[d].includes(r[d])));
}
export function fixedPayChoices(rows: FixedPayRow[], filters: FixedPayFilters, search: string, dimension: FixedPayDimension) {
  return [...new Set([...filters[dimension], ...filterFixedPay(rows, filters, search, dimension).map(r => r[dimension])])].sort();
}
export function fixedPayTotals(rows: FixedPayRow[]) {
  const salary = rows.reduce((n, r) => n + r.salary, 0);
  const variable = rows.reduce((n, r) => n + r.variable, 0);
  const fuel = rows.reduce((n, r) => n + r.fuel, 0);
  const deliveries = rows.reduce((n, r) => n + r.deliveries, 0);
  const returns = rows.reduce((n, r) => n + r.customer_returns, 0);
  const pending = new Set(rows.filter(r => r.pending_fixed_dates?.length).map(r => r.worker_id)).size;
  const workDays = new Set(rows.flatMap(r => r.work_dates.map(d => `${r.worker_id}|${d}`))).size;
  const shipments = deliveries + returns, cost = salary + variable + fuel;
  const workers = new Map<string, { cost: number; shipments: number }>();
  for (const row of rows) {
    const w = workers.get(row.worker_id) ?? { cost: 0, shipments: 0 };
    w.cost += row.salary + row.variable + row.fuel;
    w.shipments += row.deliveries + row.customer_returns;
    workers.set(row.worker_id, w);
  }
  return { salary, variable, fuel, cost, deliveries, returns, shipments, pending, workDays,
    associates: new Set(rows.map(r => r.worker_id)).size,
    cps: !pending && shipments > 0 ? cost / shipments : null,
    noVolume: [...workers.values()].filter(w => w.cost > 0 && w.shipments === 0).length };
}

export type FixedView = 'station' | 'associate' | 'day';
export type FixedMetric = keyof ReturnType<typeof fixedPayTotals>;
export type FixedColumn = 'label' | 'station' | 'cluster' | FixedMetric;
export type FixedSort = { key: FixedColumn; descending: boolean };
export type FixedColumns = {
  label?: string;
  station?: string;
  cluster?: string;
  status?: string;
  selected?: Partial<Record<'label' | 'station' | 'cluster' | 'pending', string[]>>;
  ranges?: Partial<Record<FixedMetric, { min?: string; max?: string }>>;
};

// Preserve actual per-source amounts. A CTC allocation and a provider activity
// can describe the same DA-day. They contribute money once and share one date.
function fixedDayRows(rows: FixedPayRow[]): FixedPayRow[] {
  return rows.flatMap(row => (row.fixed_days ?? []).map(day => {
    const pending = row.pending_fixed_dates?.includes(day.date);
    return {
      ...row, ...day, fixed_days:[day], periods:[], work_dates:day.worked?[day.date]:[],
      work_bases:day.worked?[day.work_basis]:[], cost_dates:[day.date],
      pending_fixed_dates:pending?[day.date]:[], pending_by_date:pending?row.pending_by_date:undefined,
    };
  }));
}

export function fixedPayGroups(rows: FixedPayRow[], view: FixedView) {
  const groups = new Map<string, FixedPayRow[]>();
  for (const row of view === 'day' ? fixedDayRows(rows) : rows) {
    const id = view === 'station' ? row.code : `${row.worker_id}|${row.code}` + (view==='day'?'|'+row.cost_dates[0]:'');
    const items = groups.get(id);
    if (items) items.push(row);
    else groups.set(id, [row]);
  }
  return [...groups].map(([id, items]) => {
    const first = items[0], totals = fixedPayTotals(items);
    const status = totals.pending ? 'Needs input' : totals.shipments ? 'Ready' : 'No shipments';
    const searchLabel = view === 'day' ? first.cost_dates[0] : view === 'station' ? `${first.code} ${first.stationName} ${first.region}`
      : `${first.name} ${first.dropx_id} ${items.flatMap(row => row.provider_ids).join(' ')}`;
    const managerName = first.cluster.split(', ').map(item => item.split(' · ').pop()).join(', ');
    return { id, items, searchLabel, managerName, label: view === 'day' ? first.cost_dates[0] : view === 'station' ? first.code : first.name, station: first.code, cluster: first.cluster, status, ...totals };
  });
}
export type FixedGroup = ReturnType<typeof fixedPayGroups>[number];

// Break out the selected station using the same rows and distinct DA/day
// counts as the report. One DA may have worked under several rate cards.
export function fixedPayByType(rows: FixedPayRow[]) {
  const byType = new Map<string, FixedPayRow[]>();
  for (const row of rows) {
    const items = byType.get(row.payType);
    if (items) items.push(row);
    else byType.set(row.payType, [row]);
  }
  return [...byType].map(([type, items]) => ({ type, items, ...fixedPayTotals(items) }))
    .sort((a,b) => b.cost - a.cost || a.type.localeCompare(b.type));
}

export function filterFixedGroups(groups: FixedGroup[], filters: FixedColumns) {
  const cluster = filters.cluster?.trim().toLowerCase();
  const text = filters.label?.trim().toLowerCase(), station = filters.station?.trim().toLowerCase();
  const ranges = Object.entries(filters.ranges ?? {}) as [FixedMetric, {min?:string;max?:string}][];
  const selected = filters.selected;
  return groups.filter(g => {
    if (selected?.label?.length && !selected.label.includes(g.id)) return false;
    if (selected?.cluster?.length && !selected.cluster.includes(g.cluster)) return false;
    if (selected?.station?.length && !selected.station.includes(g.station)) return false;
    if (selected?.pending?.length && !selected.pending.includes(g.status)) return false;
    if (text && !g.searchLabel.toLowerCase().includes(text)) return false;
    if (station && !`${g.station} ${g.items[0].stationName}`.toLowerCase().includes(station)) return false;
    if (cluster && !g.cluster.toLowerCase().includes(cluster)) return false;
    if (filters.status && filters.status !== g.status) return false;
    return ranges.every(([key, {min, max}]) => {
      if (!min && !max) return true;
      const raw = g[key];
      if (raw === null) return false;
      const value = Math.round(raw * 100) / 100;
      return (!min || value >= Number(min)) && (!max || value <= Number(max));
    });
  });
}

export function sortFixedGroups(groups: FixedGroup[], {key, descending}: FixedSort) {
  function value(group: FixedGroup) {
    if (key === 'cluster') return group.managerName;
    // Keep the three displayed statuses distinct, then order by pending DA count.
    if (key === 'pending') return group.pending || (group.shipments ? -1 : 0);
    return group[key];
  }
  return [...groups].sort((a,b) => {
    const x = value(a), y = value(b);
    if (x === null || y === null) return Number(x === null) - Number(y === null) || a.id.localeCompare(b.id);
    const delta = typeof x === 'string' ? x.localeCompare(String(y), 'en', {numeric:true}) : x - Number(y);
    return (descending ? -delta : delta) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
  });
}

// Apply column ranges to the same station or associate totals shown on screen.
// Facets ignore their own selections, including when the user filters a total.
export function fixedPayFacet(rows: FixedPayRow[], filters: FixedPayFilters, search: string,
  dimension: FixedPayDimension, view: FixedView, columns: FixedColumns) {
  const candidates = filterFixedPay(rows, filters, search, dimension);
  const visible = filterFixedGroups(fixedPayGroups(candidates, view), columns);
  return [...new Set([...filters[dimension], ...visible.flatMap(g => g.items.map(r => r[dimension]))])].sort();
}

export function fixedPayReasons(rows: FixedPayRow[]) {
  const reasons = new Map<string, Set<string>>();
  for (const row of rows) for (const date of row.pending_fixed_dates ?? []) {
    const issues = row.pending_by_date?.[date];
    for (const reason of issues?.length ? issues : ['Reason unavailable. Refresh and check the payment setup.']) {
      if (!reasons.has(reason)) reasons.set(reason, new Set());
      reasons.get(reason)!.add(date);
    }
  }
  return [...reasons].map(([reason, dates]) => ({reason, dates:[...dates].sort()}));
}
