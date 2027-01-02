/**
 * Stable public URLs for the Report Bot (and OCR) on both Render accounts.
 * Cutover updates report_bot_settings.worker_url; clients still need the other
 * account as a last-resort fallback when the portal is unreachable mid-switch.
 */

export type RenderAccount = "A" | "B";

export const RENDER_BOT_URLS: Record<RenderAccount, string> = {
  A: "https://dropx-report-bot.onrender.com",
  B: "https://dropx-report-bot-uald.onrender.com",
};

export const RENDER_OCR_URLS: Record<RenderAccount, string> = {
  A: "https://dropx-report-image-ocr.onrender.com",
  B: "https://dropx-report-image-ocr-59og.onrender.com",
};

export function normalizeWorkerBaseUrl(url: string | null | undefined): string {
  return typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";
}

/**
 * While failover is on A or B, only that account's bot may publish worker_url.
 * The other Render host used to overwrite the portal every time it was open.
 */
export function isActiveRenderBotUrl(opts: {
  provider?: string | null;
  publicUrl?: string | null;
  publishedBotUrl?: string | null;
}): boolean {
  const provider = String(opts.provider ?? "").toUpperCase();
  if (provider !== "A" && provider !== "B") return true;
  const publicUrl = normalizeWorkerBaseUrl(opts.publicUrl);
  if (!publicUrl) return false;
  const published = normalizeWorkerBaseUrl(opts.publishedBotUrl);
  const expected = published || RENDER_BOT_URLS[provider];
  return publicUrl === expected;
}

function isHttpsBase(url: string): boolean {
  return /^https:\/\/[^/\s]+$/i.test(url) || /^https:\/\/[^/\s]+\//i.test(url);
}

/**
 * Ordered candidate list for WhatsApp sends: active worker first, then the two
 * Render bots (active account before standby). Deduped, https only.
 */
export function buildWorkerUrlFallbacks(opts: {
  workerUrl?: string | null;
  publishedBotUrl?: string | null;
  activeProvider?: string | null;
}): string[] {
  const active = String(opts.activeProvider ?? "").toUpperCase();
  const ordered: string[] = [];
  const add = (raw: string | null | undefined) => {
    const clean = normalizeWorkerBaseUrl(raw);
    if (!clean || !/^https:\/\//i.test(clean)) return;
    if (!ordered.includes(clean)) ordered.push(clean);
  };

  add(opts.workerUrl);
  add(opts.publishedBotUrl);

  if (active === "B") {
    add(RENDER_BOT_URLS.B);
    add(RENDER_BOT_URLS.A);
  } else {
    // A, external, or unknown → prefer A then B (A is the default live account).
    add(RENDER_BOT_URLS.A);
    add(RENDER_BOT_URLS.B);
  }

  return ordered.filter((url) => isHttpsBase(url));
}

export function workerEndpointPayload(opts: {
  workerUrl?: string | null;
  publishedBotUrl?: string | null;
  activeProvider?: string | null;
}) {
  const fallbacks = buildWorkerUrlFallbacks(opts);
  const workerUrl = normalizeWorkerBaseUrl(opts.workerUrl) || fallbacks[0] || null;
  const active = String(opts.activeProvider ?? "").trim();
  return {
    worker_url: workerUrl,
    fallbacks,
    active_provider: active === "A" || active === "B" || active === "external" ? active : null,
  };
}
