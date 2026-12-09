import { createHash } from "crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { connectSessionCookieName, normalizeConnectMobile } from "@/lib/connect-auth";
import { matchNames } from "@/lib/name-match";
import { checkPanAadhaarViaItPortal } from "@/lib/pan-aadhaar-it-portal";
import { verifyPanWithFallback } from "@/lib/pan-verification";
import { isMissingVerificationTable } from "@/lib/profile-verifications";
import {
  preferredProfileVerificationRows,
  verificationProfileTypeAliases
} from "@/lib/profile-verification-alias";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { callVerificationProvider, VerificationProviderTransportError, type ProviderCall } from "@/lib/verification-api-audit";
import { isPureElectricFuel, vehicleFuelTypeForClient } from "@/lib/vehicle-fuel";
import { isWorkforceProfileType, workforceTable } from "@/lib/workforce-profiles";

const IDSPAY_BASE_URL = "https://javabackend.idspay.in/api/v1/prod";

export const maxDuration = 60;
export const preferredRegion = "bom1";

type VerificationKind = "pan" | "pan_aadhaar" | "dl" | "vehicle" | "bank" | "pf_uan";

const profileEditVerificationTypes = new Set([
  "employee",
  "workforce",
  "field_executive",
  "contractor",
  "vendor"
]);

function text(value: unknown) {
  return String(value ?? "").trim();
}

function compact(value: unknown) {
  return text(value).replace(/\s+/g, " ");
}

function identityNameHash(value: unknown) {
  return createHash("sha256").update(compact(value).toUpperCase()).digest("hex");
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

/** A provider date as dd/mm/yyyy, or blank when the provider sent "NA" or nothing usable. */
function providerDate(value: unknown) {
  const normalized = normalizeDate(value);
  return /^\d{2}\/\d{2}\/\d{4}$/.test(normalized) ? normalized : "";
}

/** The date of birth as the app keys it (dd/mm/yyyy), whichever format it arrived in. */
function displayDob(value: unknown) {
  const iso = text(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[3]}/${iso[2]}/${iso[1]}` : normalizeDate(value);
}

type ProviderOutcome = "answered" | "bad_input" | "unavailable";

/**
 * Ask the provider, telling apart a real answer from the provider rejecting
 * the input and from the provider (or its government source) being down.
 * An outage must never read as a failed identity check.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function askProvider(call: ProviderCall): Promise<{ body: any; outcome: ProviderOutcome }> {
  try {
    const { response, body } = await callVerificationProvider({ timeoutMs: 20_000, ...call });
    if (response.ok && text(body?.status?.type).toLowerCase() !== "error") return { body, outcome: "answered" };
    const sourceStatus = Number(body?.error?.http_response_code ?? body?.error?.code);
    return { body, outcome: sourceStatus === 400 ? "bad_input" : "unavailable" };
  } catch (error) {
    if (error instanceof VerificationProviderTransportError) return { body: null, outcome: "unavailable" };
    throw error;
  }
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

function ok(data: Record<string, unknown>) {
  return NextResponse.json(data);
}

async function activeSession() {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const token = cookies().get(connectSessionCookieName)?.value;
  if (!token) throw new Error("Login required.");
  const sessionHash = createHash("sha256").update(token).digest("hex");
  const sessionResult = await supabaseAdmin
    .from("connect_login_sessions")
    .select("id, country_code, mobile_number, expires_at, revoked_at")
    .eq("session_hash", sessionHash)
    .maybeSingle();
  if (sessionResult.error) throw new Error(sessionResult.error.message);
  const session = sessionResult.data;
  if (!session || session.revoked_at || new Date(session.expires_at).getTime() < Date.now()) {
    throw new Error("Login expired.");
  }
  return session;
}

async function resolveAccount(accountId: string, profileType: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const session = await activeSession();
  if (!isWorkforceProfileType(profileType)) throw new Error("Invalid profile type.");
  const { countryCode, mobile, localMobile } = normalizeConnectMobile(
    session.mobile_number,
    session.country_code
  );
  const table = workforceTable(profileType);
  const result = await supabaseAdmin
    .from(table)
    .select(profileType === "employee"
      ? "id, company_id, employee_code, full_name, mobile, mobile_country_code"
      : "id, company_id, dropx_id, full_name, mobile, mobile_country_code")
    .eq("id", accountId)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  const row = result.data;
  if (!row) throw new Error("Account not found.");
  const rowMobile = onlyDigits(row.mobile);
  const rowCountryCode = onlyDigits(row.mobile_country_code || countryCode) || countryCode;
  if (rowCountryCode !== countryCode || (rowMobile !== mobile && rowMobile !== localMobile)) {
    throw new Error("This verification is not available for the signed-in account.");
  }
  const accountCode = profileType === "employee"
    ? compact((row as { employee_code?: unknown }).employee_code)
    : compact((row as { dropx_id?: unknown }).dropx_id);
  return {
    companyId: row.company_id as string,
    fullName: compact(row.full_name),
    accountCode,
    actorLabel: compact(row.full_name) || `${countryCode}${mobile}`
  };
}

async function resolveProfileEditAccount(accountId: string, profileType: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const session = await activeSession();
  if (!isWorkforceProfileType(profileType) || !profileEditVerificationTypes.has(profileType)) {
    throw new Error("This profile type cannot use profile edit verification.");
  }
  // Session values retain the legacy Connect normalization contract. Strict
  // country/mobile validation is reserved for a newly submitted edit value.
  const { countryCode, mobile, localMobile } = normalizeConnectMobile(
    session.mobile_number,
    session.country_code
  );
  const table = workforceTable(profileType);
  const result = await supabaseAdmin
    .from(table)
    .select(profileType === "employee"
      ? "id, company_id, employee_code, full_name, mobile, mobile_country_code, updated_at, profile_completion_status, is_active"
      : "id, company_id, dropx_id, full_name, mobile, mobile_country_code, updated_at, onboarding_status, is_active")
    .eq("id", accountId)
    .maybeSingle();
  if (result.error) throw new Error(result.error.message);
  const row = result.data;
  if (!row) throw new Error("Account not found.");
  const rowMobile = onlyDigits(row.mobile);
  const rowCountryCode = onlyDigits(row.mobile_country_code || countryCode) || countryCode;
  if (rowCountryCode !== countryCode || (rowMobile !== mobile && rowMobile !== localMobile)) {
    throw new Error("This verification is not available for the signed-in account.");
  }
  const profileStatus = profileType === "employee"
    ? text((row as { profile_completion_status?: unknown }).profile_completion_status).toLowerCase()
    : text((row as { onboarding_status?: unknown }).onboarding_status).toLowerCase();
  if (profileStatus !== "active" || row.is_active !== true) {
    throw new Error("Profile edit verification is available only for an active profile.");
  }
  const accountCode = profileType === "employee"
    ? compact((row as { employee_code?: unknown }).employee_code)
    : compact((row as { dropx_id?: unknown }).dropx_id);
  return {
    companyId: row.company_id as string,
    sessionId: session.id as string,
    fullName: compact(row.full_name),
    profileUpdatedAt: text(row.updated_at),
    accountCode,
    actorLabel: compact(row.full_name) || `${countryCode}${mobile}`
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

// Registration historically persists the provider-confirmed IFSC immediately.
// Keep that side effect on the registration path only: profile editing stages
// the result and commits every changed value atomically after WhatsApp OTP.
async function saveVerifiedIfsc(profileType: string, accountId: string, ifscCode: string) {
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const table = workforceTable(profileType as Parameters<typeof workforceTable>[0]);
  const values = profileType === "employee" ? { ifsc: ifscCode } : { ifsc_code: ifscCode };
  const { error } = await supabaseAdmin
    .from(table)
    .update(values as never)
    .eq("id", accountId);
  if (error) throw new Error(`Bank verification succeeded but IFSC could not be saved: ${error.message}`);
}

export async function GET(request: NextRequest) {
  try {
    if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
    const accountId = text(request.nextUrl.searchParams.get("accountId"));
    const profileType = text(request.nextUrl.searchParams.get("profileType"));
    if (!accountId) throw new Error("Account is required.");
    const account = await resolveAccount(accountId, profileType);
    const result = await supabaseAdmin
      .from("connect_profile_verifications")
      .select("kind, input_key, verified, manual_review, block_submit, display_name, message, details, verified_at, profile_type, updated_at")
      .eq("company_id", account.companyId)
      .in("profile_type", verificationProfileTypeAliases(profileType))
      .eq("account_id", accountId);
    if (result.error) {
      if (isMissingVerificationTable(result.error)) return ok({ verifications: [] });
      throw new Error(result.error.message);
    }
    const verificationRows = preferredProfileVerificationRows(result.data ?? []);
    return ok({
      verifications: verificationRows.map((row) => {
        const details = row.details && typeof row.details === "object" && !Array.isArray(row.details)
          ? row.details as Record<string, unknown>
          : {};
        return {
          kind: row.kind,
          inputKey: row.input_key,
          verified: row.verified,
          manualReview: row.manual_review,
          blockSubmit: row.block_submit,
          name: row.display_name,
          message: row.message,
          fuelType: vehicleFuelTypeForClient(details.fuelType),
          expiryDate: text(details.expiryDate),
          registrationExpiryDate: text(details.registrationExpiryDate),
          insuranceExpiryDate: text(details.insuranceExpiryDate),
          pollutionExpiryDate: text(details.pollutionExpiryDate),
          details: row.details,
          verifiedAt: row.verified_at
        };
      })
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
    if (!accountId) throw new Error("Account is required.");
    const profileEdit = payload.profileEdit === true;
    const profileEditAccount = profileEdit
      ? await resolveProfileEditAccount(accountId, profileType)
      : null;
    const account = profileEditAccount ?? await resolveAccount(accountId, profileType);
    const credentials = await idspayCredentials(account.companyId);
    // A profile-edit caller cannot choose the identity name used by PAN, DL,
    // bank, or PF matching. The immutable server-side profile name is the only
    // authority for these checks.
    const registeredName = profileEditAccount
      ? profileEditAccount.fullName
      : compact(payload.fullName) || account.fullName;
    const userAgent = request.headers.get("user-agent")?.toLowerCase() ?? "";
    const auditContext = {
      accountCode: account.accountCode,
      accountId,
      actorLabel: account.actorLabel,
      baseUrl: IDSPAY_BASE_URL,
      companyId: account.companyId,
      profileName: registeredName,
      profileType,
      providerCode: "idspay",
      source: userAgent.includes("dart") || userAgent.includes("okhttp")
        ? "dropx_one_android"
        : "dropx_one_web",
      verificationKind: kind
    };
    const respond = async (result: Record<string, unknown>) => {
      if (profileEditAccount) {
        if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
        if (!profileEditAccount.profileUpdatedAt) throw new Error("Profile version is unavailable. Reload the profile and try again.");
        const inputKeyValue = text(result.inputKey);
        if (inputKeyValue) {
          const stage = await supabaseAdmin.from("connect_profile_edit_verifications").upsert({
            // A fresh provider check is not part of an earlier OTP request. The
            // profile-edit start action claims this exact session-bound result.
            request_id: null,
            company_id: account.companyId,
            account_id: accountId,
            profile_type: profileType === "field_executive" ? "workforce" : profileType,
            login_session_id: profileEditAccount.sessionId,
            profile_updated_at: profileEditAccount.profileUpdatedAt,
            identity_name_hash: identityNameHash(profileEditAccount.fullName),
            kind,
            input_key: inputKeyValue,
            verified: result.verified === true,
            manual_review: result.manualReview === true,
            block_submit: result.blockSubmit === true,
            display_name: text(result.name || result.accountName || result.ownerName),
            message: text(result.message || result.warning),
            details: { ...result, kind },
            verified_at: result.verified === true ? new Date().toISOString() : null,
            expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
            updated_at: new Date().toISOString()
          }, { onConflict: "login_session_id,company_id,profile_type,account_id,kind" });
          if (stage.error) throw new Error(stage.error.message);
        }
      }
      return verifiedResponse(result);
    };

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
      return respond(result);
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
          // Only cache a real LINK-001/LINK-002 answer for 24 hours.
          // Auth errors and unrecognised responses come back as HTTP 200 from
          // IDSPay, so without this guard they would be cached for 24 hours and
          // every retry for the same PAN+Aadhaar would serve the stale error.
          isSuccessfulResponse: (_res, b) => {
            const r = b && typeof b === "object" ? b as Record<string, unknown> : {};
            const d = r.data && typeof r.data === "object" ? r.data as Record<string, unknown> : {};
            const res = r.result && typeof r.result === "object" ? r.result as Record<string, unknown> : {};
            const code = text(d.code || res.code || r.code).toUpperCase();
            return code === "LINK-001" || code === "LINK-002";
          }
        }));
      } catch (error) {
        if (!(error instanceof VerificationProviderTransportError)) throw error;
      }
      const resultCode = text(
        body?.data?.code || body?.result?.code || body?.code
      ).toUpperCase();
      if (resultCode === "LINK-001" || resultCode === "LINK-002") {
        const verified = resultCode === "LINK-001";
        const reviewRequired = resultCode === "LINK-002";
        const rawMessage = text(body?.data?.message) ||
          text(body?.result?.message) ||
          text(body?.message) ||
          "PAN Aadhaar link verification failed.";
        const result = {
          verified,
          manualReview: reviewRequired,
          blockSubmit: !verified && !reviewRequired,
          inputKey: inputKey([pan, aadhar]),
          message: rawMessage
        };
        return respond(result);
      }

      // IDSPay did not return a conclusive LINK-001/LINK-002 result — fall back
      // to the Income Tax e-portal (direct from bom1, then Cloudflare worker).
      const fallback = await checkPanAadhaarViaItPortal(pan, aadhar);
      if (fallback) {
        const verified = fallback.linked;
        const reviewRequired = !verified && !fallback.invalidInput;
        return respond({
          verified,
          manualReview: reviewRequired,
          blockSubmit: !verified && !reviewRequired,
          inputKey: inputKey([pan, aadhar]),
          message: fallback.message,
          source: "income_tax_portal"
        });
      }

      const rawMessage = text(body?.data?.message) ||
        text(body?.result?.message) ||
        text(body?.message) ||
        "PAN Aadhaar link verification failed.";
      // IDSPay returns credential/account errors as a user-visible message.
      // Replace them with a neutral service-unavailable message so the DA
      // does not see a provider-internal phrase.
      const isProviderAuthError = !body || /not authorized|unauthorized|access.*denied|invalid.*api|api.*invalid|invalid.*token|token.*invalid/i.test(rawMessage);
      const providerMessage = isProviderAuthError
        ? "PAN-Aadhaar verification is unavailable right now. Please try again later."
        : rawMessage;
      const result = {
        verified: false,
        // Only LINK-002 / confirmed not-linked is eligible for review. Provider
        // failures must remain a blocking error, rather than a warning.
        manualReview: false,
        blockSubmit: true,
        inputKey: inputKey([pan, aadhar]),
        message: providerMessage
      };
      return respond(result);
    }

    if (kind === "dl") {
      const dlNumber = text(payload.drivingLicenseNo).toUpperCase();
      const dob = idspayDob(payload.dateOfBirth);
      if (!dlNumber || !dob) throw new Error("DL number and date of birth are required.");
      if (!/^[A-Z0-9]{4,30}$/.test(dlNumber)) throw new Error("Invalid DL No.");
      const { body, outcome } = await askProvider({
        ...auditContext,
        endpoint: "/srv2/validation/dl",
        payload: { ...credentials, dlNumber, dob }
      });
      const dlInputKey = inputKey([dlNumber, displayDob(payload.dateOfBirth)]);
      if (outcome === "bad_input") {
        return respond({
          verified: false,
          manualReview: false,
          blockSubmit: true,
          inputKey: dlInputKey,
          message: "Check the DL number and date of birth. They are not in a format the licence service accepts."
        });
      }
      // No licence came back: the service is down, or it holds no record for
      // this number and date of birth. Neither proves the licence is wrong, so
      // the applicant continues and a person reviews the uploaded licence.
      if (outcome === "unavailable" || !body?.data?.details_of_driving_licence) {
        return respond({
          verified: false,
          manualReview: true,
          blockSubmit: false,
          inputKey: dlInputKey,
          message: outcome === "unavailable"
            ? "DL could not be checked right now. Enter the expiry date and continue. Your licence will be reviewed."
            : "No licence found for this DL number and date of birth. Check both. If they are correct, enter the expiry date and continue. Your licence will be reviewed."
        });
      }
      const details = body?.data?.details_of_driving_licence ?? {};
      const apiName = compact(details?.name || findFirstString(body, ["name", "full_name", "fullName"]));
      const expiryDate = providerDate(body?.data?.dl_validity?.transport?.to) || providerDate(body?.data?.dl_validity?.non_transport?.to);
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
        inputKey: dlInputKey,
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
      return respond(result);
    }

    if (kind === "vehicle") {
      const regNo = text(payload.vehicleRegNo).toUpperCase();
      if (!regNo) throw new Error("Vehicle registration number is required.");
      if (!/^[A-Z0-9]{4,30}$/.test(regNo)) throw new Error("Invalid vehicle number.");
      const { body, outcome } = await askProvider({
        ...auditContext,
        endpoint: "/srv2/validation/rc",
        payload: { ...credentials, reg_no: regNo }
      });
      const data = body?.data ?? {};
      // The provider reports "success" even when it found no vehicle, so a
      // registration number in the answer is what proves a match.
      const verified = outcome === "answered" && Boolean(text(data?.reg_no)) &&
        (body?.status?.type === "success" || body?.success === true);
      const warning = verified
        ? ""
        : outcome === "bad_input"
          ? "Check the vehicle number. It is not in a format the vehicle service accepts."
          : outcome === "unavailable"
            ? "Vehicle details could not be fetched right now. Enter the expiry dates yourself and continue."
            : "No vehicle found for this number. Check it. If it is correct, enter the expiry dates yourself and continue.";
      const providerFuelType = compact(data?.type ?? data?.fuel_type ?? data?.fuelType);
      const fuelType = vehicleFuelTypeForClient(providerFuelType);
      const result = {
        verified,
        inputKey: inputKey([regNo]),
        ownerName: compact(data?.owner_name),
        fuelType,
        warning,
        message: warning,
        registrationExpiryDate: providerDate(data?.rc_expiry_date),
        insuranceExpiryDate: providerDate(data?.vehicle_insurance_upto ?? data?.insurance_upto),
        pollutionExpiryDate: isPureElectricFuel(providerFuelType) ? "" : providerDate(data?.pucc_upto)
      };
      return respond(result);
    }

    if (kind === "bank") {
      const creditorAccountId = text(payload.bankAccountNo);
      const ifscCode = text(payload.ifsc).toUpperCase();
      if (!creditorAccountId || !ifscCode) throw new Error("Bank account number and IFSC are required.");
      if (!/^[A-Z0-9]{4,30}$/.test(creditorAccountId.toUpperCase())) throw new Error("Invalid bank account number.");
      if (!/^[A-Z0-9]{11}$/.test(ifscCode)) throw new Error("Invalid IFSC.");
      const { body } = await askProvider({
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
        message: verified
          ? text(body?.message) || "Bank account checked."
          : "Bank account could not be checked automatically. Check the account number and IFSC. If they are correct, continue."
      };
      if (verified && !profileEdit) await saveVerifiedIfsc(profileType, accountId, ifscCode);
      return respond(result);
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
      return respond(result);
    }

    throw new Error("Unsupported verification type.");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to verify.";
    return NextResponse.json({ error: message }, { status: message.includes("Login") ? 401 : 400 });
  }
}
