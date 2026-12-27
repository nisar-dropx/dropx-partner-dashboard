import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { randomUUID, randomInt } from 'node:crypto';
import { findRepeatedExpense } from './expense-submission.ts';
import { isPendingPaymentApproval as visible } from './payment-pending-approval.ts';
import * as policy from './payment-stage-policy.ts';

const code = ts.transpileModule(readFileSync(new URL('../app/payments/requests/actions.ts',import.meta.url),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({uploadError=false,mail=()=>Promise.resolve({sent:false}),permitted=true}={}) {
  const requests=[],answers=[],events=[],background=[],files=new Map();
  const tables={
    stations:[{id:'loc',company_id:'company',station_code:'STATION',is_active:true}],
    payment_heads:[{id:'head',company_id:'company',code:'OFFICE',payment_process_role_ids:['finance'],
      payment_head_questions:[{id:'proof',answer_type:'file',field_stage:'expense',sort_order:2,is_required:true}]}],
    payment_requests:requests,payment_request_answers:answers
  };
  const db={storage:{from:()=>({
    upload:async(path,file)=>{events.push('file');files.set(path,file);return {error:uploadError?{message:'Upload failed'}:null}},
    download:async path=>({data:files.get(path)})
  })},from(table){
    const rows=tables[table],filters=[];
    let insert,update,one=false;
    const q={select(){return q},eq(k,v){filters.push(r=>r[k]===v);return q},gte(k,v){filters.push(r=>r[k]>=v);return q},
      in(k,ids){filters.push(r=>ids.includes(r[k]));return q},order(){return q},limit(){return q},or(){return q},
      single(){one=true;return q},maybeSingle(){one=true;return q},insert(v){insert=v;return q},update(v){update=v;return q},
      then(resolve,reject){return Promise.resolve().then(()=>{
        let result=rows.filter(r=>filters.every(f=>f(r)));
        if(insert){
          if(table==='payment_requests'&&rows.some(r=>r.id===insert.id)) return {error:{code:'23505'}};
          result=Array.isArray(insert)?insert:[insert];
          for(const r of result){r.created_at=new Date().toISOString();events.push(r.status||'answer');rows.push(r)}
        }
        if(update)for(const r of result){events.push(update.status);Object.assign(r,update)}
        return {data:one?result[0]??null:result,error:null};
      }).then(resolve,reject)}
    };return q;
  }};
  const mocks={
    crypto:{randomInt},'next/navigation':{redirect:url=>{throw Object.assign(new Error('redirect'),{url})}},
    'next/cache':{revalidatePath(){}},'@vercel/functions':{waitUntil:p=>background.push(p)},
    '@/lib/authorization':{requirePagePermission:async()=>({userId:'user',locationScopeIds:permitted?['loc']:[]})},
    '@/lib/company-scope':{requireCompanyId:()=> 'company',withCompany:r=>({...r,company_id:'company'})},
    '@/lib/supabase-admin':{supabaseAdmin:db,supabaseAdminLong:db},'@/lib/expense-submission':{findRepeatedExpense},
    '@/lib/payment-request-write':{
      promotePaymentRequestDraft:async(_company,id,approvalStatus)=>{
        const row=requests.find(r=>r.id===id);
        if(!row||row.status!=='draft') throw new Error('Draft payment request not found.');
        events.push('pending'); Object.assign(row,{status:'pending',approval_status:approvalStatus});
        return id;
      }
    },
    '@/lib/vehicle-payment-server':{prepareVehiclePayment:async()=>({})},
    '@/lib/adhoc-vehicle-server':{prepareAdhocRequest:async()=>({fields:{},steps:[{candidates:[{role_id:'role'}]}]})},
    '@/lib/payment-approval-steps':{resolveInitialApprovalTarget:async()=>({approver:{userId:'manager',roleId:'role'},currentApprovalRoleIds:['role'],currentStepOrder:1,totalSteps:1})},
    '@/lib/payment-question-date-rules':{validatePaymentQuestionDate(){}},'@/lib/payment-file-types':{validatePaymentFile(){}},
    '@/lib/payment-request-attachments':{MAX_PAYMENT_REQUEST_ATTACHMENTS:3},'@/lib/payment-stage-policy':policy,
    '../approvals/actions':{insertPaymentApprovalLog:async()=>events.push('log')},
    '@/lib/payment-email-notifications':{sendPaymentNotification:mail}
  };
  const exports={};
  new Function('require','exports',code)(k=>mocks[k]??{},exports);
  async function send(id=randomUUID(),bytes='receipt'){
    const form=new FormData();
    for(const [key,value] of Object.entries({location_id:'loc',payment_head_id:'head',remarks:'Fuel reimbursement',amount:'210',question_ids:'proof'}))form.set(key,value);
    form.set('files[proof]',new File([bytes],'invoice.jpg'));
    try{await exports.createExpenseRequest(id,form)}catch(e){if(!e.url)throw e;return new URL(e.url,'https://example.org').searchParams}
    assert.fail('missing redirect');
  }
  return {send,requests,events,background};
}

test('saved reference returns before mail finishes and receipt precedes approval',async()=>{
  let finish;
  const f=fixture({mail:()=>new Promise(resolve=>{finish=resolve})});
  const response=await f.send();
  assert.match(response.get('expenseNotice'),new RegExp(f.requests[0].request_no));
  assert.deepEqual(f.events,['draft','log','file','answer','pending']);
  finish({sent:false,reason:'offline'});await Promise.all(f.background);
});
test('same form and new form retries retain one request, one log and one notification',async()=>{
  const f=fixture(),id=randomUUID();await f.send(id);
  for(const reply of [await f.send(id),await f.send()])assert.match(reply.get('expenseNotice'),/already pending/);
  await f.send(id,'changed');
  assert.equal(f.requests.length,1);assert.equal(f.background.length,1);
  assert.equal(f.events.filter(x=>x==='log').length,1);
  await f.send(randomUUID(),'changed');
  assert.equal(f.requests.length,2,'different bills of identical size and amount must remain separate');
});
test('failed receipts stay out of the approvals inbox and do not send mail',async()=>{
  const f=fixture({uploadError:true});const result=await f.send();
  assert.match(result.get('expenseWarning'),/Upload failed/);assert.equal(f.background.length,0);
  assert.equal(visible(f.requests[0]),false);assert.equal(policy.isPendingPaymentApproval('draft','DRAFT'),false);
});
test('out-of-scope station cannot create or inspect a request',async()=>{
  const f=fixture({permitted:false});assert.match((await f.send()).get('expenseError'),/assigned locations/);
  assert.equal(f.requests.length,0);assert.equal(f.background.length,0);
});
