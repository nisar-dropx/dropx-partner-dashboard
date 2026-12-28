export type DesignationLabel = { name: string; code: string | null };

export function isTeamLeadDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase();
  return code === "TL"
    || code === "ATL"
    || code === "TEAM_LEAD"
    || code === "ASST_TEAM_LEAD"
    || code === "ASSISTANT_TEAM_LEAD"
    // Shift Incharge is a floor supervisor role; leave approvals belong to the
    // Store Manager above them, not to this seat.
    || code === "SIC"
    || code === "SHIFT_INCHARGE"
    || code === "SHIFT_IC"
    || name.includes("team lead")
    || name.includes("team-lead")
    || name.includes("shift incharge");
}

export function isStationOrStoreManagerDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase();
  return code === "SM"
    || code === "STM"
    || code === "SRSM"
    || code === "STATION_MANAGER"
    || code === "STORE_MANAGER"
    || code === "SENIOR_STORE_MANAGER"
    || name.includes("station manager")
    || name.includes("store manager");
}

export function isStationTeamFloorDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  if (isStationOrStoreManagerDesignation(designation) || isTeamLeadDesignation(designation)) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ");
  return code === "PC"
    || code === "PTPC"
    || code === "PICKER"
    || code === "PACKER"
    || code === "HELPER"
    || code === "LOADER"
    || code === "SORTER"
    || code === "ASSOCIATE"
    || code === "QC"
    || /\b(picker|packers?|associates?|helpers?|loaders?|sorters?|telecallers?)\b/.test(name)
    || name.includes("quality control");
}

/** Store Incharge runs the dark-store floor under the Store Manager; it is not the Store Manager seat. */
export function isStoreInchargeDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ");
  return code === "SI" || code === "STORE_INCHARGE" || name.includes("store incharge");
}

/** Dark-store Process Experts and housekeeping, who also report to the Store Manager. */
function isStoreSupportDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  return code === "PE" || code === "HK_P" || designation.name.toLowerCase().includes("process expert");
}

export function isFloorResignationDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  return isTeamLeadDesignation(designation)
    || isStationOrStoreManagerDesignation(designation)
    || isStoreInchargeDesignation(designation)
    || isStoreSupportDesignation(designation)
    || isStationTeamFloorDesignation(designation);
}

export function isClusterManagerDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ");
  // Code CM is City Manager in People — never treat it as Cluster Manager.
  return code === "CLM"
    || code === "CLUSTER_MANAGER"
    || name.includes("cluster manager")
    || name.includes("cluster head");
}

export function isCityManagerDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  if (isClusterManagerDesignation(designation)) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ");
  return code === "CM"
    || code === "CTM"
    || code === "CITY_MANAGER"
    || name.includes("city manager");
}

export function isWfhHardBlockedDesignation(designation: DesignationLabel | null | undefined) {
  return isTeamLeadDesignation(designation) || isStationOrStoreManagerDesignation(designation);
}

/** National / Business Head — final reimbursement manager; Managing Partner L2 is skipped. */
export function isBusinessOrNationalHeadDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase();
  return code === "NH"
    || code === "BH"
    || code === "BUSINESS_HEAD"
    || code === "NATIONAL_HEAD"
    || name.includes("national head")
    || name.includes("business head");
}

/** Area / Head Operations seats that sit above Cluster Managers on the Org Chart. */
export function isOperationsHeadDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  if (isBusinessOrNationalHeadDesignation(designation)) return true;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ").replace(/\s+/g, " ").trim();
  return code === "HLM"
    || code === "AOM"
    || code === "HEAD_OPERATIONS"
    || code === "HEAD_OF_OPERATIONS"
    || code === "AREA_OPERATIONS_MANAGER"
    || name.includes("head operations")
    || name.includes("head of operations")
    || name.includes("area operations manager");
}

export function isFinanceHeadDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ");
  return code === "FH"
    || code === "FINMGR"
    || code === "FINANCE_HEAD"
    || code === "FINANCE_MANAGER"
    || name.includes("finance head")
    || name.includes("finance manager");
}

export function isManagingPartnerDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase();
  return code === "MP"
    || code === "MANAGING_PARTNER"
    || name.includes("managing partner");
}

/** The HR Head seat only. HR Executive and other HR roles are not this seat. */
export function isHrHeadDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ").replace(/\s+/g, " ").trim();
  return code === "HRM"
    || code === "HR_HEAD"
    || code === "PEOPLE_HRM"
    || code === "OPERATIONS_HRM"
    || code === "WORKFORCE_HRM"
    || code === "RECRUIT_HRM"
    || code === "HRE"
    || code === "HR_EXECUTIVE"
    || code === "PEOPLE_HRE"
    || code === "HR_MANAGER"
    || code === "HR"
    || name === "hr head"
    || name.includes("hr head");
}

/** Access-role codes that are the HR Head seat, including the live HR_HAEAD typo. */
export function isHrHeadRoleCode(code: string | null | undefined) {
  const value = String(code ?? "").trim().toUpperCase();
  return value === "HR_HEAD"
    || value === "HR_HAEAD"
    || value === "HRM"
    || value === "PEOPLE_HRM"
    || value === "OPERATIONS_HRM"
    || value === "WORKFORCE_HRM"
    || value === "RECRUIT_HRM"
    || value === "HR_MANAGER";
}

export function isHrPeopleDesignation(designation: DesignationLabel | null | undefined) {
  if (!designation) return false;
  if (isManagingPartnerDesignation(designation)) return false;
  const code = (designation.code ?? "").toUpperCase().replace(/[\s-]+/g, "_");
  const name = designation.name.toLowerCase().replaceAll("-", " ");
  return code === "HR"
    || code === "HRM"
    || code === "HRE"
    || code === "HR_HEAD"
    || code === "HR_MANAGER"
    || code === "HR_EXECUTIVE"
    || code === "PEOPLE_HEAD"
    || code === "PEOPLE_HRM"
    || code === "PEOPLE_HRE"
    || code === "OPERATIONS_HRM"
    || code === "WORKFORCE_HRM"
    || code === "RECRUIT_HRM"
    || name.includes("hr head")
    || name.includes("hr manager")
    || name.includes("hr executive")
    || name === "hr"
    || name.includes("human resource")
    || name.includes("people ops")
    || name.includes("people operations");
}

export function isSharedHrLeaveStepName(stepName: string | null | undefined) {
  const name = String(stepName ?? "").trim().toLowerCase();
  return name === "hr approval" || name === "hr final approval";
}
