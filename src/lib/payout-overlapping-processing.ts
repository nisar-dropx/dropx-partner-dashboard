export type OverlappingProcessing = { amount: number; count: number };

export function overlappingProcessingByRow(items: readonly {
  subjectId: string; stationId: string; amount: number; from: string; to: string;
}[], rows: readonly { workforce_id: string; station_id: string }[], from: string, to: string) {
  const key = (subject: string, station: string) => `${subject.toLowerCase()}|${station.toLowerCase()}`;
  const visible = new Set(rows.map(row => key(row.workforce_id, row.station_id)));
  const result = new Map<string, OverlappingProcessing>();
  for (const item of items) {
    const identity = key(item.subjectId, item.stationId);
    if (!visible.has(identity) || item.from > to || item.to < from || (item.from === from && item.to === to)) continue;
    const previous = result.get(identity) ?? { amount: 0, count: 0 };
    result.set(identity, { amount: Math.round((previous.amount + Math.max(0, item.amount)) * 100) / 100, count: previous.count + 1 });
  }
  return result;
}

export function withOverlappingProcessing<T extends {
  processing_amount?: number | string; history_count?: number; payment_status?: string | null;
}>(preview: T, overlap?: OverlappingProcessing) {
  if (!overlap?.count) return preview;
  return { ...preview, processing_amount: Number(preview.processing_amount ?? 0) + overlap.amount,
    history_count: Number(preview.history_count ?? 0) + overlap.count,
    available_to_pay: 0, eligible: false, payment_status: "Payment Processing" as const,
    eligibility_code: "payment_processing", eligibility_message: "A bank payment covering an overlapping date range is processing. Open Payment history to view its actual period and finalize the bank response." };
}
