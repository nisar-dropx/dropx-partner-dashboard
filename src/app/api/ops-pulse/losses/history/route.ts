import { lossCorrespondence, responseLabel, uniqueCorrespondence } from '@/lib/ops-pulse/loss-correspondence';
import { mayViewRedisputeBreakdown } from '@/lib/ops-pulse/loss-recovery-controls';
import { getAuthorization, hasPermission } from '@/lib/authorization';
import { nlStationScope } from '@/lib/ops-pulse/nl-loss';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { readAllRows } from '@/lib/supabase-pagination';
import { stationVisiblePidEvents } from '@/lib/ops-pulse/loss-pid-history';
import { loadPidHistory } from '@/lib/ops-pulse/loss-pid-history-data';
export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
export async function GET(request:Request) {
  try {
    const auth=await getAuthorization();
    if(!auth || !hasPermission(auth,'ops_losses','access') || !supabaseAdmin) return reply({error:'Access denied.'},403);
    const q=new URL(request.url).searchParams, month=q.get('month')||'', key=q.get('case')||'';
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||!key||key.length>300) return reply({error:'Invalid case.'},400);
    const scope=await nlStationScope(auth), stations=scope.stations.map(s=>s.source_code);
    const selected=await supabaseAdmin.from('nl_loss_month_cases').select('month,case_key,details,station_code,amount,source_status,source_updated_at').eq('company_id',scope.company).eq('month',month).eq('case_key',key).maybeSingle();
    if(selected.error||!selected.data||!stations.includes(selected.data.station_code)) return reply({error:'Case unavailable or outside your station access.'},403);
    const tid=selected.data.details?.tid;
    let related=supabaseAdmin.from('nl_loss_month_cases').select('month,case_key,station_code').eq('company_id',scope.company).in('station_code',stations);
    related=tid&&!selected.data.details?.tid_approximate?related.eq('details->>tid',tid):related.eq('case_key',key);
    const cases=await readAllRows(related.order('month').order('case_key'));
    if(cases.error) throw Error('Related PID cases could not be loaded.');
    const all=[selected.data,...(cases.data||[])];
    const events=await loadPidHistory(scope.company,all);
    const [requestResult, ticketResult] = await Promise.all([
      supabaseAdmin.from('nl_dispute_requests').select('status,reason,remarks,desk_note,source_stage,updated_by_name,updated_at,submitted_at,filed_at,decision').eq('company_id',scope.company).eq('month',month).eq('case_key',key).maybeSingle(),
      mayViewRedisputeBreakdown(auth) ? supabaseAdmin.from('nl_case_response_windows').select('workflow_status,tt_reference,tt_url,response_details,updated_by_name,updated_at').eq('company_id',scope.company).eq('month',month).eq('case_key',key).maybeSingle() : Promise.resolve({data:null,error:null}),
    ]);
    if(requestResult.error || ticketResult.error) throw Error('Ticket details are temporarily unavailable. Please retry.');
    const row = selected.data;
    const requestData = requestResult.data;
    const ticket = ticketResult.data;
    const visibleEvents = mayViewRedisputeBreakdown(auth) ? events : stationVisiblePidEvents(events);
    return reply({events:visibleEvents,tid:tid||key, detail:{
      month:row.month, station:row.station_code, amount:row.amount, sourceUpdatedAt:row.source_updated_at,
      status:responseLabel({...row,request:requestData}), decision:row.source_status,
      stage:row.details?.extra?.current_sla_stage || '',
      correspondence:uniqueCorrespondence([lossCorrespondence(row.details?.extra), ...visibleEvents.filter(e=>e.month===month).flatMap(e=>e.correspondence||[])]),
      request:requestData,
      ticketAccess:mayViewRedisputeBreakdown(auth),
      ticketHistory:visibleEvents.filter(e=>e.source==='Redispute' && e.ticket && (e.ticket.reference || e.ticket.stationReference)).map(e=>({id:e.id,month:e.month,action:e.action,note:e.note,actor:e.actor,at:e.at,...e.ticket})),
      ticket:ticket ? {status:ticket.workflow_status, reference:ticket.tt_reference || '', url:ticket.tt_url || '',
        stationReference:ticket.response_details?.tt_reference || '', note:ticket.response_details?.note || '',
        actor:ticket.updated_by_name, at:ticket.updated_at} : null,
    }});
  } catch(e) {return reply({error:e instanceof Error?e.message:'History could not be loaded.'},500);}
}
