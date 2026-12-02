import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import fs from 'node:fs';
import ts from 'typescript';
import * as live from './lm-live-report.ts';
import {ageingReportTable,ageingReportCellStyle} from './lm-ageing-report.ts';
import {tableReportSvg,reportPngBase64} from './lm-report-image.ts';
const buckets=['1','2-3','4-7','8-14','14+'];
const station=(stationCode,byDay)=>({stationCode,byDay,byWeek:{},total:{count:999,amount:999}});
test('age buckets reconcile to totals, sort by value and retain zero buckets',()=>{
 const t=ageingReportTable({dayBuckets:buckets,byStation:[station('B',{'1':{count:2,amount:100.1}}),station('A',{'14+':{count:1,amount:200.2},'4-7':{count:3,amount:30.03}})]});
 assert.deepEqual(t.columns,['Station','1 day','2-3 days','4-7 days','8-14 days','15+ days','Total TIDs','Total value ₹']);
 assert.deepEqual(t.rows,[['A',0,0,3,0,1,4,'230.23'],['B',2,0,0,0,0,2,'100.10'],['Grand total',2,0,3,0,1,6,'330.33']]);
 assert.match(t.lines[0],/15\+ days 1/);assert.match(t.lines[2],/Total 6 TIDs · ₹330.33/);
});
test('compact image retains all station rows and highlights only positive age counts',async()=>{
 const t=ageingReportTable({dayBuckets:buckets,byStation:Array.from({length:14},(_,i)=>station(`KL${i}`,{'14+':{count:1,amount:12345.67}}))});
 const svg=await tableReportSvg('Ageing · Kerala',t.columns,t.rows,[],()=>null,0,true,ageingReportCellStyle);
 assert.equal((svg.match(/fill="#fecaca"/g)||[]).length,14);
 assert.equal(ageingReportCellStyle('1 day',0),null);assert.equal(ageingReportCellStyle('Total TIDs',99),null);
 const size=await sharp(Buffer.from(await reportPngBase64(svg),'base64')).metadata();
 assert.equal(size.height,460);assert.ok(size.width<850);
});
test('photo-only ageing avoids TID fetch; workbook retains it and missing station coverage',async()=>{
 let trackingCalls=0;const day=new Date(Date.now()+19800000).toISOString().slice(0,10);
 const deps={ './lm-live-report':live,
  '@/lib/ops-pulse/station-board':{AGEING_DAY_BUCKETS:buckets},
  '@/lib/ops-pulse/edd-worker':{fetchLoadFlashBoard:async()=>({stations:[{stationCode:'A',businessDate:day,hasSnapshot:true,fetchedAt:new Date().toISOString(),board:{ageingByDay:{'1':{count:2,amount:100}}}}]}),fetchLoadFlashTracking:async()=>{trackingCalls++;return [];}},
  '@/lib/ops-pulse/station-board-tids':{BOARD_TID:{AGEING:'ageing'},mapBoardTidExportRows:()=>[]}
 };
 const mod={exports:{}};const js=ts.transpileModule(fs.readFileSync(new URL('./lm-dispatch-data.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('require','module','exports',js)(n=>deps[n]||{},mod,mod.exports);
 const digest=await mod.exports.loadAgeingDigest(['A','B'],day,false);assert.equal(trackingCalls,0);assert.deepEqual(digest.missingStations,['B']);assert.deepEqual(digest.byStation[0].total,{count:2,amount:100});
 await mod.exports.loadAgeingDigest(['A'],day);assert.equal(trackingCalls,1);
});
