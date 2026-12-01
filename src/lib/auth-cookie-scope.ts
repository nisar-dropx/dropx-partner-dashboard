/** Sessions stay shared where intended; OAuth verifiers belong to the initiating host. */
export function authCookieScope(host: string, forceOpsStorage?: boolean) {
  const hostname = host.split(":")[0].toLowerCase();
  const useOpsStorage = forceOpsStorage ?? hostname === "ops.dropxlogistics.com";
  const sharedDomain = hostname === "dropxlogistics.com" || hostname.endsWith(".dropxlogistics.com")
    ? ".dropxlogistics.com" : undefined;
  // Ops deliberately starts its exchange on Dashboard before its secure handoff.
  const verifierHost = hostname === "ops.dropxlogistics.com" && forceOpsStorage === false
    ? "dashboard.dropxlogistics.com" : hostname;
  return { useOpsStorage, sharedDomain, verifierHost };
}
export function authStorageCookieKey(key: string, verifierHost: string) {
  return key.endsWith("-code-verifier") ? `${key}-${verifierHost}` : key;
}
