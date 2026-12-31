import {reminderPolicy,reminderText} from "./lsc-reminder";
import chromium from "@sparticuz/chromium";
import puppeteer, {type Page, type CDPSession} from "puppeteer-core";
import {mkdtemp,readFile,rm,stat} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {maxFileBytes,readShipmentFile,reconcile,type Shipment} from "./lsc-evidence";

const home="https://logistics.amazon.in/supportcentral";
const origin=new URL(home).origin;
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
export type Listing={ticket:string;station:string;updated:string;resolved:boolean};
type Coverage={pages:number;listed:number;read:number;files:number;failed:number;complete:boolean;stage:string};
export const initialCoverage=():Coverage=>({pages:0,listed:0,read:0,files:0,failed:0,complete:false,stage:"start"});

async function guard(page:Page) {
  if(new URL(page.url()).origin!==origin || /\/(ap\/signin|login|signin|challenge)/i.test(page.url()) ||
      await page.$('input[type=password],#ap_email,#captchacharacters')) throw Error("session-required");
}
async function list(page:Page) {
  await guard(page);
  return page.evaluate(()=>Array.from(document.querySelectorAll("tr")).flatMap(row=>{
    const [id,description,category,station,updated,status]=Array.from(row.cells,c=>c.innerText.trim());
    if(!/^\d{8}$/.test(id)||!status) return [];
    return [{ticket:id,station,updated,resolved:/^Resolved\b/i.test(status),
      payment:/^Payments$/i.test(category),loss:/loss|dispute|recover|NL\b|SLP\b/i.test(description)}];
  }));
}
async function openCase(page:Page,id:string) {
  const clicked=await page.evaluate(ticket=>{
    const target=Array.from(document.querySelectorAll<HTMLElement>("tr td:first-child a,tr td:first-child button,tr td:first-child [role=button]"))
      .find(el=>el.innerText.trim()===ticket);
    target?.click();return !!target;
  },id);
  if(!clicked) throw Error("case-link");
  await page.waitForFunction((ticket)=>document.body.innerText.includes("DROP-{"+ticket+"}") &&
    document.body.innerText.includes("Activities"),{timeout:12500},id);
  await guard(page);
  await page.evaluate(()=>Array.from(document.querySelectorAll<HTMLElement>("button,[role=button]"))
    .find(b=>b.innerText.trim()==="Expand all")?.click());
  await sleep(650);
}
async function workbook(cdp:CDPSession,dir:string,click:()=>Promise<void>){
  let guid="";
  let stopped=false;
  const pending=new Promise<string>((resolve,reject)=>{
    cdp.once("Browser.downloadWillBegin",ev=>{guid=ev.guid;});
    cdp.on("Browser.downloadProgress",ev=>{
      if (ev.guid!==guid || stopped) return;
      if(ev.receivedBytes>maxFileBytes||ev.totalBytes>maxFileBytes||ev.state==="canceled"){
        void cdp.send("Browser.cancelDownload",{guid}).catch(()=>{});
        reject(Error("file-limit"));
      } else if(ev.state==="completed") resolve(guid);
    });
  });
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const [id]=await Promise.all([Promise.race([pending,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(Error("download-timeout")),13000);
    })]),click()]);
    if(!/^[a-zA-Z0-9-]+$/.test(id)) throw Error("file-id");
    const path=join(dir,id);
    if ((await stat(path)).size>maxFileBytes) throw Error("file-size");
    return await readShipmentFile(await readFile(path));
  } finally {
    stopped=true;
    if(timer)clearTimeout(timer);
    cdp.removeAllListeners("Browser.downloadProgress");
    cdp.removeAllListeners("Browser.downloadWillBegin");
  }
}
async function remind(page:Page,ticket:string,body:string) {
  await guard(page);
  if(await page.evaluate(()=>document.body.innerText)!==body)return "changed";
  const field=await page.$('textarea[placeholder="Ask a question..."]');
  if(!field || !await field.evaluate(e=>!(e as HTMLTextAreaElement).value && !(e as HTMLTextAreaElement).disabled))return "no-composer";
  await field.type(reminderText);
  const oldHistory=body.split("Activities").pop();
  const ok=await page.evaluate((id,value,history)=>{
    const box=document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Ask a question..."]');
    const submits=Array.from(document.querySelectorAll("button")).filter(b=>b.innerText.trim()==="Submit"&&!b.disabled);
    if(document.body.innerText.split("Activities").pop()!==history||box?.value!==value||!document.body.innerText.includes("DROP-{"+id+"}")||submits.length!==1)return false;
    submits[0].click();
    return true;
  },ticket,reminderText,oldHistory);
  if(!ok)return "not-submitted";
  try{
    await page.waitForFunction((value,history)=>{
      const latest=document.body.innerText.split("Activities").pop()?.trim()||"";
      return latest!==history?.trim() && /^Collapse all\s+DSP commented/.test(latest) && latest.split("Question:")[1]?.trim().startsWith(value);
    },{timeout:15000},reminderText,oldHistory);
    return "verified";
  }catch{return "check-delivery";}
}

export async function scanLsc(cookie:string,coverage:Coverage,previous:Map<string,string>,attempts:Map<string,number>,
 reserve:(ticket:string)=>Promise<void>,
 save:(ticket:Listing,findings:Record<string,unknown>)=>Promise<void>) {
  coverage.stage="browser";
  const browser=await puppeteer.launch({executablePath:await chromium.executablePath(),args:chromium.args,
    headless:"shell",env:{HOME:tmpdir(),PATH:process.env.PATH,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH,
      FONTCONFIG_PATH:process.env.FONTCONFIG_PATH},timeout:25000});
  const dir=await mkdtemp(join(tmpdir(),"lsc-"));
  const deadline=Date.now()+210000;
  try{
    const page=await browser.newPage();
    const cdp=await browser.target().createCDPSession();
    await cdp.send("Browser.setDownloadBehavior",{behavior:"allowAndName",downloadPath:dir,eventsEnabled:true});
    coverage.stage="session";
    const cookies=cookie.split(";").flatMap(p=>{
      const i=p.indexOf("="),name=p.slice(0,i).trim();
      return i>0 && /^[a-z0-9_.-]+$/i.test(name)?[{url:origin+"/",name,value:p.slice(i+1).trim(),secure:true}]:[];
    });
    if(!cookies.length) throw Error("session-required");
    await page.setCookie(...cookies);
    // Never submit login forms. Stop this reader on the first authentication challenge.
    page.setDefaultTimeout(12000);
    await page.goto(home,{waitUntil:"domcontentloaded",timeout:30000});
    await guard(page);
    await page.waitForFunction(()=>document.querySelector("tr td") || document.querySelector("input[type=password]"),{timeout:19000});
    await guard(page);
    if(!await page.evaluate(()=>/DROP,\s*how can we help/i.test(document.body.innerText))) throw Error("account-check");
    await page.evaluate(()=>Array.from(document.querySelectorAll<HTMLElement>('[role="combobox"]'))
      .find(b=>b.innerText.includes("10 results"))?.click());
    await sleep(350);
    const bigger=await page.evaluate(()=>{
      const option=Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(b=>b.innerText.trim()==="50 results");
      option?.click();return !!option;
    });
    if(bigger)await sleep(1300);
    coverage.stage="listing";
    const seen=new Set<string>();
    let exhausted=false;
    for(let p=0;p<40 && Date.now()<deadline;p++){
      const rows=await list(page);
      if(!rows.length||seen.has(rows[0].ticket)) throw Error("listing-changed");
      coverage.pages++;coverage.listed+=rows.length;
      const ordered=[...rows].sort((a,b)=>Number(a.resolved)-Number(b.resolved));
      for(const entry of ordered){
        if(seen.has(entry.ticket)) continue;
        seen.add(entry.ticket);
        if(!entry.payment||!entry.loss||!/^[A-Z0-9]{3,10}$/.test(entry.station)) continue;
        const stamp=entry.updated+"|"+entry.resolved;
        if(entry.resolved && previous.get(entry.ticket)===stamp)continue;
        if(Date.now()>=deadline||coverage.read>=45) return;
        coverage.stage="activities";
        await openCase(page,entry.ticket);
        const body=await page.evaluate(()=>document.body.innerText);
        if(body.split("Delivery-station")[1]?.trim().split(/\s/)[0]!==entry.station)
          throw Error("station-check");
        const activity=body.split(/\nActivities\s*\n/).pop()||"";
        if(activity===body)throw Error("activity-section");
        let reminder=entry.resolved?"resolved":reminderPolicy(body,entry.ticket,Date.now(),attempts.get(entry.ticket)||0);
        if(reminder==="due" && Date.now()<deadline-20000){
          coverage.stage="reminder";
          if(attempts.has(entry.ticket) && Date.now()-attempts.get(entry.ticket)!<72*3600000)throw Error("repeat");
          await reserve(entry.ticket);
          attempts.set(entry.ticket,Date.now());
          reminder=await remind(page,entry.ticket,body);
          if(reminder==="check-delivery")coverage.failed++;
        }
        const attachments=await page.$$('button[aria-label*="Download"],[role="button"][aria-label*="Download"],a[aria-label*="Download"]');
        const shipments:Shipment[]=[];
        let files=0,failed=0;
        coverage.stage="workbooks";
        for(const el of attachments){
          const title=await el.evaluate(b=>b.getAttribute("aria-label")||"");
          if(!/\.xls[xmb]?\b/i.test(title))continue;
          if(!/\.xlsx\b/i.test(title)||files>=6||Date.now()>=deadline){failed++;continue;}
          try{
            const data=await workbook(cdp,dir,()=>el.click());
            files++;coverage.files++;shipments.push(...data);
          }catch{failed++;break;}
        }
        if(!files || failed) coverage.failed++;
        await guard(page);
        const parsed=reconcile(entry.station,shipments,activity,entry.resolved && files>0 && !failed);
        await save(entry,{stamp,reminder,files,failed,resolved:entry.resolved,...parsed});
        coverage.read++;
        coverage.stage="return";
        await page.goBack({waitUntil:"domcontentloaded",timeout:16000});
        await guard(page);
        await page.waitForFunction((ticket)=>Array.from(document.querySelectorAll("tr td:first-child")).some(td=>td.textContent?.trim()===ticket),{timeout:12000},entry.ticket);
      }
      coverage.stage="pagination";
      const next=await page.$('[aria-label^="Go to next page"]');
      if(!next || await next.evaluate(el=>el.matches(":disabled,[aria-disabled=true]"))){
        exhausted=!!next || rows.length<10;
        break;
      }
      await next.click();
      await page.waitForFunction(id=>{const t=document.querySelector("tr td");return t && t.textContent?.trim()!==id;},{timeout:10000},rows[0].ticket);
    }
    coverage.complete=exhausted && !coverage.failed;
    coverage.stage="finished";
  }catch(e){
    if(coverage.stage==="session" || (e instanceof Error && ["account-check","session-required"].includes(e.message))) throw Error("session-required");
    throw e;
  }finally{
    await browser.close().catch(()=>{});
    await rm(dir,{recursive:true,force:true});
  }
}
