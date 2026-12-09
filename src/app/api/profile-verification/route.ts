import { currentAccessSurface } from "@/lib/access-surface";
import { loadOpsWorkforceLocations } from "@/lib/ops-workforce-locations";
import { NextRequest, NextResponse } from "next/server";
import { getAuthorization, hasPermission, isCompanyOwner } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { canAccessDesignationPortal } from "@/lib/designation-portal-access";
import { matchNames } from "@/lib/name-match";
import { checkPanAadhaarViaItPortal, isIdspayPanAadhaarConclusive } from "@/lib/pan-aadhaar-it-portal";
import { verifyPanWithFallback } from "@/lib/pan-verification";
import { isMissingVerificationTable, saveProfileVerification } from "@/lib/profile-verifications";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { callVerificationProvider, VerificationProviderTransportError } from "@/lib/verification-api-audit";
import {
  isWorkforceProfileType,
  nonEmployeeConfigForProfileType,
  type WorkforceProfileType,
  workforceTable
} from "@/lib/workforce-profiles";

const IDSPAY_BASE_URL = "https://javabackend.idspay.in/api/v1/prod";

export const maxDuration = 60;
export const preferredRegion = "bom1";

type VerificationKind = "pan" | "pan_aadhaar" | "dl" | "vehicle" | "bank" | "pf_uan";

function text(value: unknown) {
  return String(value ?? "").trim();
}

function compact(value: unknown) {
  return text(value).replace(/\s+/g, " ");
}

function onlyDigits(value: unknown) {
  return text(value).replace(/\D/g, "");
}

function inputKey(parts: unknown[]) {
  return parts.map((part) => text(part).toUpperCase()).join("|");
}

function deepText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(deepText).join(" ");
  }
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).map(deepText).join(" ");
  }
  return "";
}

function findFirstString(value: unknown, keys: string[]): string {
  if (value == null) return "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findFirstString(item, keys);
      if (found) return found;
    }
    return "";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      const direct = record[key];
      if (typeof direct === "string" || typeof direct === "number") {
        const found = text(direct);
        if (found) return found;
      }
    }
    for (const item of Object.values(record)) {
      const found = findFirstString(item, keys);
      if (found) return found;
    }
  }
  return "";
}

function uanName(body: unknown) {
  const data = (body as { data?: unknown })?.data as Record<string, unknown> | undefined;
  const details = data?.uan_details;
  if (details && typeof details === "object") {
    for (const row of Object.values(details as Record<string, unknown>)) {
      const basic = (row as { basic_details?: unknown })?.basic_details as Record<string, unknown> | undefined;
      const found = compact(basic?.name);
      if (found) return found;
    }
  }
  return compact(findFirstString(body, ["employee_name", "employeeName", "name", "full_name", "fullName"]));
}

function normalizeDate(value: unknown) {
  const raw = text(value);
  const match = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (!match) return raw;
  return `${match[1].padStart(2, "0")}/${match[2].padStart(2, "0")}/${match[3]}`;
}

function parseDate(value: string) {
  const match = value.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (!match) return null;
  return new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
}

function idspayDob(value: unknown) {
  const raw = text(value);
  const localMatch = raw.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (localMatch) return `${localMatch[1]}-${localMatch[2]}-${localMatch[3]}`;
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) return `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}`;
  return raw.replace(/\//g, "-");
}

function isElectricFuel(value: unknown) {
  const fuel = text(value).toLowerCase();
  return fuel.includes("electric") || fuel === "ev";
}

function cleanPanMessage(message: unknown, panName: unknown) {
  const raw = text(message);
  const name = compact(panName);
  if (!raw || !name) return raw;
  const normalized = raw.toLowerCase();
  if (normalized.includes("pan verified") && normalized.includes("pan name")) {
    return "";
  }
  return raw;
}

function ok(data: Record<string, unknown>) {
  return NextResponse.json(data);
}

async function dashboardAccount(accountId: string, profileType: string, pageCode: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const authorization = await getAuthorization();
  if (!authorization) throw new Error("Login required.");
  const surface = currentAccessSurface();
  if (authorization.readOnly || (surface === "ops" && !["workforce", "field_executive"].includes(profileType))) throw new Error("Profile verification is not available for this account.");
  if (!isWorkforceProfileType(profileType)) throw new Error("Invalid profile type.");
  const config = nonEmployeeConfigForProfileType(profileType);
  const permissionCode = profileType === "employee"
    ? "employees"
    : profileType === "workforce"
      ? "delivery_associates"
      : config!.pageCode;
  if (!hasPermission(authorization, permissionCode, "edit")) {
    throw new Error("Permission required.");
  }
  const companyId = requireCompanyId(authorization);
  const table = workforceTable(profileType);
  const designationField = ["employee", "workforce", "field_executive"].includes(profileType) ? "designation_id" : "designation";
  const result = await supabaseAdmin
    .from(table)
    .select(profileType === "employee"
      ? `id, company_id, location_id, designation_id, employee_code, full_name`
      : `id, company_id, location_id, ${designationField}, dropx_id, full_name`)
    .eq("id", accountId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  const row = result.data;
  if (!row) throw new Error("Account not found.");
  const locationId = text(row.location_id);
  if (surface === "ops" && !(await loadOpsWorkforceLocations(companyId, authorization)).some(station => station.id === locationId)) throw new Error("This profile is outside your location access.");
  if (surface !== "ops" && !isCompanyOwner(authorization) && !authorization.hasAllLocationAccess &&
      (!locationId || !authorization.locationScopeIds.includes(locationId))) {
    throw new Error("This profile is outside your location access.");
  }
  const designationResult = await supabaseAdmin.from("designations")
    .select("id, name, portal_permissions")
    .eq("company_id", companyId)
    .eq("is_active", true);
  if (designationResult.error) throw new Error(designationResult.error.message);
  const designationValue = text((row as Record<string, unknown>)[designationField]);
  const designation = (designationResult.data ?? []).find((item) => designationField === "designation_id"
    ? text(item.id) === designationValue
    : text(item.name).toLowerCase() === designationValue.toLowerCase());
  if (!canAccessDesignationPortal(designation, surface, "edit", { isOwner: isCompanyOwner(authorization) })) {
    throw new Error("This designation does not allow profile verification from this portal.");
  }
  const accountCode = profileType === "employee"
    ? compact((row as { employee_code?: unknown }).employee_code)
    : compact((row as { dropx_id?: unknown }).dropx_id);
  return {
    companyId: row.company_id as string,
    fullName: compact(row.full_name),
    accountCode,
    actorUserId: authorization.userId,
    actorLabel: authorization.fullName ?? authorization.email ?? "Dashboard user"
  };
}

async function idspayCredentials(companyId: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const settings = await supabaseAdmin
    .from("verification_api_settings")
    .select("api_id, is_enabled")
    .eq("company_id", companyId)
    .eq("provider_code", "idspay")
    .maybeSingle();
  if (settings.error) throw new Error(settings.error.message);
  if (!settings.data?.is_enabled) throw new Error("IDSPAY verification API is not enabled.");
  const [apiKey, tokenId] = await Promise.all([
    supabaseAdmin.rpc("get_verification_api_secret", {
      company_uuid: companyId,
      provider: "idspay",
      secret_kind: "api_key"
    }),
    supabaseAdmin.rpc("get_verification_api_secret", {
      company_uuid: companyId,
      provider: "idspay",
      secret_kind: "token_id"
    })
  ]);
  if (apiKey.error) throw new Error(apiKey.error.message);
  if (tokenId.error) throw new Error(tokenId.error.message);
  return {
    api_id: text(settings.data.api_id),
    api_key: text(apiKey.data),
    token_id: text(tokenId.data)
  };
}

function verifiedResponse(result: Record<string, unknown>) {
  return ok(result);
}

export async function GET(request: NextRequest) {
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
    const accountId = text(request.nextUrl.searchParams.get("accountId"));
    const profileType = text(request.nextUrl.searchParams.get("profileType"));
    const pageCode = text(request.nextUrl.searchParams.get("pageCode"));
    if (!accountId) throw new Error("Account is required.");
    const account = await dashboardAccount(accountId, profileType, pageCode);
    const verificationProfileTypes = profileType === "field_executive"
      ? ["workforce", "field_executive"]
      : [profileType];
    const result = await supabaseAdmin
      .from("connect_profile_verifications")
      .select("kind, input_key, verified, manual_review, block_submit, display_name, message, details, verified_at")
      .eq("company_id", account.companyId)
      .in("profile_type", verificationProfileTypes)
      .eq("account_id", accountId)
      .order("updated_at", { ascending: false });
    if (result.error) {
      if (isMissingVerificationTable(result.error)) return ok({ verifications: [] });
      throw new Error(result.error.message);
    }
    const seenKinds = new Set<string>();
    const verificationRows = (result.data ?? []).filter((row) => {
      if (seenKinds.has(row.kind)) return false;
      seenKinds.add(row.kind);
      return true;
    });
    return ok({
      verifications: verificationRows.map((row) => ({
        kind: row.kind,
        inputKey: row.input_key,
        verified: row.verified,
        manualReview: row.manual_review,
        blockSubmit: row.block_submit,
        name: row.display_name,
        message: row.kind === "pan" ? cleanPanMessage(row.message, row.display_name) : row.message,
        details: row.details,
        verifiedAt: row.verified_at
      }))
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load verification status.";
    return NextResponse.json({ error: message }, { status: message.includes("Login") ? 401 : 400 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const payload = await request.json();
    const kind = text(payload.kind) as VerificationKind;
    const accountId = text(payload.accountId);
    const profileType = text(payload.profileType);
    const pageCode = text(payload.pageCode);
    if (!accountId) throw new Error("Account is required.");
    const account = await dashboardAccount(accountId, profileType, pageCode);
    const credentials = await idspayCredentials(account.companyId);
    const registeredName = compact(payload.fullName) || account.fullName;
    const auditContext = {
      accountCode: account.accountCode,
      accountId,
      actorLabel: account.actorLabel,
      actorUserId: account.actorUserId,
      baseUrl: IDSPAY_BASE_URL,
      companyId: account.companyId,
      profileName: registeredName,
      profileType,
      providerCode: "idspay",
      source: "dashboard",
      verificationKind: kind
    };
    async function persistResult(result: Record<string, unknown>) {
      await saveProfileVerification({
        accountId,
        companyId: account.companyId,
        kind,
        profileType: profileType as WorkforceProfileType,
        result: { ...result, registeredName }
      });
      return verifiedResponse(result);
    }

    if (kind === "pan") {
      const panNumber = text(payload.panNumber).toUpperCase();
      if (!panNumber) throw new Error("PAN number is required.");
      if (!/^[A-Z0-9]{10}$/.test(panNumber)) throw new Error("Invalid PAN.");
      const { apiSuccess, name: apiName, rawStatus } = await verifyPanWithFallback({
        callProvider: callVerificationProvider,
        auditContext,
        credentials,
        panNumber
      });
      const nameMatch = apiSuccess ? matchNames(registeredName, apiName) : { status: "none" as const, percent: 0 };
      const verified = apiSuccess && nameMatch.status === "exact";
      const partial = apiSuccess && nameMatch.status === "partial";
      const result = {
        verified,
        manualReview: partial,
        blockSubmit: !apiSuccess || nameMatch.status === "none",
        inputKey: inputKey([panNumber]),
        name: apiName,
        nameMatchStatus: nameMatch.status,
        nameMatchPercent: nameMatch.percent,
        message: verified
          ? "PAN verified."
          : partial
            ? "PAN name partially matched. Profile will be sent to review."
            : apiSuccess
              ? "PAN name mismatch."
              : "PAN verification failed.",
        rawStatus
      };
      return await persistResult(result);
    }

    if (kind === "pan_aadhaar") {
      const pan = text(payload.panNumber).toUpperCase();
      const aadhar = text(payload.aadhaarNumber);
      if (!pan || !aadhar) throw new Error("PAN and Aadhaar number are required.");
      if (!/^[A-Z0-9]{10}$/.test(pan)) throw new Error("Invalid PAN.");
      if (!/^\d{12}$/.test(aadhar)) throw new Error("Invalid Aadhaar number.");
      let body: any = null;
      try {
        ({ body } = await callVerificationProvider({
          ...auditContext,
          endpoint: "/srv2/validation/pan-aadhaar-link",
          payload: { ...credentials, pan, aadhar, aadhaar: aadhar },
          isSuccessfulResponse: (_res, b) => isIdspayPanAadhaarConclusive(b)
        }));
      } catch (error) {
        if (!(error instanceof VerificationProviderTransportError)) throw error;
      }

      let result: Record<string, unknown>;
      if (isIdspayPanAadhaarConclusive(body)) {
        const code = Number(body?.result_code);
        const resultCode = text(
          body?.data?.code || body?.result?.code || body?.code
        ).toUpperCase();
        const resultMessage = text(body?.result?.message).toLowerCase();
        const responseText = deepText(body).toLowerCase();
        const verified = code === 101 ||
          resultCode === "LINK-001" ||
          resultMessage.includes("already linked") ||
          responseText.includes("already linked to given aadhaar") ||
          responseText.includes("is already linked");
        result = {
          verified,
          manualReview: !verified,
          inputKey: inputKey([pan, aadhar]),
          message: resultCode === "LINK-001"
            ? "Pan and Aadhaar Linked"
            : text(body?.data?.message) ||
              text(body?.result?.message) ||
              text(body?.message) ||
              (verified ? "PAN Aadhaar link verified." : "PAN Aadhaar link verification failed.")
        };
      } else {
        const fallback = await checkPanAadhaarViaItPortal(pan, aadhar);
        if (fallback) {
          result = {
            verified: fallback.linked,
            manualReview: !fallback.linked,
            inputKey: inputKey([pan, aadhar]),
            message: fallback.message,
            source: "income_tax_portal"
          };
        } else {
          result = {
            verified: false,
            manualReview: true,
            inputKey: inputKey([pan, aadhar]),
            message: "Automatic PAN-Aadhaar verification is unavailable. Please verify manually on the Income Tax e-filing portal and mark as reviewed."
          };
        }
      }
      return await persistResult(result);
    }

    if (kind === "dl") {
      const dlNumber = text(payload.drivingLicenseNo).toUpperCase();
      const dob = idspayDob(payload.dateOfBirth);
      if (!dlNumber || !dob) throw new Error("DL number and date of birth are required.");
      if (!/^[A-Z0-9]{4,30}$/.test(dlNumber)) throw new Error("Invalid DL No.");
      const { body } = await callVerificationProvider({
        ...auditContext,
        endpoint: "/srv2/validation/dl",
        payload: { ...credentials, dlNumber, dob }
      });
      const details = body?.data?.details_of_driving_licence ?? {};
      const apiName = compact(details?.name || findFirstString(body, ["name", "full_name", "fullName"]));
      const transportExpiry = normalizeDate(body?.data?.dl_validity?.transport?.to);
      const nonTransportExpiry = normalizeDate(body?.data?.dl_validity?.non_transport?.to);
      const expiryDate = transportExpiry && transportExpiry.toUpperCase() !== "NA" ? transportExpiry : nonTransportExpiry;
      const parsedExpiry = parseDate(expiryDate);
      const expired = parsedExpiry ? parsedExpiry.getTime() < Date.now() : false;
      const apiSuccess = body?.status?.type === "success" || text(body?.message).toLowerCase().includes("validated");
      const nameMatch = apiSuccess ? matchNames(registeredName, apiName) : { status: "none" as const, percent: 0 };
      const nameMatched = apiSuccess && nameMatch.status === "exact";
      const partial = apiSuccess && nameMatch.status === "partial";
      const blocked = expired || !apiSuccess || nameMatch.status === "none";
      const result = {
        verified: nameMatched && !expired,
        manualReview: partial && !expired,
        blockSubmit: blocked,
        inputKey: inputKey([dlNumber, dob]),
        name: apiName,
        nameMatchStatus: nameMatch.status,
        nameMatchPercent: nameMatch.percent,
        expiryDate,
        message: expired
          ? "DL is expired. Registration is blocked."
          : nameMatched
            ? "DL verified."
            : partial
              ? "DL name partially matched. Profile will be sent to review."
              : apiSuccess
                ? "DL name mismatch."
                : "DL verification failed."
      };
      return await persistResult(result);
    }

    if (kind === "vehicle") {
      const regNo = text(payload.vehicleRegNo).toUpperCase();
      if (!regNo) throw new Error("Vehicle registration number is required.");
      if (!/^[A-Z0-9]{4,30}$/.test(regNo)) throw new Error("Invalid vehicle number.");
      const { body } = await callVerificationProvider({
        ...auditContext,
        endpoint: "/srv2/validation/rc",
        payload: { ...credentials, reg_no: regNo }
      });
      const data = body?.data ?? {};
      const verified = body?.status?.type === "success" || body?.success === true;
      const fuelType = compact(data?.type ?? data?.fuel_type ?? data?.fuelType);
      const result = {
        verified,
        inputKey: inputKey([regNo]),
        ownerName: compact(data?.owner_name),
        fuelType,
        warning: verified ? "" : text(body?.message) || "Vehicle details could not be verified.",
        registrationExpiryDate: normalizeDate(data?.rc_expiry_date),
        insuranceExpiryDate: normalizeDate(data?.vehicle_insurance_upto ?? data?.insurance_upto),
        pollutionExpiryDate: isElectricFuel(fuelType) ? "" : normalizeDate(data?.pucc_upto)
      };
      return await persistResult(result);
    }

    if (kind === "bank") {
      const creditorAccountId = text(payload.bankAccountNo);
      const ifscCode = text(payload.ifsc).toUpperCase();
      if (!creditorAccountId || !ifscCode) throw new Error("Bank account number and IFSC are required.");
      if (!/^[A-Z0-9]{4,30}$/.test(creditorAccountId.toUpperCase())) throw new Error("Invalid bank account number.");
      if (!/^[A-Z0-9]{11}$/.test(ifscCode)) throw new Error("Invalid IFSC.");
      const { body } = await callVerificationProvider({
        ...auditContext,
        endpoint: "/idfc/beneficiary",
        payload: { ...credentials, creditorAccountId, ifscCode }
      });
      const resource = body?.data?.beneValidationResp?.resourceData ?? {};
      const verified = text(body?.data?.beneValidationResp?.metaData?.status).toUpperCase() === "SUCCESS";
      const result = {
        verified,
        inputKey: inputKey([creditorAccountId, ifscCode]),
        accountName: compact(resource?.creditorName),
        message: verified ? text(body?.message) || "Bank account checked." : "Bank verification failed."
      };
      return await persistResult(result);
    }

    if (kind === "pf_uan") {
      const uan = text(payload.pfUan ?? payload.uan);
      if (!uan) throw new Error("PF UAN is required.");
      if (!/^\d{12}$/.test(uan)) throw new Error("Invalid PF UAN.");
      const { body } = await callVerificationProvider({
        ...auditContext,
        endpoint: "/srv3/uan-direct",
        payload: { ...credentials, uan }
      });
      const apiName = uanName(body);
      const apiSuccess = body?.status?.type === "success" || text(body?.message).toLowerCase() === "success";
      const nameMatch = apiSuccess ? matchNames(registeredName, apiName) : { status: "none" as const, percent: 0 };
      const verified = apiSuccess && nameMatch.status === "exact";
      const partial = apiSuccess && nameMatch.status === "partial";
      const result = {
        verified,
        manualReview: partial,
        blockSubmit: !apiSuccess || nameMatch.status === "none",
        inputKey: inputKey([uan]),
        name: apiName,
        nameMatchStatus: nameMatch.status,
        nameMatchPercent: nameMatch.percent,
        message: verified
          ? "PF UAN verified."
          : partial
            ? "PF UAN name partially matched. Profile will be sent to review."
            : apiSuccess
              ? "PF UAN name mismatch."
              : "PF UAN verification failed.",
        rawStatus: body?.status ?? null
      };
      return await persistResult(result);
    }

    throw new Error("Unsupported verification type.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to verify.";
    return NextResponse.json({ error: message }, { status: message.includes("Login") ? 401 : 400 });
  }
}
