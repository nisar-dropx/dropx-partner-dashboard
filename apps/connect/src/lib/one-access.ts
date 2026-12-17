export const playListing = "https://play.google.com/store/apps/details?id=com.dropxlogistics.one";

// Releases through 42 all sent DropXOneNative/1 with no version. Do not
// require 43 until Play has made it available to the full production audience.
export function minimumBuild() {
  return process.env.DROPX_ONE_REQUIRE_43 === "true" ? 43 : 0;
}

export function nativeOne(ua: string) {
  return /\bAndroid\b/i.test(ua) && /; wv\b/i.test(ua) && /\bDropXOneNative\/\d+\b/.test(ua)
    && !/Windows|Macintosh|CrOS|X11/i.test(ua);
}

export function oneAccess(ua: string, platform: string | null, minimum: number) {
  if (nativeOne(ua)) {
    const version = Number(ua.match(/\bDropXBuild\/(\d{1,6})\b/)?.[1] ?? 0);
    return version < minimum ? "update" : null;
  }
  if (/^Dart\//.test(ua)) return minimum ? "update" : null;
  // Native HTTP calls from the Android foreground service use Dalvik. This
  // exception grants no access to the workspace or to unauthenticated data.
  if (/\bAndroid\b/i.test(ua) || /^"?Android"?$/i.test(platform ?? "")) return "install";
  return null;
}

export function phoneAttendancePath(path: string) {
  return /^\/api\/connect\/attendance\/(punch|live-position|location-heartbeat|biometric-punch-location|support-evidence|tracking-interruption)\/?$/.test(path);
}

export function androidService(ua: string, path: string) {
  return /^Dalvik\/.+Android/i.test(ua) && !/Windows|Macintosh|CrOS|X11/i.test(ua)
    && (phoneAttendancePath(path) || /^\/api\/connect\/notifications\/?$/.test(path));
}

export function allowLocation(ua: string, path: string) {
  if (!phoneAttendancePath(path)) return false;
  if (androidService(ua,path)) return true;
  if (nativeOne(ua)) return /\bMobile\b/i.test(ua) && /; wv\b/i.test(ua);
  // Existing iPhone support for interactive evidence only. Timeline uploads
  // still require the authenticated Android service and phone-duty checks.
  return /\biPhone\b/i.test(ua) && !/Windows|Macintosh|CrOS|X11|Android/i.test(ua)
    && /\/(punch|support-evidence)\/?$/.test(path);
}

// The 180-day session may predate the app's device identifier. Only enrich an
// existing native login. Never replace a device, promote a web login, or infer
// identity from the length of a push-registration header.
export function upgradedPhoneAgent(stored: string, current: string) {
  if (!nativeOne(stored) || !nativeOne(current) || !/\bMobile\b/i.test(stored)
    || !/\bMobile\b/i.test(current) || /DropXDevice/i.test(stored)
    || (current.match(/DropXDevice/gi) ?? []).length !== 1) return null;
  const id = current.match(/\sDropXDevice\/([a-f0-9]{64})(?:\s|$)/i)?.[1];
  return id ? stored + " DropXDevice/" + id.toLowerCase() : null;
}
