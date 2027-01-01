import assert from "node:assert/strict";
import {activityDates,reminderPolicy} from "../src/lib/ops-pulse/lsc-reminder.ts";
const head="Payments-Network Losses-DROP-{12121212}\nStatus\n\nIn progress\nCategory of support\nPayments\nType of support\nRecoveries/Network Losses\nDate opened\n15 December 2026\nDescription\nLoss bucket\nActivities\n\nCollapse all\n\n";
const ack="Amazon response\n\nDec 17, 2026\n\nWe have received your case and we are working on it.";
const test=(b,d="2026-12-31T11:30:00Z",p=0)=>reminderPolicy(b,"12121212",Date.parse(d),p);
assert.equal(test(head+ack),"due");
assert.equal(test(head+ack.replace("17","29")),"cooldown");
const reminder=head+"DSP commented\nDec 31, 2026\nQuestion:\nAny update?\n"+ack;
assert.equal(test(reminder,"2027-01-03T18:29:59Z"),"cooldown");
assert.equal(test(reminder,"2027-01-03T18:30:00Z"),"due");
assert.equal(test(head+ack,"2027-01-03T18:30:00Z",Date.parse("2027-01-02T12:00:00Z")),"cooldown");
for(const v of ["Pending DSP action","Resolved"])assert.equal(test(head.replace("In progress",v)+ack),"out-of-scope");
assert.equal(test(head.replace("12121212","22222222")+ack),"out-of-scope");
assert.equal(test(head+"Amazon response\nDec 17, 2026\nNon-recoverable"),"decision-review");
assert.equal(test(head+"Amazon response\nDec 17, 2026\nPlease provide CCTV"),"evidence-review");
assert.equal(test(head.replace("Collapse","Expand")+ack),"check-history");
assert.equal(test(head+ack.replace("Dec 17","Unknown")),"cooldown");

const activity=(label,date,msg)=>label+"\n"+date+"\n"+msg+"\n";
const history=[
  activity("DSP commented","27 December 2026","Question:\nAny update?"),
  activity("Amazon response","December 21, 2026","Under review."),
  activity("Amazon replied","23 Dec 2026","In progress."),
  activity("DSP created","Dec 15, 2026","Loss bucket"),
];
for(const list of [history,[...history].reverse()]){
  const body=(head+list.join("")).replace(/\n+/g,"\n\n");
  assert.deepEqual(activityDates(body),{lastAmazonOn:"2026-12-23",lastDropxOn:"2026-12-27"});
  assert.deepEqual(activityDates(list.join("")),activityDates(body));
  assert.equal(test(body,"2026-12-30T18:29:59Z"),"cooldown");
  assert.equal(test(body,"2026-12-30T18:30:00Z"),"due");
}
assert.deepEqual(activityDates(head+ack),{lastAmazonOn:"2026-12-17",lastDropxOn:null});
assert.deepEqual(activityDates(head+activity("Case created","Dec 15, 2026","Loss bucket")),
  {lastAmazonOn:null,lastDropxOn:null});
assert.deepEqual(activityDates(head+activity("Amazon response","29 February 2024","In progress.")),
  {lastAmazonOn:"2024-02-29",lastDropxOn:null});
for(const date of ["29 Feb 2026","31 April 2026","2026-12-17","17 Dec 2026 PST","Dec 17, 2026 extra","Dec 0, 2026"]){
  const bad=activity("Amazon replied",date,"Under review.");
  const body=head+history.join("")+bad;
  assert.deepEqual(activityDates(body),{lastAmazonOn:null,lastDropxOn:"2026-12-27"});
  assert.equal(test(body),"cooldown");
  assert.equal(test(head.replace("15 December 2026",date)+ack),"cooldown");
}
for (const label of ["Amazon Response","AMAZON COMMENTED","Amazon replied"]) {
  assert.equal(test(head+activity(label,"Dec 17, 2026","All shipments are recoverable.")),"decision-review");
  assert.equal(test(head+activity(label,"Dec 17, 2026","Please provide the CCTV.")+ack),"evidence-review");
  assert.equal(test(head+ack+"\n"+activity(label,"Dec 17, 2026","Please provide the CCTV.")),"evidence-review");
}
for (const label of ["DSP response","DSP replied","dsp COMMENTED","DSP created","Case created","Amazon commented"]) {
  const recent=activity(label,"30 December 2026","We are reviewing the matter.");
  assert.equal(test(head+ack+"\n"+recent),"cooldown");
  assert.equal(test(head+recent+ack),"cooldown");
}
for (const event of ["Case reopened","CASE RESOLVED","Case closed"]) {
  assert.equal(test(head+activity(event,"Dec 20, 2026","")+ack),"decision-review");
}
for (const message of ["Please raise a new ticket for these TIDs.","Raise a separate LSC case.","Please raise a separate for the TID.","COM approval needed for this.","Re-open this claim."]) {
  assert.equal(test(head+activity("Amazon response","Dec 21, 2026",message)+ack),"decision-review");
}
for (const message of ["We will share an update once our review is complete.","We will provide an update shortly.",
  "We have documented it as case number 12121212. Your claim is non-recoverable according to the station."]) {
  assert.equal(test(head+activity("Amazon response","Dec 21, 2026",message)+ack),"due");
}
for (const message of ["The footage link is inaccessible.","Additional information required.","We need CCTV.",
  "Please share the product images.","We have received your case and we are working on it. Please provide evidence."]) {
  assert.equal(test(head+activity("Amazon response","Dec 21, 2026",message)+ack),"evidence-review");
}
const ask=activity("Amazon response","Dec 17, 2026","Please provide CCTV.");
const submitted="CCTV footage uploaded at https://example.org/video?id=abc";
for (const [date,msg,expected] of [
  ["Dec 17, 2026",submitted,"evidence-review"],
  ["Dec 18, 2026","Please review this case.","evidence-review"],
  ["Dec 18, 2026","CCTV not uploaded at https://example.org/video","evidence-review"],
  ["Dec 18, 2026",submitted,"due"],
  ["Dec 30, 2026",submitted,"cooldown"],
])assert.equal(test(head+activity("DSP replied",date,msg)+ask+ack),expected);
assert.equal(test(head.replace("Loss bucket","SLP case").replace("Recoveries/Network Losses","Recoveries/Security and Loss Prevention")+ack),"due");
assert.equal(test((head+ack).replaceAll("\n","\r\n")),"due");
for (const date of ["Feb 29, 2026","Apr 31, 2026","Dec 0, 2026","Marchx 1, 2026","Dec 11, 2027"]) {
  assert.equal(test(head+activity("DSP commented",date,"Any update?")+ack),"cooldown");
}
assert.equal(test(head+activity("Amazon commented","Dec 21, 2026","")+ack),"check-history");
console.log("PASS: three-day IST guard, mixed activity labels, stated outcomes, refile requests, evidence holds and date handling");
