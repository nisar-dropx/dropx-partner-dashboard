import { casePhase, requestSent, type DisputeRequest } from './nl-dispute-policy.ts';

type LossLike = {
  source_status?: string; details?: { case_status?: string; extra?: Record<string, unknown> };
  request?: Pick<DisputeRequest, "status" | "source_stage"> | null;
};
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
export const RESPONSE_STATES = [
  { value: 'amazon_pending', label: 'Awaiting Amazon reply' },
  { value: 'station_pending', label: 'Station response needed' },
  { value: 'replied', label: 'Amazon replied' },
  { value: 'not_filed', label: 'Not filed / draft' },
  { value: 'unavailable', label: 'Reply not recorded' },
] as const;
/** A reply and a final decision are separate facts. A desk submission is not proof of Amazon filing. */
export function lossResponseState(row: LossLike) {
  const x = row.details?.extra || {};
  const phase = casePhase({ case_status: row.details?.case_status, nl_status: row.source_status, extra: x as Record<string, string> });
  const reply = text(x.nl_remarks) || text(x.nl_res) || text(x.lm_remarks);
  if (phase.key === 'respond' && !requestSent(row.request || null, text(x.current_sla_stage))) return 'station_pending';
  const correspondence = lossCorrespondence(x);
  const earlierReply = correspondence.amazonAt && correspondence.partnerAt && correspondence.amazonAt < correspondence.partnerAt;
  if (reply && !earlierReply) return 'replied';
  if (phase.key === 'amazon' && (text(x.dispute_selected).toUpperCase() === 'YES' || row.request?.status === 'filed')) return 'amazon_pending';
  if (reply && phase.key !== 'amazon') return 'replied';
  if (phase.key === 'action' || row.request?.status === 'draft' || row.request?.status === 'submitted' || row.request?.status === 'returned') return 'not_filed';
  return 'unavailable';
}
export function responseLabel(row: LossLike) {
  return RESPONSE_STATES.find(s => s.value === lossResponseState(row))!.label;
}
export type LossCorrespondence = {
  round: string; partner: string; partnerBy: string; partnerAt: string;
  reason: string; amazon: string; amazonBy: string; amazonAt: string; decision: string;
};
function sourceTime(epoch: unknown, formatted: unknown) {
  const n = Number(epoch);
  if (Number.isFinite(n) && n > 0 && Number.isFinite(new Date(n).getTime())) return new Date(Math.floor(n / 1000) * 1000).toISOString();
  const raw = text(formatted);
  const match = raw.match(/^(\d{2})\/(\d{2})\/(\d{4}),?\s+(\d{2}:\d{2}:\d{2})$/);
  const iso = match ? `${match[3]}-${match[2]}-${match[1]}T${match[4]}+05:30` : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(' ', 'T') + '+05:30' : '';
  return iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString() : '';
}
export function lossCorrespondence(extra: Record<string, unknown> = {}): LossCorrespondence {
  return {
    round: text(extra.revision), partner: text(extra.partner_remarks), partnerBy: text(extra.disputed_by),
    partnerAt: sourceTime(extra.disputed_time, extra.disputed_time_ist), reason: text(extra.dispute_reason),
    amazon: text(extra.nl_remarks) || text(extra.nl_res) || text(extra.lm_remarks), amazonBy: text(extra.nl_remarks_by),
    amazonAt: sourceTime(extra.nl_remarks_time, extra.nl_remarks_time_ist), decision: text(extra.nl_status),
  };
}
export function uniqueCorrespondence(rows: LossCorrespondence[]) {
  const seen = new Set<string>();
  return rows.filter(row => {
    if (!row.partner && !row.amazon) return false;
    const {decision: _decision, ...message} = row;
    const key = JSON.stringify(message);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
