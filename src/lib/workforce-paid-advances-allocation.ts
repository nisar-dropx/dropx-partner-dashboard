export type Row = { id: string; reviewSubjectType?: string; reviewSubjectId?: string | null; locationId: string | null;
  deductions: number; netAmount: number; deductionBreakdown: Array<{ code: string; label: string; amount: number; recoveryKey?: string }> };
type Due = { advance_id: string; worker_id: string; paid_at: string; amount: number | string };
type Payment = { workforce_id: string; status: string; instruction_amount: number | string };
export type Prior = { workforce_id: string; station_id: string; advance_id: string; amount: number };
const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Calculate once across all stations, then apply visibility filtering. Existing
 * publication allocations prefer their original station. Due deductions may exceed pay. */
export function fitWorkforceAdvances<R extends Row>(rows: R[], due: Due[], payments: Payment[], prior: Prior[]) {
  const append = (row: R, id: string, amount: number) => {
    const key = `ADVANCE:${id}`;
    const existing = row.deductionBreakdown.find(d => d.recoveryKey === key);
    if (existing) existing.amount = round(existing.amount + amount);
    else row.deductionBreakdown.push({ code: "ADVANCE_RECOVERY", label: "Advance deduction", amount, recoveryKey: key });
    row.deductions = round(row.deductions + amount); row.netAmount = round(row.netAmount - amount);
  };
  for (const workerId of new Set(due.map(d => d.worker_id))) {
    const targets = rows.filter(r => (r.reviewSubjectType ?? "workforce") === "workforce" && r.reviewSubjectId === workerId)
      .sort((a,b) => String(a.locationId).localeCompare(String(b.locationId)) || a.id.localeCompare(b.id));
    if (!targets.length) continue;
    const bank = payments.filter(p => p.workforce_id === workerId);
    const processing = bank.some(p => p.status === "processing");
    const workerDue=due.filter(d => d.worker_id === workerId).sort((a,b) => a.paid_at.localeCompare(b.paid_at) || a.advance_id.localeCompare(b.advance_id));
    const remainingByAdvance = new Map<string, number>();
    // Preserve published allocations without requiring positive salary capacity.
    for (const line of workerDue) {
      const key = `ADVANCE:${line.advance_id}`;
      const already = targets.reduce((sum, target) => sum + target.deductionBreakdown.filter(d => d.recoveryKey === key).reduce((n, d) => n + d.amount, 0), 0);
      let remaining=Math.max(0, round(Number(line.amount) - already));
      for (const previous of prior.filter(p=>p.workforce_id===workerId && p.advance_id===line.advance_id)) {
        const target=targets.find(r=>r.locationId===previous.station_id) ?? [...targets].sort((a,b) => b.netAmount-a.netAmount)[0];
        const existing = target.deductionBreakdown.filter(d => d.recoveryKey === key).reduce((sum, d) => sum + d.amount, 0);
        const amount = round(Math.min(remaining, Math.max(0, previous.amount - existing)));
        if (amount > 0) append(target,line.advance_id,amount);
        remaining=round(remaining-amount);
      }
      remainingByAdvance.set(line.advance_id, remaining);
    }
    for (const line of workerDue) {
      if(processing) continue;
      let remaining=remainingByAdvance.get(line.advance_id) ?? 0;
      for (const target of targets) {
        const amount = round(Math.min(remaining,Math.max(0,target.netAmount)));
        if (amount<=0) continue;
        append(target,line.advance_id,amount); remaining=round(remaining-amount);
      }
      if (remaining > 0) {
        const priorStation = prior.find(p => p.workforce_id === workerId && p.advance_id === line.advance_id)?.station_id;
        const target = targets.find(r => r.locationId === priorStation) ?? [...targets].sort((a,b) => b.netAmount-a.netAmount)[0];
        append(target, line.advance_id, remaining);
      }
    }
  }
  return rows;
}

