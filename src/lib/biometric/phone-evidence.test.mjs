import {test} from 'node:test';
import assert from 'node:assert/strict';
import {phoneSource,validFix,activeWindow} from './phone-evidence.ts';
const device="a".repeat(64), login="Android 13; wv) Mobile DropXOneNative/1 DropXDevice/"+device;
const service="Dalvik/2.1.0 (Linux; U; Android 13; Device)", form="application/x-www-form-urlencoded; charset=utf-8";
test("must have app login + Android service, no desktop, webview or preview",()=>{
 assert.equal(phoneSource(login,service,form,false),device);
 for(const args of [["Windows",service,form,false],["Windows "+login,service,form,false],[login.replace("Mobile",""),service,form,false],[login.replace("; wv",""),service,form,false],[login,"Mozilla Windows",form,false],[login,service,form,true],[login,service,"multipart/form-data",false],[login,login,form,false],["Android",service,form,false]])assert.equal(phoneSource(...args),null);
});
test("reject stale, future, inaccurate, invalid and missing fixes",()=>{
 for(const inputs of [[0,0,20,100],[91,20,2,100],[10,77,0,100],[10,77,null,100],[10,77,101,100],[10,77,10,-130000],[10,77,10,50000]])assert.equal(validFix(...inputs,100),false);
 assert.ok(validFix(10,77,10,10,100));
});
test("shift windows admit re-entry and stop after punch out or cutoff",()=>{
 assert.ok(activeWindow("In2",100,200,300,600));
 assert.ok(!activeWindow("Out1",100,200,300,600));
 assert.ok(!activeWindow("In1",100,99,300,600));
 assert.ok(!activeWindow("In1",100,200,600*60000+100,600));
});
