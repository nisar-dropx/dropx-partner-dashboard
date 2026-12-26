import { deliverRoomReminder, isWarRoom, recordPriorityPost, RoomBusy, type Room } from "./lm-room-spacing";
import {ageingBucketLabel,ageingReportTable,ageingReportCellStyle} from './lm-ageing-report';
import {dsrColumns,dsrGrandTotal,dsrReportRow,dsrReportNote} from './lm-dsr-summary';
import {deliverDispatchOutputs} from './lm-dispatch-delivery';
import {quietScrub} from './lm-scrub-quiet';
import {highValueOutputs} from "./lm-high-value-output";
import {dsrPaceTarget,liveDsrStyle,type DsrPacePoint} from "./lm-dsr-pace";
import {randomUUID} from 'node:crypto';
import {queueLoadFlashStations} from '@/lib/ops-pulse/edd-worker';
import {dispatchSlotDue,dispatchSlotUpcoming} from './lm-dispatch-window';
import {CRETURN_COLUMNS,cReturnTotal,performanceTitle,requireReportFreshness} from './lm-live-report';
import "server-only";
import { CodRuntime } from "./lm-cod-runtime";
import { codWorkflowOutputs, acknowledgeCodOutput, type CodAck } from "./lm-cod-workflow-output";
import { summaryReportSvg, tableReportSvg, reportPngBase64, type CellStyle } from "./lm-report-image";
import { workbookBuffer } from "@/lib/report-workbook";
import { boardTidSheetRows } from "@/lib/ops-pulse/station-board-tids";
import { dsrHeatColor, dsrPctTextColor, pickupPctColor, pickupPctTextColor } from "@/lib/ops-pulse/station-board";
import { compareDispatchRows, dispatchReports, type EodSection, type ReportKey } from "./lm-dispatch-config";
import { istDay, loadAgeingDigest, loadDispatchReport, loadEodDigest, loadTodayEddSnapshot, type AgeingDigest, type EodDigest, type TodayEddSnapshot } from "./lm-dispatch-data";
import { filterDispatchSourceRows } from "./lm-source-scope";
import { resolveHighValueEscalationNumbers, resolveBankReminderMentions, resolveRouteMentionNumbers, resolveTeamLeaderMentionNumbers, type MentionManagerPolicy } from "./lm-dispatch-mentions";
import { bankMentionNumbers, bankReminderText } from "./lm-bank-message";
import { eodDsrMentionStations } from "./lm-eod-caption";
import { EOD_DOT_PERCENTAGE_COLUMNS, EOD_DOT_VISIBLE_COLUMNS, eodDotTotalRow } from "./lm-eod-dot";
import { reportBotDb, type ReportBotSettings } from "./settings";
import { workerRequest } from "./worker-client";
import { dispatchCaption } from "./lm-dispatch-wording";

type Group = { wa_group_id: string; group_name:string|null; location_id: string|null; company_id: string; workspace: string; is_enabled: boolean; bot_in_group: boolean; mode: string };
type Route = {
  id: string; high_value_min_days?:number; high_value_escalation_time?:string; high_value_escalation_roles?:string[]; dsr_pace?:DsrPacePoint[]; high_value_summary?:boolean; high_value_threshold?:number; group_id:string; cod_workflow?:boolean; cod_shortfalls_since?:string; cod_shortfall_lead_minutes?:number; cod_route_service_url?:string|null; cod_reconciliation_allowance_minutes?:number; report: ReportKey; times: string[]; format: string; formats?: string[]; pending_only: boolean;
  mentions: string[]; question: string; updated_at: string; location_id: string|null; group: Group;
  scope_type?: "station"|"region"; source_location_ids?: string[]; source_region_codes?: string[]; source_rule?: string;
  source_model_codes?: string[];
  eod_sections?: EodSection[];
  mention_manager_policy?: MentionManagerPolicy; mention_designation_codes?:string[]; mention_present_designation_codes?: string[]; mention_latest_shift_designation_codes?:string[];
};
type SourceStation = { id:string; station_code:string; station_name:string|null; region:string|null; state:string|null; report_code?:string };
type SourceStationRow = SourceStation & { is_ho:boolean|null; hide_from_location_list:boolean|null; location_models:{code:string|null}|Array<{code:string|null}>|null };
type SendOutput = { key:string; body:Record<string,unknown>; codAck?:CodAck; urgent?:boolean; liveAsOf?:string };
type DispatchSnapshot = { rows: [string, string | number][]; asOf: string };

function snapshotRowsFromEdd(value: TodayEddSnapshot): [string, string | number][] {
  return value.stations.map(station => [`${station.stationCode} · Today EDD pending`, station.count]);
}

const projection = "*,group:report_bot_groups!inner(wa_group_id,group_name,location_id,company_id,workspace,is_enabled,bot_in_group,mode)";
const linked = (group: Group, company: string) => group && group.company_id === company && group.workspace === "last_mile" && group.mode === "live" && group.is_enabled && group.bot_in_group;
const asIst = (value:string) => new Date(value).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})+" IST";

async function photo(title: string, rows: [string,string|number][], rowStyle?: (label:string,value:string|number)=>CellStyle) {
  return reportPngBase64(await summaryReportSvg(title, rows, rowStyle));
}

type PercentageTone = "performance"|"pickup";

function percentageStyle(value:string|number,tone:PercentageTone) {
  const percentage=Number.parseFloat(String(value));
  if(!Number.isFinite(percentage)) return null;
  return tone === "pickup"
    ? {background:pickupPctColor(percentage),color:pickupPctTextColor(percentage)}
    : {background:dsrHeatColor(percentage),color:dsrPctTextColor(percentage)};
}

async function tablePhoto(title:string, columns:string[], rows:Array<Array<string|number>>, percentageColumn:string|readonly string[], tone:PercentageTone) {
  return reportPngBase64(await tableReportSvg(title, columns, rows, percentageColumn, value => percentageStyle(value, tone),0,true));
}

const positive = {background:"#fee2e2",color:"#991b1b"};
const caution = {background:"#fef3c7",color:"#92400e"};
const clear = {background:"#dcfce7",color:"#166534"};
const info = {background:"#dbeafe",color:"#1e40af"};

function numeric(value:string|number) {
  if (typeof value === "number") return value;
  const parsed = Number(String(value).replace(/[^0-9.-]/g,""));
  return Number.isFinite(parsed) ? parsed : null;
}

/** Keep every scheduled report readable at WhatsApp size and make action/clear states obvious. */
function reportValueStyle(report:ReportKey,label:string,value:string|number):CellStyle {
  const lowerLabel=label.toLowerCase(), lowerValue=String(value).trim().toLowerCase();
  if (lowerLabel.includes("dsr") && lowerValue.includes("%")) return percentageStyle(value,"performance");
  if (lowerLabel.includes("pickup") && lowerValue.includes("%")) return percentageStyle(value,"pickup");
  if (/valid|uploaded|complete|matched|clear|yes|done/.test(lowerValue) && !/not valid|not uploaded|incomplete|no/.test(lowerValue)) return clear;
  if (/pending|missing|failed|rejected|overdue|not valid|unavailable/.test(lowerValue)) return positive;
  const amount=numeric(value);
  if (amount === null) return info;
  if (report === "scrub") return amount > 0 ? clear : positive;
  if (["dsr","creturn"].includes(report) && /total|delivered|picked up/.test(lowerLabel)) return info;
  if (["edd","station","ageing","zero","oor","cod","recon","deposit","bank","slip"].includes(report)) return amount > 0 ? positive : clear;
  return amount > 0 ? caution : clear;
}

function splitText(lines:string[], limit=3900) {
  const chunks:string[] = [];
  let current = "";
  for (const line of lines) {
    const next = current ? `${current}\n${line}` : line;
    if (next.length > limit && current) { chunks.push(current); current = line; }
    else current = next.slice(0,limit);
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function routeSources(route:Route, company:string):Promise<SourceStation[]> {
  const db = reportBotDb();
  const scopeType = route.scope_type || "station";
  if (route.report === "eod" && scopeType === "region" && !route.source_model_codes?.length) throw new Error("Choose source models for this regional Final EOD schedule in Last Mile Report Bot master");
  const legacy = route.location_id ? [route.location_id] : [];
  const ids = route.source_location_ids?.length ? route.source_location_ids : legacy;
  let query = db.from("stations").select("id,station_code,station_name,region,state,is_ho,hide_from_location_list,location_models(code)").eq("company_id",company).eq("is_active",true);
  if (scopeType === "region") {
    const regions = (route.source_region_codes || []).filter(Boolean);
    if (!regions.length) throw new Error("No source regions configured");
    query = query.in("region",regions);
  } else {
    if (!ids.length) throw new Error("No source stations configured");
    query = query.in("id",ids);
  }
  const result = await query.order("station_code");
  if (result.error) throw new Error(result.error.message);
  const stations = filterDispatchSourceRows((result.data || []) as SourceStationRow[],route.source_model_codes)
    .map(({is_ho: _isHo,hide_from_location_list: _hidden,location_models: _models,...row})=>row);
  if (!stations.length) throw new Error("Configured source has no active stations");
  if (scopeType === "station" && stations.length !== ids.length) throw new Error("One or more configured source stations are inactive or unavailable");
  if (["cod","recon","deposit","bank","slip"].includes(route.report)) {
    const mapped = await db.from("cod_station_settings")
      .select("location_id,portal_station_code")
      .eq("company_id",company)
      .eq("is_active",true)
      .in("location_id",stations.map(row=>row.id));
    if (mapped.error) throw new Error("COD station mapping unavailable");
    const portalCodes = new Map((mapped.data || []).map(row=>[row.location_id,String(row.portal_station_code || "").trim().toUpperCase()]));
    stations.forEach(row=>{ row.report_code = portalCodes.get(row.id) || row.station_code; });
  }
  return stations;
}

function eddOutputs(route:Route, snapshot:TodayEddSnapshot, sources:SourceStation[], header:string, caption:string, day:string, mentionNumbers:string[]):Promise<SendOutput[]> {
  const labels = new Map(sources.map(row=>[row.station_code,row.station_name ? `${row.station_code} · ${row.station_name}` : row.station_code]));
  const active = snapshot.stations.filter(row=>row.count>0);
  const coverage = snapshot.unverifiedStations.length ? `Coverage pending: ${snapshot.unverifiedStations.join(", ")}` : "";
  const formats = route.formats?.length ? route.formats : [route.format === "table" ? "text" : route.format];
  const outputs:SendOutput[] = [];
  const mentions = mentionNumbers.map(number=>number+"@s.whatsapp.net");
  if (formats.includes("text")) {
    const lines = [header,coverage,...active.flatMap(station=>[`${labels.get(station.stationCode) || station.stationCode}: ${station.count}`, ...station.trackingIds.map(row=>row.trackingId)]),caption].filter(Boolean);
    splitText(lines).forEach((text,index)=>outputs.push({key:`text_${String(index+1).padStart(3,"0")}`,body:{text,...(index===0&&mentions.length?{mentions}:{})}}));
  }
  const pendingRows:[string,string|number][] = active.map(station=>[labels.get(station.stationCode) || station.stationCode,station.count]);
  const tasks:Promise<void>[] = [];
  if (formats.includes("photo")) tasks.push(photo(header,pendingRows,(_label,value)=>numeric(value)!>0?positive:clear).then(image_base64=>{outputs.push({key:"photo",body:{image_base64,mime:"image/png",caption:[caption,coverage].filter(Boolean).join("\n"),...(mentions.length?{mentions}:{})}});}));
  if (formats.includes("excel")) {
    const summary = active.map(station=>({Station:station.stationCode,"Station name":sources.find(row=>row.station_code===station.stationCode)?.station_name || "",Region:sources.find(row=>row.station_code===station.stationCode)?.region || "","Today EDD pending":station.count,"Source verified":"Yes","As of (IST)":asIst(station.asOf)}));
    const tids = active.flatMap(station=>boardTidSheetRows(station.trackingIds));
    const buffer = workbookBuffer([{name:"Station summary",rows:summary},{name:"Tracking IDs",rows:tids}]);
    const scope = route.scope_type === "region" ? (route.source_region_codes || []).join("-") : active.map(row=>row.stationCode).join("-");
    outputs.push({key:"excel",body:{document_base64:buffer.toString("base64"),mime:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",filename:`EDD_${scope.replace(/[^A-Za-z0-9_-]/g,"_")}_${day}.xlsx`,caption:header,...(mentions.length?{mentions}:{})}});
  }
  return Promise.all(tasks).then(()=>outputs.sort((a,b)=>a.key.localeCompare(b.key)));
}

function sumNumeric<T extends Record<string,string|number>>(rows:T[],key:string) {
  return rows.reduce((sum,row)=>sum+(typeof row[key]==="number" ? Number(row[key]) : 0),0);
}

async function eodOutputs(route:Route,digest:EodDigest,region:string,day:string,recognitionNumbers:string[],focusNumbers:string[],staticNumbers:string[]):Promise<SendOutput[]> {
  const dsrTotal=sumNumeric(digest.dsr,"Assigned"),dsrDelivered=sumNumeric(digest.dsr,"Delivered");
  const dsr=[...digest.dsr,dsrGrandTotal(digest.dsr)].map(dsrReportRow);
  const dot=[...digest.dot,eodDotTotalRow(digest.dot)];
  const creturn=[...digest.creturn,cReturnTotal(digest.creturn)];
  const dsrTitle=performanceTitle('dsr',day)+(digest.dsr.some(row=>row['Source retries']>0)?' · Provisional':'');
  const dsrCaption=[`*${dsrTitle}*`,dsrReportNote(digest.dsr),[...new Set([...staticNumbers,...recognitionNumbers,...focusNumbers])].map(n=>'@'+n).join(' ')].filter(Boolean).join('\n');
  const dsrMentionNumbers=[...new Set([...staticNumbers,...recognitionNumbers,...focusNumbers])];
  const dsrMentions=dsrMentionNumbers.map(number=>number+"@s.whatsapp.net");
  const configuredSections=new Set<EodSection>(route.eod_sections?.length ? route.eod_sections : ["dsr","dot","creturn"]);
  const tables=[
    {key:"01_dsr",title:dsrTitle,rows:dsr,columns:dsrColumns(digest.dsr),percentage:"DSR %",tone:"performance" as const,caption:dsrCaption,mentions:dsrMentions},
    {key:"02_dot",title:performanceTitle('dot',day),rows:dot,columns:[...EOD_DOT_VISIBLE_COLUMNS],percentage:[...EOD_DOT_PERCENTAGE_COLUMNS],tone:"performance" as const,caption:`*${performanceTitle('dot',day)}*`,mentions:[]},
    {key:"03_creturn",title:performanceTitle('creturn',day),rows:creturn,columns:CRETURN_COLUMNS.filter(column=>column!=='Other'||creturn.some(row=>row.Other>0)),percentage:"Pickup %",tone:"pickup" as const,caption:`*${performanceTitle('creturn',day)}*`,mentions:[]},
  ].filter(table=>configuredSections.has(table.key.split("_")[1] as EodSection));
  const outputs:SendOutput[]=[];
  const formats=route.formats?.length?route.formats:[route.format];
  if(formats.includes("photo")) for(const table of tables) {
    const configuredColumns=(table as {columns?:string[]}).columns;
    const columns:string[]=configuredColumns?.length ? configuredColumns : Object.keys(table.rows[0]||{});
    const values=table.rows.map(row=>columns.map(column=>(row as Record<string,string|number>)[column]??0));
    outputs.push({key:`photo_${table.key}`,body:{image_base64:await tablePhoto(table.title,columns,values,table.percentage,table.tone),mime:"image/png",caption:table.caption,...(table.mentions.length?{mentions:table.mentions}:{})}});
  }
  if(formats.includes("excel")) {
    const sheets=[
      {section:"dsr" as const,name:"Final DSR",rows:dsr},
      {section:"dot" as const,name:"Final DOT",rows:dot},
      {section:"creturn" as const,name:"Final C-Return",rows:creturn},
    ].filter(sheet=>configuredSections.has(sheet.section)).map(({name,rows})=>({name,rows}));
    const buffer=workbookBuffer(sheets);
    outputs.push({key:"excel",body:{document_base64:buffer.toString("base64"),mime:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",filename:`Final_EOD_${region.replace(/[^A-Za-z0-9_-]/g,"_")}_${day}.xlsx`}});
  }
  return outputs.sort((a,b)=>a.key.localeCompare(b.key));
}

/** Regional live views use the same verified board snapshot as EOD, but keep
 * one report per message and one station per row. Destinations, source scope
 * and times remain entirely route configuration. */
export async function livePerformanceOutputs(route:Route,digest:EodDigest,scopeLabel:string,day:string,slot:string):Promise<{outputs:SendOutput[];snapshot:DispatchSnapshot}> {
  const dateLabel=new Date(`${day}T00:00:00+05:30`).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Kolkata"});
  const stamp=asIst(digest.asOf);
  const partial=digest.missingStations.length>0;
  const formats=(route.formats?.length?route.formats:[route.format]).filter(format=>!partial||format!=="excel");
  const outputs:SendOutput[]=[];
  let tableRows:Array<Record<string,string|number>>, columns:string[], percentage:string, tone:PercentageTone, title:string;
  if(route.report==="dsr") {
    const total=sumNumeric(digest.dsr,"Assigned"), delivered=sumNumeric(digest.dsr,"Delivered");
    const inventoryRows=digest.dsr.map(row=>({
      Station:row.Station,
      "EDD at station":digest.stationInventory[row.Station]?.eddAtStation??"—",
      "Physical at station":digest.stationInventory[row.Station]?.physicalAtStation??"—",
      ...Object.fromEntries(Object.entries(dsrReportRow(row)).filter(([key])=>key!=="Station")),
    }));
    const inventoryValues=Object.values(digest.stationInventory);
    const eddAvailable=inventoryValues.every(row=>row.eddAtStation!==null),physicalAvailable=inventoryValues.every(row=>row.physicalAtStation!==null);
    tableRows=[...inventoryRows,{...dsrReportRow(dsrGrandTotal(digest.dsr)),"EDD at station":eddAvailable?inventoryValues.reduce((sum,row)=>sum+Number(row.eddAtStation||0),0):"—","Physical at station":physicalAvailable?inventoryValues.reduce((sum,row)=>sum+Number(row.physicalAtStation||0),0):"—"}];
    columns=["Station","EDD at station","Physical at station",...dsrColumns(digest.dsr).filter(key=>key!=="Station")];
    percentage="DSR %"; tone="performance"; title=performanceTitle('dsr',day,digest.asOf,slot)+(digest.dsr.some(row=>row['Source retries']>0)?' · Provisional':'');
  } else {
    tableRows=[...digest.creturn,cReturnTotal(digest.creturn)];
    columns=CRETURN_COLUMNS.filter(column=>column!=='Other'||tableRows.some(row=>Number(row.Other)>0));
    percentage="Pickup %"; tone="pickup"; title=performanceTitle('creturn',day,digest.asOf,slot);
  }
  if(partial){
    const total=tableRows.pop();
    tableRows.push(...digest.missingStations.map(Station=>Object.fromEntries(columns.map(column=>[column,column==='Station'?Station:column===percentage?'Refresh pending':'—']))));
    if(total)tableRows.push({...total,Station:'Available total'});
  }
  const note=(partial?`\nAwaiting fresh data: ${digest.missingStations.join(', ')}. Totals cover available stations only.`:'')+(route.report==='dsr'?`\n${dsrReportNote(digest.dsr)}`:'');
  const values=tableRows.map(row=>columns.map(column=>row[column]));
  const pace=route.report==='dsr'?dsrPaceTarget(digest.asOf,route.dsr_pace||[]):null;
  if(formats.includes("photo")) outputs.push({key:"photo",body:{image_base64:route.report==='dsr'
    ? await reportPngBase64(await tableReportSvg(title,columns,values,percentage,value=>liveDsrStyle(value,pace)))
    : await tablePhoto(title,columns,values,percentage,tone),mime:"image/png",caption:`*${title}*${note}`}});
  if(formats.includes("text")) {
    const lines=[`*${title}*${note}`,...tableRows.map(row=>`${row.Station}: ${row[percentage]}${route.report==='dsr'?` · ${row.Delivered}/${row.Assigned} delivered`:""}`)];
    splitText(lines).forEach((value,index)=>outputs.push({key:`text_${String(index+1).padStart(3,"0")}`,body:{text:value}}));
  }
  if(formats.includes("excel")) {
    const sheets=route.report==="dsr"
      ? [
          {name:"Live DSR",rows:tableRows},
          {name:"EDD at station",rows:boardTidSheetRows(digest.stationInventoryTracking.edd)},
          {name:"Physical at station",rows:boardTidSheetRows(digest.stationInventoryTracking.physical)},
        ]
      : [{name:"Live C-Return",rows:tableRows}];
    const buffer=workbookBuffer(sheets);
    outputs.push({key:"excel",body:{document_base64:buffer.toString("base64"),mime:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",filename:`${route.report==="dsr"?"Live_DSR_Inventory":"Live_C-Return"}_${scopeLabel.replace(/[^A-Za-z0-9_-]/g,"_")}_${day}.xlsx`}});
  }
  outputs.forEach(output=>{output.liveAsOf=digest.asOf;if(partial)output.key="partial_"+output.key;});
  const snapshotRows=tableRows.filter(row=>row.Station!=="Grand total").map(row=>[`${row.Station} · ${percentage}`,row[percentage]] as [string,string|number]);
  return {outputs,snapshot:{rows:snapshotRows,asOf:digest.asOf}};
}

function ageingDays(day:string,edd:string) {
  const report=Date.parse(`${day}T00:00:00+05:30`), due=Date.parse(`${edd}T00:00:00+05:30`);
  return Number.isFinite(report)&&Number.isFinite(due)?Math.max(0,Math.floor((report-due)/86400000)):null;
}

async function ageingOutputs(route:Route,digest:AgeingDigest,scopeLabel:string,day:string):Promise<{outputs:SendOutput[];snapshot:DispatchSnapshot}> {
  const dateLabel=new Date(`${day}T00:00:00+05:30`).toLocaleDateString("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Kolkata"});
  const formats=route.formats?.length?route.formats:[route.format==="table"?"text":route.format];
  const totals=digest.dayBuckets.map(bucket=>{
    const cells=digest.byStation.map(row=>row.byDay[bucket]||{count:0,amount:0});
    return {bucket,count:cells.reduce((sum,cell)=>sum+cell.count,0),amount:cells.reduce((sum,cell)=>sum+cell.amount,0)};
  });
  const grand={count:totals.reduce((sum,row)=>sum+row.count,0),amount:totals.reduce((sum,row)=>sum+row.amount,0)};
  const title=`Ageing · ${scopeLabel} · ${new Date(day+'T00:00:00+05:30').toLocaleDateString('en-GB',{timeZone:'Asia/Kolkata',day:'numeric',month:'short'})} · ${new Date(digest.asOf).toLocaleTimeString('en-IN',{timeZone:'Asia/Kolkata',hour:'2-digit',minute:'2-digit'})} IST`;
  const table=ageingReportTable(digest);
  const mentions=(route.mentions||[]).map(number=>number+"@s.whatsapp.net");
  const tags=(route.mentions||[]).map(number=>`@${number}`).join(" ");
  const outputs:SendOutput[]=[];
  const missing=digest.missingStations.length?`Coverage pending: ${digest.missingStations.join(", ")}`:"";
  if(formats.includes("photo")) outputs.push({key:"photo",body:{image_base64:await reportPngBase64(await tableReportSvg(title,table.columns,table.rows,[],()=>null,0,true,ageingReportCellStyle)),mime:"image/png",caption:[`*${title}*`,missing,tags].filter(Boolean).join("\n"),...(mentions.length?{mentions}:{})}});
  if(formats.includes("text")) splitText([`*${title}*`,...table.lines,missing,tags].filter(Boolean)).forEach((text,index)=>outputs.push({key:`text_${String(index+1).padStart(3,"0")}`,body:{text,...(index===0&&mentions.length?{mentions}:{})}}));
  if(formats.includes("excel")) {
    const dayRows=digest.byStation.map(row=>({Station:row.stationCode,...Object.fromEntries(digest.dayBuckets.flatMap(bucket=>[[`${ageingBucketLabel(bucket)} TIDs`,row.byDay[bucket]?.count||0],[`${ageingBucketLabel(bucket)} value`,row.byDay[bucket]?.amount||0]])),"Total TIDs":row.total.count,"Total value":row.total.amount}));
    dayRows.push({Station:"Grand total",...Object.fromEntries(totals.flatMap(row=>[[`${ageingBucketLabel(row.bucket)} TIDs`,row.count],[`${ageingBucketLabel(row.bucket)} value`,row.amount]])),"Total TIDs":grand.count,"Total value":grand.amount});
    const weekRows=digest.byStation.map(row=>({Station:row.stationCode,...Object.fromEntries(digest.weekBuckets.flatMap(bucket=>[[`${bucket} TIDs`,row.byWeek[bucket]?.count||0],[`${bucket} value`,row.byWeek[bucket]?.amount||0]])),"Total TIDs":row.total.count,"Total value":row.total.amount}));
    const tidRows=[...digest.trackingIds].sort((a,b)=>a.stationCode.localeCompare(b.stationCode)||a.edd.localeCompare(b.edd)||a.trackingId.localeCompare(b.trackingId)).map(source=>{const row=boardTidSheetRows([source])[0]||{};const days=ageingDays(day,source.edd);return {...row,"Ageing days":days??"","Ageing bucket":days===null?"":days<=1?"1 day":days<=3?"2-3 days":days<=7?"4-7 days":days<=14?"8-14 days":"15+ days"};});
    const sheets=[{name:"Ageing by day",rows:dayRows},...(weekRows.length&&digest.weekBuckets.length?[{name:"Ageing by week",rows:weekRows}]:[]),{name:"Tracking IDs",rows:tidRows}];
    const buffer=workbookBuffer(sheets);
    outputs.push({key:"excel",body:{document_base64:buffer.toString("base64"),mime:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",filename:`Ageing_${scopeLabel.replace(/[^A-Za-z0-9_-]/g,"_")}_${day}.xlsx`,caption:`${title} · bucket summary and row-level tracking IDs`}});
  }
  const snapshotRows=digest.byStation.map(row=>[`${row.stationCode} · Ageing TIDs`,row.total.count] as [string,string|number]);
  return {outputs:outputs.sort((a,b)=>a.key.localeCompare(b.key)),snapshot:{rows:snapshotRows,asOf:digest.asOf}};
}

async function standardOutputs(route:Route, header:string, rows:[string,string|number][], caption:string, day:string):Promise<SendOutput[]> {
  const formats = route.formats?.length ? route.formats : [route.format === "table" ? "text" : route.format];
  const mentions = route.mentions.map(number=>number+"@s.whatsapp.net");
  const outputs:SendOutput[] = [];
  if (formats.includes("text")) {
    const lines = [header,...rows.map(([label,value])=>`${label}: ${value}`),caption].filter(Boolean);
    splitText(lines).forEach((text,index)=>outputs.push({key:`text_${String(index+1).padStart(3,"0")}`,body:{text,...(index===0&&mentions.length?{mentions}:{})}}));
  }
  if (formats.includes("photo")) {
    outputs.push({key:"photo",body:{image_base64:await photo(header,rows,(label,value)=>reportValueStyle(route.report,label,value)),mime:"image/png",caption,...(mentions.length?{mentions}:{})}});
  }
  if (formats.includes("excel")) {
    const buffer = workbookBuffer([{name:"Report",rows:rows.map(([label,value])=>({Metric:label,Value:value}))}]);
    const scope = route.scope_type === "region" ? (route.source_region_codes || []).join("-") : "stations";
    outputs.push({key:"excel",body:{
      document_base64:buffer.toString("base64"),
      mime:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      filename:`${route.report}_${scope.replace(/[^A-Za-z0-9_-]/g,"_")}_${day}.xlsx`,
      caption:header,
      ...(mentions.length?{mentions}:{})
    }});
  }
  return outputs.sort((a,b)=>a.key.localeCompare(b.key));
}

async function reconciliationOutputs(route:Route,header:string,columns:string[],rows:Array<Array<string|number>>,caption:string):Promise<SendOutput[]> {
  const mentions=route.mentions.map(number=>number+"@s.whatsapp.net");
  const image_base64=await reportPngBase64(await tableReportSvg(header,columns,rows,[],()=>info));
  return [{key:"photo",body:{image_base64,mime:"image/png",caption,...(mentions.length?{mentions}:{})}}];
}

async function claimRun(routeId:string,day:string,slot:string) {
  const db = reportBotDb();
  const lease_token=randomUUID(),lease_until=new Date(Date.now()+360000).toISOString();
  const inserted = await db.from("report_bot_lm_dispatch_runs").insert({route_id:routeId,day,slot,lease_token,lease_until}).select("id,status,lease_token").single();
  if (!inserted.error) return {...inserted.data,retry:false};
  if (inserted.error.code !== "23505") throw new Error(inserted.error.message);
  // CAS claim: concurrent cron invocations cannot both generate/send the same slot.
  const claimed=await db.from("report_bot_lm_dispatch_runs")
    .update({status:"processing",lease_token,lease_until})
    .eq("route_id",routeId).eq("day",day).eq("slot",slot)
    .not("status","in","(sent,skipped)")
    .or(`lease_until.is.null,lease_until.lt.${new Date().toISOString()}`)
    .select("id,status,lease_token").maybeSingle();
  if(claimed.error)throw new Error(claimed.error.message);
  return claimed.data ? {...claimed.data,retry:true} : null;
}

async function previousSnapshot(routeId: string, runId: string): Promise<DispatchSnapshot | null> {
  const result = await reportBotDb().from("report_bot_lm_dispatch_runs")
    .select("snapshot").eq("route_id", routeId).eq("status", "sent").neq("id", runId)
    .not("snapshot", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return (result.data?.snapshot as DispatchSnapshot | null) ?? null;
}

async function sendOutput(settings:ReportBotSettings,runId:string,groupId:string,output:SendOutput,room?:Room,category="routine") {
  if(output.liveAsOf)requireReportFreshness(output.liveAsOf,istDay(new Date()),5);
  // A workbook is an attachment, not a second caption/mention notification.
  if(output.body.document_base64){delete output.body.caption;delete output.body.mentions;}
  const db = reportBotDb();
  const inserted = await db.from("report_bot_lm_dispatch_run_outputs").insert({run_id:runId,output_key:output.key}).select("id,status").single();
  let row = inserted.data as {id:string;status:string}|null;
  if (inserted.error?.code === "23505") {
    const existing = await db.from("report_bot_lm_dispatch_run_outputs").select("id,status").eq("run_id",runId).eq("output_key",output.key).single();
    if (existing.error) throw new Error(existing.error.message);
    row = existing.data as {id:string;status:string};
  } else if (inserted.error) throw new Error(inserted.error.message);
  if (!row) return;
  // The source may now describe a different issue with the same output key.
  // A receipt for the previous version must never acknowledge today's new evidence.
  if (row.status === "sent") return;
  const post = async () => {
    const receipt = await workerRequest<{id:string|null}>(settings,"/send",{method:"POST",timeoutMs:30000,body:{client_ref:row.id,to:groupId,...output.body}});
    if (!receipt?.id) throw new Error("Worker returned no WhatsApp message ID");
    const saved = await db.from("report_bot_lm_dispatch_run_outputs").update({status:"sent",receipt_id:receipt.id,detail:null,updated_at:new Date().toISOString()}).eq("id",row.id);
    if (saved.error) throw new Error(saved.error.message);
    if(output.codAck)await acknowledgeCodOutput(output.codAck);
  };
  try {
    if(room && !output.urgent)await deliverRoomReminder(db,room,category,post);
    else {
      await post();
      if(room)await recordPriorityPost(db,room,category);
    }
  } catch (error) {
    if(error instanceof RoomBusy) {
      const deferred=await db.from("report_bot_lm_dispatch_run_outputs").update({status:"deferred",detail:error.message,updated_at:new Date().toISOString()}).eq("id",row.id).neq("status","sent");
      if(deferred.error)throw new Error(deferred.error.message);
      throw error;
    }
    await db.from("report_bot_lm_dispatch_run_outputs").update({status:"failed",detail:String(error instanceof Error?error.message:error).slice(0,400),updated_at:new Date().toISOString()}).eq("id",row.id).neq("status","sent");
    throw error;
  }
}

export async function dispatchLastMile(settings: ReportBotSettings, deadline: number) {
  if (settings.mode !== "live") return 0;
  const db = reportBotDb(), company = settings.company_id;
  const routes = await db.from("report_bot_lm_dispatch_routes").select(projection).eq("company_id",company).eq("enabled",true);
  if (routes.error) throw new Error(routes.error.message);
  const now = new Date(), day = istDay(now);
  const activeRoutes=(routes.data as unknown as Route[]).filter(route=>linked(route.group,company));
  // Prewarm each distinct regional source once; schedules stay in configuration.
  const warming=activeRoutes.filter(route=>["dsr","creturn","high_value","edd"].includes(route.report)&&route.times.some(slot=>dispatchSlotUpcoming(day,slot,+now)));
  const regions=new Map<string,Route>();
  for(const route of warming)regions.set(JSON.stringify([route.scope_type,route.source_location_ids?.length?route.source_location_ids:route.location_id,route.source_region_codes,route.source_model_codes]),route);
  await Promise.allSettled([...regions.values()].map(async route=>{
    const sources=await routeSources(route,company);
    await queueLoadFlashStations(sources.map(s=>s.station_code),1);
  }));
  const candidates = activeRoutes.flatMap(route=>route.times.filter(slot=>
    dispatchSlotDue(day,slot,route.times,route.report,+now,isWarRoom(route.group.group_name))&&Date.parse(route.updated_at)<=Date.parse(day+"T"+slot+":00+05:30")
  ).map(slot=>({route,slot})));
  if (!candidates.length) return 0;
  // Avoid repeatedly claiming every terminal or sleeping slot on every tick.
  // The lease check in claimRun remains authoritative for concurrent callers.
  const existing=await db.from("report_bot_lm_dispatch_runs").select("route_id,slot,status,lease_until")
    .eq("day",day).in("slot",[...new Set(candidates.map(c=>c.slot))])
    .in("route_id",[...new Set(candidates.map(c=>c.route.id))]);
  const sleeping=new Set((existing.data??[]).filter(row=>
    ["sent","skipped"].includes(row.status)||Date.parse(row.lease_until||"")>+now
  ).map(row=>row.route_id+":"+row.slot));
  if(existing.error)throw new Error(existing.error.message);
  const jobs=candidates.filter(({route,slot})=>!sleeping.has(route.id+":"+slot));
  const priority=(route:Route)=>route.report==="edd"?0:route.cod_workflow?2:1;
  // Rotate high-value work on retry so a busy station cannot always
  // consume the shared lookup budget before smaller stations are checked.
  const high=jobs.filter(job=>job.route.report==="high_value").sort((a,b)=>a.route.id.localeCompare(b.route.id));
  const offset=high.length ? Math.floor(+now/60000)%high.length : 0;
  const order=new Map([...high.slice(offset),...high.slice(0,offset)].map((job,i)=>[job,i]));
  jobs.sort((a,b)=>priority(a.route)-priority(b.route)
    || (order.get(a)??-1)-(order.get(b)??-1));
  let claimed=0;
  const codRuntime=new CodRuntime(deadline);
  async function next() {
    while (jobs.length && Date.now()<deadline-30000) {
      const {route,slot}=jobs.shift()!;
      const run=await claimRun(route.id,day,slot);
      if (!run) continue;
      claimed++;
      let retryAfter:string|null=null;
      let status="skipped",detail="No pending items";
      let sentSnapshot: DispatchSnapshot | null = null;
      try {
        const latest=await db.from("report_bot_lm_dispatch_routes").select(projection).eq("id",route.id).eq("enabled",true).eq("updated_at",route.updated_at).maybeSingle();
        if (latest.error) throw new Error(latest.error.message);
        const current=latest.data as unknown as Route|null;
        if (!current || !linked(current.group,company) || current.group.wa_group_id!==route.group.wa_group_id) throw new Error("Group or schedule changed");
        const sources=await routeSources(route,company);
        let outputs:SendOutput[]=[];
        const sourceFailures:string[]=[];
        if(route.cod_workflow) {
          for(const source of sources){
            try{outputs.push(...await codWorkflowOutputs(company,source,day,slot,route,codRuntime));}
            catch(error){sourceFailures.push(`${source.station_code}: ${error instanceof Error?error.message:'Source unavailable'}`);}
          }
          detail=`Station-scoped COD workflow · ${sources.length} stations · ${outputs.length} outputs`;
        } else if (route.report==="edd" && route.source_rule!=="current_report") {
          const snapshot=await loadTodayEddSnapshot(sources.map(row=>row.station_code),day);
          // A combined EDD text must cover every configured source before it is
          // acknowledged; otherwise a retry could reuse an already-sent chunk key.
          if (snapshot.unverifiedStations.length) {
            await queueLoadFlashStations(snapshot.unverifiedStations,5);
            throw new Error(`Today EDD source is not verified for: ${snapshot.unverifiedStations.join(", ")}`);
          }
          if (!snapshot.pending) { status="skipped"; detail="Verified Today EDD is clear"; }
          else {
            const scope=route.scope_type==="region" ? (route.source_region_codes||[]).join(", ") : sources.map(row=>row.station_code).join(", ");
            const header=`${scope} · Today EDD pending · ${asIst(snapshot.asOf)}`;
            const pendingSources=sources.filter(source=>snapshot.stations.some(station=>station.stationCode===source.station_code&&station.count>0));
            const mentionNumbers=await resolveRouteMentionNumbers(company,pendingSources,route,day);
            const rows = snapshotRowsFromEdd(snapshot);
            const caption=[mentionNumbers.map(number=>'@'+number).join(' '),'Dispatch the listed EDD shipments now. Cleared shipments will not be included in the next check.'].filter(Boolean).join('\n');
            outputs=await eddOutputs(route,snapshot,sources,header,caption,day,mentionNumbers);
            sentSnapshot={rows,asOf:snapshot.asOf};
            detail=`${snapshot.stations.reduce((sum,row)=>sum+row.count,0)} TIDs · ${sources.length} source station(s)`;
          }
        } else if(route.report==='scrub') {
          for(const source of sources){
            const report=await codRuntime.memo(`quiet-scrub:${route.group_id}:${source.id}`,()=>quietScrub(company,source.id,source.report_code||source.station_code,day,route.group_id));
            if(!report.pending)continue;
            const mentions=await resolveRouteMentionNumbers(company,[source],route,day);
            const header=`${source.station_code} · Scrub · ${asIst(report.asOf)}`;
            const caption=[`*${header}*`,mentions.map(n=>'@'+n).join(' '),report.escalation?'Escalation · scrub still pending.':'','Complete the listed scrub now. Updates stop once cleared.'].filter(Boolean).join('\n');
            const rendered=await standardOutputs({...route,mentions},header,report.rows,caption,day);
            outputs.push(...rendered.map(output=>({...output,key:source.id+'_'+output.key,codAck:report.ack})));
          }
          detail=`Scrub · ${sources.length} stations checked · ${outputs.length} updates`;
        } else if(route.report==='high_value') {
          const highRows:Array<[string,number]>=[];
          for(const source of sources){
            try{
              const initial=await resolveRouteMentionNumbers(company,[source],route,day);
              const escalation=slot>=(route.high_value_escalation_time||'23:00')?await resolveHighValueEscalationNumbers(company,[source],day,route.high_value_escalation_roles||['HLM','SLPM']):[];
              const mentions=[...new Set([...initial,...escalation])];
              const high=await highValueOutputs([source.station_code],day,slot,Boolean(route.high_value_summary)||route.scope_type==='region',route.high_value_threshold||5000,mentions,{company,locations:new Map([[source.station_code,source.id]]),runtime:codRuntime,minimumDays:route.high_value_min_days,escalationTime:route.high_value_escalation_time});
              outputs.push(...high.outputs.map(output=>({...output,urgent:true})));highRows.push(...high.rows.map(r=>[r.stationCode+' · '+r.trackingId,r.shipmentValue!] as [string,number]));
            }catch(error){sourceFailures.push(`${source.station_code}: ${error instanceof Error?error.message:'High-value evidence unavailable'}`);}
          }
          sentSnapshot={rows:highRows,asOf:new Date().toISOString()};
          detail=`${highRows.length} high-value exceptions`;
        } else if (route.report==="eod") {
          const digest=await loadEodDigest(sources.map(row=>row.station_code),day,{requireCReturn:route.eod_sections?.includes("creturn")??true});
          const region=route.scope_type==="region"
            ? (route.source_region_codes||[]).join(", ")
            : [...new Set(sources.map(row=>String(row.state||"").trim()).filter(Boolean))].join(", ") || sources.map(row=>row.station_code).join(", ");
          const taggingConfigured=Boolean(route.mentions?.length || (route.mention_manager_policy && route.mention_manager_policy!=="none") || route.mention_designation_codes?.length || route.mention_present_designation_codes?.length || route.mention_latest_shift_designation_codes?.length);
          const mentionStations=taggingConfigured?eodDsrMentionStations(digest.dsr):{recognition:[],focus:[]};
          const sourceByCode=new Map(sources.map(source=>[source.station_code.trim().toUpperCase(),source]));
          const recognitionSources=mentionStations.recognition.map(code=>sourceByCode.get(code)).filter((source):source is SourceStation=>Boolean(source));
          const focusSources=mentionStations.focus.map(code=>sourceByCode.get(code)).filter((source):source is SourceStation=>Boolean(source));
          const dynamicRoute={...route,mentions:[]};
          const [recognitionNumbers,focusNumbers,staticNumbers]=await Promise.all([
            recognitionSources.length?resolveTeamLeaderMentionNumbers(company,recognitionSources,day):Promise.resolve([]),
            focusSources.length?resolveRouteMentionNumbers(company,focusSources,dynamicRoute,day):Promise.resolve([]),
            resolveRouteMentionNumbers(company,[],route,day),
          ]);
          outputs=await eodOutputs(route,digest,region,day,recognitionNumbers,focusNumbers,staticNumbers);
          detail=`${region} · ${sources.length} source station(s) · Final DSR + DOT + C-Return`;
        } else if (["dsr","creturn"].includes(route.report)) {
          const allowPartial=Date.now()-Date.parse(`${day}T${slot}:00+05:30`)>=10*60000;
          const digest=await codRuntime.memo(`live:${route.report}:${day}:${allowPartial}:${sources.map(row=>row.station_code).sort().join(",")}`,()=>loadEodDigest(sources.map(row=>row.station_code),day,{maxAgeMinutes:5,requireCReturn:route.report==="creturn",allowPartial}));
          if(digest.missingStations.length)sourceFailures.push('Awaiting current data: '+digest.missingStations.join(', '));
          const pending=route.report==="dsr"
            ? digest.dsr.some(row=>Number.parseFloat(row["DSR %"])<100)
            : digest.creturn.some(row=>Number.parseFloat(row["Pickup %"])<100);
          if(!route.pending_only||pending||digest.missingStations.length) {
            const scopeLabel=route.scope_type==="region"
              ? (route.source_region_codes||[]).join(", ")
              : route.group.group_name || [...new Set(sources.map(row=>String(row.state||"").trim()).filter(Boolean))].join(", ") || sources.map(row=>row.station_code).join(", ");
            const live=await livePerformanceOutputs(route,digest,scopeLabel,day,slot);
            outputs=live.outputs; sentSnapshot=live.snapshot;
            detail=`${scopeLabel} · ${sources.length} source station(s) · Live ${dispatchReports[route.report]}`;
          }
        } else if (route.report==="ageing") {
          const ageingFormats=route.formats?.length?route.formats:[route.format];
          const digest=await loadAgeingDigest(sources.map(row=>row.station_code),day,ageingFormats.includes("excel"));
          const pending=digest.byStation.some(row=>row.total.count>0||row.total.amount>0);
          if(!route.pending_only||pending||digest.missingStations.length) {
            const scopeLabel=route.scope_type==="region"
              ? (route.source_region_codes||[]).join(", ")
              : sources.length===1?sources[0].station_code:[...new Set(sources.map(row=>String(row.state||row.region||"")))].filter(Boolean).join(", ")||route.group.group_name||sources.map(row=>row.station_code).join(", ");
            const pendingCodes=new Set(digest.byStation.filter(row=>row.total.count>0||row.total.amount>0).map(row=>row.stationCode));
            const mentions=await resolveRouteMentionNumbers(company,sources.filter(row=>pendingCodes.has(row.station_code)),route,day);
            const regional=await ageingOutputs({...route,mentions},digest,scopeLabel,day);
            outputs=regional.outputs; sentSnapshot=regional.snapshot;
            detail=`${scopeLabel} · ${sources.length} source station(s) · Ageing bucket breakdown`;
          }
        } else {
          const reports=await Promise.all(sources.map(source=>codRuntime.memo(`report:${route.report}:${source.id}`,()=>loadDispatchReport(route.report,company,source.id,source.report_code || source.station_code,day))));
          const pending=reports.some(row=>row.pending);
          if ((["bank","scrub"].includes(route.report) ? pending : !route.pending_only||pending)) {
            const header=`${sources.map(row=>row.station_code).join(", ")} · ${dispatchReports[route.report]} · ${asIst(reports[0].asOf)}`;
            const rows=reports.flatMap((report,index)=>report.rows.map(([label,value]):[string,string|number]=>[sources.length>1?`${sources[index].station_code} · ${label}`:label,value]));
            const prior = await previousSnapshot(route.id, run.id);
            const delta = compareDispatchRows(rows, prior?.rows ?? null);
            const deltaText = !prior ? "Baseline report" : delta === "unchanged" ? "No change since last report" : delta === "increased" ? "Increased since last report" : "Improved since last report";
            const pendingSources=sources.filter((_,index)=>reports[index].pending);
            const mentionNumbers = route.report==="bank"?[]:await resolveRouteMentionNumbers(company, pendingSources, route, day);
            const caption=await dispatchCaption(settings, route.report, dispatchReports[route.report], deltaText, asIst(reports[0].asOf), rows.map(([label,value])=>`${label}: ${value}`).join("; "), route.question, mentionNumbers);
            if(route.report==="bank") {
              // Parent/XPT groups can contain several source stations. Each gets
              // its own actionable message and its own scoped TL/manager tags.
              outputs=await Promise.all(sources.flatMap((source,index)=>reports[index].pending?[{source,report:reports[index]}]:[]).map(async({source,report})=>{
                const groups=await resolveBankReminderMentions(company,[source],route,day);
                const mentions=bankMentionNumbers(groups).map(number=>number+"@s.whatsapp.net");
                return {key:`bank_${source.id}`,body:{text:bankReminderText(`${source.station_code} · Bank remittance · ${asIst(report.asOf)}`,report.rows,groups),mentions}};
              }));
            } else if(route.report==="recon") {
              const firstTable=reports.find(report=>report.table)?.table;
              const tableRows=reports.flatMap((report,index)=>(report.table?.rows||[]).map(row=>sources.length>1?[sources[index].station_code,...row]:row));
              const columns=firstTable ? (sources.length>1?["Station",...firstTable.columns]:firstTable.columns) : ["DA","Last delivery","90-min due","Pending ₹","TIDs","Age","Status"];
              outputs=await reconciliationOutputs({...route,mentions:mentionNumbers},header,columns,tableRows,caption);
            } else outputs=await standardOutputs({...route,mentions:mentionNumbers},header,rows,caption,day);
            detail=header;
            sentSnapshot={rows,asOf:reports[0].asOf};
          }
        }
        // Time-sensitive high-value evidence and pickup exceptions retain their
        // existing one-shot receipts. Regional and external routes stay untouched.
        const room = isWarRoom(current.group.group_name)
          ? {company,location:current.group.location_id||current.group_id,group:current.group_id,day}
          : undefined;
        if(room)outputs.sort((a,b)=>Number(!!b.urgent)-Number(!!a.urgent));
        if(await deliverDispatchOutputs(outputs,sourceFailures,output=>sendOutput(settings,run.id,current.group.wa_group_id,output,room,output.key.startsWith("slip_")?"slip":route.report)))status="sent";
        else if(room && run.retry){
          // Part of a shared-room run may have been delivered before deferral.
          const prior=await db.from("report_bot_lm_dispatch_run_outputs").select("id").eq("run_id",run.id).eq("status","sent").limit(1);
          if(prior.error)throw new Error(prior.error.message);
          if(prior.data?.length){status="sent";detail="Earlier outputs sent · remaining items cleared";}
        }
      } catch(error) {
        if(error instanceof RoomBusy) {
          retryAfter=new Date(error.retryAt).toISOString();
          status=dispatchSlotDue(day,slot,route.times,route.report,error.retryAt,true)?"deferred":"skipped";
          detail=status==="deferred"?error.message:"War Room spacing · slot expired, recheck next cycle";
        } else {status="unavailable";detail=error instanceof Error?error.message:"Report unavailable";}
      }
      const saved=await db.from("report_bot_lm_dispatch_runs").update({status,detail:detail.slice(0,400),snapshot:status === "sent" ? sentSnapshot : null,lease_token:null,lease_until:retryAfter}).eq("id",run.id).eq("lease_token",run.lease_token);
      if(saved.error) throw new Error(saved.error.message);
    }
  }
  await Promise.all(Array.from({length:4},next));
  return claimed;
}
