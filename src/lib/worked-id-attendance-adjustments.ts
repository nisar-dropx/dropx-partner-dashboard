type AttendanceDraft = {
  enabled: boolean;
  decision: string;
  row: { bulkPeriods?: { id: string; attendance_basis: string }[] };
  attendanceChoices?: Record<string, string>;
};

// A deliberate reviewer choice, never inferred from a period-only day count.
export function keepIncludedAttendance<T extends AttendanceDraft>(drafts: T[], decision: string): T[] {
  return drafts.map(d => {
    if (!d.enabled || d.decision !== decision || !['confirmed_work', 'other_present', 'not_worked'].includes(decision)) return d;
    const periods = (d.row.bulkPeriods || []).filter(p => p.attendance_basis === 'days');
    if (!periods.length) return d;
    return { ...d, attendanceChoices: { ...d.attendanceChoices, ...Object.fromEntries(periods.map(p => [p.id, '0'])) } };
  });
}
