import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import * as dsr from './lm-dsr-summary.ts';
import * as live from './lm-live-report.ts';
function fixture(){
 const images=[],books=[];
 const deps={
  './lm-dsr-summary':dsr,'./lm-live-report':live,
  './lm-dsr-pace':{dsrPaceTarget:()=>null,liveDsrStyle:()=>null},
  './lm-report-image':{tableReportSvg:async(title,columns,rows)=>{images.push({title,columns,rows});return 'svg';},reportPngBase64:async()=>''},
  '@/lib/report-workbook':{workbookBuffer:sheets=>{books.push(sheets);return Buffer.from('test');}},
  '@/lib/ops-pulse/station-board-tids':{boardTidSheetRows:r=>r},
  './lm-eod-dot':{eodDotTotalRow:()=>({}),EOD_DOT_VISIBLE_COLUMNS:[],EOD_DOT_PERCENTAGE_COLUMNS:[]},
 };
 const module={exports:{}};
 const source=ts.transpileModule(fs.readFileSync(new URL('./lm-dispatch.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('require','module','exports',source+'\nexports.eodOutputs=eodOutputs;')(key=>deps[key]||{},module,module.exports);
 const digest={asOf:'2026-11-28T12:00:00Z',missingStations:[],dsr:[dsr.dsrSummary('KGQA',[{total:659,delivered:528,failed:40,rejected:10,oor:44,other:37,otherStatuses:{RECEIVED:37}}]),dsr.dsrSummary('TWO',[{total:10,delivered:8,failed:0,rejected:0,oor:0,other:2,otherStatuses:{CANCELLED:2}}])],dot:[],creturn:[],stationInventory:{KGQA:{eddAtStation:4,physicalAtStation:9},TWO:{eddAtStation:1,physicalAtStation:2}},stationInventoryTracking:{edd:[],physical:[]}};
 return {api:module.exports,images,books,digest};
}
test('live photo, Excel and text agree on station and weighted totals without sending messages',async()=>{
 const f=fixture();const result=await f.api.livePerformanceOutputs({report:'dsr',formats:['photo','excel','text']},f.digest,'Test','2026-11-28','12:00');
 assert.equal(f.images[0].title.includes('EMD'),true);
 const image=f.images[0],i=key=>image.columns.indexOf(key),grand=image.rows.at(-1);
 assert.equal(image.rows[0][i('Assigned')],659);assert.equal(image.rows[0][i('DSR %')],'80.12%');
 assert.equal(grand[i('Assigned')],669);assert.equal(grand[i('Delivered')],536);assert.equal(grand[i('DSR %')],'80.12%');assert.equal(grand[i('Attempted')],40);assert.equal(i('Amazon: Cancelled'),-1);
 assert.equal(f.books[0][0].name,'Live DSR');assert.equal(f.books[0][0].rows[0].Assigned,659);
 assert.match(result.outputs.find(o=>o.key.startsWith('text')).body.text,/528\/659 delivered/);
});
test('EOD photo and Excel stay compact while preserving every assignment in the denominator',async()=>{
 const f=fixture();await f.api.eodOutputs({formats:['photo','excel'],eod_sections:['dsr']},f.digest,'Test','2026-11-28',[],[],[]);
 const image=f.images[0];assert.deepEqual(image.columns,['Station','Assigned','Delivered','Attempted','Rejected','On road','DSR %']);assert.deepEqual(Object.keys(f.books[0][0].rows[0]),image.columns);assert.equal(image.rows.at(-1)[1],669);assert.equal(image.rows.at(-1)[3],40);
});
test('partial coverage stays explicit and does not export an apparently complete workbook',async()=>{
 const f=fixture();f.digest.missingStations=['MISSING'];const result=await f.api.livePerformanceOutputs({report:'dsr',formats:['photo','excel','text']},f.digest,'Test','2026-11-28','18:00');
 assert.equal(f.books.length,0);assert.equal(f.images[0].rows.at(-1)[0],'Available total');assert.match(result.outputs[0].body.caption,/MISSING/);
});
