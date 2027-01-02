type PaymentLock = {workforce_id:string;from_date:string;to_date:string;reason:string};
// A published mapping can also have a bank or payroll lock. Unlocking the
// mapping alone cannot clear these, so explain the payment first.
const paymentLabels = new Map([
  ['Bank payment paid', 'A bank payment for this month is complete. Contact Finance for corrections.'],
  ['Bank payment processing', 'Bank payment in progress. Check with Finance before making corrections.'],
  ['Payroll paid', 'Payroll paid. Contact Finance for corrections.'],
  ['Finalized payroll payment', 'Payroll payment finalized. Contact Finance for corrections.'],
  ['Payroll approved', 'Payroll approved. Contact Finance for corrections.'],
]);

export function workedIdLockLabel(reason: string): string {
  if (reason.startsWith('Mapping locked for this payout month.'))
    return 'Published payout. Check the month lock in Workforce Payouts.';
  // Preserve ad hoc references, mapping conflicts and other specific guidance.
  return paymentLabels.get(reason) ?? reason;
}

export function workedIdPaymentLocks(mapping:PaymentLock[],payments:PaymentLock[],from:string,to:string) {
 const result=new Map<string,PaymentLock[]>();
 for(const [rows,monthLock] of [[mapping,true],[payments,false]] as const) for(const row of rows) {
  const lock=monthLock||!row.reason.startsWith('Ad hoc ')?{...row,from_date:from,to_date:to}:row;
  result.set(row.workforce_id,[...(result.get(row.workforce_id)||[]),lock]);
 }
 return result;
}
export function workedIdLockOn(locks:ReadonlyMap<string,PaymentLock[]>,worker:string,date:string) {
 const rows = locks.get(worker) || [];
 const current = (lock:PaymentLock) => lock.from_date <= date && lock.to_date >= date;
 if (rows.length < 2) return rows.find(current);
 const adhoc = rows.find(lock=>current(lock) && /^Ad hoc (processed|paid) · /i.test(lock.reason));
 if (adhoc) return adhoc;
 for (const reason of paymentLabels.keys()) {
   const payment = rows.find(lock=>current(lock) && lock.reason === reason);
   if (payment) return payment;
 }
 return rows.find(current);
}
