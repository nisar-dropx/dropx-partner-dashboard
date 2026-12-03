export const workedIdAbsenceReason = 'WORKED_ID_REVIEW';
export function workedIdAbsenceDays(rows: {workforce_id:string;work_date:string}[]) {
  return rows.map(row => [`${row.workforce_id}|${row.work_date}`, workedIdAbsenceReason] as const);
}
export function workedIdAbsentBreakdown(date: string) {
  return {date, baseAmount:0, workDayUnits:0, attendanceSource:'Absent · Worked ID review',
    lines:[{code:'WORKED_ID_ABSENT',label:'Absent · Worked ID review',componentType:'amount' as const,count:0,rate:0,amount:0}],methodAmounts:[]};
}
