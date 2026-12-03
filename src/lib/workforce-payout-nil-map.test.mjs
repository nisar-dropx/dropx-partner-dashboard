import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { indexPayoutNilMaps } from './workforce-payout-nil-map.ts';

const period = { provider_id:'amazon',station_id:'kgqc',provider_member_id:'2000083327390',effective_from:'2026-11-10',effective_to:'2026-11-20' };
test('Nill status uses inclusive activity dates and the exact station/provider/member',()=>{
 const applies=indexPayoutNilMaps([period]);
 for(const d of ['2026-11-10','2026-11-20']) assert.equal(applies('kgqc','amazon',period.provider_member_id,d),true);
 for(const d of ['2026-11-09','2026-11-21','']) assert.equal(applies('kgqc','amazon',period.provider_member_id,d),false);
 assert.equal(applies('kgqa','amazon',period.provider_member_id,'2026-11-15'),false);
 assert.equal(applies('kgqc','flipkart',period.provider_member_id,'2026-11-15'),false);
 assert.equal(applies('kgqc','amazon','OTHER','2026-11-15'),false);
 assert.equal(indexPayoutNilMaps([{...period,effective_to:null}])('kgqc','amazon',period.provider_member_id,'2027-02-01'),true);
});

test('actual loader separates Nill and unmapped activity without creating a payable profile',()=>{
 const source=readFileSync(new URL('./workforce-payout-loader.ts',import.meta.url),'utf8');
 const block=source.slice(source.indexOf('  type ReportOnlyGroup ='),source.indexOf('  const directAllocationGroups ='));
 const context={
  fromDate:'2026-11-01',toDate:'2026-11-30',
  metricsResult:{data:[['2026-11-09','KGQC'],['2026-11-10','KGQC'],['2026-11-20','KGQC'],['2026-11-21','KGQC'],['2026-11-15','KGQA']].map(([work_date,station_code])=>({work_date,station_code,provider_employee_id:period.provider_member_id,provider_employee_name:'Member',client:'Amazon'}))},
  normalizePayoutIdentity:x=>String(x??'').trim().toUpperCase(),
  shipmentResolutionByRow:new Map(),resolveIndexedShipment:()=>({kind:'unmapped',workforceId:'',matches:[]}),payoutMappingsByProviderMember:new Map(),
  locationByCode:new Map([['KGQC',{id:'kgqc',provider_id:'amazon'}],['KGQA',{id:'kgqa',provider_id:'amazon'}]]),
  isNilMappedActivity:indexPayoutNilMaps([period]),shipmentIdentityKey:r=>r.station_code+'|'+r.provider_employee_id,
  workerBySource:new Map(),workforcePayoutDropxStatus:()=>'',workforceDesignation:()=>'',workforceDesignationCode:()=>'',
  historyByWorkforceId:new Map(),historyByProviderMember:new Map(),providerHistoryKey:()=>''
 };
 const js=ts.transpileModule(block,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const rows=new Function(...Object.keys(context),js+'\nreturn reportOnlyRows;')(...Object.values(context));
 assert.equal(rows.length,3);
 assert.equal(rows.filter(r=>r.locationId==='kgqc'&&r.status==='Nill mapped').length,1);
 assert.equal(rows.filter(r=>r.status==='ID not mapped').length,2,'dates outside Nill and another location stay unmapped');
 const nil=rows.find(r=>r.status==='Nill mapped');
 assert.equal(nil.mappingStatus,'Nill mapped');assert.equal(nil.paymentDetailsAvailable,false);assert.equal(nil.reviewSubjectId,null);assert.equal(nil.netAmount,0);
});
