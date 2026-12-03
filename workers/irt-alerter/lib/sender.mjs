/**
 * WhatsApp delivery through the existing Report Bot worker (same /send contract PPI uses) and the
 * per-station group routing PPI uses.
 */

export function parseGroupMap(raw) {
  return Object.fromEntries(
    String(raw ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf(":");
        return i < 0 ? null : [p.slice(0, i).trim().toUpperCase(), p.slice(i + 1).trim()];
      })
      .filter(Boolean),
  );
}

/**
 * Group priority: explicit test group (--group / TESTING_GROUP_JID) -> station war room -> fallback ops group.
 * @returns {{to: string|null, via: 'test'|'station'|'fallback'|'none'}}
 */
export function resolveGroup(store, { testGroup = "", stationMap = {}, fallback = "" } = {}) {
  if (testGroup) return { to: testGroup, via: "test" };
  const station = stationMap[String(store).toUpperCase()];
  if (station) return { to: station, via: "station" };
  if (fallback) return { to: fallback, via: "fallback" };
  return { to: null, via: "none" };
}

/**
 * @param png Buffer
 * @returns the worker's JSON response. Throws on any non-2xx so callers do NOT mark the alert as sent.
 */
export async function sendImage({ baseUrl, token, to, clientRef, png, caption, timeoutMs = 60_000, fetchImpl = fetch }) {
  if (!baseUrl || !token) throw new Error("WHATSAPP_WORKER_URL / WHATSAPP_WORKER_TOKEN not set");
  const res = await fetchImpl(`${baseUrl.replace(/\/$/, "")}/send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ client_ref: clientRef, to, image_base64: png.toString("base64"), mime: "image/png", caption }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`WhatsApp send failed (${res.status}): ${body.slice(0, 300)}`);
  try {
    return JSON.parse(body || "{}");
  } catch {
    return {};
  }
}
