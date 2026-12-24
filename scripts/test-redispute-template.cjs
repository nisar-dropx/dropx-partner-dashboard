const ts=require('typescript'),fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
function load(file){file=path.resolve(file);if(!path.extname(file))file+='.ts';const m={exports:{}};new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(id=>id.startsWith('.')?load(path.join(path.dirname(file),id)):require(id),m,m.exports);return m.exports;}
(async()=>{
 const {buildOutcomeWorkbook}=load('src/lib/ops-pulse/loss-outcome-workbook');
 const {parseFinalOutcomeRows,outcomeStateError}=load('src/lib/ops-pulse/loss-final-outcome');
 const {submitOutcomeBatches}=load('src/lib/ops-pulse/loss-outcome-batches');
 const {redisputeProgress,emptyQueueFilters,queueFacetOptions,matchesQueueFilters}=load('src/lib/ops-pulse/loss-redispute-queue');
 for(const workflow_status of ['awaiting_review','approved','with_vendor']){
   assert.equal(outcomeStateError({enabled:true,workflow_status}),'');
   assert.ok(outcomeStateError({enabled:false,workflow_status}));
 }
 for(const workflow_status of ['returned','awaiting_station','cancelled','lost','won','legacy',''])assert.ok(outcomeStateError({enabled:true,workflow_status}));
 const entries=Array.from({length:251},(_,i)=>({station:i%2?'KOZA':'PEUA',month:'2026-09',tid:'000'+i,status:i%3?'Approved':'Awaiting review',reason:i%2?'Package Loss · Fluid received':'Ageing',amount:i===0?0:i===1?1234.56:i===2?null:100}));
 const bytes=await buildOutcomeWorkbook(entries),XLSX=require('xlsx'),book=XLSX.read(bytes,{type:'array'});
 assert.deepEqual(book.SheetNames,['Final outcomes','README']);
 const data=XLSX.utils.sheet_to_json(book.Sheets['Final outcomes'],{header:1,raw:false,defval:''});
 assert.deepEqual(data[0],['Station','Loss month','Shipment ID','Current status','Shipment value (₹)','Loss reason','Final outcome','Amazon response date','Final response / reason']);
 assert.equal(data[1][5],'Ageing');assert.equal(data[2][5],'Package Loss · Fluid received');
 assert.equal(book.Sheets['Final outcomes'].E2.v,0);assert.equal(book.Sheets['Final outcomes'].E3.v,1234.56);assert.equal(book.Sheets['Final outcomes'].E3.t,'n');assert.equal(data[2][4],'1,234.56');assert.equal(data[3][4],'');
 assert.equal(book.Sheets['Final outcomes']['!autofilter'].ref,'A1:I252');
 assert.equal(data.length,252,'No silent 100-row cap');assert.equal(data[251][2],'000250');assert.equal(book.Sheets['Final outcomes'].C2.t,'s');
 const zip=await require('jszip').loadAsync(bytes),xml=await zip.file('xl/worksheets/sheet1.xml').async('string');
 assert.match(xml,/sqref="G2:G252"/);assert.match(xml,/errorStyle="stop"/);assert.match(xml,/Recoverable,Non-recoverable/);assert.match(xml,/state="frozen"/);
 assert.throws(()=>parseFinalOutcomeRows(data),/No final outcomes/);
 const today=new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'});
 data[1][6]='Recoverable';data[1][7]=today;data[1][8]='Amazon rejected the redispute';
 data[251][6]='Non-recoverable';data[251][7]=today;data[251][8]='Amazon accepted the redispute';
 for(const separator of [',','\t']){
  const copied=[data[0],data[1],data[251]].map(r=>r.map(v=>String(v).includes(separator)?'"'+v+'"':v).join(separator)).join('\n');
  const input=XLSX.read(copied,{type:'string',raw:true});
  const rows=parseFinalOutcomeRows(XLSX.utils.sheet_to_json(input.Sheets[input.SheetNames[0]],{header:1,raw:false,defval:''}));
  assert.deepEqual(rows.map(r=>[r.tid,r.month,r.outcome_on,r.action,r.error]),[['0000','2026-09',today,'lost',''],['000250','2026-09',today,'won','']]);
 }
 let parsed=parseFinalOutcomeRows(data);assert.deepEqual(parseFinalOutcomeRows(data.map(r=>[...r.slice(0,4),...r.slice(6)])),parsed,'Existing seven-column files remain accepted');assert.deepEqual(parseFinalOutcomeRows(data.map(r=>[...r.slice(0,4),...r.slice(6),'September 2026 · NL',r[4]])),parsed,'Previous nine-column downloads remain accepted');data[1][5]='Edited reason';data[1][4]='999999';assert.deepEqual(parseFinalOutcomeRows(data),parsed,'Reference fields never update loss identity or amount');assert.equal(parsed.length,2);assert.equal(parsed[1].action,'won');assert.equal(parsed[0].station,'PEUA');assert.equal(parsed[0].error,'');
 data[2][6]='recoevrable';parsed=parseFinalOutcomeRows(data);assert.match(parsed[1].inputError,/Choose Recoverable/);assert.match(parsed[1].error,/Row 3/);
 const identities=entries.map(e=>({month:e.month,case_key:e.tid}));let calls=[],saved=[];
 let result=await submitOutcomeBatches(identities,async batch=>{calls.push(batch.length);return {results:batch.map((r,i)=>({...r,ok:!(r.case_key==='000101'),window:r,error:'Stale version'}))};},w=>saved.push(...w));
 assert.deepEqual(calls,[100,100,51]);assert.equal(saved.length,250);assert.equal(result.results.filter(r=>!r.ok).length,1);
 calls=[];saved=[];result=await submitOutcomeBatches(identities,async batch=>{calls.push(batch.length);if(calls.length===2)throw Error('Network interrupted');return {results:batch.map(r=>({...r,ok:true,window:r}))};},w=>saved.push(...w));
 assert.deepEqual(calls,[100,100]);assert.equal(saved.length,100);assert.match(result.results[100].error,/may have saved/);assert.match(result.results[200].error,/Not submitted/);
 const states=['awaiting_station','awaiting_review','returned','approved','with_vendor','won','lost'];
 const progress=states.map(workflow_status=>redisputeProgress({enabled:!['won','lost'].includes(workflow_status),workflow_status,followup_status:'',response_details:workflow_status==='awaiting_station'?{}:{reason:'Evidence supplied'}}));
 assert.equal(progress[0].submission,'Not submitted');assert.equal(progress[1].amazon,'Awaiting station / review');assert.equal(progress[2].submission,'Correction requested');assert.equal(progress[3].readyForTicket,true);assert.equal(progress[4].readyForTicket,false);assert.equal(progress[5].amazon,'Non-recoverable');assert.equal(progress[6].amazon,'Recoverable');
 const facts=progress.map((p,i)=>({station:[i<4?'KOZA':'PEUA'],submission:[p.submission],amazon:[p.amazon]})),filters={...emptyQueueFilters(),station:['KOZA'],submission:['Submitted']};
 assert.deepEqual(queueFacetOptions(facts,filters,'amazon'),['Awaiting station / review','Ready to raise TT']);
 assert.equal(facts.filter(f=>matchesQueueFilters(f,filters)).length,2);
 assert.ok(queueFacetOptions(facts,{...filters,amazon:['Non-recoverable']},'amazon').includes('Non-recoverable'),'Preserve zero-match selections');
 // Exercise the real download button with the same TID in two different months.
 const React=require('react'),component={exports:{}};let downloaded=[];
 const hookReact={...React,useMemo:f=>f(),useState:v=>[v,()=>{}]};
 const componentJs=ts.transpileModule(fs.readFileSync('src/components/loss-final-outcome-batch.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 new Function('require','module','exports',componentJs)(id=>id==='react'?hookReact:id==='@/lib/ops-pulse/loss-outcome-workbook'?{buildOutcomeWorkbook:async rows=>{downloaded=rows;return new Uint8Array();}}:id.endsWith('.css')?{default:{}}:id.startsWith('@/lib/')?load('src/lib/'+id.slice('@/lib/'.length)):id.startsWith('./')?{LossFinalResponseFile:()=>null}:require(id),component,component.exports);
 global.document={createElement:()=>({click(){},remove(){}}),body:{appendChild(){}}};
 const windows=[{month:'2026-09',case_key:'SAME',enabled:true,workflow_status:'approved'},{month:'2026-10',case_key:'SAME',enabled:true,workflow_status:'approved'}];
 const sourceRows=windows.map((w,i)=>({...w,station_code:'PEUA',report:i?'slp':'nl',amount:i?2345.67:100,details:{tid:'000123',category:'Package Loss',sub_category:i?'Fluid received':'Missing'}}));
 function buttons(node){return !node||typeof node!=='object'?[]:[...(node.type==='button'?[node]:[]),...[node.props?.children].flat(Infinity).flatMap(buttons)];}
 async function download(selected){const tree=component.exports.LossFinalOutcomeBatch({selected,windows,rows:sourceRows,canExport:true,onSaved(){}});buttons(tree).find(b=>String(b.props.children).startsWith('Download outcomes')).props.onClick();await new Promise(setImmediate);await new Promise(setImmediate);return downloaded;}
 assert.deepEqual((await download([windows[1]])).map(r=>[r.month,r.reason,r.amount]),[['2026-10','Package Loss · Fluid received',2345.67]],'Selected download uses the correct original-month case');
 assert.deepEqual((await download([])).map(r=>[r.month,r.reason,r.amount]),[['2026-09','Package Loss · Missing',100],['2026-10','Package Loss · Fluid received',2345.67]],'All filtered outcomes retain each original month and value');
 // Exercise corrections and partial submission against the real component with a stubbed endpoint.
 const state=[],sent=[];let index=0;
 hookReact.useState=initial=>{const n=index++;if(n>=state.length)state.push(initial);return [state[n],next=>{state[n]=typeof next==='function'?next(state[n]):next;}];};
 const month='2026-09',ids=['0001','0002','0003','0004','0005','0006'];
 const cases=ids.map((tid,i)=>({month,case_key:'CASE'+i,enabled:i!==4,workflow_status:i===2?'awaiting_station':i===4?'lost':'awaiting_review',version:3}));
 const records=cases.map((w,i)=>({...w,station_code:'PEUA',amount:100,details:{tid:ids[i]}}));
 const render=()=>{index=0;return component.exports.LossFinalOutcomeBatch({selected:[],windows:cases,rows:records,canExport:true,onSaved:()=>{}});};
 const flatten=x=>!x?.props?[]:[x,...[x.props.children].flat(Infinity).flatMap(flatten)];
 const nodes=()=>flatten(render());
 const btn=value=>nodes().find(n=>n.type==='button'&&(n.props.children===value||n.props['aria-label']===value));
 const fileInput=()=>nodes().find(n=>n.props['aria-label']==='Upload final outcomes');
 const changes=(label,value)=>nodes().find(n=>n.type==='label'&&n.props.children[0]===label).props.children[1].props.onChange({target:{value}});
 const flush=async()=>{for(let i=0;i<6;i++)await new Promise(setImmediate)};
 const header=['Station','Loss month','Shipment ID','Current status','Final outcome','Amazon response date','Final response / reason'];
 const input=(id,decision='Recoverable',station='PEUA')=>[station,month,id,'',decision,today,'Final response from Amazon'];
 async function loadFile(lines){
  const body=[header,...lines].map(r=>r.join(',')).join('\n');
  fileInput().props.onChange({target:{files:[new File([body],'outcomes.csv')]}});await flush();
 }
 global.fetch=async(url,o)=>{
  const data=JSON.parse(o.body);assert.equal(data.action,'bulk_outcome');sent.push(data.rows);
  return {ok:true,json:async()=>({results:data.rows.map(r=>({...r,window:r,ok:true}))})};
 };
 await loadFile([input('0001'),input('0002','typo'),input('0003'),input('0004','Pending'),input('0005'),input('0006','Non-recoverable','WRONG')]);
 assert.ok(btn('Submit 1 ready only'));assert.ok(btn('Show errors'));assert.ok(btn('Fix row 7'));assert.ok(!btn('Fix row 5'));
 btn('Show errors').props.onClick();assert.ok(!btn('Edit row 2'));
 btn('Fix row 3').props.onClick();assert.ok(btn('Submit 1 ready only').props.disabled);
 changes('Final outcome','won');btn('Apply & recheck').props.onClick();
 assert.ok(btn('Submit 2 ready only'));btn('Fix row 7').props.onClick();changes('Station','PEUA');btn('Apply & recheck').props.onClick();
 btn('Submit 3 ready only').props.onClick();await flush();
 assert.deepEqual(sent[0].map(r=>[r.case_key,r.action]),[['CASE0','lost'],['CASE1','won'],['CASE5','won']]);
 assert.ok(btn('Fix row 4'));assert.ok(btn('Fix row 6'));assert.ok(btn('Submit 0 ready only').props.disabled);
 await loadFile([input('0001'),input('CASE0')]);assert.ok(btn('Submit 0 ready only').props.disabled);
 btn('Fix row 3').props.onClick();btn('Skip this row').props.onClick();
 assert.equal(btn('Confirm final outcomes for 1 TIDs').props.disabled,false);
 cases[0].version++;assert.ok(btn('Submit 0 ready only').props.disabled);
 cases[4].outcome_on='2025-01-01';records[4].report='nl';
 await loadFile([input('0005','Non-recoverable')]);
 assert.ok(btn('Submit 0 ready only').props.disabled);
 const approval=nodes().find(n=>n.type==='input'&&n.props.type==='checkbox');
 assert.equal(approval.props.checked,false);
 approval.props.onChange({currentTarget:{checked:true}});
 btn('Confirm final outcomes for 1 TIDs').props.onClick();await flush();
 assert.equal(sent[1][0].later_approval,true);
 assert.equal(sent[1][0].station,'PEUA');
 await loadFile([input('0001')]);global.fetch=async()=>{throw Error('Connection lost');};
 btn('Confirm final outcomes for 1 TIDs').props.onClick();await flush();
 assert.ok(btn('Submit 0 ready only').props.disabled);assert.ok(!btn('Fix row 2'));
 assert.throws(()=>parseFinalOutcomeRows([header.map(v=>v==='Shipment ID'?'ID':v),input('1')]),/C1.*Shipment ID/);
 console.log('PASS: row correction, typo, partial save, pending skip, missing evidence, closed, station mismatch, duplicate aliases, stale and uncertain rows');
 console.log('PASS: 251-row workbook, literal TIDs, dropdown and README, blank outcome skip, typo validation, partial batches, uncertain response stop, stage separation and cascading filters');
})().catch(e=>{console.error(e);process.exit(1)});
