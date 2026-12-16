type PaymentLock = {workforce_id:string;from_date:string;to_date:string;reason:string};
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
 return rows.find(lock=>current(lock) && /^Ad hoc (processed|paid) · /i.test(lock.reason)) || rows.find(current);
}
