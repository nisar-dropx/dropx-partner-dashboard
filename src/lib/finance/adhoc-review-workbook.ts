import type {AuditRow} from '../ops-pulse/adhoc-reconciliation';
export const decisions={'Retain DA pay':'none','Exclude full day':'full_day','Exclude rent/base only':'base_only'} as const;
export type ReviewItem={id:string;updated_at:string;effect:string;reason:string};
const columns=['Request ID','Work date','Station','Region','Cluster / AOM','DA name','ID used','Payment head','Deployment reason','Vehicle','Vendor / partner','Expense amount','Current DA treatment','Finance review','DA payout decision','Review reason','Record ID','Record version'];
export async function buildAdhocReviewWorkbook(rows:AuditRow[]){
 const XLSX=await import('xlsx');const book=XLSX.utils.book_new();
 const sheet=XLSX.utils.aoa_to_sheet([columns,...rows.map(r=>[r.request,r.date,r.station,r.region,r.cluster,r.da,r.providerId,r.head,r.reason,r.vehicle,r.vendor,r.amount,r.applied,r.review,'','',r.id,r.updatedAt])]);
 sheet['!autofilter']={ref:`A1:R${rows.length+1}`};sheet['!cols']=columns.map((_,i)=>({wch:i===15?60:26,hidden:i>=16}));
 XLSX.utils.book_append_sheet(book,sheet,'Payout review');
 XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([
 ['Instruction','Details'],['Scope',`${rows.length} matching requests, all pages. No bank account information included.`],
 ['Update','Fill DA payout decision using the dropdown and a reason (10–1000 characters). Blank decisions leave requests unchanged.'],
 ...Object.entries(decisions).map(([label,key])=>[label,key==='none'?'Remove this request’s DA-day exclusion. Other independently recorded absences or exclusions remain.':key==='full_day'?'Exclude the DA workday once this expense is paid/processed.':'Existing ODCD only: exclude rent/base, retain delivery variable pay.']),
 ['Limits','Upload up to 100 filled decisions. Keep Request ID, Record ID and Record version unchanged.'],
 ['Safety','Preview checks current station scope, record versions, mapping locks, payment processing and finalized payroll. Confirm applies the whole batch atomically.'],
 ['Bank / vendor payments','This changes the captured DA’s payout treatment only. It does not cancel an expense, reverse a bank payment, change vendor rent or reverse a separate cash recovery.'],
 ['History','Completed reviews leave the pending list and remain under Updated entries / All entries. Original performer, reason and payment records remain visible.']
 ]),'README');
 const {default:JSZip}=await import('jszip');const zip=await JSZip.loadAsync(XLSX.write(book,{type:'array',compression:true}));let xml=await zip.file('xl/worksheets/sheet1.xml')!.async('string');
 const validation=`<dataValidations count="1"><dataValidation type="list" errorStyle="stop" allowBlank="1" showErrorMessage="1" errorTitle="Choose payout treatment" error="Use a dropdown value or leave blank." sqref="O2:O${Math.max(2,rows.length+1)}"><formula1>"${Object.keys(decisions).join(',')}"</formula1></dataValidation></dataValidations>`;
 xml=xml.replace(/(<ignoredErrors|<pageMargins|<\/worksheet>)/,validation+'$1');zip.file('xl/worksheets/sheet1.xml',xml);return zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
}
export function parseAdhocReviewRows(rows:Record<string,unknown>[],current:AuditRow[]):ReviewItem[]{
 const byId=new Map(current.map(r=>[r.id,r]));const result:ReviewItem[]=[];const seen=new Set<string>();
 for(const [i,row] of rows.entries()){
  const decision=String(row['DA payout decision']??'').trim();if(!decision)continue;
  if(!Object.prototype.hasOwnProperty.call(decisions,decision))throw new Error(`Row ${i+2}: choose an exact payout decision from the dropdown.`);
  const id=String(row['Record ID']??'');const known=byId.get(id);const version=String(row['Record version']??'');const reason=String(row['Review reason']??'').trim();
  if(!known||known.request!==String(row['Request ID']??''))throw new Error(`Row ${i+2}: request not in the loaded period or access scope.`);
  if(!known.correctable)throw new Error(`${known.request}: no editable DA payout treatment.`);
  if(known.updatedAt!==version)throw new Error(`${known.request}: changed since download. Download again.`);
  if(seen.has(id))throw new Error(`${known.request}: duplicate decision.`);
  if(reason.length<10||reason.length>1000)throw new Error(`${known.request}: enter a reason of 10–1000 characters.`);
  seen.add(id);result.push({id,updated_at:version,effect:decisions[decision as keyof typeof decisions],reason});
 }
 if(!result.length||result.length>100)throw new Error('Fill 1–100 decisions. Blank decisions are ignored.');
 return result;
}
