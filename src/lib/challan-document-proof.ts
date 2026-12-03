import { createHmac, timingSafeEqual } from "node:crypto";
const audience="fleet-challan-document-v1";
export function createChallanDocumentProof(secret:string,company:string,challan:string,now=Date.now()) {
 if(secret.length<32) throw new Error("Challan document service is not configured.");
 const body=Buffer.from(JSON.stringify({aud:audience,company,challan,expires:Math.floor(now/1000)+60})).toString("base64url");
 return body+"."+createHmac("sha256",secret).update(body).digest("base64url");
}
export function verifyChallanDocumentProof(secret:string,proof:string,challan:string,now=Date.now()):{company:string}|null {
 try {
  if(secret.length<32 || proof.length>1000)return null;
  const [body,signature,extra]=proof.split(".");if(extra||!body||!signature)return null;
  const actual=Buffer.from(signature,"base64url"),expected=createHmac("sha256",secret).update(body).digest();
  if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return null;
  const p=JSON.parse(Buffer.from(body,"base64url").toString("utf8"));const current=Math.floor(now/1000);
  if(p.aud!==audience||p.challan!==challan||!Number.isInteger(p.expires)||p.expires<=current||p.expires>current+60||!/^[0-9a-f-]{36}$/i.test(p.company))return null;
  return {company:p.company};
 }catch{return null;}
}
