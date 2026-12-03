import test from 'node:test';import assert from 'node:assert/strict';
import { workedIdProviderDays } from './worked-id-provider-days.ts';
import {filterWorkedIdActivity} from './worked-id-activity-filters.ts';
const people=[{id:'a',source_profile_id:'legacy',dropx_id:'DX1',full_name:'Asha'},{id:'b',dropx_id:'DX2',full_name:'Binu'}];
const plan=(id,worker,from,to)=>({id,workforce_id:worker,effective_from:from,effective_to:to,payment_methods:{name:'MG per day',payment_method_components:[{component_code:'MG',label:'MG',pay_schedule:'per_day',is_active:true}]},payment_values:{MG:800}});
test('daily activity resolves historical transfers and rates; missing reports are not zero',()=>{
 const rows=workedIdProviderDays('2026-11-01','2026-11-03',[{work_date:'2026-11-01',total_delivery:12,c_return:2},{work_date:'2026-11-03',total_delivery:0}], [plan('1','legacy','2026-11-01','2026-11-01'),plan('2','b','2026-11-02',null)],people);
 assert.equal(rows[2].plans[0].dropxId,'DX1');assert.equal(rows[1].plans[0].dropxId,'DX2');assert.equal(rows[1].deliveries,null);assert.equal(rows[0].deliveries,0);assert.equal(rows[2].plans[0].rates[0].value,800);
});
test('overlapping owners are explicitly flagged instead of choosing one',()=>{
 const [r]=workedIdProviderDays('2026-11-01','2026-11-01',[],[plan('1','a','2026-11-01',null),plan('2','b','2026-11-01',null)],people);assert.equal(r.conflict,true);assert.equal(r.plans.length,2);
});
test('biometric evidence follows the dated worker, deduplicates aliases and redacts outside-scope details',()=>{
 const punch={id:'p1',account_id:'legacy',punch_date:'2026-11-01',punch_time:'08:45:00',location_id:'s'};
 const rows=workedIdProviderDays('2026-11-01','2026-11-03',[],[plan('1','a','2026-11-01','2026-11-01'),plan('2','b','2026-11-02',null)],people,[punch,punch,{id:'p2',account_id:'a',punch_date:'2026-11-02',location_id:'s',punch_time:'08:00:00'},{id:'p3',account_id:'b',punch_date:'2026-11-03',location_id:'hidden',punch_time:'09:00:00'}],new Map([['s','XPT1']]));
 assert.equal(rows[2].attendance[0].count,1);assert.deepEqual(rows[2].attendance[0].events,[{time:'08:45:00',station:'XPT1'}]);
 assert.equal(rows[1].attendance[0].count,0,'Old owner punch is not the new mapped associate attendance');
 assert.equal(rows[0].attendance[0].count,1);assert.equal(rows[0].attendance[0].elsewhere,1);assert.deepEqual(rows[0].attendance[0].events,[]);
});
test('multi-select filters combine dates, stations and biometric status without treating missing reports as zero',()=>{
 const rows=[{date:'2026-11-01',deliveries:2,stationBreakdown:[{station:'X'}],plans:[],attendance:[{count:1}]},{date:'2026-11-02',deliveries:null,stationBreakdown:[],plans:[],attendance:[{count:0}]},{date:'2026-11-03',deliveries:0,stationBreakdown:[{station:'Y'}],plans:[],attendance:[]}];
 const base={dates:[],stations:[],biometric:[],delivery:[],query:''};
 assert.deepEqual(filterWorkedIdActivity(rows,{...base,dates:['2026-11-01','2026-11-02'],biometric:['present'],delivery:['low']}),[rows[0]]);
 assert.deepEqual(filterWorkedIdActivity(rows,{...base,delivery:['missing']}),[rows[1]]);
 assert.deepEqual(filterWorkedIdActivity(rows,{...base,stations:['X','Y']}),[rows[0],rows[2]]);
});
