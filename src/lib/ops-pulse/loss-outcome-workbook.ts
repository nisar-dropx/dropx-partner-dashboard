import {STATION_OUTCOME_COLUMNS} from './loss-final-outcome';
import {styleReportWorkbook} from '../styled-report-workbook';

export type OutcomeTemplateRow={station:string;month:string;tid:string;status:string;report?:string|null;amount?:number|null};
const TEMPLATE_COLUMNS=[...STATION_OUTCOME_COLUMNS,'Loss period','Shipment value (₹)'];
function lossPeriod(row:OutcomeTemplateRow) {
 const month=/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month)?new Date(`${row.month}-01T00:00:00Z`).toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'}):row.month;
 return [month,row.report?.toUpperCase()].filter(Boolean).join(' · ');
}
/** All filtered rows are included. Identifiers stay literal strings, including leading zeros. */
export async function buildOutcomeWorkbook(rows:OutcomeTemplateRow[]) {
 const XLSX=await import('xlsx');
 const book=XLSX.utils.book_new();
 const sheet=XLSX.utils.aoa_to_sheet([TEMPLATE_COLUMNS,...rows.map(r=>[r.station,r.month,r.tid,r.status,'','','',lossPeriod(r),typeof r.amount==='number'&&Number.isFinite(r.amount)?r.amount:null])]);
 sheet['!cols']=[16,14,24,42,24,24,70,30,24].map(wch=>({wch}));
 sheet['!autofilter']={ref:`A1:I${rows.length+1}`};
 XLSX.utils.book_append_sheet(book,sheet,'Final outcomes');
 const readme=XLSX.utils.aoa_to_sheet([
  ['How to use this file','Instructions / exact value'],
  ['Scope',`${rows.length} shipments from the selected stations and filters. No page limit.`],
  ['1. Keep identifiers','Do not edit Station, Loss month or Shipment ID.'],
  ['Reference columns','Loss period is the original loss month and type (NL/SLP). Shipment value is the recorded shipment/loss value, not the outstanding recovery balance. These columns are for reference only; editing them does not change system values.'],
  ['2. Select final outcome','Use the dropdown in column E, or copy one of the exact values below.'],
  ['Amazon says recovery is required','Recoverable'],
  ['Amazon says recovery is not required','Non-recoverable'],
  ['3. Response date','Enter the date Amazon gave its final response: YYYY-MM-DD.'],
  ['4. Response / reason','Enter the response, or add one shared remark in the upload preview. A screenshot is optional.'],
  ['Leave unchanged','Leave Final outcome blank for pending cases. Blank rows are not updated.'],
  ['Approval','Station evidence must be approved before its final outcome can be recorded.'],
  ['Review before saving','Upload, check the preview, then confirm. Invalid pasted values are rejected.'],
  ['Raising a TT','Use Download for TT in Redispute. This file is only for final outcomes.'],
  ['History','The original loss month, previous deductions and response history are retained.'],
 ]);
 readme['!cols']=[36,110].map(wch=>({wch}));
 XLSX.utils.book_append_sheet(book,readme,'README');
 const bytes=await styleReportWorkbook(XLSX.write(book,{type:'array',compression:true}),rows.map(()=>TEMPLATE_COLUMNS.map((_,i)=>({bg:i<4||i>6?'#f1f5f9':'#fff7ed',...(i===8?{align:'right' as const}:{})}))));
 const {default:JSZip}=await import('jszip'),zip=await JSZip.loadAsync(bytes);
 let xml=await zip.file('xl/worksheets/sheet1.xml')!.async('string');
 xml=xml.replace(/<sheetViews>[\s\S]*?<\/sheetViews>/,'<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>');
 // Keep identifiers and response dates as text when users edit in Excel.
 let styles=await zip.file('xl/styles.xml')!.async('string');
 const xfBlock=styles.match(/<cellXfs count="(\d+)"[^>]*>([\s\S]*?)<\/cellXfs>/)!;
 const xfs=[...xfBlock[2].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map(m=>m[0]);
 const textStyles=new Map<number,number>(),moneyStyles=new Map<number,number>();
 xml=xml.replace(/<c\b([^>]*\br="([BCF])(\d+)"[^>]*)>/g,(whole,attrs,_col,row)=>{
  if(Number(row)<2)return whole;
  const id=Number(attrs.match(/ s="(\d+)"/)?.[1]||0);
  if(!textStyles.has(id)){textStyles.set(id,xfs.length);xfs.push(xfs[id].replace(/numFmtId="\d+"/,'numFmtId="49"'));}
  return `<c${attrs.replace(/ s="\d+"/,'')} s="${textStyles.get(id)}">`;
 });
 xml=xml.replace(/<c\b([^>]*\br="I(\d+)"[^>]*)>/g,(whole,attrs,row)=>{
  if(Number(row)<2)return whole;
  const id=Number(attrs.match(/ s="(\d+)"/)?.[1]||0);
  if(!moneyStyles.has(id)){moneyStyles.set(id,xfs.length);xfs.push(xfs[id].replace(/numFmtId="\d+"/,'numFmtId="4"'));}
  return `<c${attrs.replace(/ s="\d+"/,'')} s="${moneyStyles.get(id)}">`;
 });
 styles=styles.replace(xfBlock[0],`<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`);
 zip.file('xl/styles.xml',styles);
 const validation=`<dataValidations count="1"><dataValidation type="list" errorStyle="stop" allowBlank="1" showErrorMessage="1" showInputMessage="1" errorTitle="Choose an exact outcome" error="Use Recoverable or Non-recoverable, or leave blank." promptTitle="Amazon final outcome" prompt="Leave blank if the final response is pending." sqref="E2:E${Math.max(2,rows.length+1)}"><formula1>"Recoverable,Non-recoverable"</formula1></dataValidation></dataValidations>`;
 xml=xml.replace(/(<ignoredErrors|<pageMargins|<pageSetup|<headerFooter|<drawing|<extLst|<\/worksheet>)/,validation+'$1');
 zip.file('xl/worksheets/sheet1.xml',xml);
 return zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
}
