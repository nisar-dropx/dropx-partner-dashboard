import test from "node:test";
import assert from "node:assert/strict";
import { oneAccess, allowLocation, androidService, phoneAttendancePath } from "./one-access.ts";
const phone = "Mozilla/5.0 (Linux; Android 15; Pixel; wv) Mobile Chrome/123";
const old = phone + " DropXOneNative/1";
const current = old + " DropXBuild/43";
const desktop = "Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari";
const service = "Dalvik/2.1.0 (Linux; Android 15; Pixel)";
const base = "/api/connect/attendance/";
test("Android web, installed web shortcuts and other WebViews require Play instead of web sign-in",()=>{
  for(const ua of [phone, "Linux; Android 12 Chrome",phone+" DropXBuild/43","Android Chrome Mobile DropXOneNative/1"])
    assert.equal(oneAccess(ua,null,0),"install");
  assert.equal(oneAccess("Chrome",'"Android"',43),"install");
});
test("only apply mandatory update when released and accept subsequent builds",()=>{
  assert.equal(oneAccess(old,null,0),null);
  assert.equal(oneAccess(old,null,43),"update");
  assert.equal(oneAccess(old+" DropXBuild/42",null,43),"update");
  assert.equal(oneAccess(current,null,43),null);
  assert.equal(oneAccess(old+" DropXBuild/44",null,43),null);
  assert.equal(oneAccess("Dart/3.0",null,43),"update");
});
test("desktop can use workspace but cannot send attendance GPS",()=>{
  for(const ua of [desktop,"Windows NT", "X11; Linux", "CrOS", "iPhone"]) assert.equal(oneAccess(ua,null,43),null);
  for(const route of ["punch","support-evidence","location-heartbeat","live-position","biometric-punch-location","tracking-interruption"]) {
    const path=base+route;
    assert.equal(phoneAttendancePath(path),true);
    for(const ua of [desktop, "Windows NT", "X11; Linux", desktop+" "+current,phone])
      assert.equal(allowLocation(ua,path),false);
    assert.equal(allowLocation(current,path),true);
    assert.equal(allowLocation(service,path),true);
  }
});
test("no Dalvik workspace exception or client-only profile bypass",()=>{
  assert.equal(androidService(service, "/api/connect/approvals"),false);
  assert.equal(androidService(service, "/"),false);
  assert.equal(androidService(service,base+"live-position"),true);
  assert.equal(allowLocation("iPhone",base+"location-heartbeat"),false);
  assert.equal(phoneAttendancePath(base+"requests"),false);
});

import { upgradedPhoneAgent } from "./one-access.ts";
test("legacy native login accepts one full app identifier while preserving the original login",()=>{
  const suffix = " DropXDevice/" + "a".repeat(64);
  assert.equal(upgradedPhoneAgent(old,current+suffix),old+suffix);
  for(const invalid of [old, desktop, service, phone, "", current+suffix+suffix, current+suffix+"b", current+suffix.slice(0,-1)])
    assert.equal(upgradedPhoneAgent(old,invalid+([phone,desktop,service].includes(invalid)?suffix:"")),null);
  for(const prior of [phone,desktop,service,"",old+suffix,old+" DropXDevice/broken"])
    assert.equal(upgradedPhoneAgent(prior,current+suffix),null);
});
