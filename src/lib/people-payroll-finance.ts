export type PayrollPreview = {
  hash: string; eligibilityHash: string; changed: boolean; runApproved: boolean; peopleCount: number;
  readyCount: number; amountPaise: number; excludedCount: number;
  issues: { name: string; reason: string }[];
  people: { worker: string; name: string; status: string; net: number; paid: number; remaining: number; payable: number; processing: number; bankLast4: string; exclusion: string | null; items: { code: string; amount: number; type: string }[] }[];
};
export type FinanceSubmission = Omit<PayrollPreview, 'people'> & {
  paymentSummary: PaymentSummary;
  id: string; station_id: string; station: string; station_name: string; run_id: string; status: string; version: number;
  submitted_by: string; submitted_name: string; submitted_at: string; review_note: string;
  run: { label: string; period_start: string }; clearance: boolean; lossPending: number; clearanceRequired: boolean;
  canApprove: boolean; canDownload: boolean; canProcess: boolean; requiresOverride: boolean; canOverride: boolean; nextStep: string;
};
export function payrollNextStep(r: { changed: boolean; runApproved: boolean; status: string; clearance: boolean; clearanceRequired: boolean; readyCount: number; issues: {name:string;reason:string}[]; submitted_by: string; submitted_name: string }, actor: string) {
  if (r.changed) return 'People must resubmit revised payroll';
  if (!r.runApproved) return 'Approve this location in People';
  if (r.status === 'returned') return 'Returned to People for correction';
  if (!r.clearance && r.clearanceRequired) return 'NL / SLP clearance needed';
  if (r.status !== 'approved') return r.submitted_by === actor ? `Awaiting another Finance approver · submitted by ${r.submitted_name}` : 'Review and approve payroll';
  if (r.readyCount > 0 && r.issues.length) return `${r.readyCount} ready to pay; ${r.issues.length} need correction and stay pending`;
  if (r.issues.length) return `${r.issues.length} need correction · View people and next steps`;
  if (!r.readyCount) return 'No new payment ready · check paid, processing or held people';
  return 'Ready for bank file';
}
export function selectionExpected(rows: FinanceSubmission[]) {
  return Object.fromEntries(rows.map(r => [r.id, { version: r.version, hash: r.hash, eligibilityHash: r.eligibilityHash, readyCount: r.readyCount, amountPaise: r.amountPaise }]));
}

export const paymentStateLabels = {
  ready: 'Ready to pay', correction: 'Needs correction', processing: 'Bank processing',
  paid: 'Paid in full', held: 'On hold', no_balance: 'No balance due'
} as const;
export type PaymentState = keyof typeof paymentStateLabels;
export type PayrollPerson = PayrollPreview['people'][number];
export type PaymentSummary = Record<PaymentState, number>;
export function payrollPersonState(person: PayrollPerson): PaymentState {
  if (person.processing > 0) return 'processing';
  if (person.payable > 0) return 'ready';
  if (person.exclusion === 'Salary on hold') return 'held';
  if (person.exclusion && person.exclusion !== 'No unpaid balance') return 'correction';
  return person.paid > 0 && person.remaining <= 0 ? 'paid' : 'no_balance';
}
export function payrollPaymentSummary(people: PayrollPerson[]): PaymentSummary {
  const summary: PaymentSummary = { ready: 0, correction: 0, processing: 0, paid: 0, held: 0, no_balance: 0 };
  for (const person of people) summary[payrollPersonState(person)]++;
  return summary;
}
export function payrollPersonNextStep(person: PayrollPerson): string {
  switch (payrollPersonState(person)) {
    case 'ready': return 'Included in the next file after required approvals.';
    case 'processing': return 'Reconcile the existing instruction in Payment processing. Do not pay again.';
    case 'paid': return 'Fully settled. Excluded from new bank files.';
    case 'held': return 'Resolve the salary hold through its approval workflow in People.';
    case 'no_balance': return 'No positive unpaid salary remains.';
    default: return person.exclusion === 'Payment exists in an overlapping payroll'
      ? 'Reconcile the overlapping payroll before releasing this person.'
      : 'Correct the details in People, resubmit the location, then refresh and review the remaining payment.';
  }
}
export function payrollCanProcess(r: Pick<FinanceSubmission, 'status' | 'changed' | 'runApproved' | 'clearance' | 'clearanceRequired' | 'readyCount' | 'requiresOverride' | 'canOverride'>, canEdit: boolean) {
  return canEdit && ['submitted', 'approved', 'returned'].includes(r.status) && !r.changed && r.runApproved
    && (r.clearance || !r.clearanceRequired) && r.readyCount > 0 && (!r.requiresOverride || r.canOverride);
}
export function payrollHasPendingPeople(r: Pick<FinanceSubmission, 'amountPaise' | 'paymentSummary'>) {
  return r.amountPaise > 0 || r.paymentSummary.correction > 0 || r.paymentSummary.held > 0 || r.paymentSummary.processing > 0;
}

