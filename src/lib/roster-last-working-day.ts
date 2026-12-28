/**
 * Someone serving notice stays on the roster up to and including their last
 * working day. The lifecycle status turns to "offboarding" the moment an exit is
 * raised, often weeks before that day, so status alone must not hide them.
 * Mirrors dropx-hrms/src/lib/roster-last-working-day.ts.
 */

/** PostgREST `or` filter: everyone not leaving, plus leavers whose last working day has not passed. */
export function rosterEligibleFilter(today: string) {
  return `people_lifecycle_status.not.in.(offboarding,offboarded),and(people_lifecycle_status.eq.offboarding,last_working_date.gte.${today})`;
}

/** A rejoined person can still carry an old last working date, so it only counts while they are leaving. */
export function rosterLastWorkingDate(lifecycleStatus: string | null | undefined, lastWorkingDate: string | null | undefined) {
  return lifecycleStatus === "offboarding" ? lastWorkingDate ?? null : null;
}

export function isAfterLastWorkingDay(date: string, lastWorkingDate: string | null | undefined) {
  return Boolean(lastWorkingDate && date > lastWorkingDate);
}

export function lastWorkingDayLabel(lastWorkingDate: string) {
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${lastWorkingDate}T00:00:00Z`));
}

export function lastWorkingDayMessage(name: string | null | undefined, lastWorkingDate: string) {
  return `${name || "This person"}'s last working day is ${lastWorkingDayLabel(lastWorkingDate)}. Shifts cannot be assigned after it.`;
}
