export type DsrStatusSource = { other?: number; otherStatuses?: Record<string, number> };

/** Additional Amazon states remain explicit; a failed lookup is a sync issue. */
export function dsrStatusCounts(rows: DsrStatusSource[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const row of rows) {
    let mapped = 0;
    for (const [key, value] of Object.entries(row.otherStatuses || {})) {
      if (!Number.isSafeInteger(value) || value <= 0) continue;
      result[key] = (result[key] || 0) + value; mapped += value;
    }
    const pending = Math.max(0, (row.other || 0) - mapped);
    if (pending) result.SOURCE_PENDING = (result.SOURCE_PENDING || 0) + pending;
  }
  return result;
}

export function dsrStatusText(row: DsrStatusSource): string {
  return Object.entries(dsrStatusCounts([row])).sort(([a], [b]) => a.localeCompare(b)).map(([key, n]) => {
    const label = key === 'SOURCE_PENDING' ? 'Source retry' : key.toLowerCase().replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
    return `${label}: ${n}`;
  }).join(' · ') || '—';
}
