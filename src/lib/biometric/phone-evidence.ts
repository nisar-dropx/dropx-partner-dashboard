// The Android service uses HttpURLConnection with the WebView's authenticated cookie.
// An app session is stronger evidence than a client-supplied platform field alone.
// These checks are not hardware attestation.
export function phoneSource(login: string, agent: string, contentType: string, preview: boolean) {
  if (preview || !/Android/i.test(login) || !/\bMobile\b/i.test(login) || !/; wv\b/i.test(login) ||
      /Windows|Macintosh|CrOS|X11/i.test(login+" "+agent) || !login.includes("DropXOneNative/") ||
      !/^Dalvik\/.+Android/i.test(agent) || !/^application\/x-www-form-urlencoded\b/i.test(contentType)) return null;
  return login.match(/DropXDevice\/([a-f0-9]{64})\b/i)?.[1]?.toLowerCase() ?? null;
}

export function validFix(lat:number,lng:number,accuracy:number|null,captured:number,now:number) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat)<=90 && Math.abs(lng)<=180 &&
    (lat!==0 || lng!==0) && accuracy!=null && accuracy>0 && accuracy<=100 &&
    captured<=now+15000 && now-captured<=120000;
}
export function activeWindow(label:string,start:number,captured:number,now:number,maximumMinutes:number) {
  return /^in\d*$/i.test(label) && start<=captured && start<=now &&
    now-start < Math.min(1440,maximumMinutes)*60000;
}
