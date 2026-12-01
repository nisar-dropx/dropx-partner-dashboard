import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import * as policy from './physical-audit-policy.ts';

test('the actual completion route allows partial counts, records missing and locks the completed audit',async()=>{
 const id=randomUUID(),at=new Date().toISOString();
 const items=['111111111111','222222222222'].map(tid=>({tid,kind:'expected',state:'RECEIVED',value:100,driverId:null,updatedAt:at}));
 const view={audit:{id,status:'scanning'},canEdit:true,items,events:[{kind:'scan',tracking_id:items[0].tid},{kind:'check',created_at:at,data:{capture:{rows:items},changes:{moved:[],review:[],openRoutes:[]}}}]};
 let recorded;
 const server={physicalAuditAccess:async()=>({auth:{userId:'actor'}}),getPhysicalAudit:async()=>view,auditViewResponse:v=>v,
  recordPhysicalEvent:async(_access,_id,_event,kind,_tid,data,version)=>{
   assert.equal(version,view.events.length);assert.equal(kind,'complete');recorded=data;view.canEdit=false;view.audit.status='completed';
  }};
 const exports={};
 const source=readFileSync(new URL('../../app/api/ops-pulse/physical-audit/route.ts',import.meta.url),'utf8');
 new Function('require','exports',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(key=>key==='node:crypto'?{randomUUID}:key.endsWith('physical-audit-server')?server:key.endsWith('physical-audit-policy')?policy:{},exports);
 const request=()=>new Request('https://example.test/api/ops-pulse/physical-audit',{method:'POST',body:JSON.stringify({action:'complete',id,remarks:'Partial count verified',notify:false})});
 assert.equal((await exports.POST(request())).status,200);
 assert.equal(recorded.summary.expected,2);assert.equal(recorded.summary.matched,1);assert.equal(recorded.summary.missing.length,1);assert.equal(recorded.result,'discrepancies');
 assert.equal((await exports.POST(request())).status,400);
 view.canEdit=true;view.audit.status='scanning';view.events=view.events.filter(e=>e.kind!=='check');
 assert.equal((await exports.POST(request())).status,400,'closing still needs a fresh movement recheck');
});
