import {workedImportDecisions} from './worked-id-import';
import {styleReportWorkbook} from './styled-report-workbook';
const columns=['Work date','Station','DropX ID','Associate','Provider IDs','Provider names','Deliveries','Biometric punches','Punch times (IST)','Payment method','Current decision','Last update','Existing note','Decision (edit)','Actual worker (edit)','Mapped associate also worked? (edit)','Verification note (edit)','C-return','MFN','Payment terms','Lock / restriction','Row key'];
export async function buildWorkedIdImportWorkbook(rows:any[],month:string){
 const XLSX=await import('xlsx'),book=XLSX.utils.book_new();
 const main=XLSX.utils.aoa_to_sheet([columns,...rows.map((r,i)=>[r.date,r.stationCode,r.dropxId,r.name,r.providerIds.join(', '),Object.values(r.providerNames||{}).join(', '),r.deliveries,r.punches,(r.punchTimes||[]).map((t:string)=>t?new Date(t).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit'}):'Time unavailable').join(', '),r.payMethod,r.decision,[r.updatedBy,r.updatedAt].filter(Boolean).join(' · '),r.reason||'','','','','',r.cReturn??null,r.mfn??null,r.payTerms||'',r.lockReason||'',String(i+1)])]);
 main['!cols']=[14,14,18,28,30,36,14,16,24,30,24,36,40,34,45,23,55,14,14,60,45,10].map(wch=>({wch}));main['!cols'][columns.length-1].hidden=true;
 main['!autofilter']={ref:`A1:V${rows.length+1}`};XLSX.utils.book_append_sheet(book,main,'No punch review');
 const meta=[['Version','worked-id-v1',month],...rows.map((r,i)=>{const json=JSON.stringify(r);if(json.length>32000)throw Error('Too many candidate details for one Excel row. Use the screen for this case.');return [String(i+1),json];})];
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(meta),'_state');
 const choices:string[][]=[],ranges=new Map<string,[number,number]>(),rowRanges:[number,number][]=[];
 for(const r of rows){const labels=r.candidates.map((c:any)=>c.label),key=JSON.stringify(labels);if(!ranges.has(key)){const start=choices.length+1;choices.push(...labels.map((label:string)=>[label]));ranges.set(key,[start,choices.length]);}rowRanges.push(ranges.get(key)!);}
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(choices),'_choices');
 const help=XLSX.utils.aoa_to_sheet([['Deliveries · no punch',month],['Edit only the orange columns','Leave Decision blank to skip. Update up to 200 dates per upload.'],['Confirm mapped associate worked','Counts attendance once using their dated pay terms. Does not invent biometric punches.'],['Mark absent','Excludes attendance and production from their payout. Raw delivery evidence is retained.'],['Assign actual worker','Select this day’s eligible worker and answer whether the mapped associate also worked. Reassigns remaining work only.'],['Reopen saved update','Removes the saved decision, subject to month/payment locks. Review again afterward.'],['Mixed assignments','Use individual review for partial/shared quantities or multiple source IDs going to the same worker/date.'],['Safe apply','Upload, validate the preview, then confirm. Any invalid day blocks the entire batch.'],['Reference data','Source: OpsPulse dated mappings, raw biometric/delivery evidence and review history at download time. Refresh if data has changed.']]);help['!cols']=[36,110].map(wch=>({wch}));XLSX.utils.book_append_sheet(book,help,'Guide');
 book.Workbook={Sheets:book.SheetNames.map((name,i)=>({name,Hidden:i===1||i===2?2:0})),Names:rowRanges.map(([a,b],i)=>({Name:`Workers_${i+2}`,Ref:`'_choices'!$A$${a}:$A$${b}`}))};
 const bytes=await styleReportWorkbook(XLSX.write(book,{type:'array',compression:true}),rows.map(()=>columns.map((_,i)=>({bg:i>=13&&i<=16?'#fff7ed':'#f1f5f9'}))));
 const {default:JSZip}=await import('jszip'),zip=await JSZip.loadAsync(bytes);let xml=await zip.file('xl/worksheets/sheet1.xml')!.async('string');
 const rule=(range:string,formula:string)=>`<dataValidation type="list" errorStyle="stop" allowBlank="1" showErrorMessage="1" errorTitle="Choose a listed option" error="Use the dropdown." sqref="${range}"><formula1>${formula}</formula1></dataValidation>`;
 const rules=[rule(`N2:N${rows.length+1}`,`"${workedImportDecisions.join(',')}"`),rule(`P2:P${rows.length+1}`,'"Yes,No"'),rule(`O2:O${rows.length+1}`,'INDIRECT("Workers_"&amp;($V2+1))')].join('');
 xml=xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/,'<sheetViews><sheetView workbookViewId="0"><pane xSplit="4" ySplit="1" topLeftCell="E2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>');
 xml=xml.replace(/(<ignoredErrors|<pageMargins|<pageSetup|<headerFooter|<drawing|<extLst|<\/worksheet>)/,`<dataValidations count="3">${rules}</dataValidations>$1`);zip.file('xl/worksheets/sheet1.xml',xml);
 return zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
}
export async function readWorkedIdImportWorkbook(bytes:ArrayBuffer,month:string){
 if(bytes.byteLength>8*1024*1024)throw Error('Use an Excel file smaller than 8 MB.');
 const XLSX=await import('xlsx'),book=XLSX.read(bytes,{type:'array',cellFormula:true,sheetRows:5002});
 const main=book.Sheets['No punch review'],state=book.Sheets['_state'];if(!main||!state)throw Error('Use the downloaded No punch review template.');
 const meta=XLSX.utils.sheet_to_json<any[]>(state,{header:1,defval:''});if(meta[0]?.[1]!=='worked-id-v1'||meta[0]?.[2]!==month)throw Error('This workbook belongs to another month. Select that month or download again.');
 const saved=new Map(meta.slice(1).map(r=>[String(r[0]),JSON.parse(r[1])]));
 const values=XLSX.utils.sheet_to_json<any[]>(main,{header:1,defval:''});if(columns.some((c,i)=>values[0]?.[i]!==c))throw Error('Keep the template column headers unchanged.');
 const edits=[];const seen=new Set<string>();
 for(let i=1;i<values.length;i++){const row=values[i];if(!row[13])continue;
  for(const col of ['N','O','P','Q','V'])if(main[col+(i+1)]?.f)throw Error(`Excel row ${i+1}: formulas are not allowed in update fields.`);
  const key=String(row[columns.length-1]),record=saved.get(key);if(!record||seen.has(key))throw Error(`Excel row ${i+1}: missing or duplicate row key.`);seen.add(key);
  if(String(row[0])!==record.date||String(row[1])!==record.stationCode||String(row[2])!==record.dropxId)throw Error(`Excel row ${i+1}: reference identity was changed. Download a fresh row.`);
  edits.push({record,decision:String(row[13]),person:String(row[14]),ownerWorked:String(row[15]),reason:String(row[16])});
 }
 return edits;
}
