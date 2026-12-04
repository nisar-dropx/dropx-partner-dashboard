import {workedImportOptions} from './worked-id-import';
import {styleReportWorkbook} from './styled-report-workbook';
const columns=['Work date','Station','DropX ID','Associate','Provider IDs','Provider names','Deliveries','Biometric punches','Punch times (IST)','Payment method','Current decision','Last update','Existing note','Decision (edit)','Actual worker (edit)','Mapped associate also worked? (edit)','Verification note (edit)','C-return','MFN','Payment terms','Lock / restriction','Row key'];
export async function buildWorkedIdImportWorkbook(rows:any[],month:string,scope='delivery_without_punch'){
 const punch=scope==='exceptions',headings=[...columns];
 if(punch){headings[14]='Actual provider ID used (edit)';headings[15]='ID owner also worked? (edit)';}
 const XLSX=await import('xlsx'),book=XLSX.utils.book_new();
 const main=XLSX.utils.aoa_to_sheet([headings,...rows.map((r,i)=>[r.date,r.stationCode,r.dropxId,r.name,r.providerIds.join(', '),Object.values(r.providerNames||{}).join(', '),r.deliveries,r.punches,(r.punchTimes||[]).map((t:string)=>t?new Date(t).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit'}):'Time unavailable').join(', '),r.payMethod,r.decision,[r.updatedBy,r.updatedAt].filter(Boolean).join(' · '),r.reason||'','','','','',r.cReturn??null,r.mfn??null,r.payTerms||'',r.lockReason||r.reviewElsewhere&&`Reviewed at ${r.reviewElsewhere}`||'',String(i+1)])]);
 main['!cols']=[14,14,18,28,30,36,14,16,24,30,24,36,40,34,45,23,55,14,14,60,45,10].map(wch=>({wch}));main['!cols'][columns.length-1].hidden=true;
 main['!autofilter']={ref:`A1:V${rows.length+1}`};XLSX.utils.book_append_sheet(book,main,punch?'Punch review':'No punch review');
 const meta=[['Version','worked-id-v2',month,scope],...rows.map((r,i)=>{const json=JSON.stringify({...r,scope});if(json.length>32000)throw Error('Too many candidate details for one Excel row. Use the screen for this case.');return [String(i+1),json];})];
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(meta),'_state');
 const choices:string[][]=[],ranges=new Map<string,[number,number]>(),rowRanges:[number,number][]=[];
 for(const r of rows){const labels=r.candidates.length?r.candidates.map((c:any)=>c.label):[''],key=JSON.stringify(labels);if(!ranges.has(key)){const start=choices.length+1;choices.push(...labels.map((label:string)=>[label]));ranges.set(key,[start,choices.length]);}rowRanges.push(ranges.get(key)!);}
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(choices),'_choices');
 const help=XLSX.utils.aoa_to_sheet([[punch?'Punch · no deliveries':'Deliveries · no punch',month],['1 · Select and download','The workbook contains selected dates, or all currently filtered dates if none are selected. IDs and dates are reference data; do not edit them.'],['2 · Edit orange columns','Leave Decision blank to skip. Update up to 200 dates per upload. Use dropdowns and add a verification note.'],['Confirm mapped associate worked','Only when mapped deliveries are recorded. Counts attendance once using dated pay terms; never invents biometric punches.'],['Mark absent','Excludes attendance and production from their payout. Raw punches and shipment evidence remain intact. Check C-return and MFN work before choosing absence.'],[punch?'Worked using another ID':'Assign actual worker',punch?'Choose the actual provider ID used on that date (DropX ID, name and provider ID are shown). All remaining work is allocated to the selected associate. Answer whether that ID’s owner also worked.':'Select this day’s eligible worker and answer whether the mapped associate also worked. Reassigns remaining work only.'],['ID owner answer','No excludes the owner from attendance pay for this date. Yes retains the owner’s existing attendance decision. For shared quantities use individual review.'],['Reopen saved update','Reopens the saved decision while retaining its history, subject to month/payment locks. Review again afterward.'],['Special cases','Use individual review for partial/shared quantities, multiple source IDs, buddy training and uploaded attendance total adjustments. November manual attendance remains excluded under the existing rule.'],['Pickups','C-return and MFN are shown separately. The below-15 flag remains based only on deliveries; pickup counts do not automatically mark attendance or absence.'],['3 · Upload and validate','Upload in the matching review section and month. Current evidence and versions are rechecked. Fix any row error in the preview, then validate again.'],['4 · Confirm','Confirm & update payouts applies all chosen dates together. Any invalid day rolls back the whole batch. A failed response must be checked in Final updates before retrying.'],['Reference data','Source: OpsPulse dated mappings, biometric and shipment evidence, payment terms and saved review history at download time.']]);help['!cols']=[36,110].map(wch=>({wch}));XLSX.utils.book_append_sheet(book,help,'README');
 book.Workbook={Sheets:book.SheetNames.map((name,i)=>({name,Hidden:i===1||i===2?2:0})),Names:rowRanges.map(([a,b],i)=>({Name:`Workers_${i+2}`,Ref:`'_choices'!$A$${a}:$A$${b}`}))};
 const bytes=await styleReportWorkbook(XLSX.write(book,{type:'array',compression:true}),rows.map(()=>columns.map((_,i)=>({bg:i>=13&&i<=16?'#fff7ed':'#f1f5f9'}))));
 const {default:JSZip}=await import('jszip'),zip=await JSZip.loadAsync(bytes);let xml=await zip.file('xl/worksheets/sheet1.xml')!.async('string');
 const rule=(range:string,formula:string)=>`<dataValidation type="list" errorStyle="stop" allowBlank="1" showErrorMessage="1" errorTitle="Choose a listed option" error="Use the dropdown." sqref="${range}"><formula1>${formula}</formula1></dataValidation>`;
 const rules=[rule(`N2:N${rows.length+1}`,`"${workedImportOptions(scope).join(',')}"`),rule(`P2:P${rows.length+1}`,'"Yes,No"'),rule(`O2:O${rows.length+1}`,'INDIRECT("Workers_"&amp;($V2+1))')].join('');
 xml=xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/,'<sheetViews><sheetView workbookViewId="0"><pane xSplit="4" ySplit="1" topLeftCell="E2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>');
 xml=xml.replace(/(<ignoredErrors|<pageMargins|<pageSetup|<headerFooter|<drawing|<extLst|<\/worksheet>)/,`<dataValidations count="3">${rules}</dataValidations>$1`);zip.file('xl/worksheets/sheet1.xml',xml);
 return zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
}
export async function readWorkedIdImportWorkbook(bytes:ArrayBuffer,month:string,scope='delivery_without_punch'){
 if(bytes.byteLength>8*1024*1024)throw Error('Use an Excel file smaller than 8 MB.');
 const XLSX=await import('xlsx'),book=XLSX.read(bytes,{type:'array',cellFormula:true,sheetRows:5002});
 const punch=scope==='exceptions',main=book.Sheets[punch?'Punch review':'No punch review'],state=book.Sheets['_state'];if(!main||!state)throw Error('Use the template downloaded from this review section.');
 const meta=XLSX.utils.sheet_to_json<any[]>(state,{header:1,defval:''});if(!['worked-id-v1','worked-id-v2'].includes(meta[0]?.[1])||meta[0]?.[2]!==month)throw Error('This workbook belongs to another month. Select that month or download again.');
 if((meta[0]?.[3]||'delivery_without_punch')!==scope)throw Error('This workbook belongs to another review section. Open that section before uploading.');
 const saved=new Map<string,any>();
 try{for(const r of meta.slice(1)){const record=JSON.parse(r[1]);if(!record?.workerId||!record.stationId||!record.date||!Array.isArray(record.candidates)||saved.has(String(r[0])))throw Error('Invalid metadata');saved.set(String(r[0]),record);}}
 catch{throw Error('Workbook reference data is damaged. Download a fresh template.');}
 const headings=[...columns];if(punch){headings[14]='Actual provider ID used (edit)';headings[15]='ID owner also worked? (edit)';}
 const values=XLSX.utils.sheet_to_json<any[]>(main,{header:1,defval:''});if(headings.some((c,i)=>values[0]?.[i]!==c))throw Error('Keep the template column headers unchanged.');
 const edits=[];const seen=new Set<string>();
 for(let i=1;i<values.length;i++){const row=values[i];if(!row[13])continue;
  for(const col of ['N','O','P','Q','V'])if(main[col+(i+1)]?.f)throw Error(`Excel row ${i+1}: formulas are not allowed in update fields.`);
  const key=String(row[columns.length-1]),record=saved.get(key);if(!record||seen.has(key))throw Error(`Excel row ${i+1}: missing or duplicate row key.`);seen.add(key);
  if(String(row[0])!==record.date||String(row[1])!==record.stationCode||String(row[2])!==record.dropxId)throw Error(`Excel row ${i+1}: reference identity was changed. Download a fresh row.`);
  edits.push({record,decision:String(row[13]),person:String(row[14]),ownerWorked:String(row[15]),reason:String(row[16])});
 }
 return edits;
}
