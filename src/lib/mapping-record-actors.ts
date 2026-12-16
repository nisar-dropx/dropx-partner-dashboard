import { workedIdReadBatches } from "./worked-id-read";
import type { MappingAuditEvent } from "./provider-mapping-audit";

// Only look up actors on records already filtered by company and station access.
export async function mappingRecordActors(db: any, company: string, ids: (string | null)[]) {
  const names = new Map<string,string>();
  const batches = await workedIdReadBatches([...new Set(ids.filter((id): id is string => !!id))],80,
    batch => db.from("profiles").select("id,full_name").eq("company_id",company).in("id",batch));
  for (const result of batches as any[]) {
    if (!result.error) for (const p of result.data || []) if (p.full_name?.trim()) names.set(p.id,p.full_name.trim());
  }
  return (id:string | null) => id ? names.get(id) || "User unavailable · "+id.slice(-8) : "User not recorded";
}

export function directPayChanges(row: {
  id: string; created_at: string; created_by: string | null; updated_at: string; updated_by: string | null;
}, actor: (id: string | null) => string) {
  const events: MappingAuditEvent[] = [];
  if (row.updated_at && row.updated_at !== row.created_at)
    events.push({id:"updated:"+row.id,action:"Last updated",at:row.updated_at,actor:actor(row.updated_by)});
  if (row.created_at)
    events.push({id:"created:"+row.id,action:"Created",at:row.created_at,actor:actor(row.created_by)});
  return events;
}
