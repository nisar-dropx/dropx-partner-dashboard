export function assertOriginalChallanPdf(bytes: Uint8Array,mime:string) {
 if(!bytes.length || bytes.length>4*1024*1024) throw new Error("Choose a PDF up to 4 MB.");
 if(mime!=="application/pdf" || new TextDecoder().decode(bytes.subarray(0,5))!=="%PDF-") throw new Error("An original PDF is required. Evidence photos cannot be used as the challan PDF.");
}
export function challanAttachmentId(row:{official_pdf_file_id?:string|null;drive_file_id?:string|null}|null,original:boolean):string|null {
 return (original?row?.official_pdf_file_id:row?.drive_file_id)||null;
}
