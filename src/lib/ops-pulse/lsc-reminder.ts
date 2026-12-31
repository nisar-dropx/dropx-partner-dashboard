export const reminderText = "Hi NL Team, please share the status and expected resolution date for the pending TIDs in this case. Please include the specific reason for each recoverable decision and let us know if any further evidence is needed. Thank you.";

// LSC displays dates without times. Wait until even the end of the displayed IST day
// is 72 hours old. Include DropX's own messages to avoid duplicate follow-ups.
function dayEndIst(raw:string){
  if(!/^(?:[A-Z][a-z]{2,8} \d{1,2}, \d{4}|\d{1,2} [A-Z][a-z]{2,8} \d{4})$/.test(raw))return NaN;
  return Date.parse(raw+" UTC") + (24*60-330)*60000;
}
export function reminderPolicy(body:string,ticket:string,now:number,priorAttempt:number) {
  const section=body.split(/\nActivities\s*\n/);
  const head=section[0].split(/\nDescription\s*\n/);
  if(section.length!==2 || head.length!==2 || !/^\d{8}$/.test(ticket) ||
    !head[0].includes("DROP-{"+ticket+"}") ||
    !/Status\s+(In progress|Open)\s+Category of support\s+Payments\s+Type of support\s+Recoveries\/(Network Losses|Security and Loss Prevention)\s+Date opened/.test(head[0]) ||
    !/loss bucket|network losses|re-?dispute/i.test(head[1]))return "out-of-scope";
  const log=section[1].trim();
  if(!/^Collapse all/.test(log))return "check-history";
  const opened=head[0].match(/Date opened\s+([^\n]+)/)?.[1]?.trim()||"";
  const blocks=log.split(/^\s*(Amazon response|DSP commented)\s*$/gmi);
  if(blocks.length<3 || !/^Collapse all\s*$/.test(blocks[0]))return "check-history";
  let last=Math.max(dayEndIst(opened),priorAttempt);
  let amazon="";
  let latestAmazon=0;
  for(let i=1;i<blocks.length;i+=2){
    const block=blocks[i+1].trim(),date=dayEndIst(block.split("\n")[0].trim());
    last=Math.max(last,date);
    if(blocks[i]==="Amazon response"){
      if(date>=latestAmazon){amazon=block;latestAmazon=date;}
      // The automatic receipt quotes the original claim, not an outcome.
      if(!/documented it as case number/i.test(block) &&
         /recoverable|reversals?|validated|case closed|approved|rejected|resolved|final decision|investigation outcomes/i.test(block))return "decision-review";
    }
  }
  if(!Number.isFinite(last) || now-last<72*3600000)return "cooldown";
  if(/(?:provide|share|require|submit|attach|separate case|additional information)/i.test(amazon) &&
      !/we have received your case and we are working on it|documented it as case number/i.test(amazon))return "evidence-review";
  return "due";
}
