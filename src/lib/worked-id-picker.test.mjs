import test from 'node:test';
import assert from 'node:assert/strict';
import {workedIdSourceLabel,workedIdSourceKey,workedIdWorkerLabel,workedIdEmptySources,workedIdOwnerRemainder} from './worked-id-picker.ts';
import {workedIdRowVisible} from './worked-id-history.ts';
import {hasWorkedIdFixedSalary} from './worked-id-review.ts';
import {keepIncludedAttendance} from './worked-id-attendance-adjustments.ts';
import {workedIdPaymentLocks,workedIdLockOn,workedIdLockLabel} from './worked-id-locks.ts';

test('A paid fortnight explains the month lock even when a mapping lock is listed first',()=>{
 const firstHalf={workforce_id:'w',from_date:'2026-12-01',to_date:'2026-12-15'};
 const mapping={...firstHalf,reason:'Mapping locked for this payout month. Unlock the ID and month in Workforce Payouts before updating.'};
 const payments=['Finalized payroll payment','Bank payment paid'].map(reason=>({...firstHalf,reason}));
 const adhoc={...firstHalf,from_date:'2026-12-05',to_date:'2026-12-05',reason:'Ad hoc processed · PA123'};
 const locks=workedIdPaymentLocks([mapping],[...payments,adhoc],'2026-12-01','2026-12-31');
 for (const date of ['2026-12-01','2026-12-09','2026-12-31']) {
   const lock=workedIdLockOn(locks,'w',date);
   assert.equal(lock.reason,'Bank payment paid');
   assert.match(workedIdLockLabel(lock.reason),/bank payment.*Finance/);
 }
 assert.equal(workedIdLockOn(locks,'w','2026-12-05').reason,adhoc.reason);
 assert.equal(workedIdLockLabel(adhoc.reason),adhoc.reason);
 assert.equal(workedIdLockOn(locks,'w','2027-01-01'),undefined);
 assert.equal(workedIdLockOn(locks,'another','2026-12-01'),undefined);
 for(const reason of ['Bank payment processing','Finalized payroll payment','Payroll paid','Payroll approved']){
   const other=workedIdPaymentLocks([mapping],[{...firstHalf,reason}],'2026-12-01','2026-12-31');
   assert.equal(workedIdLockOn(other,'w','2026-12-01').reason,reason);
   assert.match(workedIdLockLabel(reason),/Finance/);
 }
 const mappingOnly=workedIdPaymentLocks([mapping],[],'2026-12-01','2026-12-31');
 assert.equal(workedIdLockOn(mappingOnly,'w','2026-12-31').reason,mapping.reason);
 assert.match(workedIdLockLabel(mapping.reason),/Workforce Payouts/);
 for(const reason of ['','More than one owner matches a reported ID on this date.','Payout notification is sending. Retry when delivery finishes.'])
   assert.equal(workedIdLockLabel(reason),reason);
});

test('Akhil-shaped month keeps 25 review dates editable and protects three already-paid dates',()=>{
 const payments=[12,18,22].map(n=>({workforce_id:'a',from_date:`2026-11-${n}`,to_date:`2026-11-${n}`,reason:'Ad hoc processed · reference'}));
 const locks=workedIdPaymentLocks([],payments,'2026-11-01','2026-11-30');
 const dates=Array.from({length:30},(_,i)=>i+1).filter(n=>![14,27].includes(n)).map(n=>`2026-11-${String(n).padStart(2,'0')}`);
 assert.equal(dates.filter(d=>!workedIdLockOn(locks,'a',d)).length,25);
 assert.equal(workedIdLockOn(locks,'b','2026-11-12'),undefined);
 const bank=workedIdPaymentLocks([],[{...payments[0],reason:'Bank payment paid'}],'2026-11-01','2026-11-30');
 assert.ok(workedIdLockOn(bank,'a','2026-11-01'),'Finalized payroll protects its full month as the save guard does');
 const mapped=workedIdPaymentLocks(payments,[],'2026-11-01','2026-11-30');
 assert.ok(workedIdLockOn(mapped,'a','2026-11-30'));
});

test('28-day confirmation keeps 27 uploaded days and adds only the explicitly missing day',()=>{
 const drafts=Array.from({length:28},(_,i)=>({enabled:true,decision:'confirmed_work',row:{date:i+1,bulkPeriods:[{id:'period',attendance_basis:'days'}]},attendanceChoices:{}}));
 const included=keepIncludedAttendance(drafts,'confirmed_work');
 assert.equal(27+included.reduce((n,d)=>n+Number(d.attendanceChoices.period),0),27);
 included[27]={...included[27],attendanceChoices:{period:'1'}};
 assert.equal(27+included.reduce((n,d)=>n+Number(d.attendanceChoices.period),0),28);
 assert.deepEqual(drafts[0].attendanceChoices,{},'Never edits the original evidence/draft in place');
 const excluded={...drafts[0],enabled:false},absent={...drafts[0],decision:'not_worked'},hours={...drafts[0],row:{bulkPeriods:[{id:'hours',attendance_basis:'hours'}]}};
 const result=keepIncludedAttendance([excluded,absent,hours],'confirmed_work');
 assert.equal(result[0],excluded);assert.equal(result[1],absent);assert.equal(result[2],hours);
 assert.equal(keepIncludedAttendance([absent],'not_worked')[0].attendanceChoices.period,'0');
});
test('picker identity is DropX ID, workforce name and provider ID, including legacy imported names',()=>{
 const s={ownerDropxId:'JGBA40027',ownerName:'DIGVIJAY MARKAM',provider_employee_id:'2000073897445',provider_employee_name:'Digvijay / DROP / 205972870',client:'AMAZON',ownerId:'one'};
 assert.equal(workedIdSourceLabel(s),'JGBA40027 · DIGVIJAY MARKAM · 2000073897445');
 assert.notEqual(workedIdSourceKey(s),workedIdSourceKey({...s,ownerId:'two'}),'Bulk selection cannot merge different dated owners');
 assert.equal(workedIdWorkerLabel({dropxId:'JDBD1150',name:'DIPESH',providerIds:['2000080401085','2000080401085']}),'JDBD1150 · DIPESH · 2000080401085');
 assert.ok(!workedIdSourceLabel({provider_employee_id:'123'}).includes('undefined'));
});
test('empty dated delivery choices distinguish missing imports and locked records',()=>{
 assert.match(workedIdEmptySources({hasStationDeliveryData:false},[]),/report is missing/);
 assert.match(workedIdEmptySources({hasStationDeliveryData:true},[]),/No eligible alternative/);
 assert.match(workedIdEmptySources({hasStationDeliveryData:true},[{lockReason:'paid'}]),/locked/);
});
test('all three fresh queues require a dated positive fixed component; mixed pay qualifies',()=>{
 const fixed={code:'MG_PER_DAY',type:'amount'},packet={code:'DELIVERY',type:'production'};
 for(const [components,values,expected] of [[[packet],{DELIVERY:20},false],[[fixed,packet],{MG_PER_DAY:500,DELIVERY:20},true],[[fixed],{MG_PER_DAY:0},false],[[{...fixed,active:false}],{MG_PER_DAY:500},false]]) {
  const hasFixedPay=hasWorkedIdFixedSalary(components,values);
  for(const [gap,low,deliveries,punches] of [[false,false,0,1],[true,false,5,0],[false,true,14,1]])assert.equal(workedIdRowVisible({hasFixedPay,hasPaySetup:true,ownDeliveries:deliveries,punches,version:0},false,gap,low),expected);
 }
 assert.equal(workedIdRowVisible({hasFixedPay:true,ownDeliveries:15},false,false,true),false);
 assert.equal(workedIdRowVisible({hasFixedPay:true,ownDeliveries:3,punches:1},false,true),false);
});


test('identical provider IDs at different report stations stay separate choices',()=>{
 const source={client:'AMAZON',provider_employee_id:'123',ownerId:'owner',stationId:'A'};
 assert.notEqual(workedIdSourceKey(source),workedIdSourceKey({...source,stationId:'B'}));
 const draft={enabled:true,decision:'other_present',row:{bulkPeriods:[{id:'a',attendance_basis:'days'}]}};
 assert.equal(keepIncludedAttendance([draft],'other_present')[0].attendanceChoices.a,'0');
});

test('absent owner check covers each ID across clients and stations, including blocked reports',()=>{
 const row={workerId:'recipient',date:'2026-12-05',stationId:'A'};
 const a={id:'a',stationId:'A',work_date:row.date,ownerId:'owner',provider_employee_id:'100',client:'Amazon',counts:{total_delivery:5}};
 const b={...a,id:'b',stationId:'B',nilMapped:true,mappingIssue:true,counts:{total_delivery:3}};
 const c={...a,id:'c',provider_employee_id:'101',client:'Flipkart',lockReason:'Payroll paid',allocated:{total_delivery:1}};
 const sources=[a,b,b,c,{...a,id:'d',work_date:'2026-12-06'},{...a,id:'e',ownerId:'other'},
   {...a,id:'f',ownerId:''},{...a,id:'g',counts:{total_delivery:0,mfn:7}},{...a,id:'h',allocated:{total_delivery:9}}];
 const shares=[{source_shipment_id:'a',owner_worked:false,quantities:{total_delivery:12}}];
 assert.deepEqual(workedIdOwnerRemainder(sources,row,shares,'owner'),[{source:b,remaining:3},{source:c,remaining:4}],
   'Over-allocation on one report cannot offset unassigned work on its siblings');
 assert.deepEqual(workedIdOwnerRemainder(sources,row,shares,''),[]);
});

test('editing an allocation returns only this recipient’s previous shares before applying the draft',()=>{
 const share=(id,n)=>({source_shipment_id:id,owner_worked:false,quantities:{total_delivery:n}});
 const row={workerId:'recipient',date:'2026-12-05',shares:[share('a',3),share('b',2)]};
 const a={id:'a',work_date:row.date,ownerId:'owner',counts:{total_delivery:10},allocated:{total_delivery:7}};
 const b={...a,id:'b',counts:{total_delivery:2},allocated:{total_delivery:2}};
 const remaining=shares=>workedIdOwnerRemainder([a,b],row,shares,'owner');
 assert.deepEqual(remaining(row.shares),[{source:a,remaining:3}]);
 assert.deepEqual(remaining([share('a',5)]),[{source:a,remaining:1},{source:b,remaining:2}]);
 assert.deepEqual(remaining([share('a',6),share('b',2)]),[]);
 assert.deepEqual(remaining([]),[{source:a,remaining:6},{source:b,remaining:2}]);
});

import {workedIdSourceOption,workedIdReportSources,workedIdBulkOptions} from './worked-id-picker.ts';
test('only positive activity for this report station, date and other owner is selectable, including long lists',()=>{
 const row={workerId:'w',date:'2026-12-02',stationId:'b'};
 const report={stationId:'b',station_code:'B',client:'Amazon',id:'s',work_date:row.date,ownerId:'a',ownerName:'Workforce name',provider_employee_name:'Alias / DROP',provider_employee_id:'100',mappedStations:'A',counts:{total_delivery:4}};
 const many=Array.from({length:60},(_,i)=>({...report,id:String(i),provider_employee_id:String(i)}));
 const list=workedIdReportSources([...many,{...report,stationId:'a'},{...report,work_date:'2026-12-01'},{...report,ownerId:'w'},{...report,counts:{total_delivery:0}}],row);
 assert.equal(list.length,60);
 const option=workedIdSourceOption(report,row);
 assert.match(option.label,/Workforce name/);assert.match(option.helper,/Alias.*Mapped A/);
 for(const extra of [{lockReason:'Ad hoc processed'},{mappingIssue:true},{allocated:{total_delivery:4}}])
   assert.ok(workedIdSourceOption({...report,...extra},row).disabled);
 assert.ok(!workedIdSourceOption({...report,allocated:{total_delivery:4}},{...row,shares:[{source_shipment_id:'s',quantities:{total_delivery:2}}]}).disabled);
 const bulk=(...groups)=>workedIdBulkOptions(groups.map(sources=>({row,sources})));
 assert.equal(bulk([report],[{...report,id:'next'}])[0].disabled,false);
 for(const alt of [[],[report,report],[{...report,ownerId:'other'}],[{...report,stationId:'c'}],[{...report,lockReason:'payment'}]])
   assert.ok(bulk([report],alt).every(o=>o.disabled));
 assert.match(bulk([{...report,lockReason:'paid'}])[0].helper,/paid/);
});

test('two IDs preserve separate shares and a single provider has a date-specific report breakdown',async()=>{
 const {workedIdDayReports,workedIdShareSelectionError,workedIdSourceBlock}=await import('./worked-id-picker.ts');
 const a={id:'a',ownerId:'one',work_date:'2026-12-05',provider_employee_id:'100',station_code:'A',counts:{total_delivery:2},client:'Amazon'};
 const b={...a,id:'b',station_code:'B',counts:{total_delivery:34,amazon_delivery:31,swa_delivery:3},nilMapped:true};
 const c={...a,id:'c',ownerId:'two',provider_employee_id:'101'};
 const rows=[a,b,b,c,{...a,id:'d',work_date:'2026-12-06'},{...a,id:'e',client:'other'}];
 const result=workedIdDayReports(rows,a);
 assert.equal(result.total,36);assert.deepEqual(result.rows,[a,b]);
 assert.match(workedIdSourceBlock(b,{}),/Nill Map/);
 const share=id=>({source_shipment_id:id,owner_worked:true});
 assert.equal(workedIdShareSelectionError([share('a'),share('c')],rows),'');
 assert.match(workedIdShareSelectionError([share('a'),share('a')],rows),/already/);
 assert.match(workedIdShareSelectionError([share('a'),{...share('b'),owner_worked:false}],rows),/same attendance/);
});
