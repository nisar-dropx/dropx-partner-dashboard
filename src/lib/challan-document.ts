import "server-only";
import { createChallanDocumentProof } from "./challan-document-proof";
/** Called only after OpsPulse company + recovery-scope checks. Fleet retains its private Drive reader. */
export async function downloadChallanDocument(company:string,challan:string,original=true) {
 const proof=createChallanDocumentProof(process.env.CHALLAN_DOCUMENT_BRIDGE_SECRET||"",company,challan);
 const response=await fetch(`https://fleet.dropxlogistics.com/api/fleet/challans/${encodeURIComponent(challan)}/evidence${original?"?original=1":""}`,{headers:{"x-dropx-challan-proof":proof},cache:"no-store",signal:AbortSignal.timeout(25000),redirect:"error"});
 if(!response.ok) throw new Error("Challan attachment could not be opened. Please retry.");
 return new Response(response.body,{headers:{"Content-Type":response.headers.get("content-type")||"application/pdf","Content-Disposition":response.headers.get("content-disposition")||"inline","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
}
