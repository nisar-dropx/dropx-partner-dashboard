export const reminderText = "Hi Team, please share the status and expected resolution date for the pending TIDs in this case. Please include the specific reason for each recoverable decision and let us know if any further evidence is needed. Thank you.";

// Parse the entire date line. Date.parse alone silently rolls invalid dates into the next month.
function dayStamp(raw: string) {
  const parts = /^(?:([a-z]+) +(\d{1,2}),|(\d{1,2}) +([a-z]+)) +(\d{4})$/i.exec(raw.trim());
  if (!parts) return NaN;
  const name = (parts[1] || parts[4]).toLowerCase();
  const month = ["january","february","march","april","may","june","july","august","september","october","november","december"]
    .findIndex(m => m === name || m.slice(0,3) === name || (m === "september" && name === "sept"));
  const day = Number(parts[2] || parts[3]), year = Number(parts[5]);
  const stamp = Date.UTC(year, month, day);
  if (month < 0 || year < 2000 || new Date(stamp).getUTCMonth() !== month) return NaN;
  return stamp;
}

// LSC displays dates without times. Wait until even the end of the displayed IST day
// is 72 hours old. Include DropX's own messages to avoid duplicate follow-ups.
const dayEndOffset = (24*60-330)*60000;
const event = /^[ \t]*(Amazon response|Amazon commented|Amazon replied|DSP commented|DSP response|DSP replied|DSP created|Case created|Case reopened|Case resolved|Case closed)[ \t]*$/gmi;
export const filingRequest = /\b(?:separate|new|fresh|another|different)\s+(?:LSC\s+)?(?:case|ticket|TT)\b|\braise\s+(?:a\s+)?separate\s+for\b|\bre[- ]?open\b|\b(?:COM|CRM)\s+approval\b/i;
const verdict = /\b(?:non[- ]?)?recoverable\b|\breversal(?:s)?\b|\b(?:validated|approved|rejected|resolved|case closed|final decision|investigation outcomes?)\b/i;
const proof = /\b(?:cctv|footage|proof|evidence|video|photos?|documents?|images?|attachments?|recordings?|links?|details|information|clarification)\b/i;

export function activityBlocks(text:string) {
  const parts=text.replace(/\r\n?/g,"\n").replace(/\u00a0/g," ").trim().split(event);
  const events=[];
  for(let i=1;i<parts.length;i+=2) {
    const [rawDate,...lines]=parts[i+1].trim().split("\n");
    const stamp=dayStamp(rawDate);
    events.push({label:parts[i].toLowerCase(),stamp,day:Number.isFinite(stamp)?new Date(stamp).toISOString().slice(0,10):null,
      message:lines.join("\n").trim()});
  }
  return {prefix:parts[0].trim(),events};
}

export function activityDates(body:string) {
  const sections=body.replace(/\r\n?/g,"\n").split(/\nActivities\s*\n/);
  const result:{lastAmazonOn:string|null;lastDropxOn:string|null}={lastAmazonOn:null,lastDropxOn:null};
  if(sections.length>2)return result;
  // A malformed date makes the most recent day for that party uncertain.
  const invalid=new Set<string>();
  for(const {label,day} of activityBlocks(sections.at(-1) || "").events) {
    const key=label.startsWith("amazon ")?"lastAmazonOn":label.startsWith("dsp ")?"lastDropxOn":null;
    if(!key)continue;
    if(!day)invalid.add(key);
    result[key]=invalid.has(key)?null:day && day>(result[key]||"")?day:result[key];
  }
  return result;
}

export function wantsEvidence(message: string) {
  // This standard receipt describes a possible future request. Strip only the
  // exact sentence so an actual request appended to it still blocks a chaser.
  message = message.replace(/\bFor any further details required,? a case manager will contact you\.?/ig, " ");
  // A promise from Amazon to share an update is not a request to the DSP.
  const request = /\b(?:please|kindly|can you|could you|request you to|you (?:must|need to)|we (?:need|require)|awaiting your)\b.{0,90}\b(?:provide|share|send|submit|upload|attach|confirm|resubmit|furnish|clarify)\b/i;
  return request.test(message) ||
    (proof.test(message) && /\b(?:required|needed|missing|unavailable|insufficient|inaccessible|not (?:available|accessible|provided|received)|please|kindly|awaiting|we (?:need|require)|from your (?:side|end))\b/i.test(message)) ||
    /(?:^|[.!?]\s+)(?:provide|share|send|submit|upload|attach|resubmit)\b/i.test(message);
}

export function reminderPolicy(body:string,ticket:string,now:number,priorAttempt:number) {
  const section=body.replace(/\r\n?/g,"\n").replace(/\u00a0/g," ").split(/\nActivities\s*\n/);
  const head=section[0].split(/\nDescription\s*\n/);
  if(section.length!==2 || head.length!==2 || !/^\d{8}$/.test(ticket) ||
    !head[0].includes("DROP-{"+ticket+"}") ||
    !/Status\s+(In progress|Open)\s+Category of support\s+Payments\s+Type of support\s+Recoveries\/(Network Losses|Security and Loss Prevention)\s+Date opened/i.test(head[0]) ||
    !/loss bucket|network losses|re-?dispute|\bSLP\b/i.test(head[1]))return "out-of-scope";
  const opened=head[0].match(/Date opened\s+([^\n]+)/i)?.[1]?.trim()||"";
  const {events,prefix}=activityBlocks(section[1]);
  if(!events.length || !/^Collapse all$/i.test(prefix))return "check-history";
  let last=Math.max(dayStamp(opened)+dayEndOffset,priorAttempt);
  let requested=0, supplied=0;
  for(const {label,stamp,message:raw} of events){
    const date=stamp+dayEndOffset;
    last=Math.max(last,date);
    const message=raw.replace(/\s+/g," ");
    if (/^case (?:closed|resolved|reopened)$/.test(label)) return "decision-review";
    if (label.startsWith("dsp ")) {
      // A routine chaser or a same-day comment cannot prove a request was answered.
      if (proof.test(message) && /\b(?:shared|uploaded|provided|submitted|attached)\b/i.test(message) &&
          /https:\/\//i.test(message) && !/\b(?:not|unable|cannot|missing|unavailable)\b|\?/i.test(message.replace(/https:\/\/\S+/ig,"")))
        supplied=Math.max(supplied,date);
      continue;
    }
    if (!label.startsWith("amazon ")) continue;
    if (!message) return "check-history";
    // A receipt may quote the original submission including its proposed outcome.
    if (/documented it as case number/i.test(message)) continue;
    if (verdict.test(message) || filingRequest.test(message)) return "decision-review";
    if (wantsEvidence(message)) requested=Math.max(requested,date);
  }
  if(!Number.isFinite(now) || !Number.isFinite(last) || now-last<72*3600000)return "cooldown";
  if(requested && supplied<=requested)return "evidence-review";
  return "due";
}
