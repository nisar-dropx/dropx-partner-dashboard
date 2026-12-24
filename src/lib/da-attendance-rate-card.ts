/** Shared, pure projection. Money is always integer paise, dates are IST calendar dates. */
export type BonusRules = {
  reward?: 'delivery'|'day'|'monthly'; bonus: number; cutoff: string; attendancePct: number; minimumDays: number;
  maxAbsent: number; maxLate: number;
};
export type BonusPolicy = {
  stationId: string; start: string; end: string; rules: BonusRules; enabled: boolean;
};
export type BonusMember = {
  stationId: string; workerId: string; enrolledOn: string; from: string; to: string;
  payBasis?: 'delivery'|'daily_mg'|'monthly_mg'|'fixed_daily'|'fixed_monthly';
  base: number; mode: 'station' | 'custom' | 'off'; custom?: BonusRules;
};
export type BonusDay = {
  resolvedBase?: number; date: string; deliveries: number; punch: string | null; punchOut?: string | null; needsReview?: boolean;
};
export type BonusInput = {
  policy: BonusPolicy; member: BonusMember; month: string; asOf: string;
  days: BonusDay[]; closed: boolean;
};
const iso = (date: string) => /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
  && new Date(date).toISOString().slice(0,10) === date;
const clock = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const validCount = (n: number, max = 31) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const length = (start: string, end: string) => 1 + (Date.parse(end) - Date.parse(start)) / 86400000;
export function bonusRuleError(rules: BonusRules) {
  if (rules.reward !== undefined && !['delivery','day','monthly'].includes(rules.reward)) return 'Select a valid reward.';
  if (!validCount(rules.bonus, 1000000) || !rules.bonus) return 'Enter a positive bonus with up to two decimal places.';
  if (!clock(rules.cutoff)) return 'Choose a reporting time.';
  if (!validCount(rules.attendancePct, 100)) return 'Enter a whole percentage from 0 to 100.';
  if (![rules.minimumDays, rules.maxAbsent, rules.maxLate].every(v=>validCount(v))) return 'Use whole days from 0 to 31.';
  return '';
}
export function bonusAmount(r:BonusRules, deliveries:number, present:number) {
  const units=r.reward==='monthly'?Number(present>0):r.reward==='day'?present:deliveries;
  return r.bonus*units;
}

export function bonusTarget(r: BonusRules, eligibleDays: number, monthDays: number) {
  const minimum = Math.ceil(Math.min(r.minimumDays,monthDays) * eligibleDays / monthDays);
  const allowedAbsent = Math.floor(r.maxAbsent * eligibleDays / monthDays);
  return Math.max(minimum, Math.ceil(eligibleDays*r.attendancePct/100), eligibleDays-allowedAbsent);
}
/** Accept only resolved, unique worker/station days. Never turn an unresolved delivery day into absence. */
export function previewAttendanceBonus(input: BonusInput) {
  const {month, member, policy, asOf, days, closed} = input;
  const first = month + '-01';
  if (![first, asOf, policy.start, member.from].every(iso) ||
    [policy.end,member.to,member.enrolledOn].some(date=>date && !iso(date)) ||
    (policy.end && policy.start > policy.end) || (member.to && member.from > member.to)) {
    throw new Error('Check the plan, mapping and enrolment dates.');
  }
  if (!member.workerId || !member.stationId || policy.stationId !== member.stationId ||
    !validCount(member.base,member.payBasis && member.payBasis!=='delivery'?Number.MAX_SAFE_INTEGER:1000000) || !['station','custom','off'].includes(member.mode)) {
    throw new Error('Check the associate, station and base rate.');
  }
  const rules = member.mode==='custom' ? member.custom : policy.rules;
  if (!rules || bonusRuleError(rules)) throw new Error(rules?bonusRuleError(rules):'Custom rules required.');
  const last = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10);
  const start = [first,policy.start,member.from,member.enrolledOn].sort().at(-1)!;
  const end = [last,policy.end || last,member.to || last].sort()[0];
  const lastSeen = asOf < last ? asOf : last;
  const enabled = policy.enabled && member.mode!=='off';
  const assignedStart = [first,policy.start,member.from].sort().at(-1)!;
  const mapped = enabled && assignedStart <= end && assignedStart <= lastSeen;
  const eligible = mapped && Boolean(member.enrolledOn) && start <= end && start <= lastSeen;
  const planStart = eligible ? start : assignedStart;
  const periodDays = eligible ? length(start,end) : 0;
  const monthDays = length(first,last);
  const scheduledDays = mapped ? length(planStart,end) : 0;
  const required = bonusTarget(rules,scheduledDays,monthDays);
  const lateLimit = Math.min(scheduledDays,rules.maxLate);
  const remaining = eligible && end>lastSeen ? length(lastSeen,end)-1 : 0;
  const calendar = new Map<string,BonusDay>();
  const payBasis=member.payBasis ?? 'delivery';
  if (!['delivery','daily_mg','monthly_mg','fixed_daily','fixed_monthly'].includes(payBasis)) throw new Error('Check the pay basis.');
  let basePay=0, totalUnits=0;
  for (const day of days) {
    if (!iso(day.date) || day.date.slice(0,7)!==month || calendar.has(day.date) ||
        !validCount(day.deliveries,1000000) || (day.punch!==null && !clock(day.punch))) {
      throw new Error('Check daily counts, punches and duplicate dates.');
    }
    calendar.set(day.date,day);
    if (day.date>=member.from && (!member.to || day.date<=member.to) && day.date<=lastSeen) {
      totalUnits+=day.deliveries;
      // Fixed / MG pay is resolved by the existing pay engine. Never multiply it by volume.
      if (payBasis==='delivery') basePay+=member.base*day.deliveries;
      else {
        if (day.resolvedBase===undefined || !validCount(day.resolvedBase,Number.MAX_SAFE_INTEGER)) throw new Error('Existing base pay is required.');
        basePay+=day.resolvedBase;
      }
    }
  }
  if (!Number.isSafeInteger(basePay)) throw new Error('Base pay exceeds the supported range.');
  const log = [];
  let present=0, late=0, units=0, review=0, absent=0;
  for (let i=0; i<periodDays-remaining; i++) {
    const date = new Date(Date.parse(start)+86400000*i).toISOString().slice(0,10);
    const row = calendar.get(date);
    const punch = row?.punch ?? null;
    const deliveries = row?.deliveries ?? 0;
    let status: 'Awaiting punch'|'Check data'|'Missing punch'|'Late'|'On time'|'Absent';
    if (!closed && date===asOf && !punch && !row?.needsReview) status='Awaiting punch';
    else if (!row || row.needsReview) { review++; status='Check data'; }
    else if (!punch && (deliveries || (row.resolvedBase??0)>0)) { review++; status='Missing punch'; }
    else if (!punch) { absent++; status='Absent'; }
    else {
      present++;
      if (punch>rules.cutoff) { late++; status='Late'; }
      else status='On time';
    }
    units+=deliveries;
    log.push({date,punch,punchOut:row?.punchOut??null,deliveries,status});
  }
  const openToday = log.at(-1)?.status==='Awaiting punch';
  const short = Math.max(0,required-present);
  const potential=bonusAmount(rules,units,present);
  const state = !enabled ? 'off' : !member.enrolledOn ? 'unenrolled' : !eligible ? 'inactive'
    : review ? 'review' : !closed || asOf<last ? 'tracking'
    : short || late>lateLimit ? 'missed' : !potential ? 'no_volume' : 'earned';

  const earned=state==='earned'?potential:0;
  return {state, payBasis, rules, start:planStart, end, eligible, mapped, required, lateLimit, remaining:remaining+Number(openToday), periodDays, scheduledDays, monthDays,
    log, present, late, review, absent, short, units, potential, earned, basePay, totalUnits,
    gross:basePay+earned, base:member.base, month, asOf};
}
export type BonusResult = ReturnType<typeof previewAttendanceBonus>;

// Rate-only readers receive the assigned terms without the person's activity or earnings.
export function attendancePlan(b:BonusResult) {
  if (!b.mapped) return;
  const {mapped,eligible,start,end,required,lateLimit,rules,scheduledDays,monthDays,base,payBasis}=b;
  return {mapped,eligible,start,end,required,lateLimit,rules,scheduledDays,monthDays,base,payBasis};
}
export type AttendancePlan = Pick<BonusResult, keyof NonNullable<ReturnType<typeof attendancePlan>>> & {scheduled?:boolean};

/** Assignment prompts are scoped to the chosen station and an overlapping pay period.
 * The caller supplies only stations and DAs in its authorized company and designation.
 */
export function offersAttendancePlan(policy:BonusPolicy, row:{
  stationId:string;workforceId:string;effectiveFrom:string;effectiveTo:string;nilMapped?:boolean
}, today:string) {
  return Boolean(policy.enabled && row.stationId && row.stationId===policy.stationId &&
    row.workforceId && !row.nilMapped && iso(today) && iso(policy.start) &&
    (!policy.end || iso(policy.end)) && (!row.effectiveFrom || iso(row.effectiveFrom)) &&
    (!row.effectiveTo || iso(row.effectiveTo)) &&
    [today,policy.start,row.effectiveFrom].sort().at(-1)! <=
    [policy.end||'9999-12-31',row.effectiveTo||'9999-12-31'].sort()[0]);
}

/** Only planned terms go to the rate card before launch. No attendance or pending money. */
export function upcomingAttendancePlan(policy:BonusPolicy,member:BonusMember,today:string) {
  if (member.mode==='off' || !offersAttendancePlan(policy,{
    stationId:member.stationId,workforceId:member.workerId,effectiveFrom:member.from,effectiveTo:member.to
  },today)) return;
  const start=[policy.start,member.from].sort().at(-1)!;
  if (start<=today) return;
  const projected=previewAttendanceBonus({month:start.slice(0,7),asOf:start,policy,member,days:[],closed:false});
  const plan=attendancePlan(projected);
  if (plan) return {...plan,scheduled:true as const};
}
