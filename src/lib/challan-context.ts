export type ChallanContext = {
  incidentDate: string | null;
  incidentStation: string | null;
  locationSource: string;
  recoveryStations: string[];
  paymentStatus: "unpaid" | "company_paid" | "external_paid";
  paymentDetails: { date?: string; reference?: string; amount?: number; note?: string; by?: string };
  mappedAssociates: { name: string; providerId: string; station: string; source: string }[];
  recovered: number;
  inPayroll: number;
  assigned: number;
  recoveryStatus: string;
};

export const challanPaymentLabel = (value?: string) => value === "company_paid" ? "Paid by company" : value === "external_paid" ? "Paid externally" : "Unpaid";
export const challanRecoveryLabel = (value?: string) => ({open:"Unassigned",awaiting_approval:"Awaiting Fleet approval",assigned:"Assigned",recovering:"In payroll",partial:"Partially recovered",recovered:"Recovered",bank_pending:"Bank verification",closed:"Closed",cancelled:"Cancelled"}[value||"open"]||value||"Unassigned");
