import test from 'node:test';
import assert from 'node:assert/strict';
import {authCookieScope,authStorageCookieKey} from './auth-cookie-scope.ts';
test('Finance and Dashboard use shared sessions with different OAuth verifiers',()=>{
 const fin=authCookieScope('fin.dropxlogistics.com'); const dash=authCookieScope('dashboard.dropxlogistics.com');
 assert.equal(fin.useOpsStorage,false);assert.equal(fin.sharedDomain,'.dropxlogistics.com');
 assert.notEqual(authStorageCookieKey('sb-auth-code-verifier',fin.verifierHost),authStorageCookieKey('sb-auth-code-verifier',dash.verifierHost));
 assert.equal(authStorageCookieKey('sb-auth',fin.verifierHost),'sb-auth');
});
test('Ops handoff writes the verifier Dashboard will read',()=>{
 const start=authCookieScope('ops.dropxlogistics.com',false); const end=authCookieScope('dashboard.dropxlogistics.com',false);
 assert.equal(start.useOpsStorage,false);assert.equal(start.verifierHost,end.verifierHost);
 assert.equal(authCookieScope('ops.dropxlogistics.com').useOpsStorage,true);
});
test('local and unrelated hosts never receive DropX cookie scope',()=>{
 for(const host of ['localhost:3000','notdropxlogistics.com','fin.dropxlogistics.com.attacker.test']) assert.equal(authCookieScope(host).sharedDomain,undefined);
});
