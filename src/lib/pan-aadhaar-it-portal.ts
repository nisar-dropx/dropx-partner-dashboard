const IT_PORTAL_GET_ENTITY_URL = "https://eportal.incometax.gov.in/iec/servicesapi/getEntity";
const DEFAULT_WORKFORCE_WORKER_URL = "https://workforce-worker.withered-voice-1c40.workers.dev";

export type ItPortalPanAadhaarResult = {
  linked: boolean;
  message: string;
  msgCode?: string;
  invalidInput?: boolean;
};

function trimEnv(value: string | undefined) {
  return (value ?? "").trim().replace(/^["']|["']$/g, "");
}

function text(value: unknown) {
  return String(value ?? "").trim();
}

export function isIdspayPanAadhaarConclusive(body: unknown): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const record = body as Record<string, unknown>;
  const status = record.status && typeof record.status === "object" ? record.status as Record<string, unknown> : {};
  const statusCode = Number(status.code ?? 0);
  if (statusCode === 401 || statusCode === 403 || statusCode === 422) return false;

  const data = record.data && typeof record.data === "object" ? record.data as Record<string, unknown> : {};
  const result = record.result && typeof record.result === "object" ? record.result as Record<string, unknown> : {};
  const code = text(data.code || result.code || record.code).toUpperCase();
  if (code === "LINK-001" || code === "LINK-002" || code.startsWith("LINK-") || code.startsWith("NLINK-")) {
    return true;
  }
  if (typeof record.result_code === "number" && Number.isFinite(record.result_code)) {
    return true;
  }
  return false;
}

export function parseItPortalGetEntityResponse(body: unknown): ItPortalPanAadhaarResult | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as {
    messages?: Array<{ code?: string; msgCode?: string; desc?: string }>;
    [key: string]: unknown;
  };
  const messages = Array.isArray(record.messages) ? record.messages : [];
  const msgCode = text(messages[0]?.code ?? messages[0]?.msgCode);
  const desc = text(messages[0]?.desc);
  const responseText = `${desc} ${JSON.stringify(record)}`.toLowerCase();

  const invalidInput =
    msgCode === "EF40077" ||
    msgCode === "EF40078" ||
    responseText.includes("valid 12 digit aadhaar") ||
    responseText.includes("valid pan");

  const linkedOther =
    responseText.includes("some other") ||
    responseText.includes("other aadhaar") ||
    responseText.includes("other pan") ||
    responseText.includes("different aadhaar");

  const notLinked =
    invalidInput ||
    linkedOther ||
    msgCode === "EF40082" ||
    responseText.includes("not linked") ||
    responseText.includes("are not seeded") ||
    responseText.includes("not seeded");

  const linked =
    !notLinked &&
    (msgCode === "EF40124" ||
      responseText.includes("already linked to given aadhaar") ||
      responseText.includes("are linked") ||
      responseText.includes("is linked") ||
      responseText.includes("already linked") ||
      responseText.includes("successfully linked"));

  if (!linked && !notLinked) return null;

  return {
    linked,
    message: desc || (linked ? "PAN and Aadhaar are linked." : "PAN and Aadhaar are not linked."),
    ...(msgCode ? { msgCode } : {}),
    ...(invalidInput ? { invalidInput: true } : {})
  };
}

async function checkDirectItPortal(
  pan: string,
  aadhaar: string,
  fetchImpl: typeof fetch
): Promise<ItPortalPanAadhaarResult | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetchImpl(IT_PORTAL_GET_ENTITY_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/plain, */*",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Origin: "https://eportal.incometax.gov.in",
        Referer: "https://eportal.incometax.gov.in/iec/foservices/"
      },
      body: JSON.stringify({
        aadhaarNumber: aadhaar,
        pan,
        preLoginFlag: "Y",
        serviceName: "linkAadhaarPreLoginService"
      }),
      cache: "no-store",
      signal: controller.signal
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    return parseItPortalGetEntityResponse(body);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function checkViaWorkforceWorker(
  pan: string,
  aadhaar: string,
  fetchImpl: typeof fetch
): Promise<ItPortalPanAadhaarResult | null> {
  const adminKey = trimEnv(
    process.env.WORKFORCE_AMAZON_WORKER_KEY ||
      process.env.WORKFORCE_WORKER_ADMIN_KEY ||
      process.env.ADMIN_API_KEY
  );
  if (!adminKey) return null;

  const baseUrl = (
    trimEnv(process.env.WORKFORCE_AMAZON_WORKER_URL || process.env.WORKFORCE_WORKER_URL) ||
    DEFAULT_WORKFORCE_WORKER_URL
  ).replace(/\/$/, "");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetchImpl(`${baseUrl}/api/admin/it-portal/pan-aadhaar`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-key": adminKey
      },
      body: JSON.stringify({ pan, aadhaar }),
      cache: "no-store",
      signal: controller.signal
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null) as {
      linked?: boolean;
      message?: string;
      msgCode?: string;
    } | null;
    if (!body || typeof body.linked !== "boolean") return null;
    const msgCode = text(body.msgCode);
    const message = text(body.message) || (body.linked ? "PAN and Aadhaar are linked." : "PAN and Aadhaar are not linked.");
    const invalidInput =
      msgCode === "EF40077" ||
      msgCode === "EF40078" ||
      message.toLowerCase().includes("valid 12 digit aadhaar") ||
      message.toLowerCase().includes("valid pan");
    return {
      linked: body.linked,
      message,
      ...(msgCode ? { msgCode } : {}),
      ...(invalidInput ? { invalidInput: true } : {})
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fallback PAN-Aadhaar linking check against the Income Tax e-portal.
 * Tries a direct POST to eportal.incometax.gov.in/iec/servicesapi/getEntity first
 * and falls back to the Cloudflare Workforce-worker if direct access fails.
 */
export async function checkPanAadhaarViaItPortal(
  pan: string,
  aadhaar: string,
  options?: { fetchImpl?: typeof fetch }
): Promise<ItPortalPanAadhaarResult | null> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const direct = await checkDirectItPortal(pan, aadhaar, fetchImpl);
  if (direct) return direct;
  return await checkViaWorkforceWorker(pan, aadhaar, fetchImpl);
}
