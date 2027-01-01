import {activityDates,reminderPolicy,reminderText} from "./lsc-reminder.ts";
import chromium from "@sparticuz/chromium";
import puppeteer, {type Page, type CDPSession} from "puppeteer-core";
import {mkdtemp,readFile,rm,stat} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {maxFileBytes,readShipmentFile,reconcile,type Shipment} from "./lsc-evidence.ts";

import {confirmedHeader,finishCoverage,canRemind,lscHome as home,type Coverage,type Listing,type Target} from "./lsc-coverage.ts";
const origin=new URL(home).origin;
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function guard(page:Page) {
  if(new URL(page.url()).origin!==origin || /\/(ap\/signin|login|signin|challenge)/i.test(page.url()) ||
      await page.$('input[type=password],#ap_email,#captchacharacters')) throw Error("session-required");
}
async function list(page:Page) {
  await guard(page);
  return page.evaluate(()=>Array.from(document.querySelectorAll("tr")).flatMap(row=>{
    const [id,description,category,station,updated,status]=Array.from(row.cells,c=>c.innerText.trim());
    if(!/^\d{8}$/.test(id)||!status) return [];
    const link=row.cells[0].querySelector("a")?.getAttribute("href")||"";
    const path=link.match(/^(?:https:\/\/logistics\.amazon\.in)?\/supportcentral\/case\/([A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?)$/)?.[1];
    return [{ticket:id,station,updated,path,status:status.split("\n")[0].trim(),resolved:/^Resolved\b/i.test(status),
      payment:/^Payments$/i.test(category),loss:/\b(?:loss(?:es)?|(?:re[- ]?)?disputes?|recover(?:y|ies|able)?|NL|SLP|TIDs?)\b/i.test(description)}];
  }));
}

type Listed=Awaited<ReturnType<typeof list>>[number];
type Candidate=Listing & {path?:string;direct:boolean;target?:Target;status?:string};
export function scanQueue(inventory:Map<string,Listed>,targets:Map<string,Target>,
  lastRead:Map<string,number>,coverage:Coverage,now:number) {
  const queue:Candidate[]=[];
  const todayIst=Math.floor((now+330*60000)/86400000)*86400000;
  for(const item of inventory.values()){
    const target=targets.get(item.ticket);
    if(target){
      coverage.visible++;
      if(item.station!==target.tag || !item.payment ||
          (item.path && target.path && item.path.slice(0,15)!==target.path.slice(0,15))){
        coverage.failed++;
        if(item.station!==target.tag)coverage.unverifiedStations++;
        coverage.reason="check-listing";
        continue;
      }
    }else{
      if(!item.payment||!item.loss||!/^[A-Z0-9]{3,10}$/.test(item.station))continue;
      // LSC's list date may predate the latest comments. Never age out open
      // or tracked cases. Unknown dates stay in scope for inspection.
      const date=item.updated.replace(/\s+/g," ").trim();
      if(item.resolved && /^(?:\d{1,2} [a-z]+|[a-z]+ \d{1,2},) \d{4}$/i.test(date) &&
          Date.parse(date+" UTC")<todayIst-30*86400000)continue;
    }
    queue.push({...item,path:item.path||target?.path,direct:false,target});
  }
  // A denied direct link stops the reader. Visit visible active cases first.
  for(const target of targets.values())if(target.path&&!inventory.has(target.ticket))
    queue.push({ticket:target.ticket,station:target.tag,path:target.path,resolved:false,updated:"",direct:true,target});
  coverage.eligible=queue.length;
  if(!queue.length&&targets.size)coverage.reason??="no-tracked-cases-visible";
  coverage.missing=targets.size;
  const rank=(e:Candidate)=>e.direct?2:e.target?0:e.resolved?3:1;
  return queue.sort((a,b)=>rank(a)-rank(b)||(lastRead.get(a.ticket)||0)-(lastRead.get(b.ticket)||0));
}

export function checkWorkbook(entry:Candidate,shipments:Shipment[],targets:Map<string,Target>){
  const missing=entry.target?.expected.filter(x=>!shipments.some(s=>
    !s.hidden&&s.station===entry.target!.station&&s.month+":"+s.tid===x))||[];
  const mismatch=!!entry.target&&entry.target.station!==entry.station ||
    shipments.some(s=>s.station!==entry.station);
  const seen=new Set<string>();
  const conflicting=shipments.some(s=>{
    if(s.hidden||!s.month||seen.has(s.tid))return true;
    seen.add(s.tid);
    return Array.from(targets.values()).some(t=>t.ticket!==entry.ticket&&t.expected.includes(s.month+":"+s.tid));
  });
  return {missing:missing.length,mismatch,conflicting};
}
async function advance(page:Page,first:string){
  const next=await page.$('[aria-label^="Go to next page"]');
  if(!next)return "unknown";
  if(await next.evaluate(el=>el.matches(":disabled,[aria-disabled=true]")))return "end";
  await next.click();
  await page.waitForFunction(id=>{const t=document.querySelector("tr td");return t && t.textContent?.trim()!==id;},{timeout:10000},first);
  return "advanced";
}
async function openCase(page:Page,id:string,path?:string) {
  if(path){
    const response=await page.goto(home+"/case/"+path,{waitUntil:"domcontentloaded",timeout:16000});
    await guard(page);
    if(!response?.ok()||new URL(page.url()).pathname!=="/supportcentral/case/"+path)throw Error("case-unavailable");
  }else{
    // Some LSC accounts use buttons in place of hyperlinks. A return to the
    // list can reset to page 1, so advance from the actual page if necessary.
    const visited=new Set<string>();
    for(;;){
      const rows=await list(page);
      if(rows.some(r=>r.ticket===id))break;
      if(!rows.length||visited.has(rows[0].ticket)||visited.size>=40)throw Error("case-link");
      visited.add(rows[0].ticket);
      if(await advance(page,rows[0].ticket)!=="advanced")throw Error("case-link");
    }

  const clicked=await page.evaluate(ticket=>{
    const target=Array.from(document.querySelectorAll<HTMLElement>("tr td:first-child a,tr td:first-child button,tr td:first-child [role=button]"))
      .find(el=>el.innerText.trim()===ticket);
    target?.click();return !!target;
  },id);
  if(!clicked) throw Error("case-link");
  }
  await page.waitForFunction((ticket)=>document.body.innerText.includes("DROP-{"+ticket+"}") &&
    document.body.innerText.includes("Activities"),{timeout:12500},id);
  await guard(page);
  await page.evaluate(()=>Array.from(document.querySelectorAll<HTMLElement>("button,[role=button]"))
    .find(b=>b.innerText.trim()==="Expand all")?.click());
  await page.waitForFunction(()=>/\nActivities\s+Collapse all\s+(Amazon (?:response|commented|replied)|DSP (?:commented|response|replied|created)|Case (?:created|reopened|resolved|closed))\b/i.test(document.body.innerText),{timeout:7000});
  await guard(page);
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
async function remind(page:Page,ticket:string,body:string,reserve:(ticket:string)=>Promise<void>) {
  await guard(page);
  if(await page.evaluate(()=>document.body.innerText)!==body)return "changed";
  const field=await page.$('textarea[placeholder="Ask a question..."]');
  if(!field || !await field.evaluate(e=>!(e as HTMLTextAreaElement).value && !(e as HTMLTextAreaElement).disabled))return "no-composer";
  await field.type(reminderText);
  const oldHistory=body.split("Activities").pop();
  // Check before claiming, then re-read the same fields after the durable reservation.
  const submit=(id:string,value:string,history:string|undefined,click:boolean)=>{
    const box=document.querySelector<HTMLTextAreaElement>('textarea[placeholder="Ask a question..."]');
    const submits=Array.from(document.querySelectorAll("button")).filter(b=>b.innerText.trim()==="Submit"&&!b.disabled);
    if(document.body.innerText.split("Activities").pop()!==history||box?.value!==value||!document.body.innerText.includes("DROP-{"+id+"}")||submits.length!==1)return false;
    if(click)submits[0].click();
    return true;
  };
  if(!await page.evaluate(submit,ticket,reminderText,oldHistory,false))return "not-submitted";
  await reserve(ticket);
  const ok=await page.evaluate(submit,ticket,reminderText,oldHistory,true);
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
 targets:Map<string,Target>,lastRead:Map<string,number>,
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
    const inventory=new Map<string,Awaited<ReturnType<typeof list>>[number]>();
    let exhausted=false;
    for(let p=0;p<40 && Date.now()<deadline;p++){
      const rows=await list(page);
      if(!rows.length||inventory.has(rows[0].ticket)) throw Error("listing-changed");
      coverage.pages++;
      for(const entry of rows)inventory.set(entry.ticket,entry);
      coverage.listed=inventory.size;
      const result=await advance(page,rows[0].ticket);
      if(result!=="advanced"){
        exhausted=result==="end" || rows.length<10;
        break;
      }
    }
    const queue=scanQueue(inventory,targets,lastRead,coverage,Date.now());
    const detail=await browser.newPage();
    detail.setDefaultTimeout(12000);
    let resetList=true;
    for(const entry of queue){
        const stamp=entry.updated+"|"+entry.resolved;
        if(!entry.target&&entry.resolved && previous.get(entry.ticket)===stamp){coverage.cached++;continue;}
        if(Date.now()>=deadline||coverage.read>=45)break;
        coverage.stage=entry.direct?"tracked-case":"activities";
        const ticketPage=entry.path?detail:page;
        if(!entry.path && resetList){
          await page.goto(home,{waitUntil:"domcontentloaded",timeout:16000});
          await guard(page);
          await page.waitForSelector("tr td");
          resetList=false;
        }
        try{
          await openCase(ticketPage,entry.ticket,entry.path);
        }catch(err){
          await guard(ticketPage);
          coverage.failed++;
          if(err instanceof Error && err.message==="session-required")throw err;
          if(entry.direct || (err instanceof Error && err.message==="case-unavailable")){
            coverage.reason=err instanceof Error && err.message==="case-unavailable"?"case-unavailable":
              await ticketPage.evaluate(()=>/access denied|not authorized|not authorised|do not have (access|permission)|not found|not permitted/i.test(document.body.innerText)?"case-access":
                document.body.innerText.includes("Activities")?"check-activities":"case-not-displayed");
            break;
          }
          resetList=true;
          continue;
        }
        const body=await ticketPage.evaluate(()=>document.body.innerText);
        const header=confirmedHeader(body,{ticket:entry.ticket,tag:entry.station});
        if(!header){coverage.failed++;coverage.reason="check-case-header";resetList=true;continue;}
        const activity=body.split(/\nActivities\s*\n/).pop()||"";
        if(activity===body||!activity)throw Error("activity-section");
        const changed=!entry.direct && (header.resolved!==entry.resolved ||
          header.status.toLowerCase()!==entry.status?.toLowerCase());
        let reminder=header.resolved?"resolved":reminderPolicy(body,entry.ticket,Date.now(),attempts.get(entry.ticket)||0);
        const attachments=await ticketPage.$$('button[aria-label*="Download"],[role="button"][aria-label*="Download"],a[aria-label*="Download"]');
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
        await guard(ticketPage);
        const {missing,mismatch,conflicting}=checkWorkbook(entry,shipments,targets);
        if(mismatch)coverage.unverifiedStations++;
        coverage.pendingFiles+=missing;
        const invalid=!files || failed>0 || mismatch || conflicting || changed || missing>0;
        if(invalid)coverage.failed++;
        const parsed=reconcile(entry.station,shipments,activity,header.resolved && !invalid);
        if(entry.target&&!invalid)coverage.verified++;
        // A second case with a problem cannot disqualify this one. Only act
        // on the verified listing and its own complete, consistent workbook.
        if(reminder==="due" && (!canRemind(entry,coverage,invalid,parsed) || Date.now()>=deadline-20000))reminder="review-only";
        if(reminder==="due"){
          coverage.stage="reminder";
          reminder=await remind(ticketPage,entry.ticket,body,async ticket=>{
            if(attempts.has(ticket)&&Date.now()-attempts.get(ticket)!<72*3600000)throw Error("repeat");
            await reserve(ticket);
            attempts.set(ticket,Date.now());
          });
          if(reminder!=="verified")coverage.failed++;
        }
        if(coverage.diagnostic)parsed.flags.push("read-only-recheck");
        if(conflicting)parsed.flags.push("check-workbook");
        if(changed)parsed.flags.push("check-status");
        const dates=activityDates(reminder==="verified"?await ticketPage.evaluate(()=>document.body.innerText):body);
        await save(entry,{stamp,reminder,files,failed:invalid?failed||1:0,resolved:header.resolved,
          source:entry.direct?"case-link":"listing",missing,stationMismatch:mismatch,...dates,...parsed});
        coverage.read++;
        if(!entry.path){
          coverage.stage="return";
          await page.goBack({waitUntil:"domcontentloaded",timeout:16000});
          await guard(page);
          await page.waitForSelector("tr td");
        }
    }
    finishCoverage(coverage,exhausted);
  }catch(e){
    if(coverage.stage==="session" || (e instanceof Error && ["account-check","session-required"].includes(e.message))) throw Error("session-required");
    throw e;
  }finally{
    await browser.close().catch(()=>{});
    await rm(dir,{recursive:true,force:true});
  }
}
