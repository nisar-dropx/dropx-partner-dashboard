import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {createRequire} from 'node:module';import ts from 'typescript';import JSZip from 'jszip';import * as XLSX from 'xlsx';
const require=createRequire(import.meta.url),cache=new Map();
function load(path){if(cache.has(path))return cache.get(path);const m={exports:{}};cache.set(path,m.exports);new Function('require','exports','module',ts.transpileModule(readFileSync('src/lib/'+path+'.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(key=>key.startsWith('./')?load(key.slice(2)):require(key),m.exports,m);return m.exports;}
const {buildWorkedIdImportWorkbook,readWorkedIdImportWorkbook}=load('worked-id-import-workbook');
const row={workerId:'w',stationId:'s',date:'2026-11-20',version:2,name:'Example Associate',dropxId:'00123',stationCode:'NLRC',providerIds:['2000077388875'],providerNames:{'2000077388875':'Provider name'},deliveries:5,punches:0,punchTimes:[],payMethod:'MG Per Day',decision:'pending',candidates:[{workerId:'w',stationId:'s',version:2,label:'00123 · Example Associate · NLRC'}],sources:[]};
const bytes=await buildWorkedIdImportWorkbook([row,{...row,date:'2026-11-21'}],'2026-11');
const zip=await JSZip.loadAsync(bytes),xml=await zip.file('xl/worksheets/sheet1.xml').async('string'),workbook=await zip.file('xl/workbook.xml').async('string');
assert.match(xml,/autoFilter ref="A1:V3"/);assert.match(xml,/dataValidations count="3"/);assert.match(xml,/sqref="O2:O3"/);assert.match(xml,/INDIRECT.*\$V2/);assert.match(xml,/state="frozen"/);assert.match(workbook,/name="Workers_2"/);assert.match(workbook,/state="veryHidden"/);
const book=XLSX.read(bytes,{type:'array'}),sheet=book.Sheets['No punch review'];assert.equal(sheet.C2.v,'00123');assert.equal(sheet.E2.v,'2000077388875');
sheet.N2={t:'s',v:'Confirm mapped associate worked'};sheet.Q2={t:'s',v:'Verified route evidence'};
const write=()=>XLSX.write(book,{type:'array',bookType:'xlsx'});
assert.equal((await readWorkedIdImportWorkbook(write(),'2026-11')).length,1);
await assert.rejects(readWorkedIdImportWorkbook(write(),'2026-12'),/another month/);
sheet.N2.f='1+1';await assert.rejects(readWorkedIdImportWorkbook(write(),'2026-11'),/formulas/);delete sheet.N2.f;
sheet.C2.v='changed';await assert.rejects(readWorkedIdImportWorkbook(write(),'2026-11'),/reference identity/);
console.log('Workbook roundtrip: literal IDs, dropdowns, per-day worker lists, frozen headers, hidden snapshots, blank skips, month/identity/formula rejection passed.');

const punchRows=[{...row,scope:'exceptions',deliveries:0,punches:2,cReturn:18,mfn:42,candidates:[],alternativeSources:[]}];
const punchBytes=await buildWorkedIdImportWorkbook(punchRows,'2026-11','exceptions');
const punchBook=XLSX.read(punchBytes,{type:'array'}),punchSheet=punchBook.Sheets['Punch review'];
assert.ok(punchBook.Sheets.README);assert.equal(punchSheet.O1.v,'Actual provider ID used (edit)');assert.equal(punchSheet.R2.v,18);assert.equal(punchSheet.S2.v,42);
const punchZip=await JSZip.loadAsync(punchBytes);assert.match(await punchZip.file('xl/workbook.xml').async('string'),/\$A\$1:\$A\$1/,'Empty alternative options use a valid blank dropdown');
punchSheet.N2={t:'s',v:'Mark absent'};punchSheet.Q2={t:'s',v:'Verified station evidence'};
const writePunch=()=>XLSX.write(punchBook,{type:'array',bookType:'xlsx'});
const [punchEdit]=await readWorkedIdImportWorkbook(writePunch(),'2026-11','exceptions');assert.equal(punchEdit.record.scope,'exceptions');assert.equal(punchEdit.record.punches,2);
await assert.rejects(readWorkedIdImportWorkbook(writePunch(),'2026-11'),/review section/);
await assert.rejects(readWorkedIdImportWorkbook(write(),'2026-11','exceptions'),/review section/);
console.log('Punch workbook: README, distinct headers, empty/date-specific dropdowns, C-return/MFN, roundtrip and wrong-section rejection passed.');
