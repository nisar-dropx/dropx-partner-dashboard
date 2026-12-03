import test from 'node:test';import assert from 'node:assert/strict';
import { workedIdProviderDays } from './worked-id-provider-days.ts';
const people=[{id:'a',source_profile_id:'legacy',dropx_id:'DX1',full_name:'Asha'},{id:'b',dropx_id:'DX2',full_name:'Binu'}];
const plan=(id,worker,from,to)=>({id,workforce_id:worker,effective_from:from,effective_to:to,payment_methods:{name:'MG per day',payment_method_components:[{component_code:'MG',label:'MG',pay_schedule:'per_day',is_active:true}]},payment_values:{MG:800}});
test('daily activity resolves historical transfers and rates; missing reports are not zero',()=>{
 const rows=workedIdProviderDays('2026-11-01','2026-11-03',[{work_date:'2026-11-01',total_delivery:12,c_return:2},{work_date:'2026-11-03',total_delivery:0}], [plan('1','legacy','2026-11-01','2026-11-01'),plan('2','b','2026-11-02',null)],people);
 assert.equal(rows[2].plans[0].dropxId,'DX1');assert.equal(rows[1].plans[0].dropxId,'DX2');assert.equal(rows[1].deliveries,null);assert.equal(rows[0].deliveries,0);assert.equal(rows[2].plans[0].rates[0].value,800);
});
test('overlapping owners are explicitly flagged instead of choosing one',()=>{
 const [r]=workedIdProviderDays('2026-11-01','2026-11-01',[],[plan('1','a','2026-11-01',null),plan('2','b','2026-11-01',null)],people);assert.equal(r.conflict,true);assert.equal(r.plans.length,2);
});
