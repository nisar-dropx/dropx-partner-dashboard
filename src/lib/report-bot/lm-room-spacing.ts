import { randomUUID } from "node:crypto";
import type { reportBotDb } from "./settings";

export type Room = { company:string; location:string; group:string; day:string };
export const ROOM_GAP = 30 * 60_000;
const LEASE = 2 * 60_000;
export function isWarRoom(name:string|null) {
  return /\bwar[\s_-]*room\b/i.test(name ?? "");
}
export class RoomBusy extends Error {
  readonly retryAt:number;
  constructor(retryAt:number) {
    super("War Room spacing · recheck live status after " + new Date(retryAt).toLocaleTimeString("en-GB",{timeZone:"Asia/Kolkata"}) + " IST");
    this.retryAt=retryAt;
  }
}

// Priority messages never wait for a routine slot. Use a separate marker
// so they cannot overwrite a lease held by another sender. A failure to
// record the marker must never cause a confirmed message to be re-sent.
export async function recordPriorityPost(
  db:ReturnType<typeof reportBotDb>, room:Room, category:string, clock:()=>number=Date.now,
) {
  try {
    const now=clock();
    const result=await db.from("report_bot_cod_route_cache").upsert({
      company_id:room.company,location_id:room.location,business_date:room.day,
      cache_key:"lm-priority:"+room.group,
      payload:{category,sentAt:new Date(now).toISOString()},
      expires_at:new Date(now+ROOM_GAP).toISOString(),
    },{onConflict:"company_id,location_id,business_date,cache_key"});
    if(result.error)throw result.error;
  } catch {
    console.warn("Could not record Last Mile priority message spacing",category);
  }
}

// Use the existing private, expiring cache. All sources in a shared room use
// the destination's mapping, never the individual report's source station.
// No message body, contact or cash data is stored. A conditional update or
// unique insert wins the lease even when two cron jobs race on different hosts.
export async function deliverRoomReminder(
  db:ReturnType<typeof reportBotDb>, room:Room, category:string,
  send:()=>Promise<void>, clock:()=>number=Date.now,
) {
  const now=clock();
  const table=()=>db.from("report_bot_cod_route_cache");
  const scope={company_id:room.company,location_id:room.location,cache_key:"lm-room:"+room.group};
  const key={...scope,business_date:room.day};
  const iso=(ms:number)=>new Date(ms).toISOString();
  // The previous day's last reminder may still be inside the rolling window.
  const active=await table().select("expires_at").match({company_id:room.company,location_id:room.location})
    .in("cache_key",[scope.cache_key,"lm-priority:"+room.group])
    .in("business_date",[room.day,iso(Date.parse(room.day)-86400000).slice(0,10)])
    .gt("expires_at",iso(now)).order("expires_at",{ascending:false}).limit(1).maybeSingle();
  if(active.error)throw new Error(active.error.message);
  if(active.data)throw new RoomBusy(Date.parse(active.data.expires_at));
  const token=randomUUID();
  const lease={payload:{token,category},expires_at:iso(now+LEASE)};
  const renewed=await table().update(lease).match(key).lte("expires_at",iso(now)).select("expires_at").maybeSingle();
  if(renewed.error)throw new Error(renewed.error.message);
  if(!renewed.data){
    const created=await table().upsert({...key,...lease},{onConflict:"company_id,location_id,business_date,cache_key",ignoreDuplicates:true}).select("expires_at").maybeSingle();
    if(created.error)throw new Error(created.error.message);
    if(!created.data)throw new RoomBusy(now+LEASE);
  }
  // Failed sends leave just the short lease. Never acknowledge a deferred
  // message. Each retry rebuilds it from current, still-pending evidence.
  await send();
  const sentAt=clock();
  const saved=await table().update({payload:{category,sentAt:iso(sentAt)},expires_at:iso(sentAt+ROOM_GAP)})
    .match(key).eq("payload->>token",token).select("expires_at").single();
  if(saved.error)throw new Error(saved.error.message);
}
