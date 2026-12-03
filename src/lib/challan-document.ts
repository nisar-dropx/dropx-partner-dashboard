import "server-only";

/** Private, same-origin document proxy. Call only after company + case scope checks. */
export async function downloadChallanDocument(fileId: string) {
  const credentials = new URLSearchParams({client_id:process.env.GOOGLE_OAUTH_CLIENT_ID||"",client_secret:process.env.GOOGLE_OAUTH_CLIENT_SECRET||"",refresh_token:process.env.GOOGLE_OAUTH_REFRESH_TOKEN||"",grant_type:"refresh_token"});
  const tokenResponse=await fetch("https://oauth2.googleapis.com/token",{method:"POST",body:credentials,cache:"no-store"});
  const token=await tokenResponse.json();
  if (!tokenResponse.ok || !token.access_token) throw new Error("Challan document service is unavailable. Please retry.");
  const base=`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`;
  const headers={authorization:`Bearer ${token.access_token}`};
  const metaResponse=await fetch(`${base}?supportsAllDrives=true&fields=name,mimeType,size`,{headers,cache:"no-store"});
  const meta=await metaResponse.json();
  if (!metaResponse.ok) throw new Error("Challan document could not be opened.");
  if (!["application/pdf","image/png","image/jpeg","image/webp"].includes(meta.mimeType) || Number(meta.size)>20*1024*1024) throw new Error("Unsupported challan document.");
  const media=await fetch(`${base}?alt=media&supportsAllDrives=true`,{headers,cache:"no-store"});
  if (!media.ok) throw new Error("Challan document could not be downloaded.");
  return new Response(media.body,{headers:{"Content-Type":meta.mimeType,"Content-Disposition":`inline; filename*=UTF-8''${encodeURIComponent(meta.name||"challan.pdf")}`,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
