/** No automatic write retries: a lost response can follow a committed save. */
export async function workedIdRequest(url: string, init: RequestInit = {}, fetcher: typeof fetch = fetch): Promise<any> {
  const writing = init.method === "POST";
  const uncertain = "The save response could not be confirmed. Your entries are still here. Close and refresh to check Final updates before retrying.";
  let response: Response;
  try {
    response = await fetcher(url, { ...init, signal: AbortSignal.timeout(writing ? 315000 : 120000) });
  } catch {
    throw Error(writing ? uncertain : "The request could not finish. Check your connection and retry.");
  }
  if (response.status === 401 || response.status === 403)
    throw Error("Your session expired or access changed. Sign in again and refresh.");
  let body: any;
  try { body = await response.json(); } catch {
    throw Error(writing ? uncertain : "The server returned an incomplete response. Please retry.");
  }
  if (!response.ok) {
    if (response.status >= 500) throw Error(writing ? uncertain : "The service is temporarily unavailable. Please retry.");
    const message = typeof body?.error === "string" && body.error.trim() && !/<(?:!doctype|html|head|body)\b/i.test(body.error) ? body.error : "The request could not be completed. Refresh and try again.";
    throw Error(message);
  }
  const performerEvidence = Array.isArray(body?.candidates) && Array.isArray(body?.sources) && typeof body?.date === "string" && typeof body?.ownerId === "string";
  if (!body || typeof body !== "object" || (writing && !body.validated && !body.review) || (!writing && !Array.isArray(body.rows) && !Array.isArray(body.pay) && !performerEvidence))
    throw Error(writing ? uncertain : "The server returned incomplete data. Please retry.");
  return body;
}
