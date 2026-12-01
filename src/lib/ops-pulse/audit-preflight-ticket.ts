import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { validateStockCapture, type StockCapture } from "./physical-audit-policy.ts";
type Scope = { company: string; actor: string; location: string; station: string };
const key = (secret: string) => createHash("sha256").update(`audit-preflight:v1:${secret}`).digest();
/** Encrypted, short-lived readiness receipt. Never exposes blind expected IDs. */
export function sealAuditPreflight(capture: StockCapture, scope: Scope, secret: string, now = Date.now()): string | null {
  if (!secret) return null;
  validateStockCapture(capture, scope.station, now);
  const plain = gzipSync(Buffer.from(JSON.stringify({scope,capture,expires:now+90000})));
  if (plain.length > 750000) return null;
  const iv=randomBytes(12), cipher=createCipheriv("aes-256-gcm",key(secret),iv);
  const encrypted=Buffer.concat([cipher.update(plain),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString("base64url");
}
export function openAuditPreflight(ticket: unknown, scope: Scope, secret: string, now = Date.now()): StockCapture | null {
  if (!secret || typeof ticket !== "string" || ticket.length > 1100000) return null;
  try {
    const bytes=Buffer.from(ticket,"base64url");
    if(bytes.length<29)return null;
    const decipher=createDecipheriv("aes-256-gcm",key(secret),bytes.subarray(0,12));
    decipher.setAuthTag(bytes.subarray(12,28));
    const payload=JSON.parse(gunzipSync(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]),{maxOutputLength:16000000}).toString());
    if(!Number.isFinite(payload.expires)||payload.expires<now||payload.expires>now+90000||Object.entries(scope).some(([k,v])=>payload.scope?.[k]!==v))return null;
    validateStockCapture(payload.capture,scope.station,now);
    return payload.capture;
  } catch { return null; }
}
